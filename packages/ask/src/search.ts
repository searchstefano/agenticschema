export interface SearchHit {
  url: string;
  title: string;
}

/** Anything that turns a question into pages to read. */
export type Search = (query: string, count: number) => Promise<SearchHit[]>;

const TIMEOUT_MS = 10_000;

async function getJson(url: URL, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Without the query string: it holds the question, and this ends up in logs.
  if (!response.ok) throw new Error(`search ${url.origin}${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

function hits(raw: unknown, count: number): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const { url, title } = (item ?? {}) as { url?: unknown; title?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: typeof title === 'string' ? title : url });
    if (out.length === count) break;
  }
  return out;
}

/** A SearXNG instance of your own. It must have `json` in `search.formats`, which is off by default. */
export function searxng(baseUrl: string): Search {
  return async (query, count) => {
    const url = new URL('search', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    url.search = new URLSearchParams({ q: query, format: 'json' }).toString();
    const body = (await getJson(url)) as { results?: unknown; unresponsive_engines?: unknown };
    const found = hits(body.results, count);
    // Search engines often refuse servers. That is a fault to report, not an empty web.
    const silent = Array.isArray(body.unresponsive_engines) ? body.unresponsive_engines : [];
    if (found.length === 0 && silent.length > 0) {
      throw new Error(`search: no results, and these engines did not answer: ${silent.map((e) => [e].flat().join(' ')).join(', ')}`);
    }
    return found;
  };
}

export function brave(apiKey: string): Search {
  return async (query, count) => {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({ q: query, count: String(Math.min(count, 20)) }).toString();
    const body = (await getJson(url, { 'x-subscription-token': apiKey })) as {
      web?: { results?: unknown };
    };
    return hits(body.web?.results, count);
  };
}
