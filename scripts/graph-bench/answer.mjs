/**
 * Does a small model answer as well from the graph as from markdown?
 *
 *   llama-server -m model.gguf -c 10240 --port 8201
 *   node scripts/graph-bench/answer.mjs <pages-dir> <port> <out.jsonl>
 *   node scripts/graph-bench/score.mjs <out.jsonl>...
 *
 * Same setup as `run.mjs`, plus one question per page that the page does not
 * answer (`absent.txt`). The three arms get the same instructions. The two that
 * hand over loose sentences cite by line number, which is what numbering lines is
 * for; the whole article has no numbers, so there the model copies out a quote.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { renderPageGraph, toPageGraph } from '../../packages/core/dist/index.js';
import { parseDocument } from '../../packages/server/dist/index.js';
import { loadQuestions } from './lib.mjs';
import { retrieve, toMarkdown } from './markdown.mjs';

const [dir, port, out] = process.argv.slice(2);
const HERE = dirname(fileURLToPath(import.meta.url));
const absent = readFileSync(join(HERE, 'absent.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'))
  .map((l) => l.split('|')).map(([page, question]) => ({ page, question, kind: 'absent', answers: [] }));
const questions = [...loadQuestions('final'), ...absent];

const rules = (cite) => `Answer the question using only the text you are given. Reply in JSON with two fields.
"answer": the answer in a few words, in the language of the question. If the text does not contain the answer, write exactly NOT FOUND.
"source": ${cite}`;
const BY_LINE = rules('the number at the start of the line that contains the answer, or an empty string if not found.');
const BY_QUOTE = rules('the sentence of the text that contains the answer, copied word for word, or an empty string if not found.');

const schema = { type: 'object', properties: { answer: { type: 'string', maxLength: 160 }, source: { type: 'string', maxLength: 400 } }, required: ['answer', 'source'] };

async function ask(system, text, question) {
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({
      messages: [{ role: 'system', content: system }, { role: 'user', content: `Text:\n${text}\n\nQuestion: ${question}` }],
      temperature: 0, max_tokens: 220, cache_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: 'json_schema', json_schema: { name: 'reply', schema } },
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(body));
  let reply;
  try { reply = JSON.parse(body.choices[0].message.content); } catch { reply = { answer: '', source: '', broken: body.choices[0].message.content }; }
  return { ...reply, prompt: body.usage.prompt_tokens, output: body.usage.completion_tokens, timings: body.timings };
}

const rows = [];
for (const page of [...new Set(questions.map((q) => q.page))]) {
  const html = readFileSync(join(dir, page), 'utf8');
  const article = toMarkdown(html, true);
  const graph = toPageGraph(parseDocument(html));
  for (const arm of ['article', 'graph', 'search']) {
    for (const q of questions.filter((x) => x.page === page)) {
      const g = renderPageGraph(graph, { query: q.question, tokenBudget: 150 });
      const text = arm === 'article' ? article : arm === 'graph' ? g
        : retrieve(article, q.question, countTokens(g), true).split('\n\n').map((s, i) => `${i + 1} ${s.replace(/\s+/g, ' ')}`).join('\n');
      rows.push({ page, arm, kind: q.kind, question: q.question, gold: q.answers, ...(await ask(arm === 'article' ? BY_QUOTE : BY_LINE, text, q.question)), text });
    }
  }
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n'));
}
