// The sign-in modal's logic that needs no browser and no SDK: what a failure is called in plain words and what the
// error itself said (for the Details line), what counts as an email address and a code, which wallets are offered
// and what each one's row does (connect, get it, or open this page inside it), which of a wallet's accounts signs
// in, the sign-in message's fields, and when the hidden test-wallet button is allowed. Pure, so it is tested
// (signin.test.ts); the modal is components/shell/SignInModal.tsx.
import { BRAND } from "@/lib/brand";

/** which step failed: sending the code, checking it, Google, or a wallet */
export type SignInStep = "send" | "code" | "google" | "wallet";

type Loose = {
  privyErrorCode?: unknown;
  code?: unknown;
  status?: unknown;
  message?: unknown;
  name?: unknown;
  cause?: unknown;
};

/** the pieces of an error worth reading: Privy's own code if it has one, an HTTP status, and its words in lower case */
function read(e: unknown): { code: string; status: number; words: string } {
  const x = (e && typeof e === "object" ? e : {}) as Loose;
  const inner = (x.cause && typeof x.cause === "object" ? x.cause : {}) as Loose;
  // (the SDK's event callbacks hand over a bare code, "oauth_user_denied", in place of an error)
  const code =
    typeof e === "string" && /^[a-z0-9_]+$/i.test(e)
      ? e
      : [x.privyErrorCode, x.code, inner.privyErrorCode, inner.code].find(
          (c) => typeof c === "string" || typeof c === "number",
        );
  const status = [x.status, inner.status].find((s) => typeof s === "number") as number | undefined;
  const words = [typeof e === "string" ? e : "", x.message, x.name, inner.message]
    .filter((s): s is string => typeof s === "string")
    .join(" ");
  return {
    code: code === undefined ? "" : String(code).toLowerCase(),
    status: status ?? 0,
    words: words.toLowerCase(),
  };
}

/** for a wallet's failure: which wallet, and what it was being asked for when it failed */
export type WalletMoment = { wallet: string; during: "connect" | "sign" | "service" };

/**
 * A failed sign-in step, said plainly. Nothing technical is passed on: an error's own text is only read to tell the
 * cases apart. What was typed (an email, a code) is never repeated.
 */
export function explainSignIn(e: unknown, step: SignInStep, who?: WalletMoment): string {
  const { code, status, words } = read(e);
  const has = (...parts: string[]) => parts.some((p) => words.includes(p));

  // the same whatever the step
  if (code === "too_many_requests" || status === 429 || has("too many", "rate limit")) {
    return step === "code"
      ? "Too many tries with that code. Ask for a new one."
      : "Too many requests from here. Wait a minute, then try again.";
  }
  if (
    code === "client_request_timeout" ||
    has("failed to fetch", "networkerror", "network request failed", "load failed", "timed out", "timeout")
  ) {
    return "The sign-in service cannot be reached right now. Check the connection and try again.";
  }
  if (code === "max_accounts_reached")
    return "This build has reached its limit of accounts. Sign in with an account that already exists.";
  if (code === "allowlist_rejected") return "This account is not on the list for this build.";
  if (code === "session_storage_unavailable")
    return "This browser is blocking the storage sign-in needs. Leave private mode, or allow site data, and try again.";
  // (the sign-in service already holds a session for this browser: signing in again is refused)
  if (has("already authenticated", "already logged in")) return "This browser is already signed in. Reload the page.";

  if (step === "send") {
    if (code === "disallowed_plus_email") return "Addresses with a plus sign are not accepted. Use the plain address.";
    if (code === "disallowed_login_method") return "Email sign-in is not switched on for this build.";
    if (code === "invalid_data" || has("invalid email")) return "That does not look like an email address.";
    return "The code could not be sent. Check the address and try again.";
  }
  if (step === "code") {
    if (has("expired")) return "That code has expired. Ask for a new one.";
    if (
      code === "invalid_credentials" ||
      code === "invalid_data" ||
      status === 401 ||
      status === 400 ||
      has("invalid", "incorrect", "wrong")
    )
      return "That code is not right. Check the latest email and try again.";
    return "The code could not be checked. Try again, or ask for a new one.";
  }
  if (step === "google") {
    if (has("popup", "pop-up"))
      return "The browser blocked the Google window. Allow pop-ups for this site, or use email.";
    if (code === "oauth_user_denied" || code === "exited_auth_flow" || has("denied", "cancel", "closed"))
      return "Google sign-in was cancelled. Nothing changed.";
    if (code === "disallowed_login_method" || has("not allowed", "not enabled"))
      return "Google sign-in is not switched on for this build. Use email.";
    if (code === "oauth_account_suspended")
      return "Google says that account is suspended. Use another account, or email.";
    return "Google did not complete the sign-in. Try again, or use email.";
  }
  // A wallet. What its error says is all there is to go on. Phantom documents its codes
  // (https://docs.phantom.com/solana/errors): 4001 the user rejected the request, 4100 not authorized, -32002 its
  // approval window is already open for an earlier request, -32000 invalid input, -32603 something went wrong inside
  // it. There is no code for "locked": a locked wallet opens its own unlock window, and if that is closed the answer
  // is the same 4001 as a declined request. So a closed request is said as that, with unlocking as something to try,
  // and "locked" is only stated when the wallet's own words say it.
  const it = who?.wallet ?? "the wallet";
  const It = who?.wallet ?? "The wallet";
  // (the sign-in service's own refusal comes first: it is not the wallet's doing)
  if (code === "disallowed_login_method" || has("not allowed", "not enabled"))
    return "Signing in with a wallet is not switched on for this build. Use email.";
  if (has("locked", "unlock")) return `${It} is locked. Unlock it, then try again.`;
  if (code === "-32002" || has("already pending", "already processing", "already open", "resource not available"))
    return `${It} already has a request open. Answer it or close it in ${it}'s own window, then try again.`;
  if (code === "4001" || has("reject", "declin", "denied", "cancel", "user closed", "window closed", "popup closed")) {
    return who?.during === "sign"
      ? `The sign-in message was not signed in ${it}, so nothing changed. It is not a transaction and costs nothing. Try again when you are ready.`
      : `The request was closed in ${it}, so nothing changed. If ${it} is locked, unlock it first, then try again.`;
  }
  if (code === "4100" || has("not been authorized", "unauthorized"))
    return `${It} has not allowed this site yet. Open ${it}, approve the connection, then try again.`;
  // (the dialog's own findings about what the wallet handed over: SignInPrivy.tsx throws these)
  if (has("shared no account"))
    return `${It} connected but shared no account. Open ${it}, choose an account, then try again.`;
  if (has("no solana account"))
    return `${It} shared no Solana account. Switch to a Solana account in ${it}, then try again.`;
  if (has("another account"))
    return `${It} signed with a different account from the one it connected. Choose one account in ${it}, then try again.`;
  // (the Wallet Standard's reference wallets say these when the account they are handed is not the one they hold)
  if (has("invalid account", "not connected"))
    return `${It} did not accept the account it was asked to sign with. Disconnect this site in ${it}, then try again.`;
  // -32000: Phantom checks a message that reads as a sign-in before showing it, and refuses it without asking when a
  // field does not match the page (https://docs.phantom.com/solana/signing-a-message)
  if (code === "-32000" || code === "-32602")
    return `${It} refused the sign-in message before showing it to you. Nothing you did: use email or Google for now.`;
  if (
    code === "unable_to_sign" ||
    code === "-32601" ||
    has("sign message", "signmessage", "not supported", "method not found")
  )
    return `${It} could not sign the sign-in message. Try another wallet, or email.`;
  if (who?.during === "service")
    return "The signature was not accepted by the sign-in service. Try again, or use email.";
  if (who?.during === "sign") return `${It} did not sign the sign-in message. Try again, or use email.`;
  return `${It} did not connect. Open ${it}, unlock it if it asks, then try again.`;
}

/**
 * What an error itself said, for the small "Details" line under a wallet's failure and for the console: its name, its
 * code and its message, on one line. So that a report from a real browser says what happened. Nothing that could be a
 * secret or a person is kept: anything long enough to be a signature, a token or a key is cut out, and so is anything
 * shaped like an email address.
 */
export function errorDetails(e: unknown): string {
  const x = (e && typeof e === "object" ? e : {}) as Loose;
  const name = typeof x.name === "string" && x.name !== "Error" ? x.name : "";
  const code = [x.code, x.privyErrorCode, x.status].find((c) => typeof c === "string" || typeof c === "number");
  const message = typeof e === "string" ? e : typeof x.message === "string" ? x.message : "";
  const said =
    [name, code === undefined ? "" : `code ${code}`, message].filter(Boolean).join(": ") || "the error said nothing";
  return (
    said
      .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[address removed]")
      // (a token in three dotted parts, then any unbroken run too long to be a word or an error's own code)
      .replace(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[removed]")
      .replace(/[A-Za-z0-9+/_=-]{32,}/g, "[removed]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220)
  );
}

/**
 * Did the wallet refuse to sign without asking its owner? Then a second way of asking is worth trying (solana:signIn,
 * where the wallet writes the message itself). It did if its code says the input was at fault, or if it answered
 * faster than anyone can read a prompt, and it was not the owner declining.
 */
export function refusedWithoutAsking(e: unknown, afterMs: number): boolean {
  const { code, words } = read(e);
  if (code === "4001" || ["reject", "declin", "denied", "cancel", "user closed"].some((p) => words.includes(p)))
    return false;
  return code === "-32000" || code === "-32602" || afterMs < 700;
}

/** good enough to send a code to: something@something.tld, no spaces */
export const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());

/** what a code field holds: digits only, six at most (pasting "123 456" or "Code: 123456" works) */
export const cleanCode = (s: string) => s.replace(/\D/g, "").slice(0, 6);

/**
 * The test wallet (a devnet keypair kept in the browser) is not part of the sign-in anyone sees. It is offered only
 * when the page's address carries ?testwallet=1, or did earlier in this tab (`remembered` is what the tab stored), for
 * scripted end-to-end runs.
 */
export function testWalletAllowed(search: string, remembered: string | null): boolean {
  try {
    if (new URLSearchParams(search).get("testwallet") === "1") return true;
  } catch {}
  return remembered === "1";
}

type AnyWallet = {
  name: string;
  isPrivyWallet?: boolean;
  features: Record<string, unknown>;
  chains?: readonly string[];
};

/**
 * The wallets the modal offers, from what the page can see: wallets in this browser that say they are on Solana (a
 * "solana:" chain), can connect, and can sign a message there. All three: a wallet that announces itself but only
 * holds other chains (an Ethereum wallet, or the same wallet's entry for another chain) cannot sign in here and is
 * not listed. Not the wallet the sign-in service makes for an email user, and not WalletConnect (the service lists
 * it whether or not anything is installed; it opens a third party's QR screen, and that path has not been run end
 * to end here). Phantom and Solflare first, then the rest by name.
 */
export function walletChoices<W extends AnyWallet>(wallets: readonly W[]): W[] {
  const first = ["phantom", "solflare"];
  const rank = (w: W) => {
    const i = first.indexOf(w.name.toLowerCase());
    return i < 0 ? first.length : i;
  };
  const seen = new Set<string>();
  return wallets
    .filter((w) => !w.isPrivyWallet && !["privy", "walletconnect"].includes(w.name.toLowerCase().replace(/\s+/g, "")))
    .filter((w) => !!w.features && "standard:connect" in w.features && "solana:signMessage" in w.features)
    .filter((w) => Array.isArray(w.chains) && w.chains.some((c) => typeof c === "string" && c.startsWith("solana:")))
    .filter((w) => (seen.has(w.name) ? false : (seen.add(w.name), true)))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

type AnyAccount = { address: string; chains?: readonly string[]; features?: readonly string[] };

/**
 * The account to sign in with, out of what a wallet shared: its first Solana account that can sign a message. A wallet
 * for several chains may list an account of another chain first, and an address of another chain is no use here.
 * (Accounts that do not say which chains they are for are taken as the wallet's own word that they are Solana's:
 * the wallet was only listed because it is on Solana.) null: it shared none.
 */
export function solanaAccount<A extends AnyAccount>(accounts: readonly A[]): A | null {
  const onSolana = (a: A) =>
    !a.chains || a.chains.length === 0 || a.chains.some((c) => typeof c === "string" && c.startsWith("solana:"));
  const signs = (a: A) => !a.features || a.features.length === 0 || a.features.includes("solana:signMessage");
  const ok = accounts.filter((a) => a && typeof a.address === "string" && a.address.length > 0 && onSolana(a));
  return ok.find(signs) ?? ok[0] ?? null;
}

/** what a sign-in message says, field by field (Sign-In with Solana: https://github.com/phantom/sign-in-with-solana) */
export type SiwsInput = {
  domain: string;
  address: string;
  statement?: string;
  uri?: string;
  version?: string;
  chainId?: string;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
};
const SIWS_FIELDS: [label: string, key: Exclude<keyof SiwsInput, "domain" | "address" | "statement" | "resources">][] =
  [
    ["URI", "uri"],
    ["Version", "version"],
    ["Chain ID", "chainId"],
    ["Nonce", "nonce"],
    ["Issued At", "issuedAt"],
    ["Expiration Time", "expirationTime"],
    ["Not Before", "notBefore"],
    ["Request ID", "requestId"],
  ];

/** the message's text from its fields, as the standard lays it out (what a wallet's own solana:signIn writes) */
export function siwsText(input: SiwsInput): string {
  let text = `${input.domain} wants you to sign in with your Solana account:\n${input.address}`;
  if (input.statement) text += `\n\n${input.statement}`;
  const lines: string[] = [];
  for (const [label, key] of SIWS_FIELDS) if (input[key]) lines.push(`${label}: ${input[key]}`);
  if (input.resources) {
    lines.push("Resources:");
    for (const r of input.resources) lines.push(`- ${r}`);
  }
  if (lines.length) text += `\n\n${lines.join("\n")}`;
  return text;
}

/**
 * The networks a sign-in message is written for, in the order a wallet is asked: mainnet first.
 *
 * The message has a "Chain ID" line. Phantom reads a message of this shape before showing it, and when that line
 * names a network other than the one the wallet itself is on it refuses, unasked: code -32000, "The app's signature
 * request cannot be shown as the chain ID does not match the provided chain ID for verification" (a real Phantom in
 * a desktop Chrome). The sign-in service wrote the line from the cluster this app is set to, devnet, and
 * every ordinary Phantom is on mainnet: nobody could sign in with one.
 * The line cannot simply be left out: the sign-in service refuses a message without it (siws/authenticate 400,
 * "Invalid SIWS message and/or nonce", tried the same day). It does write the message for any network it is asked
 * for (generateSiwsMessage's `chain`), and accepts whichever is signed: devnet's and mainnet's both got 200.
 * So the wallet is first asked to sign the mainnet message, which is the one an ordinary wallet shows; a wallet
 * with its test mode on refuses that one without asking and is then asked with devnet's, then testnet's.
 *
 * DO NOT "FIX" THIS BACK TO THE APP'S OWN CLUSTER. The network named in the sign-in message changes nothing on
 * chain: the signature only proves who holds the address. Every read and every transaction of this app still goes
 * to devnet, through its own RPC route and its relay, whatever the message says.
 */
export const SIGN_IN_CHAINS = ["solana:mainnet", "solana:devnet", "solana:testnet"] as const;
export type SignInChain = (typeof SIGN_IN_CHAINS)[number];

/**
 * One quiet line for the wallet panel, for a wallet known to work on mainnet unless its owner switches it: this app
 * runs on devnet, so what such a wallet shows before a signature (balances, what a transaction will do) is worked
 * out on another network than the one the transaction is for. The wallet does not say which network it is on (the
 * Wallet Standard lists the chains an account supports, not the active one), so the line is shown to every owner of
 * that wallet, and says where the switch is.
 * Only Phantom: its documentation says test networks are reached through Testnet Mode
 * (https://docs.phantom.com/developer-powertools/testnet-mode: Settings → Developer Settings → Testnet Mode), and a
 * real Phantom with that mode off was measured to be on mainnet. Nothing is claimed for a wallet this was not shown
 * for. null: no line.
 */
export function testModeHint(wallet: string): string | null {
  if (wallet.trim().toLowerCase() !== "phantom") return null;
  return `${BRAND} runs on devnet. Phantom is on mainnet unless its Testnet Mode is on: turn it on (Settings → Developer Settings → Testnet Mode) so that what Phantom shows you before you sign matches.`;
}

/** the Chain ID a sign-in message carries ("mainnet", "devnet", …), or null when it has none or is not such a message */
export const siwsChain = (message: string): string | null => siwsInput(message)?.chainId ?? null;

/** every network's message was refused by the wallet without its owner being asked */
export class RefusedUnasked extends Error {
  constructor(
    /** what the wallet said to the last one */
    readonly last: unknown,
    readonly chains: readonly string[],
    /** the first message it was asked to sign (for asking another way) */
    readonly firstMessage: string,
  ) {
    super("refused without asking");
    this.name = "RefusedUnasked";
  }
}

/**
 * Ask a wallet to sign the sign-in message, one network's message after another, until it signs one.
 *   make(chain)     the message for that network (a new one each time: each carries its own nonce)
 *   sign(message)   the wallet signs it, or throws
 * A refusal that came without the owner being asked (refusedWithoutAsking) moves on to the next network; anything
 * else is thrown as it is: an owner who declined is not asked again. null when `gone()` says nobody is waiting any
 * more. Throws RefusedUnasked when every network's message was refused unasked.
 */
export async function signWithFirstAccepted<T>(
  chains: readonly SignInChain[],
  make: (chain: SignInChain) => Promise<string>,
  sign: (message: string) => Promise<T>,
  at: { now(): number; gone(): boolean; refused?(chain: SignInChain, e: unknown): void },
): Promise<{ chain: SignInChain; message: string; signed: T } | null> {
  let first = "";
  let last: unknown;
  for (const chain of chains) {
    const message = await make(chain);
    if (at.gone()) return null;
    first ||= message;
    const asked = at.now();
    try {
      const signed = await sign(message);
      return at.gone() ? null : { chain, message, signed };
    } catch (e) {
      if (at.gone()) return null;
      if (!refusedWithoutAsking(e, at.now() - asked)) throw e;
      last = e;
      at.refused?.(chain, e);
    }
  }
  throw new RefusedUnasked(last, chains, first);
}

/**
 * The fields of a sign-in message, read back from its text (the sign-in service hands over the text, with its nonce
 * in it; a wallet's solana:signIn wants the fields). null unless the text is exactly such a message: one that, laid
 * out again from the fields read, is the same text.
 */
export function siwsInput(message: string): SiwsInput | null {
  const head = " wants you to sign in with your Solana account:";
  const [first, address, blank, ...rest] = message.split("\n");
  if (!first || !first.endsWith(head) || !address || (blank !== undefined && blank !== "")) return null;
  const input: SiwsInput = { domain: first.slice(0, -head.length), address };
  const isField = (line: string) =>
    line === "Resources:" || SIWS_FIELDS.some(([label]) => line.startsWith(label + ": "));
  let lines = rest;
  if (lines.length && !isField(lines[0])) {
    // (a statement is one line, then an empty one)
    input.statement = lines[0];
    if (lines.length > 1 && lines[1] !== "") return null;
    lines = lines.slice(2);
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === "Resources:") {
      input.resources = lines.slice(i + 1).map((l) => (l.startsWith("- ") ? l.slice(2) : ""));
      break;
    }
    const field = SIWS_FIELDS.find(([label]) => line.startsWith(label + ": "));
    if (!field) return null;
    input[field[1]] = line.slice(field[0].length + 2);
  }
  return siwsText(input) === message ? input : null;
}

/**
 * The two wallets the panel always names, installed or not (most Solana users have Phantom; Solflare is a partner of
 * the hackathon this was built for).
 *   get      the wallet's own download page
 *   browse   its "browse" link: https://<wallet>/…/browse/<url>?ref=<ref>, both URL-encoded, opens <url> inside the
 *            wallet app's own browser, where the wallet is present like an extension. From the wallets' documentation,
 *            read on 3 Dec 2026:
 *              Phantom   https://docs.phantom.com/phantom-deeplinks/other-methods/browse
 *                        (https://phantom.com/ul/browse/<url>?ref=<ref>; phantom.app is the former domain)
 *              Solflare  https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
 *                        (https://solflare.com/ul/v1/browse/<url>?ref=<ref>)
 *            Both say the link is for a person to tap (or an app to handle), not to paste into a phone's browser.
 */
export const KNOWN_WALLETS = [
  { name: "Phantom", get: "https://phantom.com/download", browse: "https://phantom.com/ul/browse/" },
  { name: "Solflare", get: "https://www.solflare.com/download/", browse: "https://solflare.com/ul/v1/browse/" },
] as const;
export type KnownWallet = (typeof KNOWN_WALLETS)[number]["name"];

/** the link that opens `page` inside that wallet's own browser. `origin`: this site, which the wallet is told is asking */
export function browseLink(wallet: KnownWallet, page: string, origin: string): string {
  const k = KNOWN_WALLETS.find((x) => x.name === wallet)!;
  return `${k.browse}${encodeURIComponent(page)}?ref=${encodeURIComponent(origin)}`;
}

/** the page to hand to a wallet's browser: this one, without what its address carries only for this tab (a sign-in's
 *  way back, a test flag) */
export const pageToOpen = (at: { origin: string; pathname: string }) => at.origin + at.pathname;

/** a phone or a tablet, where wallets are apps and not extensions (an iPad says it is a Mac; a Mac has no touch screen) */
export function looksLikePhone(userAgent: string, touchPoints: number): boolean {
  if (/android|iphone|ipod|ipad|mobile/i.test(userAgent)) return true;
  return /macintosh/i.test(userAgent) && touchPoints > 1;
}

/**
 * One line of the wallet panel:
 *   connect   the wallet is in this browser: the row signs in with it
 *   get       a known wallet that is not installed, on a computer: a link to where it is had
 *   open      a known wallet that is not present, on a phone: a link that opens this page inside its app
 */
export type WalletRow<W> =
  | { kind: "connect"; name: string; wallet: W }
  | { kind: "get"; name: KnownWallet; href: string }
  | { kind: "open"; name: KnownWallet; href: string };

/** The panel's lines: Phantom and Solflare always, each doing what it can here, then any other wallet that was found. */
export function walletRows<W extends AnyWallet>(
  detected: readonly W[],
  here: { phone: boolean; page: string; origin: string },
): WalletRow<W>[] {
  const found = walletChoices(detected);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.toLowerCase();
  const rows: WalletRow<W>[] = KNOWN_WALLETS.map((k) => {
    const w = found.find((x) => same(x.name, k.name));
    if (w) return { kind: "connect", name: k.name, wallet: w };
    return here.phone
      ? { kind: "open", name: k.name, href: browseLink(k.name, here.page, here.origin) }
      : { kind: "get", name: k.name, href: k.get };
  });
  for (const w of found)
    if (!KNOWN_WALLETS.some((k) => same(w.name, k.name))) rows.push({ kind: "connect", name: w.name, wallet: w });
  return rows;
}

/** bytes as base64 (the sign-in service takes a wallet's signature that way) */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
