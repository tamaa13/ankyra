// The docs pipeline, the pure part: a page from its Markdown file (frontmatter and body), which page comes before
// which, heading ids and the outline behind "On this page". Nothing here touches the file system (that is load.ts),
// so all of it is tested as it is.
//
// A page is a Markdown file with frontmatter:
//   title        required
//   group        required: one of GROUPS (another name is kept, and sorts after them)
//   order        a number; pages sort by it inside their group
//   description  one sentence, shown under the title and used as the page's description
//   slug         optional; the file's name without .md by default
//   code         optional: repository paths, shown at the foot as "In the code"
// The body is plain Markdown with GFM (tables, fenced code, task lists). No MDX, no HTML: an HTML tag in a body is
// shown as the text it is.

import { lexer, type Token, type Tokens } from "marked";
import { parse as parseYaml } from "yaml";

/** the sidebar's groups, in order */
export const GROUPS = ["Get started", "Concepts", "Reference", "Operate", "Background"] as const;

/** `order` of a page that gives none: after the ones that do */
export const LAST = 1_000_000;

export type DocMeta = {
  slug: string;
  title: string;
  group: string;
  order: number;
  description: string;
  /** repository paths the page is about */
  code: string[];
};
export type Doc = DocMeta & {
  /** the Markdown under the frontmatter */
  body: string;
  /** the file it was read from */
  source: string;
  /** something its author should fix, though the page could be read (the loader logs it) */
  note?: string;
};

const FRONT = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

const text = (v: unknown): string =>
  typeof v === "string" ? v.trim() : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

/** a file name or a frontmatter slug as a URL segment: lower case, words joined by hyphens */
export function toSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** the group as the sidebar names it: "get started" is "Get started"; a name it does not know is kept as written */
const groupName = (g: string) => GROUPS.find((k) => k.toLowerCase() === g.toLowerCase()) ?? g;

/**
 * One page from one file. A file that cannot be a page (no frontmatter, no title, no group) is not an error to
 * throw: the answer says why it was left out, and the loader logs it.
 */
export function parseDoc(file: string, raw: string): Doc | { skip: string } {
  const m = FRONT.exec(raw);
  if (!m) return { skip: "it has no frontmatter" };
  let data: unknown;
  let note: string | undefined;
  try {
    data = parseYaml(m[1]);
  } catch (e) {
    // The usual cause is a sentence with a colon in it, written without quotes ("description: What happens: a
    // waterfall"). That is plain enough to read line by line, so the page is kept, and the loader says what to fix.
    data = looseFront(m[1]);
    note = `its frontmatter is not strict YAML (${e instanceof Error ? e.message.split("\n")[0] : String(e)}); it was read line by line. Put a value that holds a colon in quotes.`;
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return { skip: "its frontmatter is not a list of fields" };
  const d = data as Record<string, unknown>;
  const title = text(d.title);
  const group = text(d.group);
  if (!title) return { skip: note ? `it has no title (${note})` : "it has no title" };
  if (!group) return { skip: note ? `it has no group (${note})` : "it has no group" };
  const base = file.replace(/^.*[\\/]/, "").replace(/\.md$/i, "");
  const slug = toSlug(text(d.slug) || base);
  if (!slug) return { skip: "its name gives no slug" };
  const n = typeof d.order === "number" ? d.order : text(d.order) === "" ? NaN : Number(text(d.order));
  // code: a YAML list, or one line of paths separated by commas
  const code = (
    Array.isArray(d.code)
      ? d.code.map(text)
      : text(d.code)
          .split(",")
          .map((s) => s.trim())
  ).filter(Boolean);
  return {
    slug,
    title,
    group: groupName(group),
    order: Number.isFinite(n) ? n : LAST,
    description: text(d.description),
    code,
    body:
      raw
        .slice(m[0].length)
        .replace(/^(?:[ \t]*\r?\n)+/, "")
        .replace(/\s+$/, "") + "\n",
    source: file,
    ...(note ? { note } : {}),
  };
}

const unquote = (s: string) =>
  s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))
    ? s.slice(1, -1)
    : s;

/**
 * Frontmatter read line by line, for a file whose frontmatter is not strict YAML: `key: the rest of the line`, a list
 * as `key: [a, b]` or as `- item` lines under an empty `key:`. Only what a page's frontmatter holds.
 */
function looseFront(src: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let list: string[] | null = null;
  for (const line of src.split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && list) {
      list.push(unquote(item[1].trim()));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!kv) continue;
    const rest = kv[2].trim();
    list = null;
    if (rest === "") {
      list = [];
      out[kv[1]] = list;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      out[kv[1]] = rest
        .slice(1, -1)
        .split(",")
        .map((s) => unquote(s.trim()))
        .filter(Boolean);
    } else out[kv[1]] = unquote(rest);
  }
  return out;
}

/** several sets of pages into one: a page in a later set replaces the one with the same slug in an earlier set */
export function mergeDocs(sets: readonly (readonly Doc[])[]): Doc[] {
  const by = new Map<string, Doc>();
  for (const set of sets) for (const d of set) by.set(d.slug, d);
  return [...by.values()];
}

const groupRank = (g: string) => {
  const i = (GROUPS as readonly string[]).indexOf(g);
  return i < 0 ? GROUPS.length : i;
};

/** reading order: the groups in GROUPS' order (others after them, by name), then `order`, then the title */
export function sortDocs<T extends DocMeta>(docs: readonly T[]): T[] {
  return [...docs].sort(
    (a, b) =>
      groupRank(a.group) - groupRank(b.group) ||
      a.group.localeCompare(b.group) ||
      a.order - b.order ||
      a.title.localeCompare(b.title),
  );
}

/** the sidebar: each group with its pages, in reading order */
export function byGroup<T extends DocMeta>(docs: readonly T[]): { group: string; pages: T[] }[] {
  const out: { group: string; pages: T[] }[] = [];
  for (const d of sortDocs(docs)) {
    const last = out[out.length - 1];
    if (last && last.group === d.group) last.pages.push(d);
    else out.push({ group: d.group, pages: [d] });
  }
  return out;
}

/** the page before and the page after, in reading order */
export function neighbours<T extends DocMeta>(docs: readonly T[], slug: string): { prev: T | null; next: T | null } {
  const all = sortDocs(docs);
  const i = all.findIndex((d) => d.slug === slug);
  return i < 0 ? { prev: null, next: null } : { prev: all[i - 1] ?? null, next: all[i + 1] ?? null };
}

/**
 * Heading ids the way GitHub makes them: lower case, punctuation dropped, spaces to hyphens; a second heading with
 * the same words gets -1, the third -2.
 */
export function slugger(): (heading: string) => string {
  const seen = new Map<string, number>();
  return (heading) => {
    const base =
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-") || "section";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const id = n === 0 ? base : `${base}-${n}`;
    // (a heading literally called "x-1" after two "x" would collide: mark the made-up id as taken too)
    if (n > 0) seen.set(id, (seen.get(id) ?? 0) + 1);
    return id;
  };
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rarr: "→",
  larr: "←",
  times: "×",
  le: "≤",
  ge: "≥",
  ne: "≠",
  sigma: "σ",
  Delta: "Δ",
  middot: "·",
};

/** character references in text ("&amp;", "&#8212;", "&#x3c3;") as the characters they stand for; unknown ones are left as written */
export function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref] ?? whole;
  });
}

/** inline tokens as plain text: what a heading says, without its markup */
export function plain(tokens: readonly Token[] | undefined): string {
  if (!tokens) return "";
  let out = "";
  for (const t of tokens) {
    if (t.type === "br") out += " ";
    else if (t.type === "codespan" || t.type === "escape") out += (t as Tokens.Codespan).text;
    else if (t.type === "html") out += (t as Tokens.HTML).raw;
    else if (t.type === "image") out += decode((t as Tokens.Image).text);
    else if ("tokens" in t && t.tokens) out += plain(t.tokens);
    else if ("text" in t && typeof t.text === "string") out += decode(t.text);
  }
  return out;
}

export type Heading = { depth: 2 | 3; text: string; id: string };
export type Outline = {
  tokens: Token[];
  /** the id of every heading in the body, by its token */
  ids: Map<Token, string>;
  /** the second- and third-level headings, for "On this page" (a first-level heading in a body counts as second) */
  headings: Heading[];
};

/** the body as tokens, every heading given its id, and the outline of the page */
export function outline(body: string): Outline {
  const tokens = lexer(body, { gfm: true }) as Token[];
  const ids = new Map<Token, string>();
  const headings: Heading[] = [];
  const slug = slugger();
  const walk = (list: readonly Token[], top: boolean) => {
    for (const t of list) {
      if (t.type === "heading") {
        const h = t as Tokens.Heading;
        const words = plain(h.tokens).trim();
        const id = slug(words);
        ids.set(t, id);
        const depth = Math.max(2, h.depth);
        if (top && depth <= 3) headings.push({ depth: depth as 2 | 3, text: words, id });
      } else if (t.type === "blockquote") walk((t as Tokens.Blockquote).tokens, false);
      else if (t.type === "list") for (const item of (t as Tokens.List).items) walk(item.tokens, false);
    }
  };
  walk(tokens, true);
  return { tokens, ids, headings };
}

/** the page as one Markdown text: what "Copy page" copies and "View as Markdown" serves */
export function toMarkdown(d: Pick<Doc, "title" | "description" | "body">): string {
  return `# ${d.title}\n\n${d.description ? `${d.description}\n\n` : ""}${d.body}`;
}

/** every link target in a body (for checking that /docs/... links lead somewhere) */
export function linksIn(tokens: readonly Token[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly Token[] | undefined) => {
    for (const t of list ?? []) {
      if (t.type === "link") out.push((t as Tokens.Link).href);
      if (t.type === "table") {
        const tb = t as Tokens.Table;
        for (const c of tb.header) walk(c.tokens);
        for (const r of tb.rows) for (const c of r) walk(c.tokens);
      } else if (t.type === "list") for (const item of (t as Tokens.List).items) walk(item.tokens);
      else if ("tokens" in t) walk(t.tokens);
    }
  };
  walk(tokens);
  return out;
}
