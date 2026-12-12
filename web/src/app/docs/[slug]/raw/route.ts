// A docs page as the Markdown it was written in (its title and description on top): what "View as Markdown" opens,
// and what a program reading the docs can fetch. Generated with the site, like the pages.
import { findDoc, loadDocs } from "@/lib/docs/load";
import { toMarkdown } from "@/lib/docs/parse";

export const dynamic = "force-static";
export const dynamicParams = false;
export function generateStaticParams() {
  return loadDocs().map((d) => ({ slug: d.slug }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const doc = findDoc((await params).slug);
  if (!doc)
    return new Response("No such page.\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(toMarkdown(doc), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}
