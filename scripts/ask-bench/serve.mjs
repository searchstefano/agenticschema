/**
 * A tiny web to test against: real pages on localhost, and a search engine that
 * answers in SearXNG's JSON. It returns the page the question was written from
 * among the closest others, so what is measured is everything after the search.
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPage } from '../../packages/ask/dist/index.js';

const terms = (s) => [...new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.slice(0, 6)))];

/** `questions`: [{ page, question, search? }]. With `search: 'miss'` the right page is left out. */
export async function serve(dir, names, questions, count = 5) {
  const index = names.map((name) => {
    const { title, sentences } = readPage({ url: name, html: readFileSync(join(dir, name), 'utf8') });
    return { name, title, bag: new Set(terms(`${title} ${sentences.join(' ')}`)) };
  });
  const asked = new Map(questions.map((q, i) => [q.question, { ...q, i }]));
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/search') {
      const q = asked.get(url.searchParams.get('q'));
      const wanted = terms(q.question);
      const idf = (t) => Math.log(index.length / (1 + index.filter((p) => p.bag.has(t)).length));
      const others = index.filter((p) => p.name !== q.page)
        .map((p) => ({ p, score: wanted.reduce((n, t) => n + (p.bag.has(t) ? idf(t) : 0), 0) }))
        .sort((a, b) => b.score - a.score).map((x) => x.p);
      const hits = others.slice(0, count);
      const right = index.find((p) => p.name === q.page);
      // The right page takes each position in turn: no engine always puts it first.
      if (q.search !== 'miss') hits.splice(q.i % count, 0, right);
      const { port } = server.address();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ results: hits.slice(0, count).map((p) => ({ url: `http://127.0.0.1:${port}/p/${encodeURIComponent(p.name)}`, title: p.title })) }));
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(readFileSync(join(dir, decodeURIComponent(url.pathname.slice(3)))));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
