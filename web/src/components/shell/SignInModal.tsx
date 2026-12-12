"use client";
// The one place to sign in: our own modal over a blurred page, opened by requestSignIn() from anywhere in the app
// (the header, a ticket's button, Portfolio, the banner for signed-out visitors). No screen of the sign-in service is
// shown: its flows run on its headless hooks (SignInPrivy.tsx).
//   deployed build (devnet, an app id)   Google, an email code, or a browser wallet
//   devnet with no app id                says sign-in is not set up; nothing else
//   the other build (simulated venue)    an email field and one button that starts a practice account in this browser
// A test wallet (a devnet keypair kept in the browser) is offered on devnet only when the page's address carries
// ?testwallet=1: it is for scripted end-to-end runs and is not something a visitor sees.
// It is a dialog: labelled by its title, focus moves in and stays in (the page behind is inert), Escape and a click
// on the backdrop close it, focus goes back to what opened it, and the page behind does not scroll.

import { useCallback, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { CLIENT_MODE } from "@/lib/client/mode";
import { PRIVY, SIGN_IN_EVENT, signInPractice, signInTestWallet, testWalletOffered, useSession } from "@/lib/session";
import { validEmail } from "@/lib/signin";
import { Box, Field, Lede, NotNow, Problem, Small, Solid, Title, type BodyProps } from "./SignInParts";
import { CandleLoader } from "@/components/ui/Loading";

// The service's flows are only part of the devnet build with an app id. The condition is spelled out on the
// environment variables so the bundler drops the import, and the whole SDK, from the other build (as Providers.tsx).
/* eslint-disable @typescript-eslint/no-require-imports */
const privy =
  process.env.NEXT_PUBLIC_ANKYRA_CLIENT === "devnet" && process.env.NEXT_PUBLIC_PRIVY_APP_ID
    ? (require("./SignInPrivy") as typeof import("./SignInPrivy"))
    : null;
/* eslint-enable @typescript-eslint/no-require-imports */
const PrivyBody: ComponentType<BodyProps> | null = privy ? privy.SignInPrivy : null;
const OAuthReturn: ComponentType<{ onProblem: (text: string) => void }> | null = privy ? privy.OAuthReturn : null;

export function SignInModal() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [offerTestWallet, setOfferTestWallet] = useState(false);
  /** what had focus when the modal was asked for: focus goes back there */
  const opener = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setNotice(null);
    const back = opener.current;
    opener.current = null;
    // (after the page behind is no longer inert)
    if (back) requestAnimationFrame(() => document.contains(back) && back.focus());
  }, []);

  useEffect(() => {
    const ask = () => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOfferTestWallet(testWalletOffered());
      setOpen(true);
    };
    window.addEventListener(SIGN_IN_EVENT, ask);
    // (a scripted run opens its first page with ?testwallet=1: remember it for the tab before any link drops it)
    testWalletOffered();
    return () => window.removeEventListener(SIGN_IN_EVENT, ask);
  }, []);

  // signed in, by whichever way: the modal has done its work
  useEffect(() => {
    if (open && session.status === "in") close();
  }, [open, session.status, close]);

  const problem = useCallback((text: string) => {
    setNotice(text);
    setOfferTestWallet(testWalletOffered());
    setOpen(true);
  }, []);

  const Body = PrivyBody ?? (CLIENT_MODE === "devnet" ? NotSetUp : Practice);
  return (
    <>
      {OAuthReturn && PRIVY && <OAuthReturn onProblem={problem} />}
      {open && session.status !== "in" && (
        <Dialog onClose={close}>
          {(titleId) => <Body titleId={titleId} notice={notice} offerTestWallet={offerTestWallet} onClose={close} />}
        </Dialog>
      )}
    </>
  );
}

/** the frame: backdrop, box, focus, keys */
function Dialog({ onClose, children }: { onClose: () => void; children: (titleId: string) => ReactNode }) {
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    const me = root.current;
    if (!el || !me) return;
    // the page behind: not reachable by keyboard, pointer or screen reader while the modal is up, and it does not scroll
    const behind = [...(me.parentElement?.children ?? [])].filter(
      (n): n is HTMLElement => n instanceof HTMLElement && n !== me && !n.inert,
    );
    behind.forEach((n) => (n.inert = true));
    const page = document.documentElement;
    const overflow = page.style.overflow;
    page.style.overflow = "hidden";
    el.focus();

    const focusable = () =>
      [
        ...el.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((n) => n.getClientRects().length > 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      // (Tab goes round inside the box)
      const items = focusable();
      if (!items.length) return e.preventDefault();
      const at = document.activeElement;
      if (e.shiftKey && (at === items[0] || at === el)) {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (!e.shiftKey && at === items[items.length - 1]) {
        e.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      behind.forEach((n) => (n.inert = false));
      page.style.overflow = overflow;
    };
  }, [onClose]);

  return (
    <div ref={root} className="fixed inset-0 z-[90] flex items-end justify-center sm:items-center sm:p-6">
      {/* the page shows through, blurred: the one place blur is used */}
      <div aria-hidden onClick={onClose} className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-[10px]" />
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="enter relative max-h-[100dvh] w-full overflow-y-auto overscroll-contain border border-rule-strong bg-bg px-5 pb-6 pt-6 outline-none max-sm:border-x-0 max-sm:border-b-0 sm:max-w-[460px] sm:px-7 sm:pb-7 sm:pt-7"
      >
        {children(titleId)}
      </div>
    </div>
  );
}

/** the build whose venue is simulated: a practice account, kept in this browser */
function Practice({ titleId, onClose }: BodyProps) {
  const [email, setEmail] = useState("");
  const [trouble, setTrouble] = useState<string | null>(null);
  return (
    <>
      <Title id={titleId} />
      <Lede>
        Nothing to install. In this build the market and your account are simulated in this browser, and nothing is sent
        to Solana.
      </Lede>
      <form
        noValidate
        className="mt-6 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const to = email.trim();
          // (the address only labels the account, so it may be left empty; a wrong one is still worth saying)
          if (to && !validEmail(to)) return setTrouble("That does not look like an email address.");
          signInPractice(to);
        }}
      >
        <Field
          id="signin-email"
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="you@example.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setTrouble(null);
          }}
        />
        <Problem>{trouble}</Problem>
        <Solid type="submit">Start a practice account</Solid>
      </form>
      <NotNow onClose={onClose} />
      <Small>Your email is not sent anywhere. It only names the practice account in this browser.</Small>
    </>
  );
}

/** devnet with no sign-in service configured */
function NotSetUp({ titleId, offerTestWallet, onClose }: BodyProps) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Title id={titleId} />
      <Lede>
        Sign-in is not set up on this build: it was started without a sign-in service. The pages still show the live
        market on devnet.
      </Lede>
      {offerTestWallet && (
        <div className="mt-6">
          <Box
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void signInTestWallet().finally(() => setBusy(false));
            }}
          >
            {busy ? (
              <>
                Making a test wallet
                <CandleLoader label={null} size={12} className="ml-2" />
              </>
            ) : (
              "Use a test wallet kept in this browser"
            )}
          </Box>
        </div>
      )}
      <NotNow onClose={onClose} />
    </>
  );
}
