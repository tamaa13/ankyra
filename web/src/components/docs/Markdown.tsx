// A docs page's body: Markdown tokens (marked's lexer, GFM) turned into React elements, one by one. Nothing is
// injected as HTML: an HTML tag in a body is shown as the text it is. Links inside the site are client-side links,
// links out of it open in a new tab with the arrow that says so. No colour anywhere: code is ink on the raised
// ground, a callout is an ink bar on the left, a done task is a solid square and an open one a hollow square.
import Link from "next/link";
import type { ReactNode } from "react";
import type { Token, Tokens } from "marked";
import { Arrow } from "@/components/ui";
import { cx } from "@/lib/cx";
import { decode, plain, type Outline } from "@/lib/docs/parse";
import { CopyButton } from "./CopyButton";

type Ids = Outline["ids"];

/** where a link leads: inside this site, to a place on this page, out of the site, or nowhere we follow */
function linkKind(href: string): "site" | "hash" | "out" | "none" {
  if (href.startsWith("#")) return "hash";
  if (href.startsWith("/") && !href.startsWith("//")) return "site";
  if (/^(https?:|mailto:)/i.test(href)) return "out";
  return "none";
}

function Inline({ tokens }: { tokens: readonly Token[] | undefined }): ReactNode {
  if (!tokens) return null;
  return tokens.map((t, i) => {
    switch (t.type) {
      case "text": {
        const x = t as Tokens.Text;
        return x.tokens ? <Inline key={i} tokens={x.tokens} /> : decode(x.text);
      }
      case "escape":
        return (t as Tokens.Escape).text;
      case "strong":
        return (
          <strong key={i} className="font-bold text-fg">
            <Inline tokens={(t as Tokens.Strong).tokens} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inline tokens={(t as Tokens.Em).tokens} />
          </em>
        );
      case "del":
        return (
          <del key={i} className="text-fg-2">
            <Inline tokens={(t as Tokens.Del).tokens} />
          </del>
        );
      case "codespan":
        return (
          <code key={i} className="bg-raised px-[0.36em] py-[0.14em] font-mono text-[0.86em] [overflow-wrap:anywhere]">
            {(t as Tokens.Codespan).text}
          </code>
        );
      case "br":
        return <br key={i} />;
      case "link": {
        const l = t as Tokens.Link;
        const kind = linkKind(l.href);
        // (an address written out as its own text is one long word: let it break)
        const long = plain(l.tokens).length > 40 && !plain(l.tokens).includes(" ");
        const cls = cx("ulink text-fg", long && "[overflow-wrap:anywhere]");
        if (kind === "none") return <Inline key={i} tokens={l.tokens} />;
        if (kind === "site")
          return (
            <Link key={i} href={l.href} className={cls}>
              <Inline tokens={l.tokens} />
            </Link>
          );
        if (kind === "hash")
          return (
            <a key={i} href={l.href} className={cls}>
              <Inline tokens={l.tokens} />
            </a>
          );
        return (
          <a key={i} href={l.href} target="_blank" rel="noreferrer" className={cls}>
            <Inline tokens={l.tokens} />
            <Arrow out className="ml-[0.28em] inline-block size-[0.62em] shrink-0 align-baseline" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        );
      }
      case "image":
        // (pictures are not part of these docs: what the picture was said to show is)
        return decode((t as Tokens.Image).text);
      case "html":
        return (t as Tokens.HTML).raw;
      case "checkbox":
        return null; // (drawn by its list item)
      default:
        return "tokens" in t && t.tokens ? (
          <Inline key={i} tokens={t.tokens} />
        ) : "text" in t && typeof t.text === "string" ? (
          decode(t.text)
        ) : (
          t.raw
        );
    }
  });
}

function Heading({ t, ids }: { t: Tokens.Heading; ids: Ids }) {
  const id = ids.get(t);
  const level = Math.min(4, Math.max(2, t.depth));
  const body = <Inline tokens={t.tokens} />;
  // (a quiet "#" after a section's heading: the link to it)
  const anchor = id && level <= 3 && (
    <a
      href={`#${id}`}
      aria-label={`Link to “${plain(t.tokens)}”`}
      className="ml-2.5 font-normal text-fg-3 transition-colors duration-150 ease-out hover:text-fg"
    >
      #
    </a>
  );
  const scroll = "scroll-mt-[calc(var(--header-h)+28px)]";
  if (level === 2)
    return (
      <h2
        id={id}
        className={cx("mb-4 mt-12 text-[22px] font-medium leading-[1.25] tracking-[-0.018em] text-fg", scroll)}
      >
        {body}
        {anchor}
      </h2>
    );
  if (level === 3)
    return (
      <h3 id={id} className={cx("mb-3 mt-9 text-[18px] font-medium leading-[1.3] tracking-[-0.012em] text-fg", scroll)}>
        {body}
        {anchor}
      </h3>
    );
  return (
    <h4 id={id} className={cx("mb-2 mt-7 text-[16px] font-medium leading-[1.35] text-fg", scroll)}>
      {body}
    </h4>
  );
}

function Code({ t }: { t: Tokens.Code }) {
  const lang = (t.lang ?? "").trim().split(/\s+/)[0];
  return (
    <figure className="my-6 border border-rule bg-raised">
      <figcaption className="flex h-9 items-center justify-between gap-4 border-b border-rule pl-4 pr-1.5">
        <span className="label text-fg-2">{lang || "text"}</span>
        <CopyButton text={t.text} />
      </figcaption>
      {/* (a line height at which the lines of a drawn diagram still meet) */}
      <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-[1.5] text-fg [tab-size:2]">
        <code>{t.text}</code>
      </pre>
    </figure>
  );
}

function Table({ t }: { t: Tokens.Table }) {
  const cols = t.header.length;
  return (
    // (a wide table scrolls sideways inside its own box; the page never does. The box is positioned, so the hidden
    //  words of a link in a cell ("opens in a new tab") are clipped with the table and do not widen the page)
    <div
      className="relative my-6 overflow-x-auto border border-rule"
      tabIndex={cols > 2 ? 0 : undefined}
      role={cols > 2 ? "group" : undefined}
      aria-label={cols > 2 ? "Table, scrolls sideways" : undefined}
    >
      <table
        className="w-full border-collapse text-left text-[14.5px] leading-[1.55]"
        style={cols > 2 ? { minWidth: `${Math.min(cols * 8.5, 46)}rem` } : undefined}
      >
        <thead>
          <tr>
            {t.header.map((c, i) => (
              <th
                key={i}
                scope="col"
                className="border-b border-rule bg-raised px-4 py-3 align-bottom font-medium text-fg"
                style={c.align ? { textAlign: c.align } : undefined}
              >
                <Inline tokens={c.tokens} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r, k) => (
            <tr key={k} className="border-b border-rule last:border-b-0">
              {r.map((c, i) => (
                <td
                  key={i}
                  className="px-4 py-3 align-top text-fg"
                  style={c.align ? { textAlign: c.align } : undefined}
                >
                  <Inline tokens={c.tokens} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function List({ t, ids }: { t: Tokens.List; ids: Ids }) {
  const inner = "[&>ol]:my-2 [&>p]:my-2 [&>ul]:my-2";
  const items = t.items.map((it, i) =>
    it.task ? (
      // a task: its square stands where the bullet would. Done: a solid square; still to do: a hollow one.
      <li key={i} className="-ml-6 flex list-none gap-[0.72em]">
        <span
          aria-hidden
          className={cx(
            "ml-[0.3em] mt-[0.55em] size-[0.62em] shrink-0",
            it.checked ? "bg-fg" : "border-[1.5px] border-fg",
          )}
        />
        <span className="sr-only">{it.checked ? "Done: " : "To do: "}</span>
        <div className={cx("min-w-0 flex-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", inner)}>
          <Blocks tokens={it.tokens} ids={ids} tight={!it.loose} />
        </div>
      </li>
    ) : (
      <li key={i} className={inner}>
        <Blocks tokens={it.tokens} ids={ids} tight={!it.loose} />
      </li>
    ),
  );
  const cls = cx("my-4 flex flex-col gap-2 pl-6 marker:text-fg-3", t.ordered ? "list-decimal" : "list-disc");
  return t.ordered ? (
    <ol className={cls} start={typeof t.start === "number" && t.start !== 1 ? t.start : undefined}>
      {items}
    </ol>
  ) : (
    <ul className={cls}>{items}</ul>
  );
}

/** block tokens, in order. `tight`: inside a list item whose lines are not paragraphs. */
function Blocks({ tokens, ids, tight = false }: { tokens: readonly Token[]; ids: Ids; tight?: boolean }): ReactNode {
  return tokens.map((t, i) => {
    switch (t.type) {
      case "space":
      case "def":
      case "checkbox":
        return null;
      case "heading":
        return <Heading key={i} t={t as Tokens.Heading} ids={ids} />;
      case "paragraph":
        return (
          <p key={i} className="my-4">
            <Inline tokens={(t as Tokens.Paragraph).tokens} />
          </p>
        );
      case "text": {
        // (a list item's own line)
        const x = t as Tokens.Text;
        const inner = x.tokens ? <Inline tokens={x.tokens} /> : decode(x.text);
        return tight ? <span key={i}>{inner}</span> : <p key={i}>{inner}</p>;
      }
      case "code":
        return <Code key={i} t={t as Tokens.Code} />;
      case "blockquote":
        return (
          <blockquote
            key={i}
            className="my-6 border-l-2 border-fg py-0.5 pl-5 text-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&>p]:my-2.5"
          >
            <Blocks tokens={(t as Tokens.Blockquote).tokens} ids={ids} />
          </blockquote>
        );
      case "list":
        return <List key={i} t={t as Tokens.List} ids={ids} />;
      case "table":
        return <Table key={i} t={t as Tokens.Table} />;
      case "hr":
        return <hr key={i} className="my-10 h-px bg-rule" />;
      case "html":
        // (HTML is not part of these docs: it is shown as written, never run)
        return (
          <p key={i} className="my-4 whitespace-pre-wrap font-mono text-[13px] leading-[1.6] text-fg-2">
            {(t as Tokens.HTML).raw.trim()}
          </p>
        );
      default:
        return (
          <p key={i} className="my-4">
            {"tokens" in t && t.tokens ? <Inline tokens={t.tokens} /> : t.raw}
          </p>
        );
    }
  });
}

/** The body of a page. */
export function Markdown({ outline, className }: { outline: Outline; className?: string }) {
  return (
    <div className={cx("text-[16px] leading-[1.72] text-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}>
      <Blocks tokens={outline.tokens} ids={outline.ids} />
    </div>
  );
}
