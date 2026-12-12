// Light or dark, for the whole site. One choice, kept in this browser (localStorage "ankyra-theme") and applied to
// <html> as data-theme="dark" (absent: light). Until the visitor chooses:
//   the app (Trade, Markets, Portfolio) follows the system's light or dark
//   the landing and the docs are light (the hero is designed on paper)
// The same rule is applied twice: before the first paint, by THEME_SCRIPT in the document's head (app/layout.tsx),
// and by the toggle when a page of the other kind is reached without loading the document
// (components/site/ThemeToggle.tsx).

export const THEME_KEY = "ankyra-theme";
export type Theme = "light" | "dark";

/** where the app's pages live */
const APP_ROOTS = ["/trade", "/markets", "/portfolio"] as const;
export const isAppPath = (path: string) => APP_ROOTS.some((r) => path === r || path.startsWith(r + "/"));

export function resolveTheme(v: { stored: string | null; app: boolean; systemDark: boolean }): Theme {
  if (v.stored === "light" || v.stored === "dark") return v.stored;
  return v.app && v.systemDark ? "dark" : "light";
}

/** before anything is painted. Plain ES5, it runs ahead of everything. */
export const THEME_SCRIPT = `try{var d=document.documentElement,t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t!=="light"&&t!=="dark"){var p=location.pathname,k=${JSON.stringify(APP_ROOTS)},a=false;for(var i=0;i<k.length;i++)if(p===k[i]||p.indexOf(k[i]+"/")===0)a=true;t=a&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}if(t==="dark")d.dataset.theme="dark"}catch(e){}`;
