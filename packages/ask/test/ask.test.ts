import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ask, chatModel, pageFetcher, readPage, searxng, selectEvidence, supportFor, type Evidence, type Model, type Reply } from '../src/index.js';
import { decodeHtml, isPrivateAddress } from '../src/fetch.js';
import { toSentences } from '../src/read.js';

const SHOP = `<html lang="it"><head><title>Karst Alpine 3</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Alpine 3",
"brand":{"@type":"Brand","name":"Karst"},"offers":{"@type":"Offer","price":"129.90","priceCurrency":"EUR"}}</script></head>
<body><nav><a href="/">Home</a></nav><article><h1>Alpine 3, la prova</h1>
<p>Lo scarpone Alpine 3 pesa <b>540 grammi</b> per piede. Lo ha provato il dott. Rossi sulle Dolomiti, con pioggia e neve per dieci giorni di fila.</p>
<p>La suola tiene fino a 38 gradi di pendenza sulla roccia bagnata, poi comincia a scivolare. La garanzia dura due anni e copre anche le cuciture.</p>
</article></body></html>`;

const page = { url: 'https://example.com/alpine', html: SHOP };
const search = async () => [{ url: page.url, title: 'Alpine 3' }];
const fetchPage = async () => page;
const says = (reply: Reply, contains = true): Model => ({ answer: async () => reply, contains: async () => contains });
const lineWith = (text: string): Model => ({
  answer: async (_q, evidence) => ({
    found: true,
    answer: 'Pesa 540 grammi.',
    sources: [evidence.find((e) => e.text.includes(text))!.n],
  }),
  contains: async () => true,
});

describe('readPage', () => {
  it('keeps sentences word for word, without inline markup', () => {
    const { sentences } = readPage(page);
    expect(sentences).toContain('Lo scarpone Alpine 3 pesa 540 grammi per piede.');
    expect(sentences).toContain('Lo ha provato il dott. Rossi sulle Dolomiti, con pioggia e neve per dieci giorni di fila.');
    expect(sentences.join(' ')).not.toContain('Home');
  });

  it('puts what Schema.org declares on one line', () => {
    expect(readPage(page).declared).toBe('type: Product; name: Alpine 3; brand: Karst; offers.price: 129.90; offers.priceCurrency: EUR');
  });

  it('finds the page when something precedes the body', () => {
    const { sentences } = readPage({ ...page, html: `<div></div>${SHOP}` });
    expect(sentences).toContain('Lo scarpone Alpine 3 pesa 540 grammi per piede.');
  });

  it('survives a page with nothing in it', () => {
    expect(readPage({ url: page.url, html: '' }).sentences).toEqual([]);
  });

  it('turns table rows and list items into lines', () => {
    expect(toSentences('| Peso | 540 g |\n| --- | --- |\n- Suola in gomma\n- Suola in gomma')).toEqual(['Peso | 540 g', 'Suola in gomma']);
  });
});

describe('selectEvidence', () => {
  const pages = [readPage(page), readPage({ url: 'https://copy.example/', html: SHOP })];

  it('puts the sentence that answers in, numbered from 1, and a copied page only once', () => {
    const evidence = selectEvidence('Quanto pesa lo scarpone?', pages);
    expect(evidence.map((e) => e.n)).toEqual(evidence.map((_, i) => i + 1));
    expect(evidence.filter((e) => e.text.includes('540 grammi'))).toHaveLength(1);
    expect(evidence.some((e) => e.kind === 'declared' && e.text.includes('129.90'))).toBe(true);
  });

  it('stays within the room it is given', () => {
    const evidence = selectEvidence('scarpone suola garanzia', pages, { maxChars: 120 });
    expect(evidence.reduce((n, e) => n + e.text.length, 0)).toBeLessThanOrEqual(120);
  });
});

describe('ask', () => {
  const base = { search, fetchPage };

  it('answers with snippets copied from the page', async () => {
    const result = await ask('Quanto pesa?', { ...base, model: lineWith('540') });
    expect(result.status).toBe('answered');
    expect(result.sources).toMatchObject([{ text: 'Lo scarpone Alpine 3 pesa 540 grammi per piede.', url: page.url }]);
  });

  it('withholds an answer with a number its sources do not hold', async () => {
    const result = await ask('Quanto pesa?', { ...base, model: says({ found: true, answer: 'Pesa 640 grammi.', sources: [1, 2] }) });
    expect(result.status).toBe('unverified');
    expect(result.answer).toBeUndefined();
  });

  it('withholds an answer that cites a line that does not exist', async () => {
    const result = await ask('Quanto pesa?', { ...base, model: says({ found: true, answer: 'Poco.', sources: [99] }) });
    expect(result.status).toBe('unverified');
  });

  it('withholds an answer when its sources do not contain one, and shows them', async () => {
    const result = await ask('Quanto pesa?', { ...base, model: says({ found: true, answer: 'Poco.', sources: [1] }, false) });
    expect(result.status).toBe('unverified');
    expect(result.answer).toBeUndefined();
    expect(result.sources).toHaveLength(1);
  });

  it('still hands over the evidence when the model fails', async () => {
    const result = await ask('Quanto pesa?', { ...base, model: { ...says({ found: false, answer: '', sources: [] }), answer: async () => { throw new Error('down'); } } });
    expect(result.status).toBe('no_model');
    expect(result.sources[0]!.text).toContain('540 grammi');
    expect(result.problems).toEqual(['down']);
  });

  it('says so when no page can be read', async () => {
    const result = await ask('Quanto pesa?', { ...base, fetchPage: async () => { throw new Error('HTTP 403'); } });
    expect(result).toMatchObject({ status: 'no_evidence', problems: [`${page.url}: HTTP 403`] });
  });
});

describe('supportFor', () => {
  const lines = ['Il listino parte da 1,500.50 euro.', 'La gara è il 05/05/2024 a Roma.', 'Pesa 150 grammi.'];
  const evidence = lines.map((text, i): Evidence => ({ n: i + 1, text, url: 'https://a.example/', title: 'A', kind: 'text', rank: i + 1 }));
  const cites = (answer: string, sources: number[]): number[] | undefined =>
    supportFor(answer, 'Domanda del 1999?', evidence, sources)?.map((e) => e.n);

  it('ignores separators and leading zeros, not digits', () => {
    expect(cites('Costa 1.500,50 euro', [1])).toEqual([1]);
    expect(cites('Il 5 maggio 2024', [2])).toEqual([2]);
    expect(cites('Pesa 15 grammi', [3])).toBeUndefined();
  });

  it('adds the line that holds the number when the model cited its neighbour', () => {
    expect(cites('Pesa 150 grammi', [2])).toEqual([2, 3]);
    expect(cites('Dura 150 minuti', [2])).toBeUndefined();
  });

  it('takes the numbers of the question as given', () => {
    expect(cites('Nel 1999 a Roma', [2])).toEqual([2]);
  });
});

describe('fetching', () => {
  it('knows private addresses, IPv4 inside IPv6 included', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.2', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ['93.184.216.34', '2606:4700::1111']) expect(isPrivateAddress(a), a).toBe(false);
  });

  it('reads the charset the page declares', () => {
    const bytes = new Uint8Array([...new TextEncoder().encode('<meta charset="iso-8859-1">perch'), 0xe9]);
    expect(decodeHtml(bytes, 'text/html')).toContain('perché');
  });
});

describe('over HTTP', () => {
  let server: Server | undefined;
  const listen = async (handle: (url: string, body: string) => [number, Record<string, string>, string]): Promise<string> => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (c) => (body += c)).on('end', () => {
        const [status, headers, text] = handle(request.url ?? '', body);
        response.writeHead(status, headers).end(text);
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(() => server?.close());

  it('refuses a private address unless told otherwise', async () => {
    const url = await listen(() => [200, { 'content-type': 'text/html' }, SHOP]);
    await expect(pageFetcher()(url)).rejects.toThrow('private address');
    await expect(pageFetcher({ allowPrivate: true })(url)).resolves.toMatchObject({ html: SHOP });
  });

  it('asks SearXNG for json and drops what is not a web address', async () => {
    let asked = '';
    const url = await listen((u) => {
      asked = u;
      return [200, { 'content-type': 'application/json' }, JSON.stringify({ results: [{ url: 'javascript:1' }, { url: page.url, title: 'A' }, { url: page.url }] })];
    });
    expect(await searxng(url)('quanto pesa?', 5)).toEqual([{ url: page.url, title: 'A' }]);
    expect(asked).toBe('/search?q=quanto+pesa%3F&format=json');
  });

  it('tells engines that refused from a web with no results', async () => {
    let body: object = { results: [], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] };
    const url = await listen(() => [200, { 'content-type': 'application/json' }, JSON.stringify(body)]);
    await expect(searxng(url)('x', 5)).rejects.toThrow('duckduckgo CAPTCHA');
    body = { results: [], unresponsive_engines: [] };
    expect(await searxng(url)('x', 5)).toEqual([]);
  });

  it('sends the numbered lines to the model and reads the reply', async () => {
    let sent = '';
    const url = await listen((_u, body) => {
      sent = body;
      const content = JSON.stringify({ sources: [1, 'x'], found: true, answer: ' Sì. ' });
      return [200, { 'content-type': 'application/json' }, JSON.stringify({ choices: [{ message: { content } }] })];
    });
    const evidence = selectEvidence('Quanto pesa lo scarpone?', [readPage(page)]);
    expect(await chatModel(url).answer('Quanto pesa?', evidence)).toEqual({ found: true, answer: 'Sì.', sources: [1] });
    expect(JSON.parse(sent).messages[1].content).toContain('Lo scarpone Alpine 3 pesa 540 grammi per piede.');
  });

  it('takes anything but a yes for a no', async () => {
    let content = 'Yes.';
    const url = await listen(() => [200, { 'content-type': 'application/json' }, JSON.stringify({ choices: [{ message: { content } }] })]);
    const model = chatModel(url);
    expect(await model.contains('Quanto pesa?', [])).toBe(true);
    for (content of ['No', 'yesterday', '']) expect(await model.contains('Quanto pesa?', [])).toBe(false);
  });
});
