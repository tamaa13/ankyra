"use client";
// Closing a position, in Simple and in Portfolio alike. Close asks first, in plain words, what it
// will do: the position sold, its protection sold back where someone is bidding (or kept, and still paying), and that
// nothing is withdrawn. Then it says what it did, and offers taking the cash out as a step of its own.

import { useState } from "react";
import { Button } from "@/components/ui";
import { CandleLoader } from "@/components/ui/Loading";
import { client } from "@/lib/client";
import { closeLines, type ClosePlan } from "@/lib/client/closePlan";
import { usd } from "@/lib/format";

/** "Close the SOL long?" with what it will do, and the two answers */
export function CloseConfirm({
  plan,
  busy,
  onConfirm,
  onCancel,
}: {
  plan: ClosePlan;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const side = plan.long ? "long" : "short";
  return (
    <div role="group" aria-label={`Close the ${plan.asset} ${side}`} className="border-t border-rule pt-4">
      <p className="text-[15px] font-medium tracking-[-0.01em] text-fg">
        Close the {plan.asset} {side}?
      </p>
      <ul className="mt-2.5 space-y-1.5 text-[13px] leading-snug text-fg-2">
        {closeLines(plan).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="line" small onClick={onConfirm} disabled={busy} className="border-fg">
          {busy ? (
            <>
              Closing <CandleLoader label="Closing" size={12} className="ml-2" />
            </>
          ) : (
            `Close the ${side}`
          )}
        </Button>
        <Button variant="quiet" small onClick={onCancel} disabled={busy}>
          Keep it open
        </Button>
      </div>
    </div>
  );
}

/** what the close did, and (when `free` is given) the cash it left in the account, to take out as its own step */
export function ClosedNote({ text, free, onDismiss }: { text: string; free?: number; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const withdraw = async (amount: number) => {
    setBusy(true);
    setError(null);
    try {
      setDone((await client.withdraw(amount)).text + ".");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The withdrawal did not go through.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className="border border-rule-strong p-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-[14px] leading-snug text-fg">{text}</p>
        <button type="button" onClick={onDismiss} className="ulink shrink-0 text-[13px] text-fg-2 hover:text-fg">
          Dismiss
        </button>
      </div>
      {done ? (
        <p className="mt-2 text-[13px] text-fg-2">{done}</p>
      ) : (
        free !== undefined &&
        free > 0.005 && (
          <p className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 text-[13px] text-fg-2">
            <span>{usd(free, true)} is free in your margin account. It stays there until you take it out.</span>
            <button
              type="button"
              className="ulink text-fg disabled:opacity-50"
              disabled={busy}
              onClick={() => withdraw(free)}
            >
              Withdraw {usd(free, true)} to your wallet
              {busy && <CandleLoader label="Withdrawing" size={12} className="ml-1.5" />}
            </button>
          </p>
        )
      )}
      {error && <p className="mt-2 text-[13px] text-fg">{error}</p>}
    </div>
  );
}
