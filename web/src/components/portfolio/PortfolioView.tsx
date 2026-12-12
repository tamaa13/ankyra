"use client";
import Link from "next/link";
import { useState, useRef } from "react";
import { Arrow, Button, Label, Rule, Status, Switch, dirTone } from "@/components/ui";
import { CandleLoader, Skel, SkelRows, SrStatus } from "@/components/ui/Loading";
import { Odometer } from "@/components/ui/Odometer";
import { closePlan } from "@/lib/client/closePlan";
import { CloseConfirm, ClosedNote } from "@/components/trade/CloseFlow";
import {
  client,
  protectionOf,
  settleState,
  skippedLine,
  summarize,
  useAccount,
  useVenue,
  type AccountEvent,
  type Leg,
} from "@/lib/client";
import { cx } from "@/lib/cx";
import { ASSETS, rollCeiling, type Asset } from "@/lib/engine/params";
import { rollWindow, AUTO_RENEW_WHY, autoRenewable } from "@/lib/engine/quote";
import {
  clock,
  decimalInput,
  left,
  pct,
  price as fmtPrice,
  size as fmtSize,
  usd,
  usdSigned,
  when,
  whenPast,
} from "@/lib/format";
import { SIGN_IN_HINT, requestSignIn, useSession } from "@/lib/session";

export function PortfolioView() {
  const session = useSession();
  const account = useAccount();
  const venue = useVenue();
  const s = summarize(account, venue);
  const positions = ASSETS.flatMap((a) => (account.perps[a] ? [account.perps[a]!] : []));
  const protecting = ASSETS.flatMap((a) => protectionOf(account, a));
  const others = account.legs.filter((l) => !protecting.includes(l));
  const [busy, setBusy] = useState<string | null>(null);
  const [amount, setAmount] = useState("100");
  const [error, setError] = useState<string | null>(null);
  // Close asks first (what it will do), then says what it did
  const [confirming, setConfirming] = useState<Asset | null>(null);
  const [closed, setClosed] = useState<string | null>(null);

  // (set at the click itself, before React re-renders the disabled button: a double click cannot send twice)
  const sending = useRef(false);
  const run = async (key: string, f: () => Promise<unknown>) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(key);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not go through.");
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };

  if (session.status === "out")
    return (
      <Empty
        title="Sign in to see your account"
        text={`Your equity, positions and protection show up here. ${SIGN_IN_HINT}`}
      >
        <Button arrow onClick={requestSignIn}>
          Sign in
        </Button>
      </Empty>
    );

  // how close the nearest liquidation is, in one word
  const rooms = positions.flatMap((p) => {
    const liq = s.liquidation[p.asset];
    const cur = venue.price[p.asset];
    return liq != null && cur ? [Math.abs(cur - liq) / cur] : [];
  });
  const nearest = rooms.length ? Math.min(...rooms) : null;
  const state = !positions.length
    ? { tone: "idle" as const, word: "No position" }
    : nearest !== null && nearest < 0.02
      ? { tone: "bad" as const, word: "Close to liquidation" }
      : { tone: "ok" as const, word: "Safe" };

  // (signed in, and the account not read yet: what it holds is drawn as on its way)
  const wait = !!account.loading;
  return (
    <div className="wrap pb-24 pt-8 lg:pt-10">
      <div className="flex items-baseline justify-between gap-6">
        <Label>Equity in your margin account</Label>
        <Status tone={state.tone}>{state.word}</Status>
      </div>
      <h1 className="mt-4 text-[clamp(3.5rem,1.6rem+7.4vw,8rem)] font-bold leading-[0.86] tracking-[-0.055em] text-fg">
        {/* (the account has not been read yet: its figures are on their way, they are not zero) */}
        {wait ? (
          <span className="inline-flex h-[1em] items-center">
            <Skel w="3.4em" h="0.7em" />
            <SrStatus>Reading your account</SrStatus>
          </span>
        ) : (
          <Odometer value={usd(s.equity, true)} />
        )}
      </h1>
      <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-6 border-t border-rule-strong pt-5 sm:grid-cols-4">
        <Fig k="Margin used">{wait ? <Skel w="6ch" /> : usd(s.marginUsed, true)}</Fig>
        <Fig k="Free">{wait ? <Skel w="6ch" wave={1} /> : usd(Math.max(0, s.free), true)}</Fig>
        <Fig k="In your wallet">{wait ? <Skel w="7ch" wave={2} /> : usd(account.wallet, true)}</Fig>
        <Fig k="Nearest liquidation">
          {wait ? <Skel w="8ch" wave={3} /> : nearest !== null ? `${pct(nearest)} away` : "—"}
        </Fig>
      </dl>
      {!!account.debt && account.debt > 0.005 && (
        <p className="mt-5 border-t border-rule pt-4 text-[14px] leading-snug text-fg">
          This account owes {usd(account.debt, true)}. A liquidation left it short and the shortfall was covered for it.
          It is repaid first from whatever its outcome positions pay out.
        </p>
      )}
      {account.wallet > 0.005 && (
        <form
          className="mt-5 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-t border-rule pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            const x = Math.min(account.wallet, Number(amount));
            if (x > 0) void run("deposit", () => client.deposit(x));
          }}
        >
          <label htmlFor="deposit" className="text-[14px] text-fg-2">
            Move test USDC from your wallet into the margin account. An order does this by itself for what it needs.
          </label>
          <span className="flex items-baseline gap-4">
            <span className="flex items-baseline gap-1 border-b border-rule-strong focus-within:border-fg">
              <span className="text-[14px] text-fg-3">$</span>
              <input
                id="deposit"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(decimalInput(e.target.value))}
                className="tabular w-20 bg-transparent py-0.5 text-right text-[15px] text-fg outline-none"
              />
            </span>
            <button
              type="submit"
              className="ulink text-[14px] text-fg disabled:opacity-50"
              disabled={busy === "deposit" || !(Number(amount) > 0)}
            >
              Deposit
              {busy === "deposit" && <CandleLoader label="Depositing" size={12} className="ml-1.5" />}
            </button>
          </span>
        </form>
      )}
      {s.withdrawable > 0.005 && (
        <div className="mt-5 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-t border-rule pt-4">
          <span className="text-[14px] text-fg-2">
            {usd(s.withdrawable, true)} is more than your positions require.
            {positions.length ? " Taking it out brings liquidation closer." : ""}
          </span>
          <button
            type="button"
            className="ulink text-[14px] text-fg disabled:opacity-50"
            disabled={busy === "withdraw"}
            onClick={() => run("withdraw", () => client.withdraw(s.withdrawable))}
          >
            Withdraw to wallet
            {busy === "withdraw" && <CandleLoader label="Withdrawing" size={12} className="ml-1.5" />}
          </button>
        </div>
      )}

      {/* positions */}
      <SectionHead title="Positions" />
      {closed && (
        <div className="mb-5">
          <ClosedNote text={closed} onDismiss={() => setClosed(null)} />
        </div>
      )}
      {wait ? (
        <SkelRows
          rows={2}
          cols={["9ch", "7ch", "5ch", "5ch", "6ch", "5ch"]}
          row="grid h-[72px] grid-cols-6 items-center gap-x-6 border-b border-rule"
          label={null}
        />
      ) : positions.length === 0 ? (
        <Hint text="No open position. Open a SOL or BTC perp, with or without protection.">
          <Link href="/trade/sol" className="group ulink inline-flex items-center gap-1.5 text-[15px] text-fg">
            Go to Trade <Arrow className="nudge inline-block size-[10px]" />
          </Link>
        </Hint>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-rule">
                {["Market", "Size", "Entry", "Price", "Result", "Liquidation", ""].map((h) => (
                  <th key={h} className="label py-2.5 pr-6 font-normal text-fg-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => {
                const cur = venue.price[p.asset];
                const liq = s.liquidation[p.asset];
                const covered = protectionOf(account, p.asset).length > 0;
                return [
                  <tr key={p.asset} className="border-b border-rule align-baseline">
                    <td className="py-4 pr-6">
                      <span className="text-[17px] font-medium tracking-[-0.02em] text-fg">
                        {p.asset} <span className={dirTone(p.size)}>{p.size > 0 ? "long" : "short"}</span>
                      </span>
                      <span className="mt-1 block text-[13px] text-fg-2">
                        {covered ? "Protected" : "No protection"}
                      </span>
                    </td>
                    <td className="tabular py-4 pr-6 text-[15px] text-fg">
                      {fmtSize(p.asset, Math.abs(p.size))} {p.asset}
                    </td>
                    <td className="tabular py-4 pr-6 text-[15px] text-fg">{fmtPrice(p.asset, p.entry)}</td>
                    <td className="tabular py-4 pr-6 text-[15px] text-fg">{cur ? fmtPrice(p.asset, cur) : "—"}</td>
                    <td className={cx("tabular py-4 pr-6 text-[15px]", dirTone(s.pnl[p.asset] ?? 0, 0.005))}>
                      {usdSigned(s.pnl[p.asset] ?? 0)}
                    </td>
                    <td className="tabular py-4 pr-6 text-[15px] text-fg">
                      {liq != null ? fmtPrice(p.asset, liq) : "none in range"}
                      {p.bareLiquidation !== null && covered && (
                        <span className="mt-1 block text-[13px] text-fg-2">
                          {fmtPrice(p.asset, p.bareLiquidation)} without protection
                        </span>
                      )}
                    </td>
                    <td className="py-4 text-right">
                      <Button
                        variant="line"
                        small
                        onClick={() => setConfirming(p.asset)}
                        disabled={busy !== null || confirming === p.asset}
                      >
                        Close
                      </Button>
                    </td>
                  </tr>,
                  confirming === p.asset && (
                    <tr key={`${p.asset}-close`} className="border-b border-rule">
                      <td colSpan={7} className="pb-5">
                        <CloseConfirm
                          plan={closePlan(account, venue, p.asset)!}
                          busy={busy === p.asset}
                          onConfirm={() =>
                            run(p.asset, async () => {
                              setClosed((await client.close(p.asset)).text);
                              setConfirming(null);
                            })
                          }
                          onCancel={() => setConfirming(null)}
                        />
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      {error && <p className="mt-3 text-[14px] text-fg">{error}</p>}

      {/* protection */}
      <h2 className="mt-16 text-title font-medium text-fg">Protection</h2>
      <Rule strong className="mt-4" />
      {wait ? (
        <SkelRows
          rows={1}
          cols={["26ch", "10ch"]}
          row="grid h-[88px] grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-center gap-x-8 border-b border-rule"
          label={null}
        />
      ) : protecting.length === 0 ? (
        <Hint
          text={
            positions.length
              ? "Your position has no protection. Add it from the Trade ticket: switch Protect on and open more of the same position."
              : "Nothing protected yet. Protection is added on the Trade ticket, in the same signature as the position."
          }
        />
      ) : (
        <ul>
          {protecting.map((l) => {
            const ms = (l.market.expiry - venue.now) * 1000;
            const soon = l.market.expiry - venue.now < rollWindow(l.market.series);
            const ended = settleState(
              l,
              venue.now,
              (x) => fmtPrice(l.market.asset, x),
              (x) => usd(x),
            );
            return (
              <li
                key={l.market.id}
                className="grid items-center gap-x-8 gap-y-3 border-b border-rule py-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
              >
                <div className="min-w-0">
                  <span className="label mb-1.5 block text-fg-2">
                    Protection on {l.market.asset} {(account.perps[l.market.asset]?.size ?? 0) > 0 ? "long" : "short"}
                  </span>
                  <span className="text-[17px] font-medium tracking-[-0.02em] text-fg">
                    Pays {usd(l.qty)} if {l.market.asset} is {l.market.side} {fmtPrice(l.market.asset, l.market.strike)}
                  </span>
                  <span className="mt-1 block text-[13px] text-fg-2">
                    Checked {when(l.market.expiry * 1000)} · {l.qty} contracts · cost {usd(l.cost, true)}
                  </span>
                </div>
                <div className="flex flex-col gap-1 sm:items-end">
                  <Status tone={soon ? "bad" : "ok"}>
                    {ended.state === "settled"
                      ? "Settled"
                      : ended.state === "settling"
                        ? "Settling"
                        : soon
                          ? l.roll && autoRenewable(l.market.series)
                            ? l.skipped
                              ? "Not renewed yet"
                              : "Renewing"
                            : "Ending soon"
                          : "Active"}
                  </Status>
                  {ended.state === "open" ? (
                    <span className="tabular text-[15px] text-fg">{venue.now ? left(ms) : "—"} left</span>
                  ) : (
                    <span className="max-w-[40ch] text-[13px] leading-snug text-fg sm:text-right">{ended.text}</span>
                  )}
                  {l.skipped && l.market.expiry > venue.now && (
                    <span className="max-w-[40ch] text-[13px] leading-snug text-fg sm:text-right">
                      {skippedLine(l.skipped, l.market.expiry, venue.now, (x) => usd(x, true), clock)}
                    </span>
                  )}
                  {/* auto-renew is set per protection, as on chain; only daily and weekly protection renews */}
                  {autoRenewable(l.market.series) ? (
                    <label className="mt-1 flex items-center gap-3">
                      <span className={cx("text-[13px]", l.roll ? "text-fg" : "text-fg-2")}>
                        {l.roll ? `Renews by itself, up to ${usd(l.roll, true)} a renewal` : "Does not renew"}
                      </span>
                      <Switch
                        label="Renew this protection automatically"
                        checked={!!l.roll}
                        onChange={(v) =>
                          run("roll", () => client.setAutoRoll(l.market.id, v ? rollCeiling(l.cost) : 0))
                        }
                      />
                    </label>
                  ) : (
                    <span className="mt-1 max-w-[40ch] text-[13px] leading-snug text-fg-2 sm:text-right">
                      Does not renew. {AUTO_RENEW_WHY}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* everything else held in outcome markets */}
      {others.length > 0 && (
        <>
          <SectionHead title="Contracts" />
          <ul>
            {others.map((l) => (
              <OtherLeg
                key={l.market.id}
                l={l}
                now={venue.now}
                onStopRenewing={() => run("roll", () => client.setAutoRoll(l.market.id, 0))}
              />
            ))}
          </ul>
        </>
      )}

      {/* history */}
      <SectionHead title="History" />
      {account.events.length === 0 ? (
        <Hint text="Nothing has happened yet. Use Faucet at the top right to get test USDC, then open a position." />
      ) : (
        <ol>
          {account.events.slice(0, 40).map((e) => (
            <EventRow key={e.id} e={e} />
          ))}
        </ol>
      )}
    </div>
  );
}

function OtherLeg({ l, now, onStopRenewing }: { l: Leg; now: number; onStopRenewing: () => void }) {
  const n = Math.abs(l.qty);
  const st = settleState(
    l,
    now,
    (x) => fmtPrice(l.market.asset, x),
    (x) => usd(x),
  );
  // a protection contract whose position is gone (closed with no buyer for it, or liquidated): it still pays if the
  // price ends there, and it must not go on renewing unseen
  const leftover = l.qty > 0 && l.market.series !== "predict-hourly";
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 border-b border-rule py-3.5">
      <span className="text-[15px] text-fg">
        {leftover && <span className="label mb-1 block text-fg-2">Protection, its position is closed</span>}
        {l.qty > 0 ? "Yes" : "No"}: {l.market.asset} {l.market.side}{" "}
        <span className="tabular">{fmtPrice(l.market.asset, l.market.strike)}</span> at {when(l.market.expiry * 1000)}
        <span className="text-fg-2">
          {" "}
          · {n} contracts · paid {usd(l.cost, true)} · pays {usd(n)} if right
        </span>
        {st.state !== "open" && <span className="mt-1 block text-[13px] text-fg">{st.text}</span>}
        {leftover && st.state === "open" && (
          <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className={cx("text-[13px] leading-snug", l.roll ? "text-fg" : "text-fg-2")}>
              {l.roll
                ? `Still set to renew by itself, up to ${usd(l.roll, true)} a renewal, with nothing left to protect.`
                : "Does not renew. It pays if the price ends there, and then it is over."}
            </span>
            {!!l.roll && (
              <Switch label="Renew this protection automatically" checked onChange={(v) => !v && onStopRenewing()} />
            )}
          </span>
        )}
      </span>
      <span className="tabular font-mono text-[12px] text-fg-2">
        {st.state === "open"
          ? now
            ? left((l.market.expiry - now) * 1000)
            : ""
          : st.state === "settling"
            ? "Settling…"
            : "Settled"}
      </span>
    </li>
  );
}

function EventRow({ e }: { e: AccountEvent }) {
  const key = e.kind === "saved" || e.kind === "liquidated" || e.kind === "paid";
  return (
    <li className="enter grid grid-cols-[5.75rem_minmax(0,1fr)] items-baseline gap-x-4 border-b border-rule py-3 sm:grid-cols-[5.75rem_minmax(0,1fr)_auto]">
      <span className="tabular font-mono text-[12px] text-fg-2">{whenPast(e.at)}</span>
      {/* (a readable measure: a long line wraps at about 62 characters instead of running the page's width) */}
      <span className={cx("max-w-[62ch] text-[15px] leading-snug", key ? "font-medium text-fg" : "text-fg-2")}>
        {e.text}
      </span>
      {e.sig &&
        (e.sig.startsWith("mock:") ? (
          <span className="font-mono text-[11px] text-fg-3 max-sm:col-start-2">{e.sig.slice(0, 13)}…</span>
        ) : (
          <a
            href={`https://explorer.solana.com/tx/${e.sig}?cluster=devnet`}
            target="_blank"
            rel="noreferrer"
            className="ulink font-mono text-[11px] text-fg-2 hover:text-fg max-sm:col-start-2"
          >
            {e.sig.slice(0, 8)}… ↗
          </a>
        ))}
    </li>
  );
}

function Fig({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <dt className="label text-fg-2">{k}</dt>
      <dd className="tabular text-[clamp(1.25rem,0.9rem+1.1vw,1.75rem)] font-medium leading-none tracking-[-0.03em] text-fg">
        {children}
      </dd>
    </div>
  );
}

function SectionHead({ title }: { title: string }) {
  return (
    <>
      <h2 className="mt-16 text-title font-medium text-fg">{title}</h2>
      <Rule strong className="mt-4" />
    </>
  );
}

function Hint({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-3 border-b border-rule py-5">
      <p className="max-w-[62ch] text-[15px] leading-snug text-fg-2">{text}</p>
      {children}
    </div>
  );
}

function Empty({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  return (
    <div className="wrap pb-24 pt-16">
      <h1 className="max-w-[16ch] text-head font-bold leading-[0.95] tracking-[-0.045em] text-fg">{title}</h1>
      <p className="mt-5 max-w-[52ch] text-lede text-fg-2">{text}</p>
      <div className="mt-8">{children}</div>
    </div>
  );
}
