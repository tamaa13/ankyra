/**
 * Cross-check vectors for the program's on-chain (fixed-point) math. Deterministic, so
 * the committed JSON can be regenerated and diffed: `pnpm vectors`, and
 * shared/test/vectors.test.ts fails if the committed file is stale.
 */
import { yesFairValue } from "./fairValue.ts";
import type { OutcomeSide } from "./fairValue.ts";
import { DEFAULT_MARGIN_PARAMS, margin } from "./margin.ts";
import type { Portfolio } from "./margin.ts";

export interface FairValueVector {
  spot: number;
  strike: number;
  sigma: number;
  tauSeconds: number;
  side: OutcomeSide;
  yes: number;
}

export function fairValueVectors(): FairValueVector[] {
  const out: FairValueVector[] = [];
  const cases: Array<[number, number[]]> = [
    [72.31, [60, 66, 69, 72, 72.31, 75, 80, 90]],
    [59750, [50000, 55000, 58000, 59750, 61000, 65000]],
  ];
  for (const [spot, strikes] of cases) {
    for (const strike of strikes) {
      for (const sigma of [0.3, 0.65, 1.2]) {
        for (const tauSeconds of [0, 1, 600, 3600, 86400, 7 * 86400]) {
          for (const side of ["above", "below"] as const) {
            out.push({
              spot,
              strike,
              sigma,
              tauSeconds,
              side,
              yes: yesFairValue({ spot, strike, sigma, tauSeconds, side }),
            });
          }
        }
      }
    }
  }
  return out;
}

export interface MarginVector {
  name: string;
  asset: "SOL" | "BTC";
  spot: number;
  portfolio: Portfolio;
  params: (typeof DEFAULT_MARGIN_PARAMS)["SOL"];
  expect: {
    equity: number;
    maintenanceEquity: number;
    initialMargin: number;
    maintenanceMargin: number;
    worstLoss: number;
    worstMove: number;
    liquidatable: boolean;
  };
}

export function marginVectors(): MarginVector[] {
  const spec: Array<{
    name: string;
    asset: "SOL" | "BTC";
    spot: number;
    portfolio: Portfolio;
    mode?: "points" | "interval";
  }> = [
    {
      name: "sol long unprotected",
      asset: "SOL",
      spot: 72.31,
      portfolio: { collateral: 80, perpSize: 10, perpEntry: 72.31, outcomes: [] },
    },
    {
      name: "sol short unprotected",
      asset: "SOL",
      spot: 72.31,
      portfolio: { collateral: 80, perpSize: -10, perpEntry: 72.31, outcomes: [] },
    },
    {
      name: "btc long unprotected",
      asset: "BTC",
      spot: 59750,
      portfolio: { collateral: 3000, perpSize: 1, perpEntry: 59750, outcomes: [] },
    },
    {
      name: "sol long + below 69 (3d) x120",
      asset: "SOL",
      spot: 72.31,
      portfolio: {
        collateral: 45,
        perpSize: 10,
        perpEntry: 72.31,
        outcomes: [{ side: "below", strike: 69, tauSeconds: 3 * 86400, sigma: 0.65, yes: 120, no: 0 }],
      },
    },
    {
      name: "grid-gap trade, interval mode",
      asset: "SOL",
      spot: 72.31,
      portfolio: {
        collateral: 70,
        perpSize: 10,
        perpEntry: 72.31,
        outcomes: [{ side: "below", strike: 67, tauSeconds: 86400, sigma: 0.65, yes: 60, no: 0 }],
      },
    },
    {
      name: "grid-gap trade, points mode (gameable, for contrast)",
      asset: "SOL",
      spot: 72.31,
      mode: "points",
      portfolio: {
        collateral: 70,
        perpSize: 10,
        perpEntry: 72.31,
        outcomes: [{ side: "below", strike: 67, tauSeconds: 86400, sigma: 0.65, yes: 60, no: 0 }],
      },
    },
    {
      name: "btc short in loss + 2000 YES / 300 NO above 61000 (1d), liquidatable",
      asset: "BTC",
      spot: 61000,
      portfolio: {
        collateral: 1500,
        perpSize: -1,
        perpEntry: 59750,
        fundingOwed: 3.5,
        outcomes: [{ side: "above", strike: 61000, tauSeconds: 86400, sigma: 0.58, yes: 2000, no: 300 }],
      },
    },
    {
      name: "book bid below model (min rule)",
      asset: "SOL",
      spot: 72,
      portfolio: {
        collateral: 30,
        perpSize: 5,
        perpEntry: 72,
        outcomes: [
          {
            side: "below",
            strike: 69,
            tauSeconds: 86400,
            sigma: 0.65,
            yes: 100,
            no: 0,
            top: { bestYesBid: 0.05, bestYesAsk: 0.2 },
          },
        ],
      },
    },
  ];
  return spec.map((s) => {
    const params = { ...DEFAULT_MARGIN_PARAMS[s.asset], ...(s.mode ? { scenarioMode: s.mode } : {}) };
    const r = margin(s.portfolio, s.spot, params);
    return {
      name: s.name,
      asset: s.asset,
      spot: s.spot,
      portfolio: s.portfolio,
      params,
      expect: {
        equity: r.equity,
        maintenanceEquity: r.maintenanceEquity,
        initialMargin: r.initialMargin,
        maintenanceMargin: r.maintenanceMargin,
        worstLoss: r.worstLoss,
        worstMove: r.worstMove,
        liquidatable: r.liquidatable,
      },
    };
  });
}

export function allVectors() {
  return {
    description:
      "Reference values from @ankyra/shared for cross-checking the program math. Floats (f64). Fixed-point implementations should match within their documented rounding (rounding against the user).",
    conventions: {
      tau: "seconds; year = 365 days",
      fairValue:
        "YES above K = N(d), below K = N(-d), d = (ln(S/K) - sigma^2 tau/2)/(sigma sqrt(tau)); tau<=0 or sigma*sqrt(tau)<1e-9 -> intrinsic (strict inequality, 0 at S==K)",
      margin:
        "see bots/shared/src/margin.ts header. equity = initial-check equity (credit min(book bid, model)); maintenanceEquity = liquidation equity (credit model only); liquidatable = maintenanceEquity < maintenanceMargin",
    },
    fairValue: fairValueVectors(),
    margin: marginVectors(),
  };
}
