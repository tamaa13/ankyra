// The line at the very top of the app for a visitor who is not signed in (components/shell/SignedOutBanner.tsx):
// when it is shown. The same answer is given twice: before the first paint, by a script in the document's head
// (BANNER_SCRIPT, in app/layout.tsx), so the page never moves once it is drawn; and by the banner itself once the
// session has spoken. The answer goes on <html> as data-banner="off", and the banner's own style folds it away.

/** put away for the rest of the tab's life (sessionStorage) */
export const BANNER_KEY = "ankyra-signed-out-banner";
/** what a browser that has signed in before holds (localStorage): Privy's tokens, and this app's own sessions */
export const SESSION_SIGNS = [
  "privy:token",
  "privy:refresh_token",
  "ankyra-session-devnet-v1",
  "ankyra-session-v1",
] as const;

/**
 * Is the line off?
 *   away    the visitor closed it in this tab
 *   status  what the session says. While it is still finding out, a browser that shows signs of an earlier session
 *           is taken to be signed in (the line must not flash for someone who is)
 */
export function bannerOff(v: { away: boolean; signs: boolean; status: "loading" | "out" | "in" }): boolean {
  if (v.away || v.status === "in") return true;
  return v.status === "loading" && v.signs;
}

/** before the session exists: the same rule with status "loading". Plain ES5, it runs ahead of everything. */
export const BANNER_SCRIPT = `try{var off=sessionStorage.getItem(${JSON.stringify(BANNER_KEY)})==="1",k=${JSON.stringify(SESSION_SIGNS)};for(var i=0;i<k.length&&!off;i++)if(localStorage.getItem(k[i]))off=true;if(off)document.documentElement.dataset.banner="off"}catch(e){}`;
