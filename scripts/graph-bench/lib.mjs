import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));

export const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[‐-―]/g, '-').replace(/[*_`\\]/g, '').replace(/[“”„]/g, '"').replace(/\s+/g, ' ');

/** Questions were written from the page text before the format existed; see README. */
export function loadQuestions(split) {
  return readFileSync(join(HERE, 'questions.txt'), 'utf8').split('\n')
    .filter((l) => l && !l.startsWith('#')).map((l) => l.split('|'))
    .map(([s, page, kind, question, ...answers]) => ({ split: s, page, kind, question, answers }))
    .filter((q) => !split || split.split(',').includes(q.split));
}
/** Every required string must be there. A digit answer must not match inside a longer number. */
export function answered(text, q) {
  const t = norm(text);
  return q.answers.every((alt) => alt.split('~').some((a) => {
    const n = norm(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp((/^\d/.test(a) ? '(?<![\\d.,])' : '') + n + (/\d$/.test(a) ? '(?!\\d)' : ''), 'u').test(t);
  }));
}
