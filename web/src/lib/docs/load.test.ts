// The docs pipeline's file part, on folders made for the test: which folders are read, which wins, what is skipped.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { docDirs, readDir, readDocs } from "./load";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ankyra-docs-"));
const put = (rel: string, text: string) => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const page = (title: string, group: string, order: number, body = "Body.") =>
  `---\ntitle: ${title}\ngroup: ${group}\norder: ${order}\n---\n\n${body}\n`;

test("folders: this app's placeholders, then the bots' pages, then the program's, then any extra ones", () => {
  put("repo/web/content/docs/limits.md", page("Limits (being written)", "Background", 3));
  const web = path.join(tmp, "repo", "web");
  assert.deepEqual(docDirs(web, undefined), [
    path.join(web, "content", "docs"),
    path.join(tmp, "repo", "bots", "docs", "site"),
    path.join(tmp, "repo", "program", "docs", "site"),
  ]);
  // run from the repository's root, the same folders
  assert.deepEqual(docDirs(path.join(tmp, "repo"), ""), docDirs(web, undefined));
  // extra folders come last (highest precedence); a relative one is taken from web/
  const extra = docDirs(web, `/abs/preview: ../preview-two :`);
  assert.deepEqual(extra.slice(3), ["/abs/preview", path.join(tmp, "repo", "preview-two")]);
});

test("a later folder's page replaces the earlier one with the same slug; a folder that is not there is skipped; a file that is not a page is said and left out", () => {
  const web = path.join(tmp, "repo", "web");
  put("repo/web/content/docs/quickstart.md", page("Quickstart (being written)", "Get started", 3));
  put("repo/web/content/docs/notes.txt", "not markdown");
  put("repo/web/content/docs/untitled.md", "---\ngroup: Concepts\n---\n\nNo title.\n");
  put("repo/web/content/docs/sub/deeper.md", page("In a subfolder", "Concepts", 9));
  put("repo/program/docs/site/limits.md", page("Limits, stated", "Background", 3, "- **Devnet only.**"));
  put("repo/program/docs/site/introduction.md", page("Introduction", "Get started", 1));
  // (bots/docs/site does not exist in this repository)
  const warnings: string[] = [];
  const docs = readDocs(docDirs(web, undefined), (w) => warnings.push(w));
  assert.deepEqual(
    docs.map((d) => `${d.slug}: ${d.title}`),
    ["introduction: Introduction", "quickstart: Quickstart (being written)", "limits: Limits, stated"],
  );
  assert.ok(docs.find((d) => d.slug === "limits")!.source.includes(path.join("program", "docs", "site")));
  assert.equal(docs.find((d) => d.slug === "limits")!.body, "- **Devnet only.**\n");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /untitled\.md is left out: it has no title/);
  // a page whose frontmatter is not strict YAML is kept, and its author is told
  put(
    "repo/program/docs/site/funding.md",
    "---\ntitle: Funding\ngroup: Concepts\norder: 4\ndescription: Paid every hour: longs to shorts, or the other way.\n---\n\nBody.\n",
  );
  const told: string[] = [];
  const again = readDocs(docDirs(web, undefined), (w) => told.push(w));
  assert.equal(
    again.find((d) => d.slug === "funding")!.description,
    "Paid every hour: longs to shorts, or the other way.",
  );
  assert.ok(told.some((w) => /funding\.md: its frontmatter is not strict YAML/.test(w)));
  // an extra folder (a preview) wins over all of them
  put("preview/limits.md", page("Limits, previewed", "Background", 3));
  const withExtra = readDocs(docDirs(web, path.join(tmp, "preview")), () => {});
  assert.equal(withExtra.find((d) => d.slug === "limits")!.title, "Limits, previewed");
  assert.deepEqual(readDir(path.join(tmp, "nowhere")), []);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
