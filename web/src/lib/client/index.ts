"use client";
// The client the pages use, and the two hooks they read through. Switching to devnet is one setting (./mode.ts):
//   NEXT_PUBLIC_ANKYRA_CLIENT=devnet   the program, through ./chain.ts
//   (anything else)                    the browser mock, ./mock.ts

import { useMemo, useSyncExternalStore } from "react";
import { useNow } from "@/lib/now";
import { usePrices } from "@/lib/prices/store";
import { mockVenue } from "@/lib/venue/mock";
import { useSigma } from "@/lib/venue/sigma";
import { exclusive } from "./exclusive";
import { mockClient } from "./mock";
import { CLIENT_MODE } from "./mode";
import { EMPTY_ACCOUNT, type TradeClient, type AccountState, type Venue } from "./types";
import type { Health } from "./view";

export { CLIENT_MODE };

// The devnet client pulls in the Solana libraries, so it is only loaded when it is the one in force. The condition
// is spelled out on the environment variable itself so the bundler can drop the branch from the mock build.
/* eslint-disable @typescript-eslint/no-require-imports */
const chain: typeof import("./chain") | null =
  process.env.NEXT_PUBLIC_ANKYRA_CLIENT === "devnet" ? (require("./chain") as typeof import("./chain")) : null;
/* eslint-enable @typescript-eslint/no-require-imports */

// (one write at a time: a second click while a transaction is on its way is refused, see ./exclusive.ts)
export const client: TradeClient = exclusive<TradeClient>(chain ? chain.chainClient : mockClient, [
  "faucet",
  "open",
  "close",
  "buyOutcome",
  "deposit",
  "withdraw",
  "setAutoRoll",
]);

const emptyAccount = () => EMPTY_ACCOUNT;
export const useAccount = (): AccountState => useSyncExternalStore(client.subscribe, client.account, emptyAccount);

/** the mock venue: rebuilt when a price, σ or the second changes */
function useMockVenue(): Venue {
  const prices = usePrices();
  const sigma = useSigma();
  const now = useNow();
  const sol = prices.SOL?.price ?? null;
  const btc = prices.BTC?.price ?? null;
  const sec = Math.floor(now / 1000);
  return useMemo(() => mockVenue({ SOL: sol, BTC: btc }, sigma, sec), [sol, btc, sigma, sec]);
}

const chainVersion = () => chain!.chainStatus().version;
const zero = () => 0;
/** the devnet venue: rebuilt when the chain state or the second changes */
function useChainVenue(): Venue {
  const version = useSyncExternalStore(client.subscribe, chainVersion, zero);
  const sec = Math.floor(useNow() / 1000);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the dependency: chainVenue reads the store it counts
  return useMemo(() => chain!.chainVenue(sec), [version, sec]);
}

// (the mode is fixed at build time, so the same hook runs on every render)
export const useVenue: () => Venue = chain ? useChainVenue : useMockVenue;

/** devnet only: the last read of the chain failed */
export function useChainStale(): boolean {
  const stale = () => (chain ? chain.chainStatus().stale : false);
  return useSyncExternalStore(client.subscribe, stale, () => false);
}

/** devnet only: upkeep signals read from the chain (liquidity paused, keeper delayed). The mock has neither. */
export function useHealth(): Health | null {
  const version = useSyncExternalStore(client.subscribe, chain ? chainVersion : zero, zero);
  const sec = Math.floor(useNow() / 15_000) * 15;
  // (`version` is the dependency: chainHealth reads the store it counts)
  return useMemo(() => (chain && version > 0 ? chain.chainHealth(sec) : null), [version, sec]);
}

export * from "./types";
export {
  bareLiquidation,
  summarize,
  protectionOf,
  outcomeDeposit,
  type Summary,
  skippedLine,
  settleState,
  type Health,
} from "./view";
