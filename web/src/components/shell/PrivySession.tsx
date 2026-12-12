"use client";
// Privy on devnet: Google or an email code makes an embedded Solana wallet that signs without a popup; Phantom and
// Solflare connect as external wallets (they show their own approval). This component only holds Privy's provider and
// reports what its hooks say into lib/session, which the rest of the app reads. Signing in itself is our own modal on
// Privy's headless hooks (SignInModal.tsx, SignInPrivy.tsx): Privy's dialog is never opened. It is loaded in devnet
// mode with an app id configured, and never in the mock build (components/shell/Providers.tsx).

import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { useEffect, type ReactNode } from "react";
import { shortAddr } from "@/lib/format";
import { privyAttach, privyReport } from "@/lib/session";

const APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
// (made once: a new set of connectors on every render would reconnect the wallets)
const connectors = toSolanaWalletConnectors();
// Privy's own calls use the public devnet endpoint. The app's reads go through /api/rpc and its transactions through
// the relay; the server's RPC URL, which holds a key, is never given to the browser.
const rpcs = {
  "solana:devnet": {
    rpc: createSolanaRpc("https://api.devnet.solana.com"),
    rpcSubscriptions: createSolanaRpcSubscriptions("wss://api.devnet.solana.com"),
  },
};

export function PrivySession({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={APP_ID}
      config={{
        // (which ways in exist; our own modal offers them, Google first)
        loginMethods: ["google", "email", "wallet"],
        appearance: {
          theme: "dark",
          accentColor: "#ece9e1",
          walletChainType: "solana-only",
          walletList: ["phantom", "solflare", "detected_solana_wallets"],
          showWalletLoginFirst: false,
        },
        externalWallets: { solana: { connectors, chain: "solana:devnet" } },
        embeddedWallets: {
          solana: { createOnLogin: "users-without-wallets" },
          ethereum: { createOnLogin: "off" },
          showWalletUIs: false,
        },
        solana: { rpcs },
      }}
    >
      <Bridge />
      {children}
    </PrivyProvider>
  );
}

function Bridge() {
  const { ready, authenticated, user, logout } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { signTransaction } = useSignTransaction();

  useEffect(() => {
    privyAttach({ logout });
  }, [logout]);

  useEffect(() => {
    if (!ready) return privyReport("loading");
    if (!authenticated) return privyReport("out");
    // the embedded wallet if there is one, else the wallet the user connected
    const wallet = wallets.find((w) => w.standardWallet.name === "Privy") ?? wallets[0];
    // (signed in, but the embedded wallet is still being made: stay "loading" until it can sign)
    if (!walletsReady || !wallet) return privyReport("loading");
    privyReport("in", {
      label:
        user?.email?.address ?? user?.google?.email ?? `${wallet.standardWallet.name} ${shortAddr(wallet.address)}`,
      signer: {
        address: wallet.address,
        // sign only: the relay adds its signature as fee payer and sends
        sign: async (tx) =>
          (
            await signTransaction({
              transaction: tx,
              wallet,
              chain: "solana:devnet",
              options: { uiOptions: { showWalletUIs: false } },
            })
          ).signedTransaction,
      },
    });
  }, [ready, authenticated, walletsReady, wallets, user, signTransaction]);

  return null;
}
