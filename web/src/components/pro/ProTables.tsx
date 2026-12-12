"use client";
// Pro's tables under the chart: positions (result, liquidation with and without protection, funding owed), the
// account's resting orders (cancel one, or all on a market), its history (the account log, including the settlements
// read from the account's own transactions), and the perp's funding (each hourly crank's rate, and what the position
// owes now that the program has not yet taken).

import { useState } from "react";
import { Button, Label } from "@/components/ui";
import { CandleLoader, Skel, SrStatus } from "@/components/ui/Loading";
import { bareLiquidation, client, protectionOf, summarize, useAccount, useVenue } from "@/lib/client";
import { cx } from "@/lib/cx";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { clock, left, price as fmtPrice, shortAddr, size as fmtSize, usd, usdSigned, when } from "@/lib/format";
import { fundingText, signTone } from "./ProTradeView";
import type { MyOrder } from "./lib/proState";
import { pro, usePro } from "./lib/usePro";

type Tab = "positions" | "orders" | "history" | "funding";

export function ProTables({ asset }: { asset: Asset }) {
  const [tab, setTab] = useState<Tab>("positions");
  const account = useAccount();
  const venue = useVenue();
  const ps = usePro();
  const s = summarize(account, venue);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = async (id: string, f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(id);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That did not go through.");
    } finally {
      setBusy(null);
    }
  };

  const positions = ASSETS.filter((a) => account.perps[a]);
  const tabs: { id: Tab; label: string; n?: number }[] = [
    { id: "positions", label: "Positions", n: positions.length },
    { id: "orders", label: "Open orders", n: ps.orders.length },
    { id: "history", label: "History" },
    { id: "funding", label: "Funding" },
  ];
  const nowSec = venue.now;

  return (
    <div className="min-w-0">
      <div role="tablist" aria-label="Account" className="flex gap-6 overflow-x-auto border-b border-rule">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cx(
              "-mb-px shrink-0 border-b py-2.5 text-[14px]",
              tab === t.id ? "border-fg font-medium text-fg" : "border-transparent text-fg-2 hover:text-fg",
            )}
          >
            {t.label}
            {t.n ? <span className="ml-1.5 tabular text-fg-3">{t.n}</span> : null}
          </button>
        ))}
      </div>
      {note && (
        <p role="status" className="mt-3 text-[13px] text-fg">
          <span className="label mr-2">Not sent</span>
          {note}
        </p>
      )}

      {tab === "positions" && (
        <Table
          head={["Market", "Size", "Entry", "Mark", "Result", "Liquidation", "Funding owed", ""]}
          loading={account.loading ? { rows: 1, label: "Loading your positions" } : null}
          empty={positions.length ? null : "No open position."}
        >
          {positions.map((a) => {
            const p = account.perps[a]!;
            const mark = venue.price[a];
            const prot = protectionOf(account, a);
            const liq = s.liquidation[a];
            const bare = prot.length ? bareLiquidation(account, venue, a) : null;
            const owed = ps.owedNow[a];
            return (
              <tr key={a} className="border-b border-rule">
                <Td>
                  <span className="font-medium">{a}-PERP</span>{" "}
                  <span className="text-fg-2">{p.size > 0 ? "long" : "short"}</span>
                  {prot.length > 0 && <span className="label ml-2 text-fg-3">protected</span>}
                </Td>
                <Td num>{fmtSize(a, Math.abs(p.size))}</Td>
                <Td num>{fmtPrice(a, p.entry)}</Td>
                <Td num>{mark ? fmtPrice(a, mark) : "—"}</Td>
                <Td num>
                  {s.pnl[a] != null ? <span className={signTone(s.pnl[a]!)}>{usdSigned(s.pnl[a]!)}</span> : "—"}
                </Td>
                <Td num>
                  {liq != null ? fmtPrice(a, liq) : "none in range"}
                  {prot.length > 0 && (
                    <span className="block text-[12px] text-fg-3">
                      {bare != null ? `${fmtPrice(a, bare)} without` : "none in range without"}
                    </span>
                  )}
                </Td>
                <Td num>
                  {owed != null ? (
                    <span className={signTone(-owed)}>
                      {owed >= 0 ? `−${usd(owed, true)}` : `+${usd(-owed, true)}`}
                    </span>
                  ) : (
                    "—"
                  )}
                </Td>
                <Td>
                  <Button
                    small
                    variant="line"
                    disabled={busy !== null}
                    onClick={() => act(`close-${a}`, () => client.close(a))}
                  >
                    {busy === `close-${a}` ? (
                      <>
                        Closing
                        <CandleLoader label={null} className="ml-2" />
                      </>
                    ) : (
                      "Close"
                    )}
                  </Button>
                </Td>
              </tr>
            );
          })}
        </Table>
      )}

      {tab === "orders" && (
        <>
          {!pro && (
            <p className="mt-3 text-[13px] text-fg-3">Resting orders live on the program&apos;s book on devnet.</p>
          )}
          <Table
            head={["Market", "Side", "Price", "Size", "Expires", ""]}
            loading={pro && (!ps.ready || account.loading) ? { rows: 1, label: "Loading your orders" } : null}
            empty={ps.orders.length ? null : pro ? "No resting orders." : null}
          >
            {ps.orders.map((o: MyOrder) => (
              <tr key={`${o.market}${o.orderId}`} className="border-b border-rule">
                <Td>
                  {o.kind === "perp"
                    ? `${o.asset}-PERP`
                    : o.outcome
                      ? `${o.asset} ${o.outcome.side} ${fmtPrice(o.asset, o.outcome.strike)} · ${when(o.outcome.expiry * 1000)}`
                      : shortAddr(o.market)}
                </Td>
                <Td>
                  {o.kind === "perp" ? (o.side === "bid" ? "Buy" : "Sell") : o.side === "bid" ? "Buy YES" : "Sell YES"}
                </Td>
                <Td num>{o.kind === "perp" ? fmtPrice(o.asset, o.price) : usd(o.price, true)}</Td>
                <Td num>{o.kind === "perp" ? fmtSize(o.asset, o.size) : o.size}</Td>
                <Td num>
                  {o.expiresAt ? (o.expiresAt > nowSec ? left((o.expiresAt - nowSec) * 1000) : "expired") : "GTC"}
                </Td>
                <Td>
                  <Button
                    small
                    variant="line"
                    disabled={busy !== null}
                    onClick={() => act(`c${o.orderId}`, () => pro!.cancelOrder(o))}
                  >
                    {busy === `c${o.orderId}` ? (
                      <>
                        Cancelling
                        <CandleLoader label={null} className="ml-2" />
                      </>
                    ) : (
                      "Cancel"
                    )}
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
          {ps.orders.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-3">
              {[...new Set(ps.orders.map((o) => o.market))].map((m) => {
                const o = ps.orders.find((x) => x.market === m)!;
                return (
                  <Button
                    key={m}
                    small
                    variant="line"
                    disabled={busy !== null}
                    onClick={() => act(`all${m}`, () => pro!.cancelAll(m))}
                  >
                    {busy === `all${m}` ? (
                      <>
                        Cancelling
                        <CandleLoader label={null} className="ml-2" />
                      </>
                    ) : (
                      `Cancel all on ${o.kind === "perp" ? `${o.asset}-PERP` : shortAddr(m)}`
                    )}
                  </Button>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === "history" && (
        <Table
          head={["Time", "What", ""]}
          loading={account.loading ? { rows: 2, label: "Loading your history" } : null}
          empty={account.events.length ? null : "Nothing has happened yet."}
        >
          {account.events.slice(0, 40).map((e) => (
            <tr key={e.id} className="border-b border-rule">
              <Td num>{clock(e.at)}</Td>
              <Td>{e.text}</Td>
              <Td>
                {e.sig && !e.sig.startsWith("mock") ? (
                  <a
                    className="ulink label"
                    href={`https://explorer.solana.com/tx/${e.sig}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortAddr(e.sig)} ↗
                  </a>
                ) : null}
              </Td>
            </tr>
          ))}
        </Table>
      )}

      {tab === "funding" && (
        <>
          <p className="mt-3 text-[13px] leading-snug text-fg-2">
            Funding is charged or paid every hour toward the oracle: rate = (book mid − oracle) / oracle ÷ 8, at most
            0.05% an hour; positive means longs pay. Your position settles it when it trades.
            {account.perps[asset] && ps.owedNow[asset] != null && (
              <>
                {" "}
                Owed now on your {asset} position:{" "}
                <span className="tabular text-fg">
                  {ps.owedNow[asset]! >= 0
                    ? usd(ps.owedNow[asset]!, true)
                    : `−${usd(-ps.owedNow[asset]!, true)} (owed to you)`}
                </span>
                .
              </>
            )}
          </p>
          <Table
            head={["Time", "Rate / h", "Book mid", "Oracle", ""]}
            loading={
              pro && !ps.scanned[asset] && !ps.funding[asset].length
                ? { rows: 3, label: "Loading the latest funding" }
                : null
            }
            empty={
              ps.funding[asset].length
                ? null
                : pro
                  ? `No funding among the market's last ${ps.scanned[asset]} transactions read.`
                  : "Funding is read from the program on devnet."
            }
          >
            {ps.funding[asset].slice(0, 24).map((f) => (
              <tr key={f.sig} className="border-b border-rule">
                <Td num>{clock(f.at * 1000)}</Td>
                <Td num>
                  <span className={signTone(f.ratePpm)}>{fundingText(f.ratePpm)}</span>
                </Td>
                <Td num>{fmtPrice(asset, f.mid)}</Td>
                <Td num>{fmtPrice(asset, f.oracle)}</Td>
                <Td>
                  <a
                    className="ulink label"
                    href={`https://explorer.solana.com/tx/${f.sig}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortAddr(f.sig)} ↗
                  </a>
                </Td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  );
}

/** `loading`: rows of bars (components/ui/Loading) while what fills the table is read; the empty line only once it is */
function Table({
  head,
  empty,
  loading = null,
  children,
}: {
  head: string[];
  empty: string | null;
  loading?: { rows: number; label: string } | null;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-rule">
            {head.map((h, i) => (
              <th key={i} scope="col" className="py-2 pr-4 text-left font-normal">
                {h && <Label>{h}</Label>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: loading.rows }, (_, r) => (
                <tr key={r} aria-hidden className="border-b border-rule">
                  {head.map((h, c) => (
                    <Td key={c}>{h ? <Skel w={c === 0 ? "9ch" : "5ch"} wave={r + c} /> : null}</Td>
                  ))}
                </tr>
              ))
            : children}
        </tbody>
      </table>
      {loading && <SrStatus>{loading.label}</SrStatus>}
      {!loading && empty && <p className="py-4 text-[14px] text-fg-3">{empty}</p>}
    </div>
  );
}

function Td({ children, num }: { children?: React.ReactNode; num?: boolean }) {
  return <td className={cx("py-2.5 pr-4 align-top", num && "tabular")}>{children}</td>;
}
