# Credits: news clips, headlines and sound

The film quotes short excerpts (2 to 5 s each) as commentary. Every clip belongs to its owner. The files themselves are
not in the repository (`film/clips/` and `film/player/media/` are not committed); they are cut from the sources below.

For the video description:

> Short news clips belong to their owners and appear briefly as commentary. Music: "Upbeat Corporate" by The_Mountain (Pixabay). Price data by CoinGecko.

## With sound and captions (0:05–0:23)


The clips are shown in black and white, baked into the files. Under each caption the footage is
blurred a little and darkened locally so the words read. Coin Bureau's camera pans over a still of Decrypt's article;
its last 1.4 s hold one frame of that pan so the headline stays below the caption (film/tools/captionfix.py).

| # | Outlet | Title | Uploaded | Used (source time) | Words | Speaker |
|---|---|---|---|---|---|---|
| 1 | Unchained | [Crypto's Black Friday Crash: What the Hell Happened?](https://www.youtube.com/watch?v=5uUQXhgfqp0) | 2025-10-12 | 01:14.72–01:19.78 | "this Black Friday crash in which we saw $19 billion in liquidation occur" | Laura Shin, host |
| 2 | Unchained: The Chopping Block | [Over $19B Rekt: Perps Break, ADL Triggers, Pegs Snap](https://www.youtube.com/watch?v=Wfa5xdgV3OE) | 2025-10-14 | 02:11.39–02:14.94 | "Over 1.6 million crypto traders were liquidated over that time" | Haseeb Qureshi, Dragonfly (the host: the show's introduction, in the same voice, names the other four) |
| 3 | Coin Bureau | [19B Crypto Crash: Who Is Behind This?](https://www.youtube.com/watch?v=odq4tLVSjQs) | 2025-10-12 | 00:16.23–00:20.47 | "This was the largest liquidation event in crypto history" | Coin Bureau's presenter |
| 4 | CoinDesk (Markets Outlook) | [Why This Digital Asset Fund Fled to Cash Amid $19B Crypto Meltdown](https://www.youtube.com/watch?v=C19tevnK1Rk) | 2025-10-17 | 01:56.09–01:57.74 | "It was a mechanical failure." | Satraj Bambra, Managing Partner and CIO, Round13 Capital |
| 5 | Bloomberg Television (Bloomberg Crypto) | [Bitcoin Still Recovering From Crash, Digital Asset Treasury Boom \| Bloomberg Crypto 10/21/2025](https://www.youtube.com/watch?v=FoJp-pM0R5o) | 2025-10-21 | 00:25.93–00:28.55 | "Bitcoin is bouncing back, extending its recovery" | A Bloomberg Crypto anchor (the description does not name the anchors) |

Word timings from whisper.cpp (`ggml-base.en`, word level); each cut moved to the quietest 10 ms
next to the words (`film/tools/cuts.py`: about -60 dBFS or lower where the room is quiet, the music bed's floor of
about -37 dBFS under Coin Bureau and Bloomberg). Shown in black and white; their sound is mixed into the soundtrack.

## The wall (0:26–0:33): stills, black and white, muted


Thirty-two cards: still frames of the footage above and below (the most different frames of each source, never an ad
or a sponsor's slate: `film/tools/wall3.py`, `film/player/media/wall3.json`), and the four headlines below, typeset.

| Source | Stills at (seconds into the source) |
|---|---|
| Bloomberg Television, [Trump's Tariff Threats on China send stocks, oil and crypto sinking](https://www.youtube.com/watch?v=XwT8bscjKcc), 2025-10-10 | 9.7, 146.8, 168.4, 179.5, 210.0 |
| CNBC Television, [Bitcoin climbs after President Trump says trade relations with China will be fine: CNBC Crypto World](https://www.youtube.com/watch?v=t0d91yetvbQ), 2025-10-13 | 35.0, 68.5, 94.2, 157.4, 212.2, 426.3, 613.1 |
| Coin Bureau, [19B Crypto Crash: Who Is Behind This?](https://www.youtube.com/watch?v=odq4tLVSjQs), 2025-10-12 | 156.9, 316.9, 581.0, 610.9 |
| CoinDesk, [Why This Digital Asset Fund Fled to Cash Amid $19B Crypto Meltdown](https://www.youtube.com/watch?v=C19tevnK1Rk), 2025-10-17 | 81.0, 153.0 |
| The five voice clips and the wall clips (clip-bambra, clip-bloomberg, clip-qureshi, clip-shin, clip-turner, wall-bloomberg-1, wall-bloomberg-2, wall-bloomberg-3, wall-cnbc, wall-coinbureau) | one frame each, at 40% of the clip |

The wall's frames from these clips (one each, as listed above):

| Outlet | Title | Uploaded | Used (picture only) |
|---|---|---|---|
| Bloomberg Television | [Trump's Tariff Threats on China send stocks, oil and crypto sinking](https://www.youtube.com/watch?v=XwT8bscjKcc) | 2025-10-10 | 02:36.5–02:39.1 and 04:06.5–04:09.1 |
| CNBC Television | [Bitcoin climbs after President Trump says trade relations with China will be fine: CNBC Crypto World](https://www.youtube.com/watch?v=t0d91yetvbQ) | 2025-10-13 | 02:33.0–02:34.0, held (Squawk Box Europe's crypto board) |
| Bloomberg Television (Bloomberg Crypto) | [Bitcoin Still Recovering From Crash, Digital Asset Treasury Boom \| Bloomberg Crypto 10/21/2025](https://www.youtube.com/watch?v=FoJp-pM0R5o) | 2025-10-21 | 01:28.0–01:30.6 |
| Coin Bureau | [19B Crypto Crash: Who Is Behind This?](https://www.youtube.com/watch?v=odq4tLVSjQs) | 2025-10-12 | 02:55.0–02:57.6 |

Headlines, typeset in the film's own face (no logos):


| Outlet | Headline | Date |
|---|---|---|
| Forbes | [Crypto's Black Friday: Inside The $19 Billion Market Meltdown](https://www.forbes.com/sites/digital-assets/2025/10/13/cryptos-black-friday-inside-the-19-billion-market-meltdown/) | 2025-10-13 |
| The Block | [Crypto liquidations near $10 billion in historic drawdown following Trump's 100% tariffs on China](https://www.theblock.co/post/374266/crypto-liquidations-near-10-billion-in-historic-drawdown-following-trumps-100-tariffs-on-china) | 2025-10-10 |
| CNBC | [The biggest crypto wipeout was led not by bitcoin, but much smaller tokens. Here's what happened](https://www.cnbc.com/2025/10/22/the-biggest-crypto-wipeout-was-led-not-by-bitcoin-but-much-smaller-tokens-heres-what-happened.html) | 2025-10-22 |
| Decrypt (on Yahoo Finance) | [Bitcoin, Ethereum, Dogecoin Down Bad Amid Record $19 Billion in Crypto Liquidations](https://finance.yahoo.com/news/bitcoin-ethereum-dogecoin-down-bad-150401003.html) | October 2025 |

## Data

- The 10 October night: SOL and BTC one-minute candles for 10 Oct 2025, Coinbase Exchange public candles, from the
  fixture `web/src/content/oct10-2025.json`. Every figure on screen: the app's margin engine on those prices
  (`web/src/lib/evidence/oct10.ts`), as on the docs page "10 October 2025, priced".
- The oracle scene: the program's SOL `PriceOracle` account on Solana devnet, read once by `film/tools/gecko.mts`
  (`film/player/gecko.json`): CoinGecko's price as the team's pusher wrote it on-chain. **Price data by CoinGecko**
  (https://www.coingecko.com/).

## Music and sound

The soundtrack is one pre-rendered track on the film's timeline (`film/audio/score.py`), re-timed to each cut.
Measured, never played on the machine that made the film (`score.py --check`): the review cut, -16.05 LUFS
integrated, true peak -1.69 dBTP.

Two parts:
- the problem (0:00 to "The position didn't."): an original bed synthesised for this film (film/audio/score.py, numpy and
  scipy, a fixed seed): a low drone, a quiet ticking pulse, a few low piano notes; sub hits on the wick and on
  "LIQUIDATED"; a riser through the two answer lines into a hit on the mark;
- the answer (from the mark to the end): **"Upbeat Corporate" by The_Mountain**,
  https://pixabay.com/music/corporate-upbeat-corporate-576594/ , "Free for use under the Pixabay Content License"
  (https://pixabay.com/service/license-summary/: commercial use, including YouTube, no attribution required; credited
  here anyway). The page carried no Content ID mark when checked on 4 Dec 2026. Used from its first downbeat
  (2.198 s) on the hit on the mark, its gain rising 2.5 dB to the proof's result,
  then from its last bar (94.198 s) so its own final chord lands on the end card and rings out. Measured, never played
  on the machine that made the film: 120 BPM, bars at 0.198 + 2k s.

Sound effects (ticks on numbers, cards and the oracle's pushes; clicks on the UI; whooshes on scene changes; the hits;
the riser) are made for this film in `film/audio/score.py`. The news clips' own sound is mixed in where they play,
with the music ducked under them.

## Product captures

Ankyra on Solana devnet, recorded from its own app (headless, muted, a test wallet made for the film; a local build of
web/ against devnet, with Ankyra's own RPC and its relay paying the fees). No other recording is used. Without
`--final`, `film/tools/timeline6.py` holds the product's place with a marked placeholder.

## The cursor


Drawn for this film (film/player/film.js): an arrow and a pointing hand as vector paths, ink with a paper edge; no
cursor artwork taken from any system.

## Type


Apfel Grotezk for the lines, captions and end card (SIL Open Font License,
`film/player/assets/fonts/OFL.txt`); Erode for the headlines typeset on the wall (Indian Type Foundry, ITF Free Font License, served by Fontshare).
