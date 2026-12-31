/**
 * Scores what `answer.mjs` wrote.
 *   node scripts/graph-bench/score.mjs [--review] <out.jsonl>...
 *
 * An answer is right when it holds the expected string. What does not match is
 * listed by `--review`, without saying which arm it came from, and `judged.txt`
 * keeps the ones a reader accepted ("7 months" for "seven months").
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answered, norm } from './lib.mjs';

const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const judgedFile = join(dirname(fileURLToPath(import.meta.url)), 'judged.txt');
const judged = new Set(existsSync(judgedFile) ? readFileSync(judgedFile, 'utf8').split('\n').filter(Boolean) : []);
const key = (r) => `${r.question} | ${r.answer.replace(/\s+/g, ' ').trim()}`;
const refused = (r) => !r.answer.trim() || /^\W*(?:not|nicht|non|no)[ _]found\W*$|^unbekannt$|nicht genannt|pas précisé/i.test(r.answer.trim());
const holds = (text, r) => answered(text, { answers: r.gold });

/** Does the cited place exist, and does it hold the expected answer? */
function citation(r) {
  if (r.arm === 'article') {
    const quote = norm(r.source).trim();
    const real = quote.length > 10 && norm(r.text).includes(quote);
    return { real, supports: real && holds(quote, r) };
  }
  const id = (r.source.match(/^[^\w§]*([§e]?\d+(?:\.\d+)?)/) ?? [])[1] ?? '';
  const line = r.text.split('\n').find((l) => id && l.startsWith(`${id} `));
  return { real: Boolean(line), supports: Boolean(line) && holds(line, r) };
}

const review = new Set();
for (const file of files) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  console.log(`\n${file}\n| Arm | Prompt tokens | Right | Wrong | Said not found | Right when it was there | Cited line exists | Citation holds the answer | Invented (22 absent) |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
  for (const arm of ['article', 'graph', 'search']) {
    const real = rows.filter((r) => r.arm === arm && r.kind !== 'absent');
    const absent = rows.filter((r) => r.arm === arm && r.kind === 'absent');
    const isRight = (r) => !refused(r) && (holds(r.answer, r) || judged.has(key(r)));
    const right = real.filter(isRight);
    for (const r of real) if (!refused(r) && !isRight(r)) review.add(`${key(r)}   [expected ${r.gold.join(' + ')}]`);
    const there = real.filter((r) => holds(r.text, r));
    const gaveUp = real.filter(refused).length;
    const pct = (n, of) => `${Math.round((100 * n) / of)}%`;
    console.log(`| ${arm} | ${Math.round(real.reduce((n, r) => n + r.prompt, 0) / real.length)} | ${right.length}/${real.length} (${pct(right.length, real.length)}) | ${real.length - right.length - gaveUp} | ${gaveUp} | ${pct(there.filter(isRight).length, there.length)} | ${pct(right.filter((r) => citation(r).real).length, right.length)} | ${pct(right.filter((r) => citation(r).supports).length, right.length)} | ${absent.filter((r) => !refused(r)).length}/${absent.length} |`);
  }
}
if (process.argv.includes('--review')) console.log(`\n${[...review].sort().join('\n')}`);
