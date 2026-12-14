# Ankyra bots

Off-chain services for the Ankyra program on Solana devnet, in TypeScript on Node 24 with pnpm. The program decides
everything (margin, matching, settlement, liquidation); these services keep the markets alive. User-facing
descriptions: `docs/site/operate-architecture.md` and `docs/site/operate-keeper-mm.md` (rendered by the web app's docs).

| Service  | Entry                  | Signs as                  | Does                                                                                                                     |
| -------- | ---------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| pusher   | `src/pusher/main.ts`   | `Config.oracle_authority` | CoinGecko SOL/BTC price -> `push_price` whenever CoinGecko updates it (Analyst key, 10 s rounds; public API as fallback) |
| keeper   | `src/keeper/main.ts`   | `Config.keeper`           | lists markets, settles from the oracle ring, funding, liquidations, rolls, prune, close                                  |
| mm       | `src/mm/main.ts`       | its own owner key         | quotes every perp and outcome book from per-market sub-accounts                                                          |
| vol      | `src/vol/main.ts`      | `Config.keeper`           | hourly σ from 30 days of hourly prices (CoinGecko, then Coinbase, Binance)                                               |
| watchdog | `src/watchdog/main.ts` | nothing (reads only)      | alerts: service down/stale, oracle stale, pusher halted, settlement at risk, low SOL                                     |

## Prices: the CoinGecko push oracle

Program side: `program/INTERFACE.md` section 0. One `PriceOracle` PDA per asset (seeds `["oracle", asset]`), written
only by the oracle authority, read by the program for every check, with a ring of the last 32 pushes for settlement.

The pusher (`src/pusher`, rules in `decide.ts`, key and fallback in `source.ts`, client in `src/lib/coingecko.ts`):

- one `/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full` call per round;
- **the CoinGecko key:** the hackathon's Analyst key, a Pro API key, read from the file `COINGECKO_API_KEY_FILE`
  (`~/.config/ankyra/coingecko-analyst-key`, mode 600, never in git or a log) and sent as `x-cg-pro-api-key` on
  `pro-api.coingecko.com` (`COINGECKO_API_PLAN=demo` would send it as a Demo key instead; `COINGECKO_API_KEY` works
  too). Its `last_updated_at` moves about every 25 s, so a round runs every 10 s (`ANKYRA_PUSH_INTERVAL_SEC`), about
  8,600 calls a day, and a new price lands as soon as CoinGecko has one (measured on devnet: on-chain age
  34 s SOL / 38 s BTC on average, p90 48 s / 53 s, never above 60 s);
- **the public fallback:** when the key is refused (HTTP 401, 403, or 429 that outlasts one retry), CoinGecko Pro is
  unreachable, or the key is past `COINGECKO_API_KEY_EXPIRES`, the pusher switches to the public,
  keyless API by itself, for 10 minutes at a time, then tries the key again. One alert per incident (an error line
  and the watchdog's `pusher coingecko-fallback`), cleared when the key works again. On the public API a round runs
  every 60 s (`ANKYRA_PUSH_PUBLIC_INTERVAL_SEC`); its `last_updated_at` moves every 60–90 s. Without any key, the
  pusher runs on the public API from the start;
- `publish_time` is CoinGecko's `last_updated_at`; not newer than the on-chain one: skipped (never re-pushed); more
  than the program's skew (5 s) in the future: waits;
- a move above `Config.max_jump_bps` (the program's own integer check) is never split into smaller pushes: that asset
  halts (error log, watchdog alert `pusher halted-<asset>`) until the admin raises the cap, then the full catch-up
  price is pushed;
- HTTP 429 (and 502/503/504) are retried with backoff: `Retry-After`, else 2 s doubling, capped at 60 s; after 4
  retries the round is skipped.

Settlement (`src/keeper/settlement.ts`): the first push with `publish_time >= T` from the ring, the program's rule, so a
late send uses the same price. Once the ring has wrapped past T (about 32 minutes at one push a minute) the program
refuses (`SettlementPriceLost`): the keeper's watcher settles within seconds of that push, and the tick reports any
group still unsettled 15 minutes after T (`keeper settlement-at-risk`).

## Markets listed (rent)

Lean by default (`src/keeper/plan.ts`, `shared/src/rungs.ts`): hourly 3 strikes per asset; daily Protect one near rung
per side per asset (SOL ±5%, BTC ±2.5%: cheap short-term protection); weekly Protect one rung per side per asset
(SOL ±10%, BTC ±5%) on the next two Friday expiries, so one is always ≥ 7 days out; 10-minute series (`DEMO_MODE=1`)
one strike per side. About 22 markets standing at ~0.022 SOL rent each (~0.48 SOL); settled markets are claimed and closed, and rungs that leave the
ladder are closed once flat (rent back). `ANKYRA_LADDER=full` restores the 4-rungs-per-side ladder; tests run on the default and
pass the full ladder explicitly where a scenario needs several rungs (`ladder: 'full'`, `seriesFor('full')`).

## Setup

```sh
cd bots && pnpm install --frozen-lockfile
pnpm test && pnpm typecheck
```

Keys stay outside the repository: `~/.config/ankyra/bots/{pusher,keeper,mm}.json` (directory 700, files 600), or
`ANKYRA_KEYS_DIR` / `PUSHER_KEYPAIR` / `KEEPER_KEYPAIR` / `MM_KEYPAIR`. `.env.example` lists every setting; it holds no
secrets. Devnet and localnet only: the bots refuse any other genesis hash.

## Running

```sh
scripts/svc.sh start            # pusher, keeper, mm, vol, watchdog in tmux session "ankyra-svc", each in a restart loop
scripts/svc.sh status
scripts/svc.sh logs pusher
scripts/svc.sh restart <svc|all>
scripts/svc.sh stop <svc|all>   # a name or the word 'all'; SVC_DRY_RUN=1 prints what it would do
```

`scripts/svc.env` holds the committed defaults; private overrides (an API key, `ALERT_INBOX`) go in
`~/.config/ankyra/bots/svc.env`. Logs: `logs/<svc>.log` (JSON lines, rotated at 20 MB, 5 kept); each service also logs
its RPC request count every 10 minutes (`rpc calls (last 10 min)`). With the marker
`~/.config/ankyra/bots/RUNS_ON_VPS`, `svc.sh` refuses to start services on that machine (no double-running) unless
`SVC_FALLBACK=1`.

Before deploying a change on the transaction path: `pnpm smoke:devnet` runs the real adapter against devnet with
every send simulated (no state change, ~50 RPC requests) and exits 1 if an instruction fails to build or the
program's account checks reject it.

Fallback on another machine (the server down): start the FULL default set, never a subset, with
`SVC_FALLBACK=1 scripts/svc.sh start`; `pnpm fallback:check` must then pass (every default service running here,
oracle within Config's max age, σ within the program's 6 h). Stop each one by name once the server is back.

After restarting a service, verify it on the new process's own lines and its heartbeat, never on older log lines:
take `t=$(date -u +%Y-%m-%dT%H:%M:%SZ)` before the restart, then `scripts/logs-since-up.sh <svc> --after "$t"` (exit 3
until the new process has logged its start). Heartbeats: the pusher's pushes, the keeper's `lastTickAt`, the MM's
transactions on chain, the watchdog's `lastCheckAt`.

Dry runs: `pnpm pusher --dry-run` reads CoinGecko and the chain and logs what it would push; `pnpm keeper --dry-run`
and `pnpm mm --dry-run` use the in-memory engine.

## IDL

`src/chain/idl/program.json` and `program-types.ts` are copies of `program/client/src/idl` (`scripts/sync-idl.sh`);
`test/idl.test.ts` fails when they differ.
