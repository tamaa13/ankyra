---
title: Verify it yourself
group: Reference
order: 4
description: "Two read-only scripts check the deployed code, the oracles, the vault's solvency and any wallet's account and history on devnet, with no keys."
code:
  - program/scripts/verify.ts
  - program/scripts/devnet/inspect_user.ts
  - program/deployments/devnet-longtail.json
---

Both scripts only read from devnet. They need Node 22.6 or newer and no keys.

```sh
cd program && npm install
npm run verify                     # the deployment
npm run inspect -- <wallet> [sub]  # one account
```

They use the public devnet RPC; set `ANKYRA_RPC=<url>` to use another.

## `npm run verify`

It prints the following, and exits non-zero if any check fails:

- **The code.** The program's upgrade authority, and the sha256 of the code on-chain compared with the recorded build (`program/deployments/devnet-longtail.json` → `current`: size and hash).
- **The roles and the oracles.** Admin, keeper, oracle authority and its guards. For each asset: the latest price and its age, and a check that the asset reads its own PriceOracle PDA, last written by the oracle authority.
- **Solvency, exactly.** The vault's USDC against everything the program owes:
  - Σ collateral
  - \+ Σ perp cost basis
  - − unsettled funding
  - − unsettled socialized loss
  - \+ outcome escrow
  - \+ fees.

  It also checks that perp positions net to zero and counts accounts with negative collateral.
- **Insurance:** balance, paid out, socialized loss, bad debt.
- **Counts:** accounts, markets, open interest.
- **Settlements:** the latest outcome settlements, with the publish time, outcome and **lag after expiry**.

## `npm run inspect -- <wallet>`

For a wallet and sub-account, it prints:
- the margin account: cash, reserved cash, totals deposited and withdrawn;
- each perp: size, cost basis, open orders, realized PnL;
- each outcome position: market, strike, expiry, quantity, auto-renew cap;
- the decoded events of its recent transactions.

## Rebuild the program and compare

The toolchain is pinned: `program/scripts/env.sh` fixes Agave 4.1.2 by path; Anchor is 1.2.2, Rust 1.89.0.

```sh
cd program && source scripts/env.sh
cargo build-sbf --arch v3
shasum -a 256 target/deploy/ankyra.so   # the same hash as `npm run verify` prints for the code on-chain
cargo test -p ankyra                    # the tests run against that binary
```
