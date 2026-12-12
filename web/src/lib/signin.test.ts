// The sign-in modal's plain logic: failures in plain words, what is accepted as an email and a code, which wallets
// are offered, and when the hidden test-wallet button shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  KNOWN_WALLETS,
  RefusedUnasked,
  SIGN_IN_CHAINS,
  browseLink,
  cleanCode,
  errorDetails,
  explainSignIn,
  looksLikePhone,
  pageToOpen,
  refusedWithoutAsking,
  signWithFirstAccepted,
  siwsChain,
  siwsInput,
  siwsText,
  solanaAccount,
  testModeHint,
  testWalletAllowed,
  toBase64,
  validEmail,
  walletChoices,
  walletRows,
} from "./signin";

/** an error shaped like the sign-in SDK's: a message, its own code, sometimes an HTTP status */
const sdk = (message: string, privyErrorCode?: string, status?: number) =>
  Object.assign(new Error(message), { privyErrorCode, status });

test("sign-in: a wrong, an expired and an over-tried code are told apart, in plain words", () => {
  assert.match(
    explainSignIn(sdk("Invalid email and code combination", "invalid_credentials", 401), "code"),
    /not right/,
  );
  assert.match(explainSignIn(sdk("Invalid data", "invalid_data", 400), "code"), /not right/);
  assert.match(explainSignIn(sdk("The code has expired"), "code"), /expired/);
  assert.match(explainSignIn(sdk("Too many requests", "too_many_requests", 429), "code"), /Ask for a new one/);
  assert.match(explainSignIn(sdk("something else entirely"), "code"), /could not be checked/);
});

test("sign-in: sending a code, and what stops it", () => {
  assert.match(explainSignIn(sdk("Invalid email address", "invalid_data"), "send"), /does not look like an email/);
  assert.match(explainSignIn(sdk("no plus", "disallowed_plus_email"), "send"), /plus sign/);
  assert.match(explainSignIn(sdk("nope", "disallowed_login_method"), "send"), /not switched on/);
  assert.match(explainSignIn(sdk("Too many requests", "too_many_requests"), "send"), /Wait a minute/);
  assert.match(explainSignIn(new TypeError("Failed to fetch"), "send"), /cannot be reached/);
  assert.match(explainSignIn(sdk("limit", "max_accounts_reached"), "send"), /limit of accounts/);
  assert.match(explainSignIn(undefined, "send"), /could not be sent/);
});

test("sign-in: Google cancelled, blocked or not switched on", () => {
  assert.match(explainSignIn(sdk("User denied", "oauth_user_denied"), "google"), /cancelled/);
  assert.match(explainSignIn(sdk("exited", "exited_auth_flow"), "google"), /cancelled/);
  assert.match(explainSignIn(sdk("Popup was blocked by the browser"), "google"), /blocked the Google window/);
  assert.match(
    explainSignIn(sdk("Login with Google not allowed", "disallowed_login_method"), "google"),
    /not switched on/,
  );
  assert.match(explainSignIn(sdk("boom", "oauth_unexpected"), "google"), /did not complete/);
  // a bare code, as the SDK's event callbacks give it
  assert.match(explainSignIn("exited_auth_flow", "google"), /cancelled/);
  assert.match(explainSignIn("oauth_user_denied", "google"), /cancelled/);
  assert.match(explainSignIn("too_many_requests", "google"), /Wait a minute/);
});

test("sign-in: a wallet that declines, is locked, or cannot sign", () => {
  assert.match(
    explainSignIn(Object.assign(new Error("User rejected the request."), { code: 4001 }), "wallet"),
    /closed in the wallet/,
  );
  assert.match(explainSignIn(sdk("Wallet is locked"), "wallet"), /locked/);
  assert.match(explainSignIn(sdk("x", "unable_to_sign"), "wallet"), /could not sign/);
  assert.match(explainSignIn({}, "wallet"), /did not connect/);
  // the service refusing wallet sign-in is said as that, not as the wallet failing
  assert.match(
    explainSignIn(sdk("Login with solana wallet not allowed", "disallowed_login_method", 403), "wallet"),
    /not switched on/,
  );
});

test("sign-in: a wallet's failure names the wallet and says what is known, no more", () => {
  // Phantom's documented answers (docs.phantom.com/solana/errors), as its provider gives them: a code and a message
  const phantom = (code: number, message: string) => ({ code, message });
  const rejected = phantom(4001, "User rejected the request.");
  // closing the connect window and closing the unlock window give the same answer: it is said as a closed request,
  // with unlocking as something to try, never as "locked"
  const atConnect = explainSignIn(rejected, "wallet", { wallet: "Phantom", during: "connect" });
  assert.equal(
    atConnect,
    "The request was closed in Phantom, so nothing changed. If Phantom is locked, unlock it first, then try again.",
  );
  assert.ok(!/^Phantom is locked/.test(atConnect));
  // the same answer while it was asked to sign: the message was not signed
  assert.equal(
    explainSignIn(rejected, "wallet", { wallet: "Phantom", during: "sign" }),
    "The sign-in message was not signed in Phantom, so nothing changed. It is not a transaction and costs nothing. Try again when you are ready.",
  );
  // "locked" only when the wallet's own words say so
  assert.equal(
    explainSignIn(new Error("Wallet is locked"), "wallet", { wallet: "Solflare", during: "connect" }),
    "Solflare is locked. Unlock it, then try again.",
  );
  // its approval window is already open for an earlier request
  assert.match(
    explainSignIn(phantom(-32002, "Requested resource not available"), "wallet", {
      wallet: "Phantom",
      during: "connect",
    }),
    /^Phantom already has a request open\./,
  );
  assert.match(
    explainSignIn(phantom(4100, "The requested method and/or account has not been authorized by the user."), "wallet", {
      wallet: "Phantom",
      during: "sign",
    }),
    /^Phantom has not allowed this site yet\./,
  );
  // -32000: by Phantom's documentation, a message that reads as a sign-in and fails its check is refused unshown
  assert.equal(
    explainSignIn(phantom(-32000, "Invalid input"), "wallet", { wallet: "Phantom", during: "sign" }),
    "Phantom refused the sign-in message before showing it to you. Nothing you did: use email or Google for now.",
  );
  assert.match(
    explainSignIn(phantom(-32601, "Method not found"), "wallet", { wallet: "Phantom", during: "sign" }),
    /^Phantom could not sign the sign-in message\./,
  );
  // what the dialog itself found in what the wallet handed over: each has its own sentence, none is the catch-all
  assert.equal(
    explainSignIn(new Error("the wallet shared no account"), "wallet", { wallet: "Backpack", during: "connect" }),
    "Backpack connected but shared no account. Open Backpack, choose an account, then try again.",
  );
  assert.equal(
    explainSignIn(new Error("no Solana account"), "wallet", { wallet: "MetaMask", during: "connect" }),
    "MetaMask shared no Solana account. Switch to a Solana account in MetaMask, then try again.",
  );
  assert.match(
    explainSignIn(new Error("signed with another account"), "wallet", { wallet: "Phantom", during: "sign" }),
    /^Phantom signed with a different account/,
  );
  // the reference wallets' own words when the account they are handed is not the one they hold
  assert.match(
    explainSignIn(new Error("invalid account"), "wallet", { wallet: "Phantom", during: "sign" }),
    /^Phantom did not accept the account/,
  );
  assert.match(
    explainSignIn(new Error("not connected"), "wallet", { wallet: "Phantom", during: "sign" }),
    /^Phantom did not accept the account/,
  );
  // the sign-in service already has a session for this browser
  assert.equal(
    explainSignIn(new Error("User already authenticated"), "wallet", { wallet: "Phantom", during: "service" }),
    "This browser is already signed in. Reload the page.",
  );
  // anything else while signing is said as not signed, not as "did not connect"
  assert.equal(
    explainSignIn(new TypeError("x is not iterable"), "wallet", { wallet: "Phantom", during: "sign" }),
    "Phantom did not sign the sign-in message. Try again, or use email.",
  );
  // the wallet did its part and the sign-in service did not take the signature
  assert.match(
    explainSignIn(sdk("Invalid signature", "invalid_data", 400), "wallet", { wallet: "Phantom", during: "service" }),
    /not accepted by the sign-in service/,
  );
  assert.match(
    explainSignIn(new TypeError("Failed to fetch"), "wallet", { wallet: "Phantom", during: "service" }),
    /cannot be reached/,
  );
  // anything else: what to try, with the wallet's name
  assert.equal(
    explainSignIn(phantom(-32603, "Internal error"), "wallet", { wallet: "Phantom", during: "connect" }),
    "Phantom did not connect. Open Phantom, unlock it if it asks, then try again.",
  );
});

test("sign-in: no failure repeats what the error said or what was typed", () => {
  const secretish = "person@example.com 482913 at 10.0.0.7";
  for (const step of ["send", "code", "google", "wallet"] as const) {
    const said = explainSignIn(sdk(`Request failed for ${secretish}`), step);
    assert.ok(!said.includes("person@example.com") && !said.includes("482913") && !said.includes("10.0.0.7"), said);
    assert.ok(said.endsWith("."), "a whole sentence");
  }
});

test("sign-in: what counts as an email, and what a code field keeps", () => {
  assert.equal(validEmail("  ada@example.org "), true);
  assert.equal(validEmail("ada@example"), false);
  assert.equal(validEmail("ada example@x.org"), false);
  assert.equal(validEmail(""), false);
  assert.equal(cleanCode("123 456"), "123456");
  assert.equal(cleanCode("Code: 1234567"), "123456");
  assert.equal(cleanCode("ab"), "");
});

test("sign-in: the test wallet is offered only with ?testwallet=1, now or earlier in the tab", () => {
  assert.equal(testWalletAllowed("", null), false);
  assert.equal(testWalletAllowed("?foo=1", null), false);
  assert.equal(testWalletAllowed("?testwallet=0", null), false);
  assert.equal(testWalletAllowed("?testwallet=1", null), true);
  assert.equal(testWalletAllowed("?a=b&testwallet=1", null), true);
  assert.equal(testWalletAllowed("", "1"), true);
  assert.equal(testWalletAllowed("", "yes"), false);
});

test("sign-in: wallets offered are browser wallets that can connect and sign on Solana, Phantom and Solflare first", () => {
  const can = { "standard:connect": {}, "solana:signMessage": {} };
  const list = [
    { name: "Backpack", features: can, chains: ["solana:mainnet"] },
    { name: "Privy", features: can, isPrivyWallet: true },
    { name: "Solflare", features: can, chains: ["solana:devnet"] },
    { name: "MetaMask", features: can, chains: ["eip155:1"] },
    { name: "ReadOnly", features: { "standard:connect": {} }, chains: ["solana:mainnet"] },
    { name: "Phantom", features: can, chains: ["solana:mainnet", "solana:devnet"] },
    { name: "Phantom", features: can, chains: ["solana:mainnet"] },
    { name: "WalletConnect", features: can, chains: ["solana:mainnet"] },
  ];
  assert.deepEqual(
    walletChoices(list).map((w) => w.name),
    ["Phantom", "Solflare", "Backpack"],
  );
  assert.deepEqual(walletChoices([]), []);
  // nothing installed: the service still lists its own wallet and WalletConnect, and neither is offered
  assert.deepEqual(walletChoices([list[1], list[7]]), []);
});

test("sign-in: Phantom and Solflare are always in the wallet panel, each doing what it can here", () => {
  const can = { "standard:connect": {}, "solana:signMessage": {} };
  const phantom = { name: "Phantom", features: can, chains: ["solana:mainnet"] };
  const solflare = { name: "Solflare", features: can, chains: ["solana:mainnet"] };
  const backpack = { name: "Backpack", features: can, chains: ["solana:mainnet"] };
  const desk = { phone: false, page: "https://ankyra.example/trade/sol", origin: "https://ankyra.example" };
  const phone = { ...desk, phone: true };

  // a computer with no wallet: both named, each with where to get it
  assert.deepEqual(walletRows([], desk), [
    { kind: "get", name: "Phantom", href: "https://phantom.com/download" },
    { kind: "get", name: "Solflare", href: "https://www.solflare.com/download/" },
  ]);
  // one installed: it connects, the other is still offered; any other wallet found comes after the two
  assert.deepEqual(walletRows([backpack, solflare], desk), [
    { kind: "get", name: "Phantom", href: "https://phantom.com/download" },
    { kind: "connect", name: "Solflare", wallet: solflare },
    { kind: "connect", name: "Backpack", wallet: backpack },
  ]);
  assert.deepEqual(
    walletRows([solflare, phantom], desk).map((r) => r.kind + " " + r.name),
    ["connect Phantom", "connect Solflare"],
  );
  // a phone's own browser: links that open this page inside each wallet's app
  assert.deepEqual(walletRows([], phone), [
    {
      kind: "open",
      name: "Phantom",
      href: "https://phantom.com/ul/browse/https%3A%2F%2Fankyra.example%2Ftrade%2Fsol?ref=https%3A%2F%2Fankyra.example",
    },
    {
      kind: "open",
      name: "Solflare",
      href: "https://solflare.com/ul/v1/browse/https%3A%2F%2Fankyra.example%2Ftrade%2Fsol?ref=https%3A%2F%2Fankyra.example",
    },
  ]);
  // inside Phantom's own browser on a phone: Phantom is there and connects
  assert.deepEqual(
    walletRows([phantom], phone).map((r) => r.kind + " " + r.name),
    ["connect Phantom", "open Solflare"],
  );
  // what the service lists by itself (its own wallet, WalletConnect) is not an installed wallet
  assert.deepEqual(
    walletRows(
      [
        { name: "Privy", features: can, isPrivyWallet: true },
        { name: "WalletConnect", features: can },
      ],
      desk,
    ).map((r) => r.kind),
    ["get", "get"],
  );
});

test("sign-in: the links that open a page inside a wallet's browser, as the wallets document them", () => {
  // https://docs.phantom.com/phantom-deeplinks/other-methods/browse: its own example
  assert.equal(
    browseLink(
      "Phantom",
      "https://magiceden.io/item-details/8yjN8iRuoiYiKW487cnW9vn6mLBR5E8aCNKsBRmTP9vN",
      "https://magiceden.io",
    ),
    "https://phantom.com/ul/browse/https%3A%2F%2Fmagiceden.io%2Fitem-details%2F8yjN8iRuoiYiKW487cnW9vn6mLBR5E8aCNKsBRmTP9vN?ref=https%3A%2F%2Fmagiceden.io",
  );
  // https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse: https://solflare.com/ul/v1/browse/<url>?ref=<ref>
  assert.equal(
    browseLink("Solflare", "https://ankyra.example/markets", "https://ankyra.example"),
    "https://solflare.com/ul/v1/browse/https%3A%2F%2Fankyra.example%2Fmarkets?ref=https%3A%2F%2Fankyra.example",
  );
  // the page handed over is this page without what its address carries for this tab only
  assert.equal(
    pageToOpen({ origin: "https://ankyra.example", pathname: "/trade/btc" }),
    "https://ankyra.example/trade/btc",
  );
  for (const k of KNOWN_WALLETS)
    assert.ok(k.get.startsWith("https://") && k.browse.startsWith("https://") && k.browse.endsWith("/browse/"), k.name);
});

test("sign-in: a phone or a tablet is told from a computer", () => {
  assert.equal(
    looksLikePhone(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      5,
    ),
    true,
  );
  assert.equal(
    looksLikePhone(
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
      5,
    ),
    true,
  );
  // an iPad says it is a Mac, and has a touch screen
  assert.equal(
    looksLikePhone(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      5,
    ),
    true,
  );
  assert.equal(
    looksLikePhone(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      0,
    ),
    false,
  );
  // a Windows laptop with a touch screen is still a computer: extensions live there
  assert.equal(
    looksLikePhone(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      10,
    ),
    false,
  );
});

test("sign-in: only a wallet that is on Solana, connects and signs messages there is listed", () => {
  const sol = { "standard:connect": {}, "solana:signMessage": {}, "solana:signIn": {} };
  // a wallet for Ethereum that announces itself the same way: it cannot sign in here
  const evmOnly = {
    name: "MetaMask",
    features: { "standard:connect": {}, "eip155:signMessage": {} },
    chains: ["eip155:1"],
  };
  // the same wallet when it does hold Solana
  const withSolana = { name: "MetaMask", features: sol, chains: ["eip155:1", "solana:mainnet"] };
  const phantom = {
    name: "Phantom",
    features: sol,
    chains: ["solana:mainnet", "solana:devnet", "solana:testnet", "solana:localnet"],
  };
  // a wallet's entry for another chain under the same name (Phantom announces one per chain it holds)
  const phantomSui = {
    name: "Phantom",
    features: { "standard:connect": {}, "sui:signTransaction": {} },
    chains: ["sui:mainnet"],
  };
  assert.deepEqual(
    walletChoices([evmOnly, phantomSui, phantom]).map((w) => w.chains[0]),
    ["solana:mainnet"],
    "the Ethereum wallet and the other chain's entry are not listed; Phantom's Solana entry is",
  );
  assert.deepEqual(
    walletChoices([withSolana, phantom]).map((w) => w.name),
    ["Phantom", "MetaMask"],
  );
  // on Solana but cannot sign a message; signs but says no chain; says it is on Solana by a chain that is not a word
  assert.deepEqual(
    walletChoices([{ name: "A", features: { "standard:connect": {} }, chains: ["solana:mainnet"] }]),
    [],
  );
  assert.deepEqual(walletChoices([{ name: "B", features: sol }]), []);
  assert.deepEqual(walletChoices([{ name: "C", features: sol, chains: [] }]), []);
  assert.deepEqual(
    walletRows([evmOnly], { phone: false, page: "https://x.example/", origin: "https://x.example" }).map(
      (r) => r.kind + " " + r.name,
    ),
    ["get Phantom", "get Solflare"],
  );
});

test("sign-in: the account signed in with is the wallet's first Solana account that signs messages", () => {
  const sol = {
    address: "So1anaAddr",
    chains: ["solana:mainnet", "solana:devnet"],
    features: ["solana:signMessage", "solana:signTransaction"],
  };
  const btc = { address: "bc1qaddr", chains: ["bitcoin:mainnet"], features: ["bitcoin:signMessage"] };
  const eth = { address: "0xabc", chains: ["eip155:1"] };
  assert.equal(solanaAccount([sol]), sol);
  assert.equal(solanaAccount([btc, eth, sol]), sol, "another chain's account listed first is passed over");
  assert.equal(solanaAccount([btc, eth]), null);
  assert.equal(solanaAccount([]), null);
  // one that is on Solana but only signs transactions comes after one that signs messages
  const txOnly = { address: "TxOnly", chains: ["solana:mainnet"], features: ["solana:signTransaction"] };
  assert.equal(solanaAccount([txOnly, sol]), sol);
  assert.equal(solanaAccount([txOnly]), txOnly);
  // an account that does not say its chains is the wallet's own word (it was listed as a Solana wallet)
  const bare = { address: "Bare" };
  assert.equal(solanaAccount([bare]), bare);
  assert.equal(solanaAccount([{ address: "" }]), null);
});

test("sign-in: the sign-in message's fields are read back from its text, and written out again they are the same text", () => {
  // the sign-in service's own layout (@privy-io/js-sdk-core): host, address, a statement, then the fields
  const address = "2i64dYkUsBGGtsrKmbPGWw2mghfcdHnfq1pompcxS3HB";
  const message = `ankyra.example wants you to sign in with your Solana account:\n${address}\n\nYou are proving you own ${address}.\n\nURI: https://ankyra.example\nVersion: 1\nChain ID: devnet\nNonce: a1b2c3d4e5f6\nIssued At: 2026-12-03T04:40:00.000Z\nResources:\n- https://privy.io`;
  const input = siwsInput(message);
  assert.deepEqual(input, {
    domain: "ankyra.example",
    address,
    statement: `You are proving you own ${address}.`,
    uri: "https://ankyra.example",
    version: "1",
    chainId: "devnet",
    nonce: "a1b2c3d4e5f6",
    issuedAt: "2026-12-03T04:40:00.000Z",
    resources: ["https://privy.io"],
  });
  assert.equal(siwsText(input!), message, "a wallet that writes the message from these fields writes the same message");
  // a host with a port, no statement, more fields
  const bare =
    "localhost:3201 wants you to sign in with your Solana account:\nAddr\n\nURI: http://localhost:3201\nVersion: 1\nNonce: 12345678\nExpiration Time: 2026-12-03T05:00:00Z";
  assert.equal(siwsText(siwsInput(bare)!), bare);
  assert.equal(siwsInput("localhost:3201 wants you to sign in with your Solana account:\nAddr")?.address, "Addr");
  // not such a message: nothing is made of it
  assert.equal(siwsInput("Sign this to prove it is you"), null);
  assert.equal(siwsInput("x.example wants you to sign in with your Ethereum account:\n0xabc"), null);
  assert.equal(siwsInput(message + "\nSomething: else"), null);
  assert.equal(siwsInput(message.replace("\n\nURI", "\nURI")), null);
});

test("sign-in: a wallet is asked with mainnet's message first, and with the next network's only when it refuses unasked", async () => {
  // the sign-in service's message for a network (it writes one for whichever it is asked for)
  const text = (chain: string) =>
    siwsText({
      domain: "ankyra.example",
      address: "Addr",
      statement: "You are proving you own Addr.",
      uri: "https://ankyra.example",
      version: "1",
      chainId: chain.replace("solana:", ""),
      nonce: `nonce-${chain}`,
      issuedAt: "2026-12-03T05:00:00.000Z",
      resources: ["https://privy.io"],
    });
  // A Phantom as it was measured in a desktop Chrome: it reads a sign-in message before showing it and refuses, unasked,
  // a Chain ID that is not the network it is on. Every ordinary Phantom is on mainnet; Testnet Mode puts it on devnet.
  const CHAIN =
    "The app's signature request cannot be shown as the chain ID does not match the provided chain ID for verification";
  const phantom = (network: string, asked: string[]) => async (message: string) => {
    const id = siwsChain(message);
    asked.push(id ?? "none");
    if (id !== null && id !== network) throw Object.assign(new Error(CHAIN), { code: -32000 });
    return `signed ${id}`;
  };
  // (every answer takes five seconds here: only the wallet's code can say a refusal came unasked)
  const slow = () => {
    let t = 0;
    return { now: () => (t += 5000), gone: () => false };
  };
  const make = async (chain: string) => text(chain);

  assert.deepEqual(SIGN_IN_CHAINS, ["solana:mainnet", "solana:devnet", "solana:testnet"]);
  assert.equal(siwsChain(text("solana:devnet")), "devnet");
  assert.equal(siwsChain("Sign this to prove it is you"), null);

  // what failed on production: the message written for this app's own cluster, to a Phantom on mainnet
  let asked: string[] = [];
  await assert.rejects(
    phantom("mainnet", asked)(text("solana:devnet")),
    (e: Error & { code?: number }) => e.code === -32000 && e.message === CHAIN,
  );

  // an ordinary Phantom: mainnet's message is the first asked, it is signed, and nothing else is asked
  asked = [];
  const ordinary = await signWithFirstAccepted(SIGN_IN_CHAINS, make, phantom("mainnet", asked), slow());
  assert.deepEqual(asked, ["mainnet"]);
  assert.equal(ordinary?.chain, "solana:mainnet");
  assert.equal(ordinary?.signed, "signed mainnet");
  assert.equal(
    ordinary?.message,
    text("solana:mainnet"),
    "what goes to the sign-in service is the message that was signed",
  );

  // Testnet Mode on: mainnet's is refused unasked, devnet's is signed
  asked = [];
  const refused: string[] = [];
  const testing = await signWithFirstAccepted(SIGN_IN_CHAINS, make, phantom("devnet", asked), {
    ...slow(),
    refused: (chain) => refused.push(chain),
  });
  assert.deepEqual(asked, ["mainnet", "devnet"]);
  assert.deepEqual(refused, ["solana:mainnet"]);
  assert.equal(testing?.message, text("solana:devnet"));
  asked = [];
  assert.equal(
    (await signWithFirstAccepted(SIGN_IN_CHAINS, make, phantom("testnet", asked), slow()))?.chain,
    "solana:testnet",
  );
  assert.deepEqual(asked, ["mainnet", "devnet", "testnet"]);

  // a wallet that does not read the message signs the first
  const plain = await signWithFirstAccepted(SIGN_IN_CHAINS, make, async () => "signed", slow());
  assert.equal(plain?.chain, "solana:mainnet");

  // the owner declined: that is an answer, and the wallet is not asked again
  asked = [];
  const declining = async (message: string) => {
    asked.push(siwsChain(message) ?? "none");
    throw Object.assign(new Error("User rejected the request."), { code: 4001 });
  };
  await assert.rejects(
    signWithFirstAccepted(SIGN_IN_CHAINS, make, declining, slow()),
    (e: Error & { code?: number }) => e.code === 4001,
  );
  assert.deepEqual(asked, ["mainnet"]);

  // every network's message refused unasked: said as that, with the wallet's last words and the first message
  asked = [];
  await assert.rejects(
    signWithFirstAccepted(SIGN_IN_CHAINS, make, phantom("localnet", asked), slow()),
    (e: unknown) => {
      assert.ok(e instanceof RefusedUnasked);
      assert.deepEqual(e.chains, SIGN_IN_CHAINS);
      assert.equal((e.last as { code: number }).code, -32000);
      assert.equal(e.firstMessage, text("solana:mainnet"));
      return true;
    },
  );
  assert.deepEqual(asked, ["mainnet", "devnet", "testnet"]);

  // nobody is waiting any more (the dialog was closed, or the visitor stopped waiting): nothing further is asked
  asked = [];
  let left = false;
  const leaving = async (message: string) => {
    asked.push(siwsChain(message) ?? "none");
    left = true;
    throw Object.assign(new Error(CHAIN), { code: -32000 });
  };
  assert.equal(await signWithFirstAccepted(SIGN_IN_CHAINS, make, leaving, { now: () => 0, gone: () => left }), null);
  assert.deepEqual(asked, ["mainnet"]);
});

test("sign-in: the line about a wallet's own network is said for Phantom and for no other wallet", () => {
  const hint = testModeHint("Phantom");
  assert.ok(
    hint && hint.includes("Ankyra runs on devnet") && hint.includes("Settings → Developer Settings → Testnet Mode"),
    String(hint),
  );
  assert.equal(testModeHint("phantom "), hint);
  // nothing is claimed for wallets it was not shown for
  for (const other of ["Solflare", "MetaMask", "Backpack", "Phantom Labs", ""])
    assert.equal(testModeHint(other), null, other);
});

test("sign-in: an error's own words for the Details line, with nothing that could be a secret or a person", () => {
  assert.equal(errorDetails({ code: -32000, message: "Invalid input" }), "code -32000: Invalid input");
  assert.equal(
    errorDetails(Object.assign(new Error("User rejected the request."), { code: 4001 })),
    "code 4001: User rejected the request.",
  );
  assert.equal(
    errorDetails(new TypeError("Cannot read properties of undefined (reading 'accounts')")),
    "TypeError: Cannot read properties of undefined (reading 'accounts')",
  );
  assert.equal(errorDetails(new Error("the wallet shared no account")), "the wallet shared no account");
  assert.equal(
    errorDetails(sdk("Login with solana wallet not allowed", "disallowed_login_method", 403)),
    "code disallowed_login_method: Login with solana wallet not allowed",
  );
  assert.equal(errorDetails("exited_auth_flow"), "exited_auth_flow");
  assert.equal(errorDetails(undefined), "the error said nothing");
  // a signature, a token, a key or an email in an error's text does not reach the screen or the console
  const signature = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
  const token =
    "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9.eyJzaWQiOiJjbTEyMzQ1Njc4OTAifQ.c2lnbmF0dXJlLXBhcnQtb2YtdGhlLXRva2Vu";
  const said = errorDetails(new Error(`verify failed for ${signature} token ${token} user ada@example.org`));
  assert.ok(!said.includes(signature) && !said.includes("eyJhbGci") && !said.includes("ada@example.org"), said);
  assert.equal(said, "verify failed for [removed] token [removed] user [address removed]");
  // a nonce or a key in hex goes too; an error's own code, however long, stays
  assert.equal(errorDetails(new Error("bad nonce 0123456789abcdef0123456789abcdef")), "bad nonce [removed]");
  assert.equal(
    errorDetails(sdk("storage", "session_storage_unavailable")),
    "code session_storage_unavailable: storage",
  );
  assert.ok(errorDetails(new Error("x".repeat(30) + " " + "word ".repeat(100))).length <= 220);
});

test("sign-in: a wallet that refused to sign without asking is told from an owner who declined", () => {
  // Phantom's documented refusal of a sign-in message it does not accept: no prompt, -32000
  assert.equal(refusedWithoutAsking({ code: -32000, message: "Invalid input" }, 5000), true);
  assert.equal(refusedWithoutAsking({ code: -32602, message: "Invalid params" }, 5000), true);
  // an answer faster than anyone reads a prompt
  assert.equal(refusedWithoutAsking(new Error("invalid account"), 12), true);
  assert.equal(refusedWithoutAsking(new Error("something"), 4000), false);
  // the owner said no: that is an answer, however fast
  assert.equal(refusedWithoutAsking(Object.assign(new Error("User rejected the request."), { code: 4001 }), 8), false);
  assert.equal(refusedWithoutAsking(new Error("Request cancelled"), 8), false);
});

test("sign-in: a signature goes out as base64", () => {
  assert.equal(toBase64(Uint8Array.from([0, 1, 2, 253, 254, 255])), "AAEC/f7/");
  assert.equal(toBase64(new Uint8Array(0)), "");
});
