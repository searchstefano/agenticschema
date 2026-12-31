import { estimateBpeTokens } from '../context/index.js';
import { extract, extractMeta } from '../extract/index.js';
import { sanitizeText } from '../guard/index.js';
import { normalize } from '../normalize/index.js';
import { BOILERPLATE_TYPES, selectPrimary } from '../select/primary.js';
import { isRef, type Entity } from '../types.js';

/**
 * A page as a graph: entities, facts, relations, and every sentence of the main
 * content with a score saying how much of the page hangs off it. No model is
 * involved anywhere, so nothing here claims to understand the text: relations
 * are only the ones the page declares, and everything quoted is verbatim.
 *
 * `renderPageGraph` writes it down like a textbook somebody already underlined.
 * The reader gets the outline and the marked sentences, and each one keeps its
 * position (`3.7` is the seventh sentence of section 3), so a gap in the
 * numbering says something was left out and `open` says how to get it back.
 */

export interface GraphEntity {
  id: string;
  type: string;
  name?: string;
  props: Record<string, string>;
  /** Declared in the markup, never inferred from the prose. */
  relations: Array<{ rel: string; to: string }>;
}

export interface GraphSentence {
  /** `section.position`, both counted from the page. */
  id: string;
  section: number;
  kind: 'prose' | 'list' | 'row' | 'fact';
  text: string;
  /** 0 to 1, relative to the strongest sentence on this page. */
  score: number;
}

export interface GraphSection {
  id: number;
  level: number;
  heading: string;
  /** Sentences on the page, which is more than `sentences` holds once some were left out. */
  size: number;
  sentences: GraphSentence[];
}

export interface PageGraph {
  title: string;
  url?: string;
  lang?: string;
  entities: GraphEntity[];
  sections: GraphSection[];
  /** Names that recur in the prose, and the sentences that mention them. */
  mentions: Array<{ name: string; in: string[] }>;
}

export interface PageGraphOptions {
  baseUrl?: string;
}

export interface RenderGraphOptions {
  /** Approximate token ceiling. Default: 30% of the page, between 150 and 600. */
  tokenBudget?: number;
  /** Underline for this question instead of for the page as a whole. */
  query?: string;
  /** Sections to write out in full, budget or not. */
  open?: readonly number[];
}

// ---------------------------------------------------------------------------
// 1. Page to blocks
// ---------------------------------------------------------------------------

interface Block {
  kind: 'heading' | GraphSentence['kind'];
  level: number;
  text: string;
  linkChars: number;
  el: Element;
  furniture: boolean;
}

const SKIP = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer', 'button', 'select', 'option',
  'textarea', 'iframe', 'object', 'canvas', 'head', 'math',
]);

const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'center', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'li', 'main', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'ul',
]);

/** Class and id words that mark a page's furniture. Matched as whole words only. */
const FURNITURE =
  /(?:^|[\s_-])(?:comments?|respond|sidebar|side-bar|related|recommend(?:ed|ations?)|share|sharing|social|cookies?|consent|newsletter|breadcrumbs?|menu|navigation|navbox|footer|advert(?:isement)?|ads?|promo|teasers?|popular|trending|login|ambox|hatnote|catlinks|reflist|references|mw-editsection)(?=$|[\s_-])/i;

const MAX_DEPTH = 200;
const MAX_BLOCKS = 6000;

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `[12]` and `[edit]`: wiki apparatus that lands in the middle of sentences and breaks them. */
const APPARATUS = /\[(?:\d{1,3}|edit|citation needed)\]/g;

/** A table with short cells and more than one column is data. The rest is somebody's 2004 layout. */
function dataRows(table: Element): string[][] | undefined {
  if (table.querySelector('table')) return undefined;
  const rows: string[][] = [];
  for (const tr of table.querySelectorAll('tr')) {
    const cells = [...tr.querySelectorAll('th, td')].map((c) => squash(c.textContent ?? ''));
    if (cells.some((c) => c.length > 250)) return undefined;
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows.filter((r) => r.length > 1).length > 1 ? rows : undefined;
}

/**
 * A wrapper called `right-sidebar` or `has-ads` is usually describing the layout
 * around the article, article included. So the class only counts on something
 * small: past this share of the page's text, or of its paragraphs, the word is lying.
 */
const FURNITURE_SHARE = 0.15;
/** Words that name the thing itself. A comment thread really can be half the page. */
const SELF_NAMED = /(?:^|[\s_-])(?:comments|respond|reflist|references|navbox|catlinks)(?=$|[\s_-])/i;

/** Characters in real paragraphs. A menu can be long, but it is not written in `<p>`. */
function paragraphChars(el: Element): number {
  let n = 0;
  for (const p of el.querySelectorAll('p')) {
    const length = squash(p.textContent ?? '').length;
    if (length > 80) n += length;
  }
  return n;
}

/** `<a name="top">` that nobody closed swallows the page, and is not a link to it. */
const isLink = (el: Element): boolean => el.hasAttribute('href') && !el.querySelector('p');

function isFurniture(el: Element, page: { chars: number; prose: number }): boolean {
  // `Section--ads` is a section that has ads next to it, not an ad.
  const label = `${el.getAttribute('class') ?? ''} ${el.id}`.replace(/--[\w-]+|\b(?:has|with|no)-[\w-]+/g, ' ');
  const aside = el.tagName.toLowerCase() === 'aside';
  if (!aside && !FURNITURE.test(label)) return false;
  const share = Math.max(
    squash(el.textContent ?? '').length / Math.max(1, page.chars),
    page.prose > 0 ? paragraphChars(el) / page.prose : 0
  );
  return share < (SELF_NAMED.test(label) ? 0.6 : FURNITURE_SHARE);
}

function collectBlocks(root: Element): Block[] {
  const page = { chars: squash(root.textContent ?? '').length, prose: paragraphChars(root) };
  const blocks: Block[] = [];
  let buffer = '';
  let linkChars = 0;

  const flush = (el: Element, kind: Block['kind'], level: number, furniture: boolean): void => {
    const lines = buffer.replace(APPARATUS, '').split('\n').map(squash).filter(Boolean);
    const links = linkChars;
    buffer = '';
    linkChars = 0;
    if (lines.length === 0 || blocks.length >= MAX_BLOCKS) return;
    // `<br>` separates either the lines of a list or the lines of a paragraph
    // somebody wrapped by hand. Short lines mean the former.
    const short = lines.length > 1 && lines.reduce((n, l) => n + l.length, 0) / lines.length < 60;
    const parts = short && kind === 'prose' ? lines : [lines.join(' ')];
    for (const text of parts) {
      blocks.push({
        kind: short && kind === 'prose' ? 'list' : kind,
        level,
        text,
        linkChars: links / parts.length,
        el,
        furniture,
      });
    }
  };

  const walk = (
    el: Element,
    depth: number,
    kind: Block['kind'],
    level: number,
    furniture: boolean,
    inLink: boolean
  ): void => {
    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ');
        buffer += text;
        if (inLink) linkChars += text.trim().length;
        continue;
      }
      if (node.nodeType !== 1 || depth > MAX_DEPTH) continue;
      const child = node as Element;
      const tag = child.tagName.toLowerCase();
      if (SKIP.has(tag) || child.hasAttribute('hidden')) continue;
      if (child.getAttribute('aria-hidden') === 'true') continue;
      if (tag === 'br') {
        buffer += '\n';
        continue;
      }
      const marked =
        furniture ||
        (!['body', 'article', 'main'].includes(tag) && isFurniture(child, page));

      if (!BLOCK.has(tag)) {
        walk(child, depth + 1, kind, level, marked, inLink || (tag === 'a' && isLink(child)));
        continue;
      }

      flush(el, kind, level, furniture);
      const rows = tag === 'table' ? dataRows(child) : undefined;
      if (rows) {
        for (const cells of rows) {
          const filled = cells.filter(Boolean);
          const pair = filled.length === 2 && cells.length === 2 && filled[0]!.length <= 60;
          buffer = pair ? `${filled[0]!.replace(/\s*:$/, '')}: ${filled[1]}` : filled.join(' | ');
          flush(child, pair ? 'fact' : 'row', 0, marked);
        }
        continue;
      }
      const heading = /^h([1-6])$/.exec(tag);
      const childKind: Block['kind'] = heading ? 'heading' : tag === 'li' ? 'list' : kind;
      const childLevel = heading ? Number(heading[1]) : level;
      walk(child, depth + 1, childKind, childLevel, marked, inLink);
      flush(child, childKind, childLevel, marked);
    }
  };

  walk(root, 0, 'prose', 0, false, false);
  flush(root, 'prose', 0, false);
  return joinDefinitions(blocks);
}

/** `<dt>Weight</dt><dd>5 kg</dd>` says one thing, so it becomes one block. */
function joinDefinitions(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    const previous = out[out.length - 1];
    if (
      previous &&
      previous.el.tagName.toLowerCase() === 'dt' &&
      block.el.tagName.toLowerCase() === 'dd' &&
      previous.kind !== 'fact' &&
      block.text.length <= 250
    ) {
      out[out.length - 1] = {
        ...block,
        kind: 'fact',
        text: `${previous.text.replace(/\s*:$/, '')}: ${block.text}`,
      };
    } else out.push(block);
  }
  return out;
}

const isProse = (b: Block): boolean =>
  !b.furniture && b.kind !== 'heading' && b.text.length >= 60 && b.linkChars / b.text.length < 0.4;

/**
 * The smallest element holding most of the page's real prose. A threshold on the
 * whole rather than a score per element: it has one knob, and it fails towards
 * keeping too much instead of picking the wrong column.
 */
function mainElement(root: Element, blocks: Block[]): Element {
  const weight = new Map<Element, number>();
  let total = 0;
  for (const block of blocks) {
    if (!isProse(block)) continue;
    total += block.text.length;
    for (let el: Element | null = block.el; el; el = el.parentElement) {
      weight.set(el, (weight.get(el) ?? 0) + block.text.length);
      if (el === root) break;
    }
  }
  if (total === 0) return root;
  let main = root;
  for (;;) {
    const next: Element | undefined = [...main.children].find(
      // One long paragraph is not a column: stepping into it would lose its heading.
      (c) => (weight.get(c) ?? 0) >= total * 0.75 && !/^(?:p|li|dd|pre|blockquote)$/i.test(c.tagName)
    );
    if (!next) return main;
    main = next;
  }
}

// ---------------------------------------------------------------------------
// 2. Blocks to sentences
// ---------------------------------------------------------------------------

/** Where a full stop does not end a sentence, in the languages this has been tried on. */
const ABBREVIATION =
  /(?:^|[\s(„"“])(?:\p{Lu}\p{Ll}?|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|No|Nr|Feb|Aug|Sept|Oct|Nov|Dec|Jan|Inc|Corp|Co|Ltd|al|ca|ggf|bzw|usw|etc|inkl|zzgl|z\.\s?B|d\.\s?h|e\.g|i\.e|M|Mme|Sig|Dott|\d{1,2})\.$/u;

function splitSentences(text: string, lang: string | undefined): string[] {
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' });
  } catch {
    // The `lang` attribute is the page's to write, and pages write nonsense.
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
  return out.filter(Boolean);
}

/** Short neighbours share one line: an ingredient per line costs more in ids than in ingredients. */
const PACK_CHARS = 160;
const KEY_VALUE = /^\p{L}[^:.!?]{1,40}:\s+\S.{0,120}$/u;

function buildSections(blocks: Block[], title: string, lang: string | undefined): GraphSection[] {
  const sections: GraphSection[] = [{ id: 0, level: 1, heading: '', size: 0, sentences: [] }];
  const seen = new Set<string>();

  for (const block of blocks) {
    const current = sections[sections.length - 1]!;
    if (block.kind === 'heading') {
      const heading = sanitizeText(block.text, 160);
      // The title is already at the top of the graph.
      if (!heading || (current.id === 0 && title.includes(heading))) continue;
      // A heading with nothing under it was a teaser or a label.
      if (current.id !== 0 && current.sentences.length === 0) sections.pop();
      sections.push({ id: sections.length, level: block.level, heading, size: 0, sentences: [] });
      continue;
    }

    const parts = block.kind === 'prose' ? splitSentences(block.text, lang) : [block.text];
    for (const part of parts) {
      const text = sanitizeText(part, 700);
      const key = text.toLowerCase();
      if (!/[\p{L}\p{N}]/u.test(text) || (text.length > 25 && seen.has(key))) continue;
      seen.add(key);
      const factual = KEY_VALUE.test(text) ? 'fact' : block.kind;
      const last = current.sentences[current.sentences.length - 1];
      if (
        last &&
        factual !== 'prose' &&
        last.kind === factual &&
        last.text.length + text.length < PACK_CHARS
      ) {
        last.text += `; ${text}`;
        continue;
      }
      current.sentences.push({ id: '', section: current.id, kind: factual, text, score: 0 });
    }
  }

  const kept = sections.filter((s) => s.sentences.length > 0);
  kept.forEach((section, i) => {
    section.id = i + 1;
    section.size = section.sentences.length;
    section.sentences.forEach((sentence, j) => {
      sentence.section = section.id;
      sentence.id = `${section.id}.${j + 1}`;
    });
  });
  return kept;
}

// ---------------------------------------------------------------------------
// 3. What to underline
// ---------------------------------------------------------------------------

const CJK = /[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f\u1000-\u109f\uac00-\ud7af]/;

/**
 * Words cut at six letters, a stemmer that needs no language: `Kindersitz` and
 * `Kindersitze` meet, and so do `condanna` and `condannato`. Scripts that do not
 * put spaces between words go in as pairs of characters.
 */
function termsOf(text: string): string[] {
  const out: string[] = [];
  for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (CJK.test(word)) for (let i = 0; i < word.length - 1; i++) out.push(word.slice(i, i + 2));
    else if (word.length >= 4 || /\d/.test(word)) out.push(word.slice(0, 6));
  }
  return out;
}


/**
 * Fitted on the 40 question pages of the first round, then frozen and checked on
 * pages it had not seen (`docs/graph.md`). Two of them are the interesting ones:
 * a quantity is worth about as much as opening the article, and saying something
 * new matters more than saying something central.
 */
const W = {
  rank: 0.25,
  lead: 0.3,
  /** Sentences it takes for the lead bonus to halve. */
  slope: 8,
  quantity: 0.3,
  name: 0.08,
  fact: 0.6,
  novelty: 0.9,
  /** How much a long sentence is held against it: for the page, and for a question. */
  cost: 0.3,
  questionCost: 0.35,
  neighbour: 0.5,
  prior: 1,
} as const;

const CREDIT = /©|^\(?(?:credit|photo|photograph|image|foto|bild|copyright|advertisement|source|quelle)\b/i;
const QUANTITY = /(?:[$€£¥]\s?\d|\d[\d.,\s]*(?:\p{L}{1,3}\b|[%€$£°]|\s\p{L}{3,}))/gu;

/**
 * Mutual reinforcement over the sentence/term graph: a term matters when strong
 * sentences use it, a sentence is strong when it uses terms that matter. Same
 * idea as TextRank, but through the terms, so the cost grows with the length of
 * the page and not with its square.
 */
function scoreSentences(sections: GraphSection[]): void {
  const sentences = sections.flatMap((s) => s.sentences);
  if (sentences.length === 0) return;
  const terms = sentences.map((s) => [...new Set(termsOf(s.text))]);
  const frequency = new Map<string, number>();
  for (const list of terms) for (const t of list) frequency.set(t, (frequency.get(t) ?? 0) + 1);

  let rank = sentences.map(() => 1);
  for (let round = 0; round < 8; round++) {
    const weight = new Map<string, number>();
    terms.forEach((list, i) => {
      for (const t of list) weight.set(t, (weight.get(t) ?? 0) + rank[i]! / list.length);
    });
    const next = terms.map((list) => {
      let sum = 0;
      for (const t of list) {
        const df = frequency.get(t)!;
        // Once is noise; in every other sentence it is grammar.
        if (df > 1) sum += weight.get(t)! * Math.log(1 + sentences.length / df);
      }
      return sum / Math.sqrt(list.length + 4);
    });
    const top = Math.max(...next, 1e-9);
    rank = next.map((v) => 0.15 + (0.85 * v) / top);
  }

  let position = 0;
  for (const [i, sentence] of sentences.entries()) {
    const quantities = Math.min(3, (sentence.text.match(QUANTITY) ?? []).length);
    const names = Math.min(3, properNames(sentence.text).length);
    const lead = 1 / (1 + position / W.slope);
    const score =
      W.rank * rank[i]! +
      W.lead * lead +
      W.quantity * quantities +
      W.name * names +
      (sentence.kind === 'fact' ? W.fact : 0);
    // A fragment carries nothing on its own, and a credit line is about the photo.
    const weak =
      sentence.kind === 'prose' &&
      ((sentence.text.length < 45 && quantities === 0) || CREDIT.test(sentence.text));
    sentence.score = weak ? score * 0.2 : score;
    position++;
  }
  const best = Math.max(...sentences.map((s) => s.score));
  for (const s of sentences) s.score = Number((s.score / best).toFixed(2));
}

/** Runs of capitalised words, skipping the first word of the sentence unless the run continues. */
function properNames(text: string): string[] {
  const out: string[] = [];
  const run = /\p{Lu}[\p{L}\p{N}.'’&-]*(?:\s+(?:(?:de|of|von|van|der|di|la|le)\s+)?\p{Lu}[\p{L}\p{N}.'’&-]*)*/gu;
  for (const match of text.matchAll(run)) {
    const name = match[0].replace(/[.'’&-]+$/, '');
    const several = /\s/.test(name);
    const acronym = /^(?:\p{Lu}{2,}|\p{L}*\d+\p{L}*|\p{L}\p{Ll}*\p{Lu}\p{L}*)$/u.test(name);
    if (name.length < 3 || (!several && match.index === 0 && !acronym)) continue;
    out.push(name);
  }
  return out;
}

function collectMentions(sections: GraphSection[], lang: string | undefined): PageGraph['mentions'] {
  const index = new Map<string, string[]>();
  for (const sentence of sections.flatMap((s) => s.sentences)) {
    for (const name of new Set(properNames(sentence.text))) {
      // German capitalises every noun, so a single word there says nothing.
      if (lang?.startsWith('de') && /^\p{Lu}\p{Ll}+$/u.test(name)) continue;
      if (name.length <= 50) index.set(name, [...(index.get(name) ?? []), sentence.id]);
    }
  }
  return [...index]
    .map(([name, ids]) => ({ name, in: ids }))
    .sort((a, b) => b.in.length - a.in.length)
    .slice(0, 40);
}

// ---------------------------------------------------------------------------
// 4. What the page declares about itself
// ---------------------------------------------------------------------------

/** Plumbing: true, and no use to somebody trying to answer a question about the page. */
const DULL_PROPS =
  /^(?:url|image|logo|thumbnail(?:Url)?|sameAs|mainEntityOfPage|isPartOf|articleBody|text|potentialAction|publishingPrinciples|speakable|hasPart|breadcrumb|contentUrl|embedUrl|width|height|inLanguage|isAccessibleForFree|cssSelector|copyright\w*|primaryImageOfPage|itemListElement|position|identifier|mainEntity|keywords|interaction\w*|comment)$/;
const MAX_ENTITIES = 12;

function declaredEntities(doc: Document, title: string): GraphEntity[] {
  const graph = normalize(extract(doc).nodes);
  const primary = selectPrimary(graph);
  if (!primary) return [];

  const out: GraphEntity[] = [];
  const ids = new Map<string, string>();
  const nameOf = (e: Entity): string | undefined => {
    const raw = e.props['name']?.[0] ?? e.props['headline']?.[0];
    return typeof raw === 'string' ? sanitizeText(raw, 120) : undefined;
  };

  const add = (entity: Entity): string | undefined => {
    const known = ids.get(entity.id);
    if (known) return known;
    if (out.length >= MAX_ENTITIES || entity.types.length === 0) return undefined;
    const id = `e${out.length + 1}`;
    ids.set(entity.id, id);
    const name = nameOf(entity);
    const node: GraphEntity = {
      id,
      type: sanitizeText(entity.types[0]!, 40),
      ...(name && name !== title ? { name } : {}),
      props: {},
      relations: [],
    };
    out.push(node);

    for (const [key, values] of Object.entries(entity.props)) {
      if (DULL_PROPS.test(key) || key === 'name' || key === 'headline') continue;
      const plain: string[] = [];
      for (const value of values.slice(0, 12)) {
        if (!isRef(value)) {
          plain.push(
            sanitizeText(String(value), 240)
              .replace(/^https?:\/\/schema\.org\//, '')
              // The hour and the time zone cost more than the date does.
              .replace(/^(\d{4}-\d{2}-\d{2})T[\d:.+Z-]+$/, '$1')
          );
          continue;
        }
        const target = graph.nodes.get(value.ref);
        if (!target) continue;
        const useful = Object.keys(target.props).filter((k) => !DULL_PROPS.test(k) && k !== 'name');
        const targetName = nameOf(target);
        // A brand that is only a name is an attribute wearing a node's clothes.
        if (useful.length === 0) {
          if (targetName) plain.push(targetName);
          continue;
        }
        const to = add(target);
        if (to) node.relations.push({ rel: key, to });
      }
      if (plain.some(Boolean)) node.props[sanitizeText(key, 40)] = plain.filter(Boolean).join(', ');
    }
    if (node.props['dateModified'] === node.props['datePublished']) delete node.props['dateModified'];
    return id;
  };

  const subject = graph.nodes.get(primary)!;
  if (subject.types.every((t) => BOILERPLATE_TYPES.has(t) || /^breadcrumb/i.test(t))) return [];
  add(subject);
  return out.filter((e) => e.name || e.relations.length > 0 || Object.keys(e.props).length > 0);
}

// ---------------------------------------------------------------------------
// 5. The public pair
// ---------------------------------------------------------------------------

/** A description copied from the first paragraph would be paid for twice. */
function withoutEchoes(entities: GraphEntity[], sections: GraphSection[]): GraphEntity[] {
  const prose = sections.flatMap((s) => s.sentences.map((x) => x.text.toLowerCase())).join(' ');
  for (const { props } of entities) {
    for (const [key, value] of Object.entries(props)) {
      if (value.length > 60 && prose.includes(value.slice(0, 60).toLowerCase())) delete props[key];
    }
  }
  return entities;
}

/**
 * The body with the page in it. When something stray comes before `<html>` or
 * `<body>`, a server-side parser makes an empty body of its own and leaves the
 * page's one further down, where `doc.body` does not look.
 */
function contentRoot(doc: Document): Element | null {
  let best: Element | null = null;
  let most = 0;
  for (const body of doc.querySelectorAll('body')) {
    // Not `getElementsByTagName('*')`: linkedom answers 0 to that.
    const size = body.querySelectorAll('*').length;
    if (size > most) [best, most] = [body, size];
  }
  return best ?? doc.body ?? doc.documentElement;
}

export function toPageGraph(doc: Document, options: PageGraphOptions = {}): PageGraph {
  const meta = extractMeta(doc);
  const root = contentRoot(doc);
  const h1 = squash(root?.querySelector('h1')?.textContent ?? '');
  const title = sanitizeText(meta.title ?? h1, 200) || sanitizeText(h1, 200);
  const url = meta.canonical ?? options.baseUrl;
  const lang = doc.documentElement?.getAttribute('lang')?.trim().slice(0, 12) || undefined;

  const blocks = root ? collectBlocks(root) : [];
  const main = root ? mainElement(root, blocks) : undefined;
  const content = blocks.filter(
    (b) =>
      main?.contains(b.el) &&
      !b.furniture &&
      // All link and no prose is a teaser, unless the link is an address to write to.
      (b.kind === 'heading' || b.linkChars / b.text.length < 0.6 || b.text.includes('@'))
  );
  const sections = buildSections(content, title, lang);
  scoreSentences(sections);

  return {
    title,
    ...(url ? { url: sanitizeText(url, 300) } : {}),
    ...(lang ? { lang } : {}),
    entities: withoutEchoes(declaredEntities(doc, title), sections),
    sections,
    mentions: collectMentions(sections, lang),
  };
}

/** BM25 over the sentences, with a sentence's heading and neighbours counting a little. */
function scoreForQuery(sections: GraphSection[], query: string): Map<string, number> {
  const wanted = [...new Set(termsOf(query))];
  const all = sections.flatMap((s) => s.sentences.map((sentence) => ({ s, sentence })));
  const bags = all.map(({ sentence }) => termsOf(sentence.text));
  const mean = bags.reduce((n, b) => n + b.length, 0) / Math.max(1, bags.length);
  const idf = new Map(
    wanted.map((t) => {
      const df = bags.filter((b) => b.includes(t)).length;
      return [t, Math.log(1 + (all.length - df + 0.5) / (df + 0.5))];
    })
  );
  const own = all.map(({ s }, i) => {
    const bag = bags[i]!;
    const heading = termsOf(s.heading);
    let score = 0;
    for (const t of wanted) {
      const tf = bag.filter((x) => x === t).length;
      score += (idf.get(t)! * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * bag.length) / mean));
      if (heading.includes(t)) score += 0.5 * idf.get(t)!;
    }
    return score;
  });
  return new Map(
    all.map(({ sentence }, i) => [
      sentence.id,
      // The answer is often the sentence after the one that uses the question's words.
      own[i]! + W.neighbour * Math.max(own[i - 1] ?? 0, own[i + 1] ?? 0) + W.prior * sentence.score,
    ])
  );
}

const quote = (s: string): string => `"${s.replace(/"/g, "'")}"`;

function entityLine(e: GraphEntity): string {
  const props = Object.entries(e.props).map(
    ([k, v]) => `${k}=${/[\s"]/.test(v) ? quote(v) : v}`
  );
  const relations = e.relations.map((r) => `${r.rel}>${r.to}`);
  return [e.id, e.type, ...(e.name ? [quote(e.name)] : []), ...props, ...relations].join(' ');
}

/**
 * The same graph with only the underlined sentences left in it, so a caller can
 * write it in whatever syntax it likes and still be holding the same content.
 */
export function underline(graph: PageGraph, options: RenderGraphOptions = {}): PageGraph {
  const sentences = graph.sections.flatMap((s) => s.sentences);
  const cost = new Map(sentences.map((s) => [s.id, estimateBpeTokens(s.text) + 4]));
  const total = sentences.reduce((n, s) => n + cost.get(s.id)!, 0);
  const budget = options.tokenBudget ?? Math.min(600, Math.max(150, Math.round(total * 0.3)));

  let left = budget - estimateBpeTokens(titleLine(graph));
  // Headings stay even with nothing marked under them: they are the map. A page
  // with more headings than budget keeps only the ones it can hang a sentence on.
  const headings = graph.sections.reduce((n, s) => n + estimateBpeTokens(s.heading) + 5, 0);
  // A question is not asking for the map.
  const wholeMap = !options.query && headings <= left * 0.35;
  if (wholeMap) left -= headings;

  const entities: GraphEntity[] = [];
  for (const entity of graph.entities) {
    const tokens = estimateBpeTokens(entityLine(entity));
    // Declared facts are the best value on the page, but not at any price.
    if (tokens > left * (options.query ? 0.25 : 0.5)) continue;
    entities.push(entity);
    left -= tokens;
  }

  const open = new Set(options.open ?? []);
  const chosen = new Set(sentences.filter((s) => open.has(s.section)).map((s) => s.id));

  const ranking = options.query ? scoreForQuery(graph.sections, options.query) : undefined;
  const words = new Map(sentences.map((s) => [s.id, termsOf(s.text)]));
  const covered = new Set(termsOf(graph.title));
  const pool = sentences.filter((s) => !chosen.has(s.id));
  while (pool.length > 0 && left > 8) {
    let best = -1;
    let bestValue = 0;
    for (const [i, s] of pool.entries()) {
      if (cost.get(s.id)! > left) continue;
      const terms = words.get(s.id)!;
      const fresh = terms.filter((t) => !covered.has(t)).length / Math.max(1, terms.length);
      const base = ranking ? ranking.get(s.id)! : s.score;
      const value = (base * (1 - W.novelty + W.novelty * fresh)) / Math.pow(cost.get(s.id)!, ranking ? W.questionCost : W.cost);
      if (value > bestValue) [best, bestValue] = [i, value];
    }
    if (best === -1) break;
    const [picked] = pool.splice(best, 1);
    chosen.add(picked!.id);
    left -= cost.get(picked!.id)!;
    for (const t of words.get(picked!.id)!) covered.add(t);
  }

  return {
    ...graph,
    entities,
    sections: graph.sections
      .map((s) => ({ ...s, sentences: s.sentences.filter((x) => chosen.has(x.id)) }))
      .filter((s) => s.sentences.length > 0 || (wholeMap && s.heading)),
  };
}

const titleLine = (g: PageGraph): string =>
  // No URL: whoever fetched the page has it, and it can cost as much as a sentence.
  ['#', g.lang, quote(g.title)].filter(Boolean).join(' ');

/**
 * One line per thing. Everything off the page has been through `sanitizeText`,
 * which folds newlines away, so no sentence can pass itself off as a line of
 * the format.
 */
export function writePageGraph(graph: PageGraph): string {
  const lines = [titleLine(graph), ...graph.entities.map(entityLine)];
  for (const section of graph.sections) {
    if (section.heading) lines.push(`§${section.id} ${section.heading} [${section.size}]`);
    let next = '';
    for (const s of section.sentences) {
      // Neighbours continue the line, so an id is only paid for after a gap.
      if (s.id === next && s.kind === 'prose') lines[lines.length - 1] += ` ${s.text}`;
      else lines.push(`${s.id} ${s.text}`);
      next = s.kind === 'prose' ? `${section.id}.${Number(s.id.split('.')[1]) + 1}` : '';
    }
  }
  return lines.join('\n');
}

export const renderPageGraph = (graph: PageGraph, options: RenderGraphOptions = {}): string =>
  writePageGraph(underline(graph, options));
