// The Wallet Standard's handshake, from the page's side: a wallet that loaded before the page listens and one that
// loads after are both known at once, and one that withdraws is forgotten.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  announcedWallets,
  listenForWallets,
  resetWalletsForTest,
  subscribeWallets,
  type AnnouncedWallet,
} from "./standardWallets";

type Listener = (e: { type: string; detail: unknown }) => void;
/** a window, as far as the handshake needs one */
function fakeWindow() {
  const on = new Map<string, Listener[]>();
  return {
    addEventListener: ((type: string, f: Listener) =>
      void on.set(type, [...(on.get(type) ?? []), f])) as unknown as Window["addEventListener"],
    dispatchEvent: ((e: { type: string; detail: unknown }) => (
      (on.get(e.type) ?? []).forEach((f) => f(e)),
      true
    )) as unknown as Window["dispatchEvent"],
    /** what a wallet does (as @wallet-standard/wallet's registerWallet): say it is here, and answer a page that is ready */
    announce(wallet: AnnouncedWallet) {
      const callback = (api: { register(w: AnnouncedWallet): () => void }) => api.register(wallet);
      (on.get("wallet-standard:register-wallet") ?? []).forEach((f) =>
        f({ type: "wallet-standard:register-wallet", detail: callback }),
      );
      on.set("wallet-standard:app-ready", [
        ...(on.get("wallet-standard:app-ready") ?? []),
        (e) => callback(e.detail as { register(w: AnnouncedWallet): () => void }),
      ]);
    },
  };
}
const event = (type: string, detail: unknown) => ({ type, detail }) as unknown as Event;
const wallet = (name: string): AnnouncedWallet => ({
  name,
  features: { "standard:connect": {}, "solana:signMessage": {} },
  chains: ["solana:mainnet"],
  accounts: [],
});

test("wallets: one that loaded before the page listens, and one that loads after, are both known at once", () => {
  resetWalletsForTest();
  const win = fakeWindow();
  const phantom = wallet("Phantom");
  win.announce(phantom); // (nobody is listening yet: it waits for the page to say it is ready)
  assert.deepEqual(announcedWallets(), []);

  let told = 0;
  const off = subscribeWallets(() => (told += 1));
  listenForWallets(win, event);
  assert.deepEqual(
    announcedWallets().map((w) => w.name),
    ["Phantom"],
    "known the moment the page listens",
  );
  assert.equal(told, 1);

  const solflare = wallet("Solflare");
  win.announce(solflare);
  assert.deepEqual(
    announcedWallets().map((w) => w.name),
    ["Phantom", "Solflare"],
  );
  assert.equal(told, 2);
  // the same wallet saying so twice is one wallet, and the list is the same list until it changes
  const before = announcedWallets();
  win.announce(solflare);
  assert.equal(announcedWallets(), before);
  assert.equal(told, 2);
  off();
});

test("wallets: one that withdraws is forgotten, and what is not a wallet is not listed", () => {
  resetWalletsForTest();
  const win = fakeWindow();
  const api = listenForWallets(win, event);
  const backpack = wallet("Backpack");
  const leave = api.register(backpack);
  api.register({ features: {} } as unknown as AnnouncedWallet, null as unknown as AnnouncedWallet);
  assert.deepEqual(
    announcedWallets().map((w) => w.name),
    ["Backpack"],
  );
  leave();
  assert.deepEqual(announcedWallets(), []);
  // a detail that is not a callback is ignored, and nothing throws
  win.dispatchEvent(event("wallet-standard:register-wallet", "not a callback"));
  assert.deepEqual(announcedWallets(), []);
});
