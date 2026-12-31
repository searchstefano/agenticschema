/**
 * How much of the article survives into the graph, on pages that have no questions.
 *   node scripts/graph-bench/coverage.mjs <pages-dir>
 * Extraction gets tuned against this, so that the question pages stay unseen.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readability } from '@mozilla/readability';
import { toPageGraph } from '../../packages/core/dist/index.js';
import { parseDocument } from '../../packages/server/dist/index.js';
import { loadQuestions } from './lib.mjs';

const dir = process.argv[2];
const taken = new Set(loadQuestions().map((q) => q.page));
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const grams = (s) => { const w = words(s); return new Set(w.slice(3).map((_, i) => w.slice(i, i + 4).join(' '))); };
const rows = [];
for (const page of readdirSync(dir).filter((p) => !taken.has(p))) {
  const html = readFileSync(join(dir, page), 'utf8');
  const article = grams(new Readability(parseDocument(html)).parse()?.textContent ?? '');
  if (article.size < 80) continue;
  const g = toPageGraph(parseDocument(html));
  const text = g.sections.map((s) => `${s.heading} ${s.sentences.map((x) => x.text).join(' ')}`).join(' ');
  const ours = grams(text);
  rows.push([[...article].filter((x) => ours.has(x)).length / article.size, ours.size / article.size, page]);
}
rows.sort((a, b) => a[0] - b[0]);
for (const [kept, size, page] of rows.slice(0, 25)) console.log(kept.toFixed(2), size.toFixed(2), page);
const mean = (i) => rows.reduce((n, r) => n + r[i], 0) / rows.length;
console.log(`${rows.length} pages: ${mean(0).toFixed(3)} of the article kept, ${mean(1).toFixed(2)}x its size, ${rows.filter((r) => r[0] < 0.7).length} pages below 0.7`);
