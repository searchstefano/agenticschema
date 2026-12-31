/**
 *   npm run build
 *   node scripts/ask-bench/run.mjs <pages-dir> <questions.jsonl> [<llm-url> <out.jsonl>]
 *
 * One JSON object per line: { page, question, answers: ["alt1~alt2", …], kind, search? }.
 * Without a model it only reports whether the answer is among the chosen lines.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { ask, chatModel, pageFetcher, searxng } from '../../packages/ask/dist/index.js';
import { serve } from './serve.mjs';

const [dir, file, llm, out] = process.argv.slice(2);
const questions = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[‐-―]/g, '-').replace(/[“”„«»]/g, '"').replace(/[’`]/g, "'").replace(/\s+/g, ' ');
const holds = (text, q) => q.answers.every((alt) => alt.split('~').some((a) => {
  const n = norm(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp((/^\d/.test(a) ? '(?<![\\d.,])' : '') + n + (/\d$/.test(a) ? '(?!\\d)' : ''), 'u').test(norm(text));
}));

const web = await serve(dir, readdirSync(dir).filter((f) => f.endsWith('.html')), questions);
const model = llm && chatModel(llm);
const rows = [];
for (const q of questions) {
  let evidence = [], reply;
  const result = await ask(q.question, {
    search: searxng(web.url),
    fetchPage: pageFetcher({ allowPrivate: true }),
    model: {
      async answer(question, lines) {
        evidence = lines;
        reply = model ? await model.answer(question, lines) : { found: false, answer: '', sources: [] };
        return reply;
      },
      contains: (question, lines) => model.contains(question, lines),
    },
  });
  const lines = evidence.map((e) => e.text).join('\n');
  rows.push({
    ...q, ...result, reply, evidence: evidence.map((e) => `${e.n} ${e.text}`),
    offered: q.answers.length > 0 && holds(lines, q),
    right: q.answers.length > 0 && result.status === 'answered' && holds(result.answer, q),
    supported: q.answers.length > 0 && holds(result.sources.map((s) => s.text).join('\n'), q),
    chars: lines.length,
  });
}
web.close();
if (out) writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n'));

const pct = (n, of) => `${n}/${of} (${Math.round((100 * n) / (of || 1))}%)`;
const can = rows.filter((r) => r.answers.length > 0 && r.search !== 'miss');
const cannot = rows.filter((r) => r.answers.length === 0 || r.search === 'miss');
const mean = (f) => Math.round(rows.reduce((n, r) => n + f(r), 0) / rows.length);
console.log(`answer among the chosen lines   ${pct(can.filter((r) => r.offered).length, can.length)}   mean chars ${mean((r) => r.chars)}`);
console.log(`ms: read ${mean((r) => r.ms.read)}, select ${mean((r) => r.ms.select)}, answer ${mean((r) => r.ms.model)}, check ${mean((r) => r.ms.check)}   slowest ${Math.max(...rows.map((r) => r.ms.model + r.ms.check))}`);
if (model) {
  const answered = can.filter((r) => r.status === 'answered');
  const right = can.filter((r) => r.right);
  console.log(`holds the expected string       ${pct(right.length, can.length)}`);
  console.log(`answered otherwise (read these) ${answered.length - right.length}`);
  console.log(`said not found / unverified     ${can.filter((r) => r.status === 'not_found').length} / ${can.filter((r) => r.status === 'unverified').length}   other ${can.filter((r) => /^no_/.test(r.status)).length}`);
  console.log(`snippets of right answers hold it ${pct(right.filter((r) => r.supported).length, right.length)}`);
  console.log(`invented when it was not there  ${pct(cannot.filter((r) => r.status === 'answered').length, cannot.length)}`);
}
