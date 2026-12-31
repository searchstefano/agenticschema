#!/usr/bin/env node
import { ask, brave, chatModel, searxng, type AskResult, type Search } from './index.js';

const USAGE = `
agenticschema-ask: search the web, read the pages, answer with sources

  agenticschema-ask "<question>" [--pages <n>] [--json]

Environment
  SEARXNG_URL     a SearXNG instance with the json format enabled, or
  BRAVE_API_KEY   a Brave Search API key
  LLM_URL         a llama-server or other OpenAI-compatible server (default http://127.0.0.1:8080)
  LLM_MODEL       model name, for servers that hold more than one
`;

const args = process.argv.slice(2);
let json = false;
let pages = 5;
const words: string[] = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === '--json') json = true;
  else if (arg === '--pages') pages = Number(args[++i]);
  else if (arg === '-h' || arg === '--help') words.length = args.length = 0;
  else words.push(arg);
}
const question = words.join(' ').trim();
if (!question || !Number.isInteger(pages) || pages < 1) {
  process.stderr.write(USAGE);
  process.exit(1);
}

function searchFromEnv(): Search {
  if (process.env['SEARXNG_URL']) return searxng(process.env['SEARXNG_URL']);
  if (process.env['BRAVE_API_KEY']) return brave(process.env['BRAVE_API_KEY']);
  process.stderr.write('Set SEARXNG_URL or BRAVE_API_KEY: there is no search engine to ask.\n');
  process.exit(1);
}

const ITALIAN = /(?:^|\s)(?:il|lo|la|gli|che|chi|di|della?|quant[oaie]|come|dove|quando|quale?|qual|perché|cosa)(?=\s)/i;
const NOTES = {
  en: {
    not_found: 'The pages I read do not answer this.',
    unverified: 'I could not check my answer against the sources, so here is only what the pages say:',
    no_model: 'The model is not answering. This is what the pages say:',
    no_evidence: 'I found no page to answer from.',
  },
  it: {
    not_found: 'Le pagine che ho letto non rispondono a questa domanda.',
    unverified: 'Non sono riuscito a verificare la risposta sulle fonti, quindi ecco solo cosa dicono le pagine:',
    no_model: 'Il modello non risponde. Ecco cosa dicono le pagine:',
    no_evidence: 'Non ho trovato pagine da cui rispondere.',
  },
};

function print(result: AskResult): string {
  const notes = NOTES[ITALIAN.test(question) ? 'it' : 'en'];
  const lines = [result.status === 'answered' ? result.answer! : notes[result.status], ''];
  for (const [i, s] of result.sources.entries()) {
    lines.push(`[${i + 1}] ${s.kind === 'declared' ? `{${s.text}}` : `"${s.text}"`}`, `    ${s.title}`, `    ${s.url}`, '');
  }
  if (result.status === 'not_found') lines.push(...result.read.map((u) => `- ${u}`), '');
  return lines.join('\n');
}

try {
  const result = await ask(question, {
    search: searchFromEnv(),
    model: chatModel(process.env['LLM_URL'] ?? 'http://127.0.0.1:8080', {
      ...(process.env['LLM_MODEL'] ? { model: process.env['LLM_MODEL'] } : {}),
    }),
    pages,
  });
  process.stdout.write(json ? `${JSON.stringify(result, null, 2)}\n` : print(result));
  for (const problem of result.problems) process.stderr.write(`${problem}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
}
