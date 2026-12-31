/** The markdown side of both benchmarks: converting, cutting, and searching. */
import { Readability } from '@mozilla/readability';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { parseDocument } from '../../packages/server/dist/index.js';

const service = new TurndownService({ headingStyle: 'atx' });
service.use(gfm);
service.remove(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'form']);
// Links and images reduced to their text: the kindest markdown for token counts,
// and URLs are not what the questions ask about.
service.addRule('links', { filter: 'a', replacement: (c) => c });
service.addRule('images', { filter: 'img', replacement: () => '' });
const tidy = (md) => md.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

export const toMarkdown = (html, main) => {
  const doc = parseDocument(html);
  // The GFM plugin throws on a table with no rows, and real pages have them.
  for (const table of [...doc.querySelectorAll('table')]) if (!table.querySelector('tr')) table.remove();
  if (!main) return tidy(service.turndown(doc.body?.innerHTML ?? html));
  const article = new Readability(doc).parse();
  return tidy(`# ${article?.title ?? doc.title}\n\n${service.turndown(article?.content ?? '')}`);
};

/** The start of the markdown, cut to a size. The baseline that embarrasses most summarisers. */
export const lead = (md, tokens) => {
  let lo = 0, hi = md.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (countTokens(md.slice(0, mid)) <= tokens) lo = mid; else hi = mid - 1;
  }
  return md.slice(0, lo);
};

/** Standard retrieval over markdown paragraphs, or its sentences: BM25, best first, until the budget is gone. */
export const retrieve = (md, query, tokens, bySentence) => {
  const paragraphs = md.split(/\n{2,}/).filter((c) => c.trim());
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const chunks = bySentence
    ? paragraphs.flatMap((p) => [...segmenter.segment(p)].map((x) => x.segment.trim())).filter(Boolean)
    : paragraphs;
  const terms = (s) => [...s.toLowerCase().matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((m) => m[0]).filter((w) => w.length >= 4 || /\d/.test(w)).map((w) => w.slice(0, 6));
  const bags = chunks.map(terms);
  const mean = bags.reduce((n, b) => n + b.length, 0) / bags.length || 1;
  const wanted = [...new Set(terms(query))];
  const order = bags.map((bag, i) => [i, wanted.reduce((sum, t) => {
    const df = bags.filter((b) => b.includes(t)).length;
    const tf = bag.filter((x) => x === t).length;
    return sum + Math.log(1 + (bags.length - df + 0.5) / (df + 0.5)) * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * bag.length / mean));
  }, 0)]).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const picked = [];
  let left = tokens;
  for (const [i] of order) {
    const piece = lead(chunks[i], left);
    if (!piece) break;
    picked.push([i, piece]);
    left -= countTokens(piece) + 1;
    if (left < 8) break;
  }
  return picked.sort((a, b) => a[0] - b[0]).map((p) => p[1]).join('\n\n');
};
