import type { ReadPage } from './read.js';

/** One numbered line the model may answer from, and the user may check. */
export interface Evidence {
  /** 1, 2, 3 … across pages. Small models get compound ids like `2.12` wrong. */
  n: number;
  text: string;
  url: string;
  title: string;
  /** `declared` comes from the page's Schema.org markup, `text` is a sentence of the page. */
  kind: 'text' | 'declared';
  /** 1 for the sentence closest to the question. Declared lines come after every sentence. */
  rank: number;
}

export interface SelectOptions {
  /** How much text the model gets, in characters. About four to a token, fewer outside English. */
  maxChars?: number;
}

const STOP = new Set(
  (
    'the and for are was were what which when where who whom whose why how does did has have had with that this from many much ' +
    'che chi cui come cosa dove quando quanto quanta quanti quante quale quali perché del della dello dei degli delle dal dalla nel nella sul sulla con per una uno gli sono stato stata essere hanno questo questa ' +
    'der die das den dem des und wer wie was wann welche welcher welches viel viele ein eine einer ist sind hat haben von mit für auf ' +
    'les des une est qui que quel quelle quels quelles dans pour avec sur ' +
    'los las una qué que quién cuál cuándo cuánto cuántos dónde con para por es son'
  ).split(' ')
);

/** Five letters stand in for a stemmer: `costa`, `costano` and `costava` have to meet somewhere. */
export function termsOf(text: string): string[] {
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.filter((w) => (w.length > 2 || /\d/.test(w)) && !STOP.has(w)).map((w) => w.slice(0, 5));
}

const LONGEST = 500;
const DECLARED_PAGES = 2;

/** BM25 over every sentence of every page, best first, until the room is gone. */
export function selectEvidence(question: string, pages: readonly ReadPage[], options: SelectOptions = {}): Evidence[] {
  const maxChars = options.maxChars ?? 1_200;
  const lines = pages.flatMap((page, p) =>
    page.sentences.filter((s) => s.length <= LONGEST).map((text, i) => ({ p, i, text, terms: termsOf(text) }))
  );
  const wanted = [...new Set(termsOf(question))];
  const mean = lines.reduce((n, l) => n + l.terms.length, 0) / lines.length || 1;
  const idf = new Map(
    wanted.map((t) => {
      const df = lines.filter((l) => l.terms.includes(t)).length;
      return [t, Math.log(1 + (lines.length - df + 0.5) / (df + 0.5))];
    })
  );
  const ranked = lines
    .map((line) => {
      let score = 0;
      for (const t of wanted) {
        const tf = line.terms.filter((x) => x === t).length;
        score += (idf.get(t)! * (tf * 2.2)) / (tf + 1.2 * (0.25 + (0.75 * line.terms.length) / mean));
      }
      return { ...line, score };
    })
    .filter((l) => l.score > 0)
    // On a tie the search engine's order decides, then the page's.
    .sort((a, b) => b.score - a.score || a.p - b.p || a.i - b.i);

  const chosen: Array<{ p: number; i: number; text: string; kind: Evidence['kind'] }> = [];
  const used = new Set<string>();
  let room = maxChars;
  const add = (p: number, i: number, text: string, kind: Evidence['kind']): void => {
    // The same press release on five sites is one piece of evidence.
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (used.has(key) || text.length > room) return;
    used.add(key);
    room -= text.length;
    chosen.push({ p, i, text, kind });
  };

  // Property names are English whatever the question is in, so word overlap says
  // nothing about them. They go in for the pages the best sentences came from.
  const best = [...new Set(ranked.map((l) => l.p))];
  const order = best.length > 0 ? best : pages.map((_, p) => p);
  for (const p of order.slice(0, DECLARED_PAGES)) {
    const declared = pages[p]!.declared;
    if (declared) add(p, -1, declared, 'declared');
  }
  for (const l of ranked) add(l.p, l.i, l.text, 'text');

  const byCloseness = [...chosen].sort((a, b) => Number(a.kind === 'declared') - Number(b.kind === 'declared'));
  return chosen
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((c, k) => ({
      n: k + 1,
      text: c.text,
      kind: c.kind,
      url: pages[c.p]!.url,
      title: pages[c.p]!.title,
      rank: byCloseness.indexOf(c) + 1,
    }));
}
