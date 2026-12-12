import { Go, GoLine } from "@/components/site/Frame";
import { SiteNav } from "@/components/site/SiteNav";
import { price, usd } from "@/lib/format";
import { HeroLive } from "./HeroLive";
import { HeroStory, type StoryCopy } from "./HeroStory";
import type { LandingTape } from "./tape";

/**
 * Decides, before anything is painted, whether this page load plays the opening. Every full load of the page does,
 * a refresh included, except:
 *   under reduced motion;
 *   when the browser is about to put the page back where it was scrolled to (a refresh or a step back, part-way
 *   down: the scroll position is remembered here as the page is left), or the address carries a #hash: the page comes
 *   up where it should be, and the opening, which is at the top, is not played out of sight;
 *   on a narrow screen, where the words and the live example come first and the chart follows them (the opening
 *   would play out of sight);
 *   with ?loader=0 (for scripted checks). ?loader forces it, for looking at it.
 * A move back to this page inside the site does not load the document, so this does not run and nothing replays.
 * The answer goes on <html> as data-loader:
 *   run   the opening is playing (HeroStory draws it): the words are held back, and with data-lock the page does
 *         not scroll
 *   in    the opening is over, or nearly: the words come in out of a blur (the ld-words rule in globals.css)
 *   skip  the chart is simply there
 * HeroStory moves it from run to in and takes the lock off when its opening ends. If HeroStory has not started
 * within 3.5 s (the script is slow to arrive, or failed), this ends it instead, so the words and the scroll are
 * never left held: window.__ankyraLoader is that timer, which HeroStory pushes back when it takes over.
 * Without JavaScript there is no attribute, and the words are simply there.
 */
const LOADER = `(function(){var d=document.documentElement;try{try{addEventListener("pagehide",function(){try{sessionStorage.setItem("ankyra-y",String(Math.round(scrollY)))}catch(e){}})}catch(e){}var q=location.search.match(/[?&]loader(?:=([^&]*))?(?:&|$)/),off=!!q&&q[1]==="0",force=!!q&&!off,rm=matchMedia("(prefers-reduced-motion: reduce)").matches,nav=performance.getEntriesByType&&performance.getEntriesByType("navigation")[0],back=!!nav&&(nav.type==="reload"||nav.type==="back_forward")&&+sessionStorage.getItem("ankyra-y")>8;if(off||rm||(!force&&(innerWidth<768||back||location.hash.length>1))){d.dataset.loader="skip";return}d.dataset.loader="run";d.dataset.lock="1";var end=function(){if(d.dataset.loader==="run")d.dataset.loader="in";delete d.dataset.lock};window.__ankyraLoader={t:setTimeout(end,3500),end:end}}catch(e){d.dataset.loader="skip";delete d.dataset.lock}})()`;

/** what the story says in words: every figure from the tape */
export function storyCopy(tape: LandingTape): StoryCopy {
  const f = tape.film;
  const hm = (ms: number | null) => (ms === null ? "" : new Date(ms).toISOString().slice(11, 16));
  return {
    entry: price("SOL", tape.entry),
    bare: price("SOL", tape.bare),
    covered: price("SOL", tape.covered),
    low: price("SOL", tape.low),
    gap: price("SOL", f.gap),
    wickLow: price("SOL", f.wickLow),
    wickClose: price("SOL", f.wickClose),
    liquidatedAt: hm(f.liquidatedAt),
    lowAt: hm(f.lowAt),
    contracts: f.contracts,
    strike: price("SOL", f.strike).replace(/\.00$/, ""),
    cost: usd(f.cost, true),
  };
}

/**
 * The landing's first screen: the claim, what the product is and costs, the two ways in and one trade priced both
 * ways (HeroLive), over the evening the claim is about as a chart of machined candles; scrolling goes into that chart
 * and the film follows (HeroStory). On a narrow screen the words come first and the chart follows them.
 */
export function Hero({ tape }: { tape: LandingTape }) {
  const words = (
    <>
      <SiteNav />
      <div className="mx-auto w-[min(var(--frame),calc(100%-2*var(--frame-edge)))] px-2 pt-[clamp(28px,6svh,72px)]">
        <h1 className="mx-auto max-w-[22ch] text-center font-display text-[clamp(2.5rem,0.7rem+4.05vw,4.25rem)] font-normal leading-[1.05] tracking-[-0.022em] text-fg xl:max-w-none">
          Don&rsquo;t get liquidated by a sudden wick.
        </h1>
        {/* what it is, what it costs, and one trade priced both ways, live */}
        <HeroLive
          actions={
            <>
              <Go href="/trade/sol">Open the app</Go>
              <GoLine href="/docs">Read the docs</GoLine>
            </>
          }
        />
      </div>
    </>
  );
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: LOADER }} />
      <HeroStory
        data={{
          candles: tape.five,
          crash: tape.crash,
          lowIndex: tape.lowIndex,
          bare: tape.bare,
          covered: tape.covered,
        }}
        c={storyCopy(tape)}
        words={words}
      />
    </>
  );
}
