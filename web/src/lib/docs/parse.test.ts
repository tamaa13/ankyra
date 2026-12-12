// The docs pipeline's pure part: a page from its file, reading order, heading ids, the outline.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Tokens } from "marked";
import {
  GROUPS,
  LAST,
  byGroup,
  decode,
  linksIn,
  mergeDocs,
  neighbours,
  outline,
  parseDoc,
  plain,
  slugger,
  sortDocs,
  toMarkdown,
  toSlug,
  type Doc,
} from "./parse";

const page = (front: string, body = "Body.\n") => `---\n${front}\n---\n\n${body}`;
const ok = (file: string, raw: string): Doc => {
  const d = parseDoc(file, raw);
  assert.ok(!("skip" in d), `expected a page, got: ${"skip" in d ? d.skip : ""}`);
  return d as Doc;
};
const skipped = (file: string, raw: string): string => {
  const d = parseDoc(file, raw);
  assert.ok("skip" in d, "expected the file to be left out");
  return (d as { skip: string }).skip;
};

test("frontmatter: title, group, order and description; the slug is the file's name; the body starts after it", () => {
  const d = ok(
    "/repo/program/docs/site/limits.md",
    page(
      "title: Limits, stated\ngroup: Background\norder: 3\ndescription: What Ankyra is not, yet; every mock in one place.",
      "- **Devnet only.** It runs on devnet.\n\n\n",
    ),
  );
  assert.equal(d.slug, "limits");
  assert.equal(d.title, "Limits, stated");
  assert.equal(d.group, "Background");
  assert.equal(d.order, 3);
  assert.equal(d.description, "What Ankyra is not, yet; every mock in one place.");
  assert.deepEqual(d.code, []);
  assert.equal(d.body, "- **Devnet only.** It runs on devnet.\n");
  assert.equal(d.source, "/repo/program/docs/site/limits.md");
});

test("frontmatter: a quoted value may hold a colon; an unquoted one is not strict YAML, and the page is still read, line by line, with a note for its author", () => {
  const d = ok(
    "margin.md",
    page(
      "title: \"Margin: in plain words\"\ngroup: Concepts\norder: 2\ndescription: 'Equity: what counts, and what does not.'",
    ),
  );
  assert.equal(d.title, "Margin: in plain words");
  assert.equal(d.description, "Equity: what counts, and what does not.");
  assert.equal(d.note, undefined);
  // as one of the real pages is written: a sentence with a colon, no quotes, and a list under it
  const loose = ok(
    "bad-debt-and-insurance.md",
    page(
      "title: Bad debt and insurance\ngroup: Concepts\norder: 5\ndescription: What happens when an account can't cover its losses: a fixed waterfall, then recorded bad debt.\ncode:\n  - program/src/perp.rs\n  - 'program/src/risk.rs'",
    ),
  );
  assert.equal(loose.title, "Bad debt and insurance");
  assert.equal(loose.group, "Concepts");
  assert.equal(loose.order, 5);
  assert.equal(
    loose.description,
    "What happens when an account can't cover its losses: a fixed waterfall, then recorded bad debt.",
  );
  assert.deepEqual(loose.code, ["program/src/perp.rs", "program/src/risk.rs"]);
  assert.match(loose.note ?? "", /not strict YAML.*quotes/);
  // read line by line, a list on one line and quoted values work too
  const flow = ok("x.md", page('title: "A: B"\ngroup: Reference\ndescription: one: two\ncode: [a/b.rs, "c/d.ts"]'));
  assert.equal(flow.title, "A: B");
  assert.deepEqual(flow.code, ["a/b.rs", "c/d.ts"]);
  // what cannot be read even so is left out, with both reasons
  assert.match(skipped("bad.md", page("group: Concepts\ndescription: one: two")), /no title.*not strict YAML/);
});

test("frontmatter: `code` as a YAML list in either syntax, or one line of paths", () => {
  const block = ok("a.md", page("title: A\ngroup: Reference\ncode:\n  - program/src/a.rs\n  - program/src/b.rs"));
  assert.deepEqual(block.code, ["program/src/a.rs", "program/src/b.rs"]);
  const flow = ok(
    "b.md",
    page("title: B\ngroup: Reference\ncode: [program/src/a.rs, 'web/src/app/api/relay/route.ts']"),
  );
  assert.deepEqual(flow.code, ["program/src/a.rs", "web/src/app/api/relay/route.ts"]);
  const line = ok("c.md", page("title: C\ngroup: Reference\ncode: program/src/a.rs, bots/src/mm/quotes.ts"));
  assert.deepEqual(line.code, ["program/src/a.rs", "bots/src/mm/quotes.ts"]);
});

test("frontmatter: what makes a file not a page is said, not thrown: no frontmatter, no title, no group", () => {
  assert.match(skipped("x.md", "# Just a heading\n\nText.\n"), /no frontmatter/);
  assert.match(skipped("x.md", page("group: Concepts")), /no title/);
  assert.match(skipped("x.md", page("title: X")), /no group/);
  assert.match(skipped("x.md", page("- a\n- b")), /not a list of fields/);
  assert.match(skipped("???.md", page("title: X\ngroup: Concepts")), /no slug/);
});

test("frontmatter: an explicit slug wins over the file name; names become URL segments; the order may be text or absent; a known group gets its spelling", () => {
  assert.equal(ok("whatever.md", page("title: X\ngroup: Concepts\nslug: Auto Renew")).slug, "auto-renew");
  assert.equal(ok("/a/b/Operate Architecture.MD", page("title: X\ngroup: Operate")).slug, "operate-architecture");
  assert.equal(toSlug("  Événements & erreurs  "), "evenements-erreurs");
  assert.equal(ok("x.md", page('title: X\ngroup: Concepts\norder: "4"')).order, 4);
  assert.equal(ok("x.md", page("title: X\ngroup: Concepts")).order, LAST);
  assert.equal(ok("x.md", page("title: X\ngroup: Concepts\norder: soon")).order, LAST);
  assert.equal(ok("x.md", page("title: X\ngroup: get started")).group, "Get started");
  assert.equal(ok("x.md", page("title: X\ngroup: Appendix")).group, "Appendix");
  // Windows line ends and a byte-order mark are frontmatter too
  assert.equal(ok("x.md", "﻿---\r\ntitle: X\r\ngroup: Concepts\r\n---\r\n\r\nBody.\r\n").title, "X");
});

const doc = (slug: string, group: string, order: number, title = slug, source = "web"): Doc => ({
  slug,
  title,
  group,
  order,
  description: "",
  code: [],
  body: "",
  source,
});

test("merge: a page in a later folder replaces the page with the same slug in an earlier one", () => {
  const web = [
    doc("limits", "Background", 3, "Limits (being written)", "web"),
    doc("quickstart", "Get started", 3, "Quickstart (being written)", "web"),
  ];
  const bots = [doc("operate-architecture", "Operate", 10, "Off-chain architecture", "bots")];
  const program = [doc("limits", "Background", 3, "Limits, stated", "program")];
  const all = mergeDocs([web, bots, program]);
  assert.equal(all.length, 3);
  assert.equal(all.find((d) => d.slug === "limits")!.source, "program");
  assert.equal(all.find((d) => d.slug === "limits")!.title, "Limits, stated");
  assert.equal(all.find((d) => d.slug === "quickstart")!.source, "web", "a placeholder nobody replaced stays");
  // and the other way round: whoever is last wins
  assert.equal(mergeDocs([program, web]).find((d) => d.slug === "limits")!.source, "web");
});

test("reading order: the groups in their fixed order, then `order`, then the title; the sidebar and previous/next follow it", () => {
  const docs = [
    doc("glossary", "Background", 4),
    doc("operate-keeper-mm", "Operate", 20),
    doc("margin", "Concepts", 2),
    doc("introduction", "Get started", 1),
    doc("zeta", "Appendix", 1),
    doc("operate-architecture", "Operate", 10),
    doc("verify", "Reference", 4),
    doc("protection-and-liquidation", "Concepts", 1),
    doc("no-order-b", "Concepts", LAST, "B"),
    doc("no-order-a", "Concepts", LAST, "A"),
  ];
  const order = sortDocs(docs).map((d) => d.slug);
  assert.deepEqual(order, [
    "introduction",
    "protection-and-liquidation",
    "margin",
    "no-order-a",
    "no-order-b",
    "verify",
    "operate-architecture",
    "operate-keeper-mm",
    "glossary",
    "zeta",
  ]);
  const groups = byGroup(docs);
  assert.deepEqual(
    groups.map((g) => g.group),
    [...GROUPS, "Appendix"],
  );
  assert.deepEqual(
    groups.find((g) => g.group === "Operate")!.pages.map((p) => p.slug),
    ["operate-architecture", "operate-keeper-mm"],
  );
  // previous and next cross the groups' borders; the first has no previous, the last no next
  assert.deepEqual(neighbours(docs, "introduction"), {
    prev: null,
    next: docs.find((d) => d.slug === "protection-and-liquidation"),
  });
  const mid = neighbours(docs, "verify");
  assert.equal(mid.prev!.slug, "no-order-b");
  assert.equal(mid.next!.slug, "operate-architecture");
  assert.equal(neighbours(docs, "zeta").next, null);
  assert.deepEqual(neighbours(docs, "not-a-page"), { prev: null, next: null });
});

test("heading ids, as GitHub makes them: lower case, punctuation dropped, spaces to hyphens, repeats numbered", () => {
  const id = slugger();
  assert.equal(id("What is public"), "what-is-public");
  assert.equal(id("If the keeper stops:"), "if-the-keeper-stops");
  assert.equal(id("`settle_outcome` and σ, in 2 steps!"), "settle_outcome-and-σ-in-2-steps");
  assert.equal(id("What is public"), "what-is-public-1");
  assert.equal(id("What is public"), "what-is-public-2");
  // a heading that spells out a made-up id does not collide with it
  assert.equal(id("What is public 1"), "what-is-public-1-1");
  assert.equal(id("???"), "section");
  assert.equal(id("!!!"), "section-1");
});

test('outline: every heading gets an id; "On this page" lists the second and third levels at the top of the body, in words', () => {
  const o = outline(
    [
      "# A first-level heading in a body",
      "",
      "## Equity & `im_e6`",
      "",
      "Text.",
      "",
      "### How [protection](/docs/protection-and-liquidation) is *credited*",
      "",
      "#### A fourth level",
      "",
      "> ## Quoted heading",
      "",
      "## Equity & `im_e6`",
      "",
    ].join("\n"),
  );
  assert.deepEqual(o.headings, [
    { depth: 2, text: "A first-level heading in a body", id: "a-first-level-heading-in-a-body" },
    { depth: 2, text: "Equity & im_e6", id: "equity--im_e6" },
    { depth: 3, text: "How protection is credited", id: "how-protection-is-credited" },
    { depth: 2, text: "Equity & im_e6", id: "equity--im_e6-1" },
  ]);
  // the fourth level and the quoted heading have ids too (they can be linked to), but are not in the list
  assert.equal(o.ids.size, 6);
  assert.ok([...o.ids.values()].includes("a-fourth-level"));
  assert.ok([...o.ids.values()].includes("quoted-heading"));
  // a body without headings has no outline
  assert.deepEqual(outline("Just a paragraph.\n").headings, []);
});

test("a table cell may hold an escaped pipe, in text and in code", () => {
  const { tokens } = outline(
    ["| Field | Meaning |", "| --- | --- |", "| `\\|Δ\\|` | the size, long \\| short |", ""].join("\n"),
  );
  const table = tokens.find((t) => t.type === "table") as Tokens.Table;
  assert.ok(table, "the lines are read as a table");
  assert.equal(table.header.length, 2);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0].length, 2, "the escaped pipes do not split the cells");
  assert.equal(plain(table.rows[0][0].tokens), "|Δ|");
  assert.equal(plain(table.rows[0][1].tokens), "the size, long | short");
});

test("plain text and character references", () => {
  assert.equal(decode("A &amp; B &lt;tag&gt; &#8212; &#x3c3; &nbsp;&unknown; &"), "A & B <tag> — σ  &unknown; &");
  const { tokens } = outline("Fees &amp; spread: `a < b`, **bold** and <b>a tag</b>.\n");
  assert.equal(plain((tokens[0] as Tokens.Paragraph).tokens), "Fees & spread: a < b, bold and <b>a tag</b>.");
});

test("links in a body are found wherever they are: paragraphs, lists, tables, quotes", () => {
  const { tokens } = outline(
    [
      "See [limits](/docs/limits).",
      "",
      "- a [list](/docs/margin) item",
      "",
      "> quoted [link](https://example.com/x)",
      "",
      "| a |",
      "| --- |",
      "| [cell](/docs/verify#steps) |",
      "",
    ].join("\n"),
  );
  assert.deepEqual(linksIn(tokens), ["/docs/limits", "/docs/margin", "https://example.com/x", "/docs/verify#steps"]);
});

test("the page as Markdown: its title, its description, its body", () => {
  assert.equal(
    toMarkdown({ title: "Limits, stated", description: "What it is not, yet.", body: "- **Devnet only.**\n" }),
    "# Limits, stated\n\nWhat it is not, yet.\n\n- **Devnet only.**\n",
  );
  assert.equal(toMarkdown({ title: "T", description: "", body: "B\n" }), "# T\n\nB\n");
});
