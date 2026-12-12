// The docs pipeline, the part that reads files. Pages come from several folders and are merged by slug, a later
// folder winning:
//   1. web/content/docs        this app's own pages and placeholders
//   2. bots/docs/site          written by the bots' author, in their own tree
//   3. program/docs/site       written by the program's author, in their own tree
//   4. ANKYRA_DOCS_DIRS        extra folders (separated by ":"), to preview pages before they are merged
// So nobody writes outside their own folder, and a real page replaces the placeholder with its slug. A folder that
// is not there is skipped. Server only (node:fs): pages are generated at build time, nothing is read at request time
// in production.

import fs from "node:fs";
import path from "node:path";
import { mergeDocs, parseDoc, sortDocs, type Doc } from "./parse";

/** the folders pages are read from, lowest precedence first */
export function docDirs(
  cwd: string = process.cwd(),
  extra: string | undefined = process.env.ANKYRA_DOCS_DIRS,
): string[] {
  // (next dev and next build run in web/; a script may be run from the repository's root)
  const inWeb =
    fs.existsSync(path.join(/* turbopackIgnore: true */ cwd, "content", "docs")) ||
    !fs.existsSync(path.join(/* turbopackIgnore: true */ cwd, "web", "content", "docs"));
  const web = inWeb ? cwd : path.join(/* turbopackIgnore: true */ cwd, "web");
  const repo = path.resolve(/* turbopackIgnore: true */ web, "..");
  const more = (extra ?? "")
    .split(":")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((d) => path.resolve(/* turbopackIgnore: true */ web, d));
  return [
    path.join(/* turbopackIgnore: true */ web, "content", "docs"),
    path.join(/* turbopackIgnore: true */ repo, "bots", "docs", "site"),
    path.join(/* turbopackIgnore: true */ repo, "program", "docs", "site"),
    ...more,
  ];
}

/** the pages of one folder (its .md files, not its subfolders). A file that cannot be a page is said and skipped. */
export function readDir(dir: string, warn: (line: string) => void = console.warn): Doc[] {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ dir).filter((n) => n.toLowerCase().endsWith(".md"));
  } catch {
    return []; // the folder is not there
  }
  const out: Doc[] = [];
  for (const name of names.sort()) {
    const file = path.join(/* turbopackIgnore: true */ dir, name);
    let raw: string;
    try {
      raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
    } catch (e) {
      warn(`[docs] ${file} could not be read: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const d = parseDoc(file, raw);
    if ("skip" in d) warn(`[docs] ${file} is left out: ${d.skip}`);
    else {
      if (d.note) warn(`[docs] ${file}: ${d.note}`);
      out.push(d);
    }
  }
  return out;
}

/** every page of the given folders, merged and in reading order */
export const readDocs = (dirs: readonly string[], warn?: (line: string) => void): Doc[] =>
  sortDocs(mergeDocs(dirs.map((d) => readDir(d, warn))));

let memo: { at: number; docs: Doc[] } | null = null;

/** every page, in reading order. Read once in production; in development again after a second, so an edit shows. */
export function loadDocs(): Doc[] {
  const fresh = memo && (process.env.NODE_ENV === "production" || Date.now() - memo.at < 1000);
  if (!fresh) memo = { at: Date.now(), docs: readDocs(docDirs()) };
  return memo!.docs;
}

export const findDoc = (slug: string): Doc | null => loadDocs().find((d) => d.slug === slug) ?? null;
