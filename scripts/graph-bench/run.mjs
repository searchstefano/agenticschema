/**
 * Does a page graph beat markdown on the same page?
 *
 *   npm run build
 *   npm install --no-save gpt-tokenizer turndown turndown-plugin-gfm @mozilla/readability @toon-format/toon
 *   node scripts/graph-bench/run.mjs <pages-dir> [dev,test|final]
 *
 * An answer counts as kept when its exact string is still in what the reader
 * would be handed. That is a ceiling on what a model could answer, not a
 * measurement of a model answering, and it needs no model to compute.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encode as toon } from '@toon-format/toon';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { toContext, toPageGraph, underline, writePageGraph } from '../../packages/core/dist/index.js';
import { parseDocument } from '../../packages/server/dist/index.js';
import { answered, loadQuestions } from './lib.mjs';
import { lead, retrieve, toMarkdown } from './markdown.mjs';

const [dir, split = 'final'] = process.argv.slice(2);
if (!dir) throw new Error('usage: run.mjs <pages-dir> [dev,test|final]');

/** The same graph in the other syntaxes, trimmed to what the line format also says. */
const asObject = (g) => ({
  title: g.title, ...(g.url && { url: g.url }), ...(g.lang && { lang: g.lang }),
  entities: g.entities.map(({ id, type, name, props, relations }) => ({ id, type, ...(name && { name }), ...props, ...Object.fromEntries(relations.map((r) => [r.rel, r.to])) })),
  sections: g.sections.filter((s) => s.heading).map((s) => ({ id: s.id, heading: s.heading, size: s.size })),
  sentences: g.sections.flatMap((s) => s.sentences.map((x) => ({ id: x.id, text: x.text }))),
});
const asMarkdown = (g) => [
  `# ${g.title}`, g.url, ...g.entities.map((e) => `**${e.type}${e.name ? `: ${e.name}` : ''}**\n${[...Object.entries(e.props), ...e.relations.map((r) => [r.rel, r.to])].map(([k, v]) => `- ${k}: ${v}`).join('\n')}`),
  ...g.sections.flatMap((s) => [s.heading && `## ${s.heading}`, ...s.sentences.map((x) => `- ${x.text}`)]),
].filter(Boolean).join('\n\n').replace(/\n\n- /g, '\n- ');

const questions = loadQuestions(split);
const pages = [...new Set(questions.map((q) => q.page))];
const arms = new Map();
const put = (arm, text, qs) => {
  const a = arms.get(arm) ?? { tokens: [], k: [], d: [] };
  a.tokens.push(countTokens(text));
  for (const q of qs) a[q.kind].push(answered(text, q));
  arms.set(arm, a);
};
const syntax = { line: 0, json: 0, toon: 0, markdown: 0 };
const missed = [];
let ms = 0;

for (const page of pages) {
  const html = readFileSync(join(dir, page), 'utf8');
  const qs = questions.filter((q) => q.page === page);
  const article = toMarkdown(html, true);
  const doc = parseDocument(html);
  const t0 = performance.now();
  const graph = toPageGraph(doc);
  const marked = underline(graph);
  ms += performance.now() - t0;
  const text = writePageGraph(marked);

  put('markdown, whole page', toMarkdown(html, false), qs);
  put('markdown, article only (Readability)', article, qs);
  put('graph, nothing left out', writePageGraph(graph), qs);
  put('graph, underlined', text, qs);
  put('markdown cut to the same tokens', lead(article, countTokens(text)), qs);
  put('toContext L1 (existing)', toContext(doc, { resolution: 'L1' }).context, qs);
  const declared = graph.entities.length > 0 ? 'with Schema.org' : 'without Schema.org';
  for (const q of qs) {
    put(`${declared}: graph, asked, 150`, writePageGraph(underline(graph, { query: q.question, tokenBudget: 150 })), [q]);
    put(`${declared}: markdown article`, article, [q]);
  }
  for (const q of qs) if (!answered(text, q)) missed.push(`${q.kind} ${page} — ${q.question} (${q.answers})${answered(writePageGraph(graph), q) ? '' : '  LOST FROM GRAPH'}`);

  syntax.line += countTokens(text);
  syntax.json += countTokens(JSON.stringify(asObject(marked)));
  syntax.toon += countTokens(toon(asObject(marked)));
  syntax.markdown += countTokens(asMarkdown(marked));

  for (const q of qs) for (const budget of [150, 300]) {
    const g = writePageGraph(underline(graph, { query: q.question, tokenBudget: budget }));
    const size = countTokens(g);
    put(`asked, ${budget}: graph`, g, [q]);
    put(`asked, ${budget}: markdown paragraphs + BM25, same tokens`, retrieve(article, q.question, size), [q]);
    put(`asked, ${budget}: markdown sentences + BM25, same tokens`, retrieve(article, q.question, size, true), [q]);
    put(`asked, ${budget}: markdown cut, same tokens`, lead(article, size), [q]);
    put(`asked, ${budget}: toContext (existing)`, toContext(doc, { query: q.question, tokenBudget: budget }).context, [q]);
  }
}

const pct = (l) => (l.length ? `${Math.round((100 * l.filter(Boolean).length) / l.length)}%` : '—');
console.log(`${split}: ${pages.length} pages, ${questions.length} questions, ${(ms / pages.length).toFixed(1)} ms/page after parsing\n`);
console.log('| What the reader gets | Mean tokens | Answers kept | central | detail |\n| --- | ---: | ---: | ---: | ---: |');
for (const [name, a] of arms) console.log(`| ${name} | ${Math.round(a.tokens.reduce((x, y) => x + y, 0) / a.tokens.length)} | ${pct([...a.k, ...a.d])} | ${pct(a.k)} | ${pct(a.d)} |`);
console.log('\nSame underlined content, four syntaxes, mean tokens:');
for (const [k, v] of Object.entries(syntax)) console.log(`  ${k.padEnd(9)} ${Math.round(v / pages.length)}  (${(v / syntax.line).toFixed(2)}x)`);
if (process.argv.includes('--missed')) console.log(`\n${missed.join('\n')}`);
