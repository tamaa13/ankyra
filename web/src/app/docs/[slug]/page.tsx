import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyButton } from "@/components/docs/CopyButton";
import { Markdown } from "@/components/docs/Markdown";
import { Toc } from "@/components/docs/Toc";
import { Arrow } from "@/components/ui";
import { findDoc, loadDocs } from "@/lib/docs/load";
import { neighbours, outline, toMarkdown, type DocMeta } from "@/lib/docs/parse";
import { preview } from "@/lib/siteMeta";
import { BRAND } from "@/lib/brand";

type Props = { params: Promise<{ slug: string }> };

// every page is generated when the site is built; an address that names no page is a 404
export const dynamicParams = false;
export function generateStaticParams() {
  return loadDocs().map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const d = findDoc((await params).slug);
  // (a shared link to a page shows its own title and description, over the site's image)
  return d
    ? {
        title: d.title,
        description: d.description || undefined,
        ...preview(`${d.title} · ${BRAND}`, d.description || undefined, `/docs/${d.slug}`),
      }
    : {};
}

export default async function DocPage({ params }: Props) {
  const { slug } = await params;
  const doc = findDoc(slug);
  if (!doc) notFound();
  const o = outline(doc.body);
  const { prev, next } = neighbours(loadDocs(), slug);
  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_196px] xl:gap-x-[clamp(32px,3.6vw,56px)]">
      <article className="min-w-0 max-w-[772px] pb-24 pt-8 lg:pt-12">
        <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <h1 className="min-w-0 max-w-full font-display text-[clamp(2rem,1.55rem+1.25vw,2.6rem)] font-normal leading-[1.12] tracking-[-0.012em] text-fg">
            {doc.title}
          </h1>
          <CopyButton boxed label="Copy page" text={toMarkdown(doc)} className="mt-1" />
        </header>
        {doc.description && (
          <p className="mt-4 max-w-[64ch] text-[clamp(1.0625rem,1rem+0.32vw,1.22rem)] leading-[1.5] tracking-[-0.006em] text-fg-2">
            {doc.description}
          </p>
        )}
        <Markdown outline={o} className="mt-9" />

        <footer className="mt-16 border-t border-rule pt-6">
          <div className="flex flex-wrap items-baseline gap-x-7 gap-y-2 text-[14px]">
            {/* (a plain address, not a client-side link: it is a text file, not a page) */}
            <a href={`/docs/${doc.slug}/raw`} className="ulink text-fg-2 hover:text-fg">
              View as Markdown
            </a>
          </div>
          {doc.code.length > 0 && (
            <div className="mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
              <span className="text-[14px] text-fg-2">In the code</span>
              {doc.code.map((c) => (
                <code key={c} className="font-mono text-[13px] text-fg [overflow-wrap:anywhere]">
                  {c}
                </code>
              ))}
            </div>
          )}
          {(prev || next) && (
            <nav aria-label="Previous and next page" className="mt-9 grid gap-3 sm:grid-cols-2">
              {prev ? <Turn to={prev} back /> : <span className="max-sm:hidden" />}
              {next && <Turn to={next} />}
            </nav>
          )}
        </footer>
      </article>
      {o.headings.length >= 2 && (
        <aside className="max-xl:hidden">
          <div className="sticky top-[calc(var(--header-h)+1px)] max-h-[calc(100dvh-var(--header-h)-1px)] overflow-y-auto overscroll-contain pb-10 pt-[3.35rem] [scrollbar-width:thin]">
            <Toc headings={o.headings} />
          </div>
        </aside>
      )}
    </div>
  );
}

/** the page before, or the page after: a hairline box with its name */
function Turn({ to, back = false }: { to: DocMeta; back?: boolean }) {
  return (
    <Link
      href={`/docs/${to.slug}`}
      className={`group flex flex-col gap-2 border border-rule px-5 py-4 transition-colors duration-150 ease-out hover:border-fg active:bg-press ${back ? "" : "items-end text-right"}`}
    >
      <span className="inline-flex items-center gap-2.5 text-[14px] text-fg-2">
        {back && <Arrow className="nudge-back inline-block size-[10px] rotate-180" />}
        {back ? "Previous" : "Next"}
        {!back && <Arrow className="nudge inline-block size-[10px]" />}
      </span>
      <span className="text-[16px] font-medium leading-snug tracking-[-0.01em] text-fg">{to.title}</span>
    </Link>
  );
}
