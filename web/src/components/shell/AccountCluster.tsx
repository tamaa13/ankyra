"use client";
import { useEffect, useRef, useState } from "react";
import { Button, Label, Status } from "@/components/ui";
import { CLIENT_MODE, client, useAccount, useChainStale } from "@/lib/client";
import { shortAddr, usd } from "@/lib/format";
import { requestSignIn, signOut, useSession } from "@/lib/session";
import { CandleLoader, Skel } from "@/components/ui/Loading";

/** The header's right side: the network, the USDC in your wallet, the faucet, and who you are (or the way to sign in). */
export function AccountCluster() {
  const session = useSession();
  const account = useAccount();
  const chainStale = useChainStale();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  /** the wallet's SOL, read when the menu is opened (devnet only; one small read) */
  const [sol, setSol] = useState<number | null>(null);
  const address = session.address ?? "";

  const copy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      // (no clipboard permission: the old way, through a selection)
      const t = document.createElement("textarea");
      t.value = address;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      try {
        document.execCommand("copy");
      } catch {}
      t.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  useEffect(() => {
    if (!open || CLIENT_MODE !== "devnet" || !address) return;
    let live = true;
    fetch("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getBalance",
        params: [address, { commitment: "confirmed" }],
      }),
    })
      .then((r) => r.json())
      .then((j: { result?: { value?: unknown } }) => {
        if (live && typeof j?.result?.value === "number") setSol(j.result.value / 1e9);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, address]);

  // what kind of account this is, in a few words
  const kind =
    session.kind === "demo"
      ? "A practice account in this browser"
      : session.kind === "test-wallet"
        ? "A test wallet kept in this browser"
        : (session.label ?? "").includes("@")
          ? "Signed in by email: a Solana wallet made for you"
          : `${(session.label ?? "A wallet").split(" ")[0]}: your own wallet`;

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const drip = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await client.faucet();
    } catch {
      // (the ticket explains a refused faucet; here the balance simply does not change)
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div ref={box} className="relative flex shrink-0 items-center gap-4 sm:gap-6">
      {/* where this build reads and writes: only said when it is the program on devnet (the other build, whose venue
          and account are simulated in the browser, carries no badge; its sign-in panel and the README say what it is) */}
      {CLIENT_MODE === "devnet" && (
        <Status tone={chainStale ? "bad" : "ok"} className="max-md:hidden">
          <span title="Reading and writing the program on Solana devnet.">Devnet</span>
        </Status>
      )}
      {session.status === "in" && (
        <>
          <span className="tabular text-[14px] text-fg max-sm:hidden">
            {/* (not read yet: a bar where the figure will be, not $0.00) */}
            {account.loading ? <Skel w="7ch" /> : usd(account.wallet, true)}{" "}
            <span className="text-fg-2">in wallet</span>
          </span>
          <button
            type="button"
            onClick={drip}
            disabled={busy}
            className="ulink text-[14px] text-fg disabled:opacity-50"
          >
            Faucet
            {busy && <CandleLoader label="Sending test USDC" size={12} className="ml-1.5" />}
          </button>
        </>
      )}
      {session.status === "in" ? (
        <span className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-haspopup="true"
            title="Your account"
            className="nlink font-mono text-[13px] text-fg"
          >
            {shortAddr(address)}
          </button>
          {/* (the address, copied in one press, without opening the menu) */}
          <button
            type="button"
            onClick={copy}
            aria-label="Copy your address"
            title={copied ? "Copied" : "Copy address"}
            className="-m-1.5 p-1.5 text-fg-2 transition-colors duration-150 ease-out hover:text-fg max-sm:hidden"
          >
            <CopyMark done={copied} />
          </button>
        </span>
      ) : (
        // (signing in is the modal's: components/shell/SignInModal.tsx)
        <Button
          variant="line"
          small
          onClick={requestSignIn}
          aria-haspopup="dialog"
          disabled={session.status === "loading"}
        >
          Sign in
        </Button>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? "Address copied" : ""}
      </span>
      {open && session.status === "in" && (
        <div className="enter absolute right-0 top-[calc(100%+14px)] z-50 w-[min(340px,calc(100vw-32px))] border border-rule-strong bg-raised p-5">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Label>Signed in</Label>
              <span className="text-[15px] text-fg">{session.label}</span>
              <span className="text-[13px] leading-snug text-fg-2">{kind}</span>
            </div>
            <div className="flex flex-col gap-2 border-t border-rule pt-3.5">
              <Label>Address</Label>
              <span className="break-all font-mono text-[12px] leading-relaxed text-fg">{address}</span>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <button
                  type="button"
                  onClick={copy}
                  className="ulink inline-flex items-center gap-1.5 text-[13px] text-fg"
                >
                  <CopyMark done={copied} />
                  {copied ? "Copied" : "Copy address"}
                </button>
                {CLIENT_MODE === "devnet" && (
                  <a
                    href={`https://explorer.solana.com/address/${address}?cluster=devnet`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ulink text-[13px] text-fg"
                  >
                    View on Solana Explorer ↗
                  </a>
                )}
              </div>
            </div>
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-1.5 border-t border-rule pt-3.5 text-[13px]">
              <dt className="text-fg-2">USDC in the wallet</dt>
              <dd className="tabular text-right text-fg">
                {account.loading ? <Skel w="7ch" /> : usd(account.wallet, true)}
              </dd>
              <dt className="text-fg-2">USDC in the margin account</dt>
              <dd className="tabular text-right text-fg">
                {account.loading ? <Skel w="7ch" wave={1} /> : usd(account.collateral, true)}
              </dd>
              {CLIENT_MODE === "devnet" && (
                <>
                  <dt className="text-fg-2" title="No SOL is needed: every fee is paid for this account.">
                    SOL
                  </dt>
                  <dd className="tabular text-right text-fg">
                    {sol === null ? <Skel w="5ch" wave={2} /> : sol.toFixed(4)}
                  </dd>
                </>
              )}
            </dl>
            <p className="text-[13px] leading-snug text-fg-2">
              {session.kind === "demo"
                ? "The market and your account are simulated here, and nothing is sent to Solana."
                : "Solana devnet: test funds only. Every fee is paid for this account, so it needs no SOL."}
            </p>
            <Button variant="line" full onClick={drip} disabled={busy}>
              Get test USDC
              {busy && <CandleLoader label="Sending test USDC" size={12} className="ml-2" />}
            </Button>
            <Button
              variant="line"
              full
              onClick={() => {
                signOut();
                setOpen(false);
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** two sheets for "copy"; a tick once it is done */
function CopyMark({ done }: { done: boolean }) {
  return done ? (
    <svg aria-hidden viewBox="0 0 12 12" className="size-[12px]" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M2 6.4l2.6 2.6L10 3.4" />
    </svg>
  ) : (
    <svg aria-hidden viewBox="0 0 12 12" className="size-[12px]" fill="none" stroke="currentColor" strokeWidth="1.2">
      <rect x="4" y="4" width="6.5" height="6.5" />
      <path d="M8 4V1.5H1.5V8H4" />
    </svg>
  );
}
