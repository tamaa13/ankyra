"use client";
import type { ComponentType, ReactNode } from "react";

// Privy is only part of the devnet build with an app id configured. The condition is spelled out on the environment
// variables so the bundler drops the import, and the whole SDK, from the mock build.
/* eslint-disable @typescript-eslint/no-require-imports */
const PrivySession: ComponentType<{ children: ReactNode }> | null =
  process.env.NEXT_PUBLIC_ANKYRA_CLIENT === "devnet" && process.env.NEXT_PUBLIC_PRIVY_APP_ID
    ? (require("./PrivySession") as typeof import("./PrivySession")).PrivySession
    : null;
/* eslint-enable @typescript-eslint/no-require-imports */

export function Providers({ children }: { children: ReactNode }) {
  return PrivySession ? <PrivySession>{children}</PrivySession> : <>{children}</>;
}
