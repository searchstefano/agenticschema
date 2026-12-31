import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
// @ts-expect-error -- ships no types
import { gfm } from 'turndown-plugin-gfm';
import { scrape, type JsonObject } from '@agenticschema/core';
import { parseDocument } from '@agenticschema/server';
import type { FetchedPage } from './fetch.js';

export interface ReadPage {
  url: string;
  title: string;
  /** In page order, word for word. Only whitespace is changed. */
  sentences: string[];
  /** What the page declares about its main subject in Schema.org, on one line. */
  declared?: string;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

const markdown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' });
markdown.use(gfm as TurndownService.Plugin);
markdown.remove(['script', 'style', 'noscript', 'iframe', 'form']);
// Only the block structure is of use here. Inline marks would end up inside the
// quotations, and a quotation with asterisks in it is no longer word for word.
markdown.escape = (s) => s;
markdown.addRule('inline', {
  filter: ['a', 'em', 'i', 'strong', 'b', 'code', 'del', 's'],
  replacement: (content) => content,
});
markdown.addRule('images', { filter: 'img', replacement: () => '' });

export function readPage(page: FetchedPage): ReadPage {
  const doc = openDocument(page.html);
  const declared = declaredFacts(doc, page.url);
  // A table without rows makes the table plugin throw, and real pages have them.
  for (const table of [...doc.querySelectorAll('table')]) if (!table.querySelector('tr')) table.remove();
  const title = squash(doc.querySelector('title')?.textContent ?? '');
  const lang = doc.documentElement.getAttribute('lang') ?? undefined;
  const fallback = doc.body?.cloneNode(true) as HTMLElement | undefined;

  // Readability takes the document apart, so everything else is read before it.
  let article: ReturnType<Readability['parse']> = null;
  try {
    article = new Readability(doc).parse();
  } catch {
    // Some markup defeats it. The body is still there.
  }
  let sentences = article?.content ? toSentences(markdown.turndown(article.content), lang) : [];
  if (sentences.join(' ').length < 200 && fallback) {
    for (const el of [...fallback.querySelectorAll('nav, header, footer, aside')]) el.remove();
    sentences = toSentences(markdown.turndown(fallback.innerHTML), lang);
  }
  return { url: page.url, title: title || article?.title || page.url, sentences, ...(declared ? { declared } : {}) };
}

/**
 * Something stray before `<body>` makes the parser start an empty body of its
 * own and leave the page's one further down, where `doc.body` does not look.
 */
function openDocument(html: string): Document {
  const doc = parseDocument(html);
  if (squash(doc.body?.textContent ?? '').length > 0) return doc;
  const bodies = [...doc.querySelectorAll('body')];
  const full = bodies.sort((a, b) => (b.textContent ?? '').length - (a.textContent ?? '').length)[0];
  if (!full || !full.textContent?.trim()) return doc;
  const lang = doc.querySelector('html[lang]')?.getAttribute('lang')?.replace(/[^\w-]/g, '') ?? '';
  const head = [...doc.querySelectorAll('title, script[type="application/ld+json"]')].map((e) => e.outerHTML);
  return parseDocument(`<html lang="${lang}"><head>${head.join('')}</head><body>${full.innerHTML}</body></html>`);
}

export function toSentences(md: string, lang?: string): string[] {
  const out: string[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (!line || /^[-=*_|\s:]+$/.test(line) || line.startsWith('```')) continue;
    if (line.startsWith('|')) {
      out.push(line.split('|').map(squash).filter(Boolean).join(' | '));
      continue;
    }
    out.push(...splitSentences(squash(line.replace(/^(?:>\s*)*(?:#{1,6}\s+|-\s+|\d+\.\s+)?/, '')), lang));
  }
  return [...new Set(out)].filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Where a full stop does not end a sentence. */
const ABBREVIATION =
  /(?:^|[\s(„"“])(?:\p{Lu}|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|No|Nr|Inc|Corp|Co|Ltd|ca|ecc|art|pag|[Ss]ig|[Dd]ott|[Ii]ng|[Aa]vv|bzw|usw|z\.\s?B|e\.g|i\.e|\d{1,2})\.$/u;

function splitSentences(text: string, lang: string | undefined): string[] {
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' });
  } catch {
    segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  }
  const out: string[] = [];
  let open = '';
  for (const { segment } of segmenter.segment(text)) {
    open += segment;
    if (ABBREVIATION.test(open.trimEnd()) && open.length < 600) continue;
    out.push(open.trim());
    open = '';
  }
  if (open.trim()) out.push(open.trim());
  return out;
}

/** True, and no use to somebody asking a question about the page. */
const DULL =
  /^(?:@.*|id|url|image|logo|thumbnail.*|sameAs|mainEntityOfPage|mainEntity|isPartOf|articleBody|text|potentialAction|publishingPrinciples|speakable|hasPart|breadcrumb|contentUrl|embedUrl|width|height|inLanguage|isAccessibleForFree|copyright.*|primaryImageOfPage|itemListElement|position|identifier|keywords|interaction.*|comment|review|description)$/;
const MAX_DECLARED = 300;

function declaredFacts(doc: Document, baseUrl: string): string | undefined {
  let primary: JsonObject | undefined;
  try {
    primary = scrape(doc, { baseUrl, fallback: false }).primary;
  } catch {
    return undefined;
  }
  if (!primary) return undefined;
  const parts: string[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (value === null || value === undefined || depth > 3) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 3)) walk(item, path, depth);
    } else if (typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (DULL.test(key) || (key === 'type' && path)) continue;
        walk(inner, key === 'name' ? path || key : path ? `${path}.${key}` : key, depth + 1);
      }
    } else {
      const text = squash(String(value)).replace(/^https?:\/\/schema\.org\//, '');
      if (text && text.length <= 160 && !/^https?:/.test(text)) parts.push(`${path}: ${text}`);
    }
  };
  walk(primary, '', 0);
  let line = '';
  for (const part of new Set(parts)) {
    if (line.length + part.length + 2 > MAX_DECLARED) break;
    line += line ? `; ${part}` : part;
  }
  return line || undefined;
}
