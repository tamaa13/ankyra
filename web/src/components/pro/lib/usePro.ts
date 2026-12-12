"use client";
// Pro's extra chain state, read through one hook. The devnet module (./proChain) pulls in the Solana libraries, so it
// is only loaded in the devnet build, the same way lib/client loads its chain client; the mock build gets an empty
// state and Pro shows what needs devnet as such.

import { useSyncExternalStore } from "react";
import { EMPTY_PRO, type ProState } from "./proState";

/* eslint-disable @typescript-eslint/no-require-imports */
export const pro: typeof import("./proChain") | null =
  process.env.NEXT_PUBLIC_ANKYRA_CLIENT === "devnet" ? (require("./proChain") as typeof import("./proChain")) : null;
/* eslint-enable @typescript-eslint/no-require-imports */

const empty = () => EMPTY_PRO;
const noop = () => () => {};

export function usePro(): ProState {
  return useSyncExternalStore(pro ? pro.subscribePro : noop, pro ? pro.proState : empty, empty);
}
