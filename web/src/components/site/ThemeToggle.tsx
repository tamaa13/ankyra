"use client";
// Light or dark, for the whole site: the landing, the docs and the app. The choice is kept in this browser; the
// script in app/layout.tsx applies it before first paint (lib/theme.ts has the rule: until the visitor chooses, the
// app follows the system and the landing and the docs are light). Both icons are in the markup and CSS shows one, so
// the server and the browser render the same thing whatever the theme.
//
// It also keeps the theme right where the head script cannot: on a move between the app and the rest of the site
// that does not load the document, and when the system itself changes between light and dark while an app page is
// open and nothing has been chosen.
import { useLayoutEffect } from "react";
import { THEME_KEY, resolveTheme } from "@/lib/theme";

function stored(): string | null {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}
function apply(dark: boolean) {
  const root = document.documentElement;
  if (dark) root.dataset.theme = "dark";
  else delete root.dataset.theme;
}

/** `app`: this page is one of the app's (it follows the system until the visitor chooses) */
export function ThemeToggle({ app = false, className }: { app?: boolean; className?: string }) {
  useLayoutEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => apply(resolveTheme({ stored: stored(), app, systemDark: system.matches }) === "dark");
    sync();
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, [app]);

  const flip = () => {
    const dark = document.documentElement.dataset.theme !== "dark";
    apply(dark);
    try {
      localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {}
  };
  return (
    <button
      type="button"
      onClick={flip}
      aria-label="Switch between light and dark"
      title="Light or dark"
      className={`inline-flex size-9 items-center justify-center text-fg-2 transition-colors duration-150 ease-out hover:text-fg ${className ?? ""}`}
    >
      {/* a moon while it is light, a sun while it is dark */}
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="size-4 dark:hidden"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      >
        <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" />
      </svg>
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="hidden size-4 dark:block"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="square"
      >
        <circle cx="8" cy="8" r="2.9" />
        <path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1" />
      </svg>
    </button>
  );
}
