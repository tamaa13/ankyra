"use client";
// The sign-in modal's body on the deployed build: Google, an email code, or a browser wallet, all through Privy's
// headless hooks, with no Privy screen in between. Loaded only in the devnet build with an app id (SignInModal.tsx
// requires it the way Providers.tsx requires the provider), so the SDK stays out of the other build.
//   Google   useLoginWithOAuth().initOAuth: the page leaves for Google and comes back signed in
//   email    useLoginWithEmail(): sendCode, then loginWithCode (five tries per code)
//   wallet   the wallets that have announced themselves to the page (lib/standardWallets.ts: the Wallet Standard's
//            own handshake, known at once). Everything asked of a wallet is asked of that object, the page's own
//            reference to it: connect (silent when the site is already trusted), then sign the sign-in message.
//            The sign-in service is used for two things only: the message, which carries its nonce
//            (generateSiwsMessage), and taking the signature (loginWithSiws). Its own list of wallets
//            (useStandardWallets) is not used: it holds the same objects but arrives seconds later.
//            The message names a network, and Phantom refuses, without asking its owner, a message that names
//            another network than the wallet is on. So the wallet is asked with the message for mainnet first (an
//            ordinary wallet is on mainnet, whatever this app runs on), and only if it refuses that unasked with
//            devnet's, then testnet's. If it refuses them all and offers solana:signIn, it is asked that way last:
//            the wallet then writes the message itself from the same fields.
//            Phantom and Solflare are named whether or not they are here: a wallet that is here connects; one that
//            is not is a link to where it is had (on a computer) or a link that opens this page inside its app (on
//            a phone). While a wallet has been asked and has not answered, the panel says what it is waiting for and
//            lets the visitor stop waiting. A failure is said in a plain sentence with the wallet's own words under
//            it as Details (and in the console), so a report from a real browser says what happened.
//            (lib/signin.ts has the rows, the links, the choice of account and the sentences, tested.)
// Once Privy says the user is in, PrivySession.tsx reports it to lib/session and the modal closes itself.

import { useLoginWithEmail, useLoginWithOAuth, useLoginWithSiws, usePrivy } from "@privy-io/react-auth";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Arrow } from "@/components/ui";
import { signInTestWallet } from "@/lib/session";
import {
  RefusedUnasked,
  SIGN_IN_CHAINS,
  cleanCode,
  errorDetails,
  explainSignIn,
  looksLikePhone,
  pageToOpen,
  signWithFirstAccepted,
  siwsInput,
  solanaAccount,
  testModeHint,
  toBase64,
  validEmail,
  walletRows,
  type SignInStep,
  type SiwsInput,
  type WalletMoment,
} from "@/lib/signin";
import { announcedWallets, noWallets, subscribeWallets, type AnnouncedWallet } from "@/lib/standardWallets";
import {
  Box,
  Field,
  GoogleMark,
  Lede,
  NotNow,
  Or,
  Problem,
  Quiet,
  Small,
  Solid,
  Title,
  type BodyProps,
} from "./SignInParts";
import { CandleLoader } from "@/components/ui/Loading";

/** a button's words while what it started is on its way: the words, and the small candles in place of an ellipsis */
const waiting = (words: string) => (
  <>
    {words}
    <CandleLoader label={null} size={12} className="ml-2" />
  </>
);

/** seconds before another code may be asked for */
const AGAIN_AFTER = 20;

type Busy = null | "google" | "send" | "again" | "code" | "test" | { wallet: string };

// A wallet, as far as signing in needs one: the Wallet Standard's features this uses, read off the wallet each time
// they are needed (a wallet may hand out a new features object on every reading).
type Wallet = AnnouncedWallet;
type Account = Wallet["accounts"][number];
type Connecting = { connect(input?: { silent?: boolean }): Promise<{ accounts?: readonly Account[] } | undefined> };
type Signing = {
  signMessage(
    ...inputs: { account: Account; message: Uint8Array }[]
  ): Promise<readonly { signedMessage?: Uint8Array; signature: Uint8Array }[]>;
};
type SigningIn = {
  signIn(
    ...inputs: SiwsInput[]
  ): Promise<readonly { account?: Account; signedMessage: Uint8Array; signature: Uint8Array }[]>;
};
const feature = <T,>(w: Wallet, key: string) => (w.features ? (w.features[key] as T | undefined) : undefined);
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
/** `detail`: what the error itself said, shown small under the sentence (a wallet's failures only) */
type Trouble = { at: "google" | "email" | "code" | "wallet"; text: string; detail?: string } | null;

export function SignInPrivy({ titleId, notice, offerTestWallet, onClose }: BodyProps) {
  const [step, setStep] = useState<"start" | "code">("start");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [trouble, setTrouble] = useState<Trouble>(notice ? { at: "google", text: notice } : null);
  const [showWallets, setShowWallets] = useState(false);
  // signed in: Privy is making or finding the wallet, and the modal closes when the session has it
  const [done, setDone] = useState(false);
  const [wait, setWait] = useState(0);
  // set at the click itself, before React re-renders a disabled button: a double click cannot send twice
  const acting = useRef(false);
  // which attempt is the current one: an attempt the visitor stopped waiting for is no longer it, and whatever it
  // comes back with later is ignored
  const attempt = useRef(0);
  // what a wallet has been asked for and not yet answered
  const [asking, setAsking] = useState<WalletMoment["during"]>("connect");
  const codeBox = useRef<HTMLInputElement>(null);

  // (nothing can be started before the sign-in service has loaded: a second or so after the page)
  const { ready } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail();
  const { initOAuth } = useLoginWithOAuth();
  const { generateSiwsMessage, loginWithSiws } = useLoginWithSiws();
  // the wallets in this browser: the ones the page has heard from itself, known at once. They are the page's own
  // references, and everything asked of a wallet goes to them.
  const wallets = useSyncExternalStore(subscribeWallets, announcedWallets, noWallets);
  // (this body is only ever drawn in the browser, after a click: the page's own address and device can be read)
  const [here] = useState(() => ({
    phone: looksLikePhone(navigator.userAgent, navigator.maxTouchPoints || 0),
    page: pageToOpen(window.location),
    origin: window.location.origin,
  }));
  const rows = walletRows(wallets, here);

  // the seconds until another code may be asked for
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (step === "code") codeBox.current?.focus();
  }, [step]);
  // the dialog was closed while a wallet was still being waited for: that attempt is over, and when the wallet does
  // answer it is asked for nothing more (no sign-in message appears in it after the dialog has gone)
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  /**
   * One thing at a time. `act` is told when it is no longer the current attempt (the visitor stopped waiting for it).
   * `who`, for a wallet: which one and what it was being asked for, and `also`: anything already tried that failed.
   * A wallet's failure is said with what the error itself said under it, and the same goes to the console.
   */
  const run = async (
    what: Exclude<Busy, null>,
    at: NonNullable<Trouble>["at"],
    during: SignInStep,
    act: (gone: () => boolean) => Promise<void>,
    keepBusy = false,
    who?: () => WalletMoment & { also?: string },
  ) => {
    if (acting.current) return;
    const mine = ++attempt.current;
    const gone = () => mine !== attempt.current;
    acting.current = true;
    setTrouble(null);
    setBusy(what);
    let failed = false;
    try {
      await act(gone);
    } catch (e) {
      if (gone()) return;
      failed = true;
      const w = who?.();
      const detail = w
        ? [
            w.also,
            `while asked to ${w.during === "service" ? "sign in (the sign-in service)" : w.during}: ${errorDetails(e)}`,
          ]
            .filter(Boolean)
            .join(" · ")
        : undefined;
      if (w) console.warn(`[ankyra sign-in] ${w.wallet}: ${detail}`);
      setTrouble({ at, text: explainSignIn(e, during, w), detail });
    } finally {
      if (!gone()) {
        acting.current = false;
        if (failed || !keepBusy) setBusy(null);
      }
    }
  };
  /** a wallet was asked and has not answered: give the modal back. Its answer, if one ever comes, is ignored. */
  const stopWaiting = () => {
    attempt.current += 1;
    acting.current = false;
    setBusy(null);
    setTrouble(null);
  };

  // (the page leaves for Google: the button stays busy until it does)
  const google = () => run("google", "google", "google", () => initOAuth({ provider: "google" }), true);

  const send = (again: boolean) => {
    const to = email.trim();
    if (!validEmail(to)) return setTrouble({ at: "email", text: "That does not look like an email address." });
    void run(again ? "again" : "send", again ? "code" : "email", "send", async () => {
      await sendCode({ email: to });
      setCode("");
      setStep("code");
      setWait(AGAIN_AFTER);
    });
  };

  const check = () => {
    if (code.length < 6) return setTrouble({ at: "code", text: "The code has six digits." });
    void run(
      "code",
      "code",
      "code",
      async () => {
        await loginWithCode({ code });
        setDone(true);
      },
      true,
    );
  };

  const connect = (w: Wallet, name: string) => {
    // what the wallet is being asked for at this moment: said while it is awaited, and read if it fails
    let during: WalletMoment["during"] = "connect";
    // what the wallet refused on the way (a network's message, unasked), kept for the Details line if it all fails
    let also: string | undefined;
    const now = (d: WalletMoment["during"]) => {
      during = d;
      setAsking(d);
    };
    now("connect");
    return run(
      { wallet: name },
      "wallet",
      "wallet",
      async (gone) => {
        const connecting = feature<Connecting>(w, "standard:connect");
        if (!connecting || !feature<Signing>(w, "solana:signMessage")) throw new Error("not supported");
        // 1. connect. A site the wallet already trusts is connected without a window; either way the wallet's own
        //    list of accounts afterwards is what it will sign with.
        const answer = await connecting.connect();
        // (the visitor stopped waiting: the wallet is asked for nothing more)
        if (gone()) return;
        const shared = [...(w.accounts ?? []), ...(answer?.accounts ?? [])];
        const account = solanaAccount(shared);
        if (!account) throw new Error(shared.length ? "no Solana account" : "the wallet shared no account");
        // 2 and 3. The message to sign, which the sign-in service writes with its nonce in it, and the wallet's
        //    signature of it: that signature is the sign-in (no transaction, no fee). The message names a network,
        //    and Phantom refuses, without asking, one that names another network than the wallet is on. So the
        //    wallet is asked with mainnet's message first, which every ordinary wallet shows, and only when it
        //    refuses that unasked (its test mode is on) with devnet's, then testnet's (lib/signin.ts, SIGN_IN_CHAINS).
        let signedText = "";
        let signature: Uint8Array | undefined;
        const refusedFor: string[] = [];
        const signOne = async (message: string) => {
          const bytes = new TextEncoder().encode(message);
          const [signed] =
            (await feature<Signing>(w, "solana:signMessage")!.signMessage({ account, message: bytes })) ?? [];
          if (!signed?.signature) throw new Error("the wallet returned no signature");
          // (a wallet says which bytes it signed: if they are not the ones it was given, they are what was signed)
          return {
            signature: signed.signature,
            text:
              signed.signedMessage && !sameBytes(signed.signedMessage, bytes)
                ? new TextDecoder().decode(signed.signedMessage)
                : message,
          };
        };
        try {
          const got = await signWithFirstAccepted(
            SIGN_IN_CHAINS,
            async (chain) => {
              now("service");
              const message = await generateSiwsMessage({ address: account.address, chain });
              now("sign");
              return message;
            },
            signOne,
            {
              now: () => performance.now(),
              gone,
              refused: (chain, e) => {
                refusedFor.push(chain.replace("solana:", ""));
                also = `signMessage was refused unasked for ${refusedFor.join(", ")}: ${errorDetails(e)}`;
                console.warn(`[ankyra sign-in] ${name}: ${also}`);
              },
            },
          );
          if (!got) return;
          signature = got.signed.signature;
          signedText = got.signed.text;
        } catch (e) {
          // Every network's message refused without its owner being asked. If the wallet can be asked the other
          // way, where it writes the message itself from the same fields (solana:signIn), that is tried last.
          if (!(e instanceof RefusedUnasked)) throw e;
          const signingIn = feature<SigningIn>(w, "solana:signIn");
          const fields = siwsInput(e.firstMessage);
          if (!signingIn || !fields) throw e.last;
          const [signed] = (await signingIn.signIn(fields)) ?? [];
          if (gone()) return;
          if (!signed?.signature || !signed.signedMessage) throw new Error("the wallet returned no signature");
          if (signed.account && signed.account.address !== account.address)
            throw new Error("signed with another account");
          signature = signed.signature;
          signedText = new TextDecoder().decode(signed.signedMessage);
        }
        if (gone()) return;
        // 4. the sign-in service checks the signature against the message and the address in it
        now("service");
        await loginWithSiws({
          message: signedText,
          signature: toBase64(signature!),
          walletClientType: w.name.toLowerCase(),
        });
        if (gone()) return;
        setDone(true);
      },
      true,
      () => ({ wallet: name, during, also }),
    );
  };

  const testWallet = () =>
    run("test", "wallet", "wallet", async () => {
      await signInTestWallet();
    });

  const idle = ready && busy === null && !done;
  const walletBusy = busy !== null && typeof busy === "object" ? busy.wallet : null;

  if (step === "code")
    return (
      <>
        <Title id={titleId} />
        <Lede>
          Enter the 6-digit code we sent to <span className="break-all text-fg">{email.trim()}</span>.
        </Lede>
        <form
          noValidate
          className="mt-6 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            check();
          }}
        >
          <Field
            inputRef={codeBox}
            id="signin-code"
            label="Code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            placeholder="000000"
            value={code}
            disabled={done}
            onChange={(e) => {
              setCode(cleanCode(e.target.value));
              if (trouble?.at === "code") setTrouble(null);
            }}
            className="tabular font-mono tracking-[0.3em]"
            aria-describedby={trouble?.at === "code" ? "signin-trouble" : undefined}
          />
          <span id="signin-trouble" className="empty:hidden">
            <Problem>{trouble?.at === "code" ? trouble.text : null}</Problem>
          </span>
          <Solid type="submit" disabled={!idle}>
            {done
              ? waiting("Signed in. Setting up your wallet")
              : busy === "code"
                ? waiting("Checking the code")
                : "Sign in"}
          </Solid>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <Quiet
              disabled={!idle}
              onClick={() => {
                setStep("start");
                setCode("");
                setTrouble(null);
              }}
            >
              Use another email
            </Quiet>
            <Quiet disabled={!idle || wait > 0} onClick={() => send(true)}>
              {busy === "again"
                ? waiting("Sending the code")
                : wait > 0
                  ? `Send the code again (in ${wait} s)`
                  : "Send the code again"}
            </Quiet>
          </div>
        </form>
        <NotNow onClose={onClose} />
        <Small>
          The code is good for a few minutes and for five tries. We use your email only to run your account.
        </Small>
      </>
    );

  return (
    <>
      <Title id={titleId} />
      <Lede>Nothing to install: we set up a Solana wallet for you and pay the network fees.</Lede>

      <div className="mt-6 flex flex-col gap-3">
        <Box onClick={google} disabled={!idle}>
          <GoogleMark />
          {busy === "google" ? waiting("Opening Google") : "Continue with Google"}
        </Box>
        <Problem>{trouble?.at === "google" ? trouble.text : null}</Problem>
      </div>

      <Or />

      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          send(false);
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
            if (trouble?.at === "email") setTrouble(null);
          }}
        />
        <Problem>{trouble?.at === "email" ? trouble.text : null}</Problem>
        <Solid type="submit" disabled={!idle}>
          {busy === "send" ? waiting("Sending the code") : "Email me a code"}
        </Solid>
      </form>

      <div className="mt-3 flex flex-col gap-3">
        {/* (while a wallet is being waited for the panel stays open: what it is waiting for, and the way back, are in it) */}
        <Box
          onClick={() => setShowWallets((v) => !v)}
          aria-expanded={showWallets}
          aria-controls="signin-wallets"
          disabled={!idle}
        >
          Connect a wallet
        </Box>
        {showWallets && (
          <div id="signin-wallets" className="flex flex-col gap-3">
            <ul className="border-t border-rule">
              {rows.map((r) => (
                <li key={r.name} className="border-b border-rule">
                  {r.kind === "connect" ? (
                    // a wallet that is here: the row signs in with it
                    <button
                      type="button"
                      disabled={!idle}
                      onClick={() => void connect(r.wallet, r.name)}
                      className="flex h-13 w-full items-center justify-between gap-4 px-1 text-left transition-colors duration-150 ease-out enabled:hover:bg-hover enabled:active:bg-press disabled:opacity-50"
                    >
                      <span className="text-[15px] font-medium text-fg">{r.name}</span>
                      <span className="text-[14px] text-fg-2">
                        {walletBusy === r.name ? (
                          <CandleLoader label={done ? "Signed in" : `Waiting for ${r.name}`} />
                        ) : (
                          "Connect"
                        )}
                      </span>
                    </button>
                  ) : r.kind === "get" ? (
                    // a computer without it: where it is had
                    <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 py-2">
                      <span className="text-[15px] text-fg">
                        <span className="font-medium">{r.name}</span>{" "}
                        <span className="text-[13px] text-fg-2">is not in this browser</span>
                      </span>
                      <a
                        href={r.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ulink inline-flex items-center gap-1.5 text-[14px] font-medium text-fg"
                      >
                        Get {r.name} <Arrow out className="inline-block size-[10px] shrink-0" />
                      </a>
                    </div>
                  ) : (
                    // a phone: this page, opened inside the wallet's own app (a link a person taps: the wallets'
                    // documentation says it is not for pasting into a browser, and it must not open a new tab)
                    <a
                      href={r.href}
                      rel="noopener noreferrer"
                      className="flex h-13 w-full items-center justify-between gap-4 px-1 transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
                    >
                      <span className="text-[15px] font-medium text-fg">Open in {r.name}</span>
                      <Arrow out className="inline-block size-[11px] shrink-0 text-fg-2" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
            {/* a wallet has been asked and has not answered: what it is waiting for, and the way back */}
            {walletBusy !== null && !done && (
              <div role="status" className="flex flex-col items-start gap-2">
                <p className="text-[14px] leading-snug text-fg">
                  {asking === "sign"
                    ? `${walletBusy} is asking you to sign the sign-in message. It is not a transaction and costs nothing.`
                    : asking === "service"
                      ? `${walletBusy} answered. Checking with the sign-in service.`
                      : here.phone
                        ? `${walletBusy} is asking to connect. Approve it there.`
                        : `${walletBusy} is asking to connect. Approve it in ${walletBusy}'s own window. If no window opened, click ${walletBusy} in the browser's toolbar: it may be waiting for you to unlock it.`}
                </p>
                {asking !== "service" && <Quiet onClick={stopWaiting}>Stop waiting</Quiet>}
              </div>
            )}
            {walletBusy === null && rows.some((r) => r.kind === "connect") && (
              <p className="text-[13px] leading-snug text-fg-2">
                The wallet asks you to sign a message. It is not a transaction and costs nothing.
              </p>
            )}
            {rows.some((r) => r.kind === "get") && (
              <p className="text-[13px] leading-snug text-fg-2">
                Phantom and Solflare are browser extensions. After installing one, reload this page and it is listed
                here, ready to connect.{" "}
                <Quiet className="!text-[13px]" onClick={() => window.location.reload()}>
                  Reload this page
                </Quiet>
              </p>
            )}
            {rows.some((r) => r.kind === "open") && (
              <p className="text-[13px] leading-snug text-fg-2">
                Each link opens this page inside that wallet&rsquo;s app, where the wallet can sign you in. The app has
                to be on this phone.
              </p>
            )}
            {/* a wallet that is here and works on mainnet unless switched (only Phantom is known to): one quiet line
                saying so before anything is signed. Not for Google or email, whose wallet shows no previews. */}
            {rows
              .filter((r) => r.kind === "connect")
              .map((r) => testModeHint(r.name))
              .filter((hint): hint is string => !!hint)
              .map((hint) => (
                <p key={hint} className="text-[13px] leading-snug text-fg-2">
                  {hint}
                </p>
              ))}
          </div>
        )}
        <Problem>{trouble?.at === "wallet" ? trouble.text : null}</Problem>
        {/* what the wallet's own error said, so that a report of this screen says what happened */}
        {trouble?.at === "wallet" && trouble.detail && (
          <p className="break-words font-mono text-[11px] leading-relaxed text-fg-3">Details: {trouble.detail}</p>
        )}
        {offerTestWallet && (
          <Box onClick={testWallet} disabled={!idle}>
            {busy === "test" ? waiting("Making a test wallet") : "Use a test wallet kept in this browser"}
          </Box>
        )}
      </div>

      <NotNow onClose={onClose} />
      <Small>We use your email only to run your account.</Small>
    </>
  );
}

/**
 * Always mounted (the modal is not, between openings): Google sends the visitor away and back, and when it comes back
 * with a problem there is no open modal to say so. This watches for that and asks the modal to open with the reason.
 */
export function OAuthReturn({ onProblem }: { onProblem: (text: string) => void }) {
  const { state } = useLoginWithOAuth();
  // (only a page that was opened by Google's way back: its address carries Privy's oauth parameters)
  const [returning] = useState(() => typeof window !== "undefined" && /[?&]privy_oauth_/.test(window.location.search));
  const told = useRef(false);
  useEffect(() => {
    if (!returning || told.current || state.status !== "error") return;
    told.current = true;
    onProblem(explainSignIn(state.error, "google"));
  }, [returning, state, onProblem]);
  return null;
}
