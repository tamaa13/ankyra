---
title: Security
group: Background
order: 1
description: "The threat model, what the program checks, what we test after every step, and three independent reviews with every finding and its fix. Not a professional audit."
code:
  - program/SECURITY.md
  - program/programs/ankyra/tests/audit.rs
  - program/programs/ankyra/tests/review3.rs
  - program/programs/ankyra/tests/fuzz.rs
---

> **Note.** Ankyra is a hackathon build on devnet. It has had **no professional audit**. The full self-review is `program/SECURITY.md`; this page summarizes it.

## What we defend against

Any user, any combination of accounts, the market maker, a liquidator, and a misbehaving keeper. No one of them may:
- withdraw more than their margin allows, or create value;
- dodge a margin check by leaving out or swapping accounts;
- settle at a price of their choosing;
- liquidate a healthy account;
- take anyone else's funds.

The keeper is trusted only for the jobs listed in [Instructions](/docs/instructions), and each of those is bounded by on-chain rules.

## What the program checks

- **Signers and roles** on every instruction; the margin account's owner must sign for anything that spends its money.
- **Accounts:** PDA seeds, the USDC mint, and every market or oracle account passed for a margin check (missing or substituted ones are refused).
- **The oracle:** the asset's own PriceOracle account only, written only by the oracle authority within its guards, and at most 300 s old. There is no admin price.
- **Arithmetic:** integer fixed point, checked operations, rounding always against the account.

## What we test after every step

The randomized tests (two fuzzers, tens of thousands of random actions) and every end-to-end test check that:

1. **No value is created.** The vault holds at least everything owed. A stricter check also refuses to net one account's negative balance against others'.
2. **Perps net to zero** across all accounts.
3. **Outcomes are fully backed:** YES outstanding = NO outstanding = open pairs, and escrow = pairs × $1.
4. **Books and reservations agree:** every resting order's reservation is recorded on its owner exactly once.
5. **An expired order never fills**, and never sets a price.

`npm run verify` checks (1) and (2) on devnet at any time.

## Three independent reviews

Each review was done by a fresh AI reviewer that had not seen the earlier ones or our conclusions. Each wrote its own proof-of-concept tests against the real binary. Every finding below is fixed with a regression test unless noted.

| Review | Scope | Found | Notable |
|---|---|---|---|
| 1 | the whole program at v0.2 | 1 critical, 2 high, 2 medium, 1 low | **C1:** a resting perp order priced far from the oracle could drain the vault. Fixed with a price band and a band charge, and refused on devnet. M1, a spoofable book cap on initial credit, is documented, not fixed |
| 2 | the v0.3 fixes, matching, liquidation | 1 high, 5 medium | **R2:** a resting order backed by credit that could expire worthless was a free option on the insurance fund. Resting perp orders now need cash. The bad-debt waterfall was rebuilt (`resolve_bankruptcy`) |
| 3 | the v0.5 changes (order expiry, roll window) | 1 medium, 2 low, 6 info | **F3:** a keeper could chain protection renewals through markets listed seconds apart. Renewals are now limited to one per series period |

**Totals:** 1 critical, 3 high, 8 medium, 3 low; all fixed except M1. The number of real findings each fresh pass turned up is itself the argument for a professional audit before any mainnet use.

## Known limitations

`program/SECURITY.md` §7 lists them (L1–L16). The ones a user should know are on [Limits, stated](/docs/limits).
