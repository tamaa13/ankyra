"use client";
// For a visitor who is not signed in: one slim line across the very top of the app, above the header, saying where
// this runs and what it costs (nothing), with the way in. It scrolls away with the page; the header under it stays.
// It can be put away for the rest of the tab's life. The line is true for each build.
//
// It is always in the page's markup, so it is there from the first paint and nothing moves afterwards. Whether it
// shows is said on <html> (data-banner="off", lib/banner.ts): before the first paint by the script in the document's
// head, and from here once the session has spoken. Folding it away later (signing in, closing it) is eased, and the
// header rides up with it.
import { useLayoutEffect } from "react";
import { BANNER_KEY, SESSION_SIGNS, bannerOff } from "@/lib/banner";
import { CLIENT_MODE } from "@/lib/client/mode";
import { PRIVY, requestSignIn, useSession } from "@/lib/session";
import { BRAND } from "@/lib/brand";

function apply(status: "loading" | "out" | "in") {
  let away = false;
  let signs = false;
  try {
    away = sessionStorage.getItem(BANNER_KEY) === "1";
    signs = SESSION_SIGNS.some((k) => !!localStorage.getItem(k));
  } catch {}
  const root = document.documentElement;
  if (bannerOff({ away, signs, status })) root.dataset.banner = "off";
  else delete root.dataset.banner;
}

export function SignedOutBanner() {
  const session = useSession();
  // (a layout effect: on a move between pages inside the app this runs before the new page is painted)
  useLayoutEffect(() => apply(session.status), [session.status]);

  // (a devnet build with no sign-in service has nothing to offer here: the line alone would be noise)
  const canSignIn = CLIENT_MODE !== "devnet" || PRIVY;
  if (!canSignIn) return null;

  return (
    <div className="grid grid-rows-[1fr] transition-[grid-template-rows,visibility] duration-200 ease-out motion-reduce:transition-none [html[data-banner=off]_&]:invisible [html[data-banner=off]_&]:grid-rows-[0fr]">
      <div className="min-h-0 overflow-hidden">
        <div className="border-b border-rule bg-raised">
          <div className="wrap flex items-center gap-4 py-2 text-[13px] leading-snug">
            <p className="min-w-0 flex-1 text-fg-2 sm:text-center">
              {CLIENT_MODE === "devnet"
                ? `${BRAND} runs on Solana devnet with test USDC.`
                : "Nothing here is real money: the market and your account are simulated in this browser."}{" "}
              <button type="button" onClick={requestSignIn} className="ulink font-medium text-fg">
                Sign in to start
              </button>
            </p>
            <button
              type="button"
              aria-label="Hide this line"
              onClick={() => {
                try {
                  sessionStorage.setItem(BANNER_KEY, "1");
                } catch {}
                // (said on the page at once: a browser that refuses storage still gets it out of the way)
                document.documentElement.dataset.banner = "off";
              }}
              className="-m-2 shrink-0 p-2 text-fg-2 transition-colors duration-150 ease-out hover:text-fg"
            >
              <svg
                aria-hidden
                viewBox="0 0 12 12"
                className="size-[11px]"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
              >
                <path d="M1.5 1.5l9 9M10.5 1.5l-9 9" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
