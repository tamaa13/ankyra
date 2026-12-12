# Ankyra pitch film: storyboard

One film, 16:9, under three minutes (the hackathon's limit). No narrator: short lines on screen, five news clips with
their own sound and exact captions, a muted wall of clips and headlines, the 10 October night on the app's chart, the
product captured from Ankyra's own app on Solana devnet, the same night with protection, an end card. The app's own type
(Apfel Grotezk for the lines and the wordmark, the system monospace for labels) on paper and ink; red and green only for
direction; no glow, no gradients, no "demo".

Built as a self-playing HTML film (`film/player`: one requestAnimationFrame timeline; play/pause, scrubber, scene
markers), reviewed by playback on a phone over the tailnet, with one pre-rendered sound track on the same clock. The
video file is rendered only when the cut is final (`film/tools/render.py`, checked by `film/tools/filecheck.py`).

Every number comes from the engine, the evidence module (`web/src/lib/evidence/oct10.ts`, the 10 October page) or the
chain; `film/CLAIMS.md` gives each on-screen line its source, `film/CREDITS.md` every clip and sound.

## The Ankyra cut

The base timeline's structure and style (`film/tools/base-v43.json`), with:
- Ankyra's mark and name: the mark alone after the four lines (a candle whose wick ends in an anchor's crown, as in the
  app); on the end card the spaced wordmark, "Perps that hold through the wick." and ankyra.vercel.app;
- CoinGecko as the core: "Priced by CoinGecko." and then the oracle scene, CoinGecko's SOL price with its own time on the
  left, "pushed on-chain every minute or two" (the pace measured on devnet, not a promise of 60 s), the program's
  `PriceOracle` account and its last six pushes on the right (`film/player/gecko.json`, read once from devnet by
  `film/tools/gecko.mts`), "Price data by CoinGecko" at its foot; "Built on Solana." with "Order books on-chain ·
  CoinGecko prices on-chain · one transaction"; the attribution again on the end card;
- the product captured from Ankyra's own app on devnet, and no other recording: one session on one new test wallet,
  a local build of web/ against devnet with Ankyra's own RPC and its relay paying the fees (recorded 11 Dec 2026,
  order 3vBzBfYN…; every figure verified, `film/CLAIMS.md`).

The timeline is written by `film/tools/timeline6.py --final` from the base timeline (`film/tools/base-v43.json`):
everything before the product and after it as it is there, the CoinGecko scene inserted after the mark, the product
from the take (`film/tools/product-v6.json`, written by `film/tools/timeline5.py` from it), times, cues and sound
effects shifted. 2:05.1 in all.

| At | Length | Kind | What |
|---|---|---|---|
| 0:00.0 | 02.5 s | beat | Right trade. |
| 0:02.5 | 02.8 s | beat | Wrong wick. |
| 0:05.5 | 17.5 s | voices | five news clips, their own sound, exact captions |
| 0:23.2 | 02.6 s | beat | And $19 billion was liquidated. |
| 0:26.1 | 06.6 s | wall | the wall: stills and headlines on black, faster and faster |
| 0:32.6 | 01.2 s | black | a beat of black |
| 0:33.9 | 07.4 s | night | 10 Oct 2025 on the app's chart: the 10x long liquidated at 20:59, the price back above by 21:30 |
| 0:41.2 | 02.9 s | beat | The price came back. |
| 0:44.1 | 03.1 s | beat | The position didn’t. |
| 0:47.6 | 02.5 s | beat | So we put protection |
| 0:50.1 | 03.4 s | beat | in the same margin account. |
| 0:53.9 | 02.5 s | mark | the mark alone |
| 0:56.6 | 02.4 s | beat | Priced by CoinGecko. |
| 0:59.0 | 06.6 s | gecko | the oracle scene: CoinGecko's SOL price and its time; pushed on-chain every minute or two; the PriceOracle's last six pushes; Price data by CoinGecko |
| 1:05.6 | 44.3 s | product | Ankyra on devnet, one take: the sign-in dialog; 50 typed, 10x; Protect switched on (liquidation 53.35 → 44.76); the cost a day; the press, DONE; Portfolio's liquidation price and protection block |
| 1:23.5 | 02.4 s | beat (over the product) | Your liquidation price moves away. |
| 1:28.3 | 02.0 s | beat (over the product) | For $2.18 a day. |
| 1:35.8 | 01.6 s | beat (over the product) | One signature. |
| 1:37.4 | 02.4 s | beat (over the product) | Perp and protection, one margin account. |
| 1:47.5 | 02.4 s | beat (over the product) | Same night. Same long. With protection. |
| 1:49.9 | 06.5 s | proof | the same night with 12-hour protection: still open at 23:40, +$10.95 |
| 1:56.4 | 03.6 s | built | Built on Solana. · Order books on-chain · CoinGecko prices on-chain · one transaction |
| 2:00.0 | 05.1 s | end | the end card: mark, ANKYRA, Perps that hold through the wick., ankyra.vercel.app, Price data by CoinGecko |

## The product

On one new devnet account and one session (`film/capture/product5.py`, pointed at Ankyra):
the sign-in dialog; the ticket column, 50 typed, 10x; one frame holding Protect and the liquidation price (Protect off,
the switch flips in frame, the new price held); the cost a day; the button and its press, then DONE; Portfolio's
liquidation price and protection block. The lines inside it: "Your liquidation price moves away.", "For $X a day."
(the take's own figure: $2.18), "One signature.", "Perp and protection, one margin account.". One quote: the order panel read
every 100 ms from 10x to the press; any change other than Protect's own and the stretch is done again. Every figure
checked against the transaction, the accounts read back and the engine, then added to `film/CLAIMS.md`.

Sharp at source. Every frame of the product, the camera's moves included, is Chrome's own render at 3840 x 2160: a
clip of the page at the frame's scale (`film/capture/product5.py`), never an enlargement: Chrome's headless screencast
sends 1280 x 720 whatever the device scale, so zooms into a screencast recording are enlargements of up to 3.9x at
1080p. Phones and tablets get the same frames shrunk once to 2560 x 1440.

One quote. The order panel is read every 100 ms from 10x to the press. Any change other than Protect's own and the
order is not placed: the ticket is reset off camera and the stretch done again. Frames: solved from the page's boxes at
each landing (`film/tools/framesolve.py`): the target centred with 9% padding where the neighbours allow (never under
5%), nothing cut by the edge or against it, no header bar, both states of a switch held. Checked by rendering
(`film/tools/check5.py`), figures by `film/tools/verify5.ts`.

The cursor, drawn over the product: a vector arrow, a pointing
hand over what can be clicked, in ink with a paper edge. It is placed in the page's own coordinates and taken through
each video frame's own camera, so it stays on what it points at through every zoom and pan. It travels on eased,
slightly bowed curves, arrives a third of a second before each action and rests, and clicks on the frame where the
recorded page reacts (found in the frames themselves: the element's own pixels change): "Sign in" as the dialog comes
in, the AMOUNT field as it takes focus (then the typing), 10x, Protect's switch, "Open long with protection" as it
turns to "Opening". A click is a dip (90% for 0.14 s) and a ring that grows and fades, ink at 35% and less, with the
click sound on the same frame and a tick for each key. After each click it drifts off what changes, into the margin:
it never covers the liquidation price before and after, the cost a day, DONE or the typed amount (checked on every
sample of its track). It goes
with the crossfade into DONE; none on the cost a day or on Portfolio (no click there), none in the lines on paper.

## Captions and smoothness

The voices' captions, readable on any footage (film/tools/captionfix.py, measured by film/tools/captions.py):
- each clip's captions sit at the height nearest the centre where no footage text (a headline, a tweet, a logo, a
  ticker) is under or around any of its phrases on any frame: Haseeb Qureshi and Satraj Bambra centred; Unchained's
  tweet card and Bloomberg's studio near the top; Coin Bureau near the top too, its pan over the still Decrypt article
  held from 2.84 s so the headline stays under the caption, never behind it;
- under each phrase a feathered local scrim: the footage blurred 5 px and darkened, 35% to 64%, just enough for 7:1
  on the phrase's worst frame (about 8:1 aimed, so it holds once encoded); across a phrase change it covers both
  phrases' boxes; the two brightest clips a step darker overall; all baked into the clips with their black and white;
- each phrase fades and rises in (0.18 s) and fades out into the next (0.12 s), white, no glow. At its worst frame
  each phrase reads at 7.7:1 to 16.7:1, with no footage text under it.

Smoothness on a phone:
- opacity and transform only: the lines' words go from grey to ink by opacity, no colour animated; no blurred text
  shadow; no video filtered live;
- the clock runs on the display's own time between the sound track's reports (a phone can report them in steps);
- each video is cued to its first frame once before its cut, and started hidden 0.8 s before it so its decoder is
  warm. Cued once, not on every frame: a hidden clip whose first frame is not at 0 s, re-seeked on every frame, keeps
  decoding the whole time (8,896 frames decoded for a 40-frame clip);
- phones and tablets get the product at 2560 x 1440 (the final render stays 3840).

## The form

The order and devices, in the app's own palette and type (paper and ink, Apfel Grotezk; red and green only for
direction):

- one line at a time, centred on plain paper, about 88 px on the 1080 stage; its words rise into place from behind a mask,
  grey to ink, the last word a beat later; one word underlined ("same");
- the voices full-bleed in black and white, short phrases centred on the frame on the speech (no names on screen; all
  in CREDITS.md);
- the wall on black: cards with thin light borders, slightly turned, dropping in faster and faster into a dense collage,
  then a beat of black (the music all but stops; one hit rings in it);
- the mark alone; then, after the CoinGecko scene, the app appears as a small card with a soft shadow and grows to fill the frame;
  then a camera (eased zooms and pans, up to 2.5x, 3.5x on the confirmation) into the live app with real interactions and
  no captions, and back out;
- "Built on Solana." with a grey line under it; the end card: mark, spaced wordmark, tagline, URL in grey.

## Build notes

- `film/` at the repository root; `film/clips/` and `film/player/media/` are not committed (the clips belong to their
  owners; `CREDITS.md` says where each comes from and the exact seconds used).
- Clips are cut on word boundaries from whisper.cpp word timings (`ggml-base.en`), then checked against the waveform;
  captions match the spoken words exactly.
- Product captures: devnet, headless Playwright with test accounts made for the film, muted; never anyone's own
  browser or wallet.
- Audio: one pre-rendered track on the timeline (music ducked under the clips' own sound; nothing clips), checked by
  analysis only (loudness, peaks, spectrogram), never played on the machine that made the film.
