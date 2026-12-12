import { notFound, redirect } from "next/navigation";
import { loadDocs } from "@/lib/docs/load";

/** /docs is its first page: the first group's first. */
export default function DocsHome() {
  const first = loadDocs()[0];
  if (!first) notFound();
  redirect(`/docs/${first.slug}`);
}
