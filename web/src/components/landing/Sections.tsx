import type { ReactNode } from "react";
import { Band, Gap, Go, GoLine, Head, More } from "@/components/site/Frame";
import { SiteFooter } from "@/components/site/SiteFooter";
import { PROGRAM_ID } from "@/lib/chain/program";
import { cx } from "@/lib/cx";
import { rollCeiling } from "@/lib/engine/params";
import { backAbove, type Night } from "@/lib/evidence/oct10";
import { cents, lev, pct, price, shortAddr, size, usd, utcHm as utc } from "@/lib/format";
import { LivePrice } from "./LivePrice";
import { BRAND } from "@/lib/brand";

/** the film's ground, so the night block under it is one surface with it */
const NIGHT = { ["--night" as string]: "#0f0f0f" };

/**
 * Everything under the film, in the site's frame: the night it is about in one number, the product in three cards,
 * the price it settles on, what runs by itself, the questions, and the way in. Every figure about 10 Oct 2025 is
 * computed by lib/evidence/oct10 from real prices and the shared margin engine; the copy follows whatever that returns.
 */
export function Sections({ n }: { n: Night }) {
  const q = n.quote;
  const p = n.protection;
  const a = n.asset;
  const fate = (liquidated: { i: number } | null) =>
    liquidated ? `Gone at ${utc(n.bars[liquidated.i].t)}` : "Still open";
  const back = minutesBack(n);
  const hours = Math.round(p.left / 3600);
  const contract = `${a} ${p.market.side} ${price(a, p.market.strike).replace(/\.00$/, "")}`;
  const ends = `${utc(p.market.expiry * 1000)} UTC`;
  const deposit = q.need.without + p.cost;
  const listed = n.alternatives.filter(({ protection: o }) => o.contracts > 0 && o.avgPrice > 0).slice(0, 4);

  return (
    <>
      {/* ── night: the proof, and the product ─────────────────────────────────────────────────────────────────── */}
      <div data-ground="night" style={NIGHT}>
        <Band id="that-night" label="What happened that night">
          <div className="grid items-center gap-x-[clamp(32px,6vw,96px)] gap-y-12 px-[var(--frame-pad)] py-[clamp(64px,8.6vw,124px)] lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            <div>
              <p className="text-[clamp(5.5rem,1.6rem+13vw,13.5rem)] font-bold leading-[0.8] tracking-[-0.06em] text-fg">
                $19B
              </p>
              <p className="mt-8 font-display text-[clamp(1.6rem,1.1rem+1.5vw,2.6rem)] leading-[1.12] tracking-[-0.01em] text-fg">
                liquidated in one day,
                <br />
                10 October 2025.
              </p>
            </div>
            <div>
              <h2 className="text-[15px] font-medium text-fg">
                A {lev(n.leverage)} {a} long, opened at 20:00 UTC that evening
              </h2>
              <dl className="mt-3 border-t border-rule">
                <Pair k="Without protection" v={fate(n.bare.liquidated)} />
                <Pair k="With protection" v={fate(n.covered.liquidated)} />
              </dl>
              <p className="mt-4 text-[13px] leading-relaxed text-fg-3">
                $19B is CoinGlass&rsquo;s figure ($19.13 billion in 24 hours),{" "}
                <a
                  className="ulink text-fg-2 hover:text-fg"
                  href="https://decrypt.co/343941/bitcoin-ethereum-dogecoin-down-record-19-billion-crypto-liquidations"
                  target="_blank"
                  rel="noreferrer"
                >
                  as Decrypt reported it on 11 Oct 2025
                </a>
                . The two outcomes are this app&rsquo;s margin engine on that evening&rsquo;s real prices, not on-chain
                transactions.
              </p>
              <p className="mt-6 max-w-[44ch] text-lede text-fg-2">
                {back !== null
                  ? `The price was back above that long's liquidation price ${back} minutes later. The position was not.`
                  : "A wick took the position. The price came back; the position did not."}
              </p>
              <More href="/docs/10-october-2025" className="mt-7">
                The evening, priced minute by minute
              </More>
            </div>
          </div>
        </Band>

        <Band id="product" label="The product">
          <Head title="A perp and protection in one account.">
            Protection is a contract that pays if the price ends past a level you pick. It sits in the same margin
            account as the perp, so the margin engine counts both: you post less, and your liquidation price moves away.
          </Head>
          <div className="grid border-t border-rule lg:grid-cols-[minmax(0,1.22fr)_minmax(0,1fr)_minmax(0,1fr)]">
            {/* 1: the product itself, and the way in */}
            <Card
              title="Trade with protection"
              text="Open a SOL or BTC perp and switch Protect on. The ticket prices the order both ways before you sign, and one signature opens both."
              action={<Go href="/trade/sol">Open the trade ticket</Go>}
            >
              <Mock head={`${a}-PERP · ${lev(n.leverage)} long`} side={usd(q.notional)}>
                <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)] items-end gap-x-3 border-b border-rule pb-2">
                  <span />
                  <span className="label text-fg-3">Without</span>
                  <span className="label text-fg">Protected</span>
                </div>
                <Twice k="Minimum margin" a={usd(q.without.margin, true)} b={usd(p.margin, true)} />
                <Twice
                  k="Liquidation price"
                  a={price(a, q.without.liquidation!)}
                  b={p.liquidation !== null ? price(a, p.liquidation) : "none"}
                />
                <Twice k="Room to liquidation" a={pct(q.without.room!)} b={p.room !== null ? pct(p.room) : "—"} last />
              </Mock>
            </Card>
            {/* 2: what protection is made of */}
            <Card
              title="The contracts behind it"
              text="Every protection is one of these yes/no contracts, each with its own order book. Buy them on their own, or let the Trade ticket pick one for you."
              action={<More href="/markets">See the markets</More>}
            >
              <Mock head={`Pays $1 if ${a} is ${p.market.side}`} side={`at ${ends}`}>
                {/* (the strikes listed that evening that the ticket could use, at what each contract cost) */}
                {listed.map(({ protection: o }, i, all) => (
                  <div
                    key={o.market.id}
                    className={cx(
                      "flex items-baseline justify-between gap-3 py-2.5",
                      i < all.length - 1 && "border-b border-rule",
                    )}
                  >
                    <span className="tabular text-[14px] text-fg">{price(a, o.market.strike)}</span>
                    {o === p && <span className="label mr-auto text-fg-3">used by Protect</span>}
                    <span className="tabular text-[14px] font-medium text-fg">{cents(o.avgPrice)}</span>
                  </div>
                ))}
              </Mock>
            </Card>
            {/* 3: do not take our word for it */}
            <Card
              title="Verify on-chain"
              text="The program is deployed on Solana devnet and its source is in the repository. One command, no keys, checks that what is deployed is what the source builds."
              action={<More href="/docs/verify">How to verify</More>}
            >
              <Mock head="$ npm run verify" side="read-only" mono>
                <Check k="Program" v={shortAddr(PROGRAM_ID.toBase58())} />
                <Check k="Code" v="matches the recorded build" />
                <Check k="Vault" v="equals everything owed" />
                <Check k="Settlements" v="price and lag of the latest" last />
              </Mock>
            </Card>
          </div>
        </Band>
        <Gap />
      </div>

      {/* ── paper: the price, what runs by itself, the questions ─────────────────────────────────────────────── */}
      <div data-ground="paper">
        <Band id="settlement" label="Settlement" rule={false}>
          <div className="grid items-end gap-x-[clamp(32px,6vw,96px)] gap-y-12 px-[var(--frame-pad)] pb-[clamp(48px,6vw,84px)] pt-[clamp(64px,8.6vw,124px)] lg:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <h2 className="max-w-[14ch] font-display text-[clamp(2.25rem,1.35rem+2.75vw,3.6rem)] font-normal leading-[1.08] tracking-[-0.012em] text-fg">
                See the price you settle on.
              </h2>
              <p className="mt-6 max-w-[52ch] text-lede text-fg-2">
                Every contract settles on the program&rsquo;s oracle for its asset: CoinGecko&rsquo;s price, written
                on-chain by the team&rsquo;s pusher every minute or two, within limits the program enforces. The first
                price at or after the contract&rsquo;s time counts. Anyone can send the settlement; whoever sends it
                does not choose the price.
              </p>
              <More href="/docs/settlement" className="mt-7">
                How settlement works
              </More>
            </div>
            <LivePrice />
          </div>
        </Band>
        <Band>
          <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-1 border-b border-rule px-[var(--frame-pad)] py-4 text-[15px] text-fg-2">
            <span>How one contract settles</span>
            <span>The rule is in the program</span>
          </div>
          <Timeline />
          <div className="flex flex-wrap items-baseline justify-between gap-x-10 gap-y-3 border-t border-rule px-[var(--frame-pad)] py-4">
            <p className="max-w-[78ch] text-[15px] leading-snug text-fg-2">
              A price published more than 120 seconds after the contract&rsquo;s time still settles it, and the
              settlement is marked late. The app shows that mark, and how late the price was.
            </p>
            <More href="/docs/limits">What is not built</More>
          </div>
        </Band>
        <Gap />

        {/* half and half: what runs by itself */}
        <Band label="Auto-renew">
          <div className="grid lg:grid-cols-2">
            <Words
              title="Protection that renews by itself."
              link={<More href="/docs/auto-renew">How auto-renew works</More>}
            >
              Every protection has an end. Before it ends, the keeper buys the next one for you, never above a cap you
              can see. When it cannot, Portfolio says why.
            </Words>
            <div
              data-ground="night"
              style={NIGHT}
              className="flex items-center px-[var(--frame-pad)] py-[clamp(40px,5.5vw,80px)] lg:px-[clamp(32px,7vw,116px)]"
            >
              <div className="w-full">
                <p className="text-[15px] font-medium text-fg">Protection on {a} long</p>
                <dl className="mt-4 border-t border-rule">
                  <Pair k="Pays" v={`${usd(p.contracts)} if ${contract}`} />
                  <Pair k="Ends" v={`${ends}, in ${hours} hours`} />
                  <Pair k="Cost" v={usd(p.cost, true)} />
                  <div className="flex items-center justify-between gap-6 border-b border-rule py-3.5">
                    <dt className="text-[15px] text-fg-2">Renews by itself</dt>
                    <dd className="flex items-center gap-3 text-[15px] font-medium text-fg">
                      up to {usd(rollCeiling(p.cost), true)}
                      {/* (a picture of the switch in Portfolio, not a control) */}
                      <span aria-hidden className="relative h-6 w-11 shrink-0 border border-fg">
                        <span className="absolute right-[3px] top-[3px] size-4 bg-fg" />
                      </span>
                    </dd>
                  </div>
                </dl>
                <p className="mt-4 max-w-[44ch] text-[13px] leading-relaxed text-fg-3">
                  The protection from the evening above, as Portfolio lists it. The cap is three times what it cost, and
                  never under $5.
                </p>
              </div>
            </div>
          </div>
        </Band>
        <Band label="One signature">
          <div className="grid lg:grid-cols-2">
            <div
              data-ground="night"
              style={NIGHT}
              className="flex items-center px-[var(--frame-pad)] py-[clamp(40px,5.5vw,80px)] max-lg:order-2 lg:px-[clamp(32px,7vw,116px)]"
            >
              <div className="w-full">
                <div className="flex items-baseline justify-between gap-6">
                  <p className="text-[15px] font-medium text-fg">One transaction</p>
                  <p className="label text-fg-2">1 signature</p>
                </div>
                <ol className="mt-4 border-t border-rule">
                  <Step i={1} k="Create your margin account" />
                  <Step i={2} k={`Deposit ${usd(deposit, true)} of test USDC`} />
                  <Step
                    i={3}
                    k={`Open the long and buy its protection`}
                    v={`${size(a, q.size)} ${a} · ${p.contracts} contracts`}
                  />
                  <Step i={4} k="Switch auto-renew on" />
                </ol>
                <dl className="mt-4 grid grid-cols-2 gap-x-6">
                  <Stat k="Network fee" v="paid by the relay" />
                  <Stat k="SOL you need" v="0" />
                </dl>
              </div>
            </div>
            <Words
              title="One signature. No SOL needed."
              link={<More href="/docs/operate-architecture">How the relay works</More>}
            >
              Sign in with an email and you have a wallet. The deposit, the position and its protection go in one
              transaction that you sign once. The app&rsquo;s relay pays the network fee, and it cannot move your funds.
            </Words>
          </div>
        </Band>

        <Band id="faq" label="Common questions">
          <div className="grid gap-x-[clamp(32px,6vw,96px)] gap-y-10 px-[var(--frame-pad)] py-[clamp(64px,7.6vw,110px)] lg:grid-cols-[minmax(0,0.62fr)_minmax(0,1fr)]">
            <div>
              <h2 className="max-w-[9ch] font-display text-[clamp(2.25rem,1.35rem+2.75vw,3.6rem)] font-normal leading-[1.08] tracking-[-0.012em] text-fg">
                Common questions
              </h2>
              <p className="mt-5 text-lede text-fg-2">Straight answers. The details are in the docs.</p>
              <More href="/docs" className="mt-6">
                Read the docs
              </More>
            </div>
            <div className="border-t border-rule">
              <Faq q="What am I trading?" open link={<More href="/docs/how-it-works">How it works</More>}>
                A perpetual future on SOL or BTC, settled in USDC, on an order book that lives in a Solana program.
                Beside it you can hold protection: contracts that each pay $1 if the price is past a level when their
                term ends.
              </Faq>
              <Faq
                q="How does protection move my liquidation?"
                link={<More href="/docs/protection-and-liquidation">Protection and liquidation</More>}
              >
                Protection gains value as the price moves against your position, and it is in the same margin account.
                The margin engine looks at both together, so the account needs less margin and stays above what it needs
                for longer. On the evening above, liquidation moved from {price(a, q.without.liquidation!)} to{" "}
                {p.liquidation !== null ? price(a, p.liquidation) : "out of range"} for {usd(p.cost, true)}.
              </Faq>
              <Faq
                q="Why not a stop-loss?"
                link={<More href="/docs/protection-and-liquidation">Protection and liquidation</More>}
              >
                A stop-loss sells when the price touches its level, wick or not, and in a fast fall it can fill well
                past that level. Protection keeps the position open through any wick short of its new liquidation price,
                and because it gains value as the price moves against you, the position needs less margin. The trade-off
                is the premium: protection costs something for as long as you hold it, while a stop costs nothing until
                it fires.
              </Faq>
              <Faq q="How much can I lose?" link={<More href="/docs/margin">Margin</More>}>
                What you put in the margin account, and what protection cost. Protection moves liquidation away. It does
                not remove it: a deeper or longer fall can still reach the lower price, and every renewal costs
                something.
              </Faq>
              <Faq
                q="What happens if the keeper is down?"
                link={<More href="/docs/operate-keeper-mm">Keeper and market maker</More>}
              >
                Your positions stay as they are on-chain. Renewals and funding wait for it. Settlement does not: anyone
                can send it, and the app does when a contract is past its time. Withdrawing what is free does not depend
                on the keeper. The app reads its warnings from the chain and says since when.
              </Faq>
              <Faq q="Is this real money?" link={<More href="/docs/limits">The limits, stated</More>}>
                No. {BRAND} runs on Solana devnet with test USDC from a faucet, and nothing here has value. It is a
                hackathon build, and what is not built yet is written down.
              </Faq>
            </div>
          </div>
        </Band>
      </div>

      {/* ── night: the way in, and the foot ───────────────────────────────────────────────────────────────────── */}
      <div data-ground="night" style={NIGHT}>
        <Band label="Start" rule={false}>
          <h2 className="max-w-[13ch] px-[var(--frame-pad)] pb-[clamp(36px,4.4vw,64px)] pt-[clamp(88px,11.5vw,168px)] font-display text-[clamp(3rem,1.1rem+7vw,8.25rem)] font-normal leading-[1.02] tracking-[-0.025em] text-fg">
            Make your first protected trade in a minute.
          </h2>
        </Band>
        <Band>
          <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-6 px-[var(--frame-pad)] py-6">
            <p className="text-lede text-fg-2">Sign in with an email. No wallet to set up, no SOL to buy.</p>
            <div className="flex flex-wrap items-center gap-3">
              <Go href="/trade/sol">Open the app</Go>
              <GoLine href="/docs">Read the docs</GoLine>
            </div>
          </div>
        </Band>
        <Band>
          <SiteFooter />
        </Band>
      </div>
    </>
  );
}

/** minutes from the bare liquidation until the price closed back above that level (after the night's low) */
function minutesBack(n: Night): number | null {
  const i = backAbove(n);
  return i === null || !n.bare.liquidated ? null : Math.round((n.bars[i].t - n.bars[n.bare.liquidated.i].t) / 60000);
}

/** a name and its value on one hairline row */
function Pair({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6 border-b border-rule py-3.5">
      <dt className="text-[15px] text-fg-2">{k}</dt>
      <dd className="tabular text-right text-[15px] font-medium text-fg">{v}</dd>
    </div>
  );
}

/** one of the three cards: a small picture of the product on a ground of dots, then what it is and where it leads */
function Card({
  title,
  text,
  action,
  children,
}: {
  title: string;
  text: string;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="flex flex-col border-rule max-lg:border-b max-lg:last:border-b-0 lg:border-r lg:last:border-r-0">
      {/* (one height for all three, so their words start on one line) */}
      <div className="dots flex h-[300px] items-center border-b border-rule px-[clamp(20px,3.6vw,52px)]">
        {children}
      </div>
      <div className="flex flex-1 flex-col items-start px-[var(--frame-pad)] pb-11 pt-9">
        <h3 className="text-[20px] font-medium tracking-[-0.02em] text-fg">{title}</h3>
        <p className="mt-3 max-w-[40ch] text-[16px] leading-[1.55] text-fg-2">{text}</p>
        <div className="mt-auto pt-7">{action}</div>
      </div>
    </article>
  );
}

/** a small panel that stands for a part of the app */
function Mock({
  head,
  side,
  mono = false,
  children,
}: {
  head: string;
  side?: string;
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="w-full border border-rule bg-raised px-5 pb-3 pt-4">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <span className={cx("text-fg", mono ? "font-mono text-[13px]" : "text-[14px] font-medium")}>{head}</span>
        {side && <span className="text-[13px] text-fg-2">{side}</span>}
      </div>
      {children}
    </div>
  );
}

function Twice({ k, a, b, last = false }: { k: string; a: string; b: string; last?: boolean }) {
  return (
    <div
      className={cx(
        "grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)] items-baseline gap-x-3 py-2.5",
        !last && "border-b border-rule",
      )}
    >
      <span className="text-[14px] text-fg-2">{k}</span>
      <span className="tabular text-[14px] text-fg-3">{a}</span>
      <span className="tabular text-[14px] font-medium text-fg">{b}</span>
    </div>
  );
}

function Check({ k, v, last = false }: { k: string; v: string; last?: boolean }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-4 py-2.5", !last && "border-b border-rule")}>
      <span className="text-[14px] text-fg-2">{k}</span>
      <span className="tabular text-right text-[14px] font-medium text-fg">{v}</span>
    </div>
  );
}

/** the words of a half-and-half panel */
function Words({ title, link, children }: { title: string; link: ReactNode; children: ReactNode }) {
  return (
    <div className="px-[var(--frame-pad)] py-[clamp(56px,7.6vw,110px)] lg:pr-[clamp(32px,5vw,72px)]">
      <h2 className="max-w-[13ch] font-display text-[clamp(2.25rem,1.35rem+2.75vw,3.6rem)] font-normal leading-[1.08] tracking-[-0.012em] text-fg">
        {title}
      </h2>
      <p className="mt-6 max-w-[46ch] text-lede text-fg-2">{children}</p>
      <div className="mt-7">{link}</div>
    </div>
  );
}

function Step({ i, k, v }: { i: number; k: string; v?: string }) {
  return (
    <li className="flex items-baseline gap-4 border-b border-rule py-3.5">
      <span className="tabular w-4 shrink-0 font-mono text-[12px] text-fg-3">{i}</span>
      <span className="min-w-0 flex-1 text-[15px] text-fg">{k}</span>
      {v && <span className="tabular shrink-0 text-right text-[13px] text-fg-2 max-sm:hidden">{v}</span>}
    </li>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="label text-fg-3">{k}</dt>
      <dd className="mt-1.5 text-[15px] font-medium text-fg">{v}</dd>
    </div>
  );
}

/** a question that opens; one at a time */
function Faq({
  q,
  open = false,
  link,
  children,
}: {
  q: string;
  open?: boolean;
  link?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details name="faq" open={open} className="group/faq border-b border-rule">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-6 [&::-webkit-details-marker]:hidden">
        <span className="text-[19px] font-medium tracking-[-0.015em] text-fg">
          <span className="slink">{q}</span>
        </span>
        {/* plus while closed, minus while open */}
        <svg
          aria-hidden
          viewBox="0 0 16 16"
          className="size-4 shrink-0 text-fg"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
        >
          <path d="M1 8h14" />
          <path d="M8 1v14" className="group-open/faq:hidden" />
        </svg>
      </summary>
      <div className="pb-7 pr-10">
        <p className="max-w-[66ch] text-[16px] leading-[1.6] text-fg-2">{children}</p>
        {link && <div className="mt-4">{link}</div>}
      </div>
    </details>
  );
}

/** how one contract settles, drawn on a line of time: its time, the first price at or after it, and the late mark */
function Timeline() {
  const points: { x: number; title: string; text: string; solid?: boolean; up?: boolean }[] = [
    { x: 20, title: "T", text: "The contract's time", up: true },
    { x: 43, title: "The first price at or after T", text: "The contract settles on it", solid: true },
    { x: 76, title: "T + 120 s", text: "From here a settlement is marked late", up: true },
  ];
  return (
    <>
      {/* wide: on a line */}
      <div aria-hidden className="relative mx-[var(--frame-pad)] h-[250px] max-lg:hidden">
        <span className="absolute inset-x-0 top-1/2 h-px bg-rule-strong" />
        {/* (prices published before T do not count: the line is dashed there) */}
        <span className="absolute left-0 top-1/2 h-px w-[20%] bg-bg" />
        <span className="absolute left-0 top-1/2 h-px w-[20%] bg-[repeating-linear-gradient(90deg,var(--rule-strong)_0_4px,transparent_4px_9px)]" />
        <span className="label absolute left-0 top-[calc(50%+16px)] text-fg-3">Earlier prices do not count</span>
        {points.map((p) => (
          <div key={p.title} className="absolute top-1/2" style={{ left: `${p.x}%` }}>
            <span
              className={cx(
                "absolute left-0 top-0 size-[9px] -translate-x-1/2 -translate-y-1/2 border-[1.5px] border-fg",
                p.solid ? "bg-fg" : "bg-bg",
              )}
            />
            <div
              className={cx(
                "absolute left-0 w-max max-w-[30ch] -translate-x-1/2 text-center",
                p.up ? "bottom-5" : "top-5",
              )}
            >
              {p.up ? (
                <>
                  <span className="block text-[14px] text-fg-2">{p.text}</span>
                  <span className="mt-1 block text-[16px] font-medium text-fg">{p.title}</span>
                </>
              ) : (
                <>
                  <span className="block text-[16px] font-medium text-fg">{p.title}</span>
                  <span className="mt-1 block text-[14px] text-fg-2">{p.text}</span>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {/* narrow: as a list, in the same order */}
      <ol className="px-[var(--frame-pad)] py-4 lg:hidden">
        {points.map((p) => (
          <li key={p.title} className="flex items-baseline gap-4 border-b border-rule py-3.5 last:border-b-0">
            <span aria-hidden className={cx("size-[9px] shrink-0 border-[1.5px] border-fg", p.solid && "bg-fg")} />
            <span>
              <span className="block text-[15px] font-medium text-fg">{p.title}</span>
              <span className="block text-[14px] text-fg-2">{p.text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="sr-only">
        A contract settles on the first price the oracle holds from at or after the contract&rsquo;s time
        (CoinGecko&rsquo;s own time for that price). Prices from earlier do not count. A settlement on a price from more
        than 120 seconds after that time is marked late.
      </p>
    </>
  );
}
