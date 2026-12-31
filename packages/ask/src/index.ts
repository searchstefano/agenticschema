import { pageFetcher, type FetchPage } from './fetch.js';
import type { Model } from './model.js';
import { readPage, type ReadPage } from './read.js';
import type { Search } from './search.js';
import { selectEvidence, termsOf, type Evidence } from './select.js';

export { pageFetcher, type FetchPage, type FetchedPage } from './fetch.js';
export { chatModel, writeEvidence, type Model, type Reply } from './model.js';
export { readPage, type ReadPage } from './read.js';
export { brave, searxng, type Search, type SearchHit } from './search.js';
export { selectEvidence, type Evidence, type SelectOptions } from './select.js';

export interface AskOptions {
  search: Search;
  /** Without one, the result is the evidence alone. */
  model?: Model;
  fetchPage?: FetchPage;
  /** Pages to read. Default 5. */
  pages?: number;
  maxChars?: number;
}

export interface AskResult {
  question: string;
  /**
   * `answered`: a paraphrase whose sources exist and hold every number in it.
   * `not_found`: the model says the lines do not answer.
   * `unverified`: the paraphrase cited nothing real, has a number its sources do not hold, or failed the
   *   second look at those sources, so it is withheld.
   * `no_model`: no model, or it failed.
   * `no_evidence`: nothing readable matched.
   */
  status: 'answered' | 'not_found' | 'unverified' | 'no_model' | 'no_evidence';
  answer?: string;
  /** Copied from the pages by this code, never written by the model. */
  sources: Evidence[];
  read: string[];
  /** Pages that could not be read, and why. Also why the model gave no answer, if it failed. */
  problems: string[];
  ms: { search: number; read: number; select: number; model: number; check: number };
}

export async function ask(question: string, options: AskOptions): Promise<AskResult> {
  const ms = { search: 0, read: 0, select: 0, model: 0, check: 0 };
  const timed = async <T>(step: keyof typeof ms, run: () => Promise<T> | T): Promise<T> => {
    const start = performance.now();
    try {
      return await run();
    } finally {
      ms[step] = Math.round(performance.now() - start);
    }
  };
  const problems: string[] = [];
  const fetchPage = options.fetchPage ?? pageFetcher();

  const hits = await timed('search', () => options.search(question, options.pages ?? 5));
  const pages = await timed('read', async () => {
    const results = await Promise.all(
      hits.map(async (hit): Promise<ReadPage | undefined> => {
        try {
          return readPage(await fetchPage(hit.url));
        } catch (error) {
          problems.push(`${hit.url}: ${message(error)}`);
          return undefined;
        }
      })
    );
    return results.filter((p) => p !== undefined);
  });
  const evidence = await timed('select', () =>
    selectEvidence(question, pages, options.maxChars === undefined ? {} : { maxChars: options.maxChars })
  );
  const result = { question, read: pages.map((p) => p.url), problems, ms };
  const closest = [...evidence].sort((a, b) => a.rank - b.rank).slice(0, 3);

  if (evidence.length === 0) return { ...result, status: 'no_evidence', sources: [] };
  if (!options.model) return { ...result, status: 'no_model', sources: closest };
  let reply;
  try {
    reply = await timed('model', () => options.model!.answer(question, evidence));
  } catch (error) {
    problems.push(message(error));
    return { ...result, status: 'no_model', sources: closest };
  }
  if (!reply.found || !reply.answer) return { ...result, status: 'not_found', sources: [] };

  const cited = supportFor(reply.answer, question, evidence, reply.sources);
  if (!cited) return { ...result, status: 'unverified', sources: closest };
  let contains;
  try {
    contains = await timed('check', () => options.model!.contains(question, cited));
  } catch (error) {
    problems.push(message(error));
    return { ...result, status: 'no_model', sources: cited };
  }
  if (!contains) return { ...result, status: 'unverified', sources: cited };
  return { ...result, status: 'answered', answer: reply.answer, sources: cited };
}

/** Separators are dropped, because translating turns `1,500.50` into `1.500,50`. */
const numbersIn = (s: string): string[] =>
  (s.match(/\d+(?:[.,:'\u00a0\u202f]\d+)*/g) ?? []).map((n) => n.replace(/\D/g, '').replace(/^0+(?=\d)/, ''));

/**
 * The lines to show under an answer, or nothing if it does not hold up.
 *
 * Every number in the answer has to be in them: it is the one kind of invention
 * plain code can catch, and the one that does most harm. Small models often
 * answer from one line and cite its neighbour, so before giving up on a number
 * this looks for the line that does hold it.
 */
export function supportFor(
  answer: string,
  question: string,
  evidence: readonly Evidence[],
  sources: readonly number[]
): Evidence[] | undefined {
  const cited = new Set(evidence.filter((e) => sources.includes(e.n)));
  const given = new Set(numbersIn(question));
  const words = termsOf(answer);
  const shared = (e: Evidence): number => {
    const line = new Set(termsOf(e.text));
    return new Set(words.filter((w) => line.has(w))).size;
  };
  for (const number of numbersIn(answer)) {
    if (given.has(number)) continue;
    const holding = evidence.filter((e) => numbersIn(`${e.title} ${e.text}`).includes(number));
    if (holding.some((e) => cited.has(e))) continue;
    // The number itself is one shared word. One more, or it is a coincidence.
    const best = holding.filter((e) => shared(e) > 1).sort((a, b) => shared(b) - shared(a))[0];
    if (!best) return undefined;
    cited.add(best);
  }
  return cited.size > 0 ? evidence.filter((e) => cited.has(e)) : undefined;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
