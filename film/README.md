# The pitch film

A self-playing HTML film (`player/`): one timeline (`player/timeline.json`), every figure from the engine's evidence
(`player/data.json`) or the chain, one pre-rendered soundtrack as the clock. Reviewed by playback, on a phone; rendered
to video once the cut is final. `STORYBOARD.md` is the plan, `CLAIMS.md` the source of every line, `CREDITS.md` every
clip and sound.

## Build

The media go to `player/media/`, the downloads and the product's take to `film/clips/`; neither is committed. The news
clips and the wall come from the sources in `CREDITS.md`, cut with ffmpeg at the seconds listed there (black and white,
H.264, no sound in the picture: their sound is mixed into the soundtrack).

```bash
(cd web && pnpm exec tsx ../film/tools/data.ts ../film/player/data.json)  # the night's figures, from the evidence
(cd web && npx tsx ../film/tools/gecko.mts [rpc url])                      # the oracle scene's figures, read once from devnet
python3 film/tools/cuts.py        # the voices' cut points (tools/cuts.json) and their sound (audio/stems/)
python3 film/tools/wall3.py       # the wall's stills (player/media/wall3.json)
python3 film/tools/captionfix.py  # the voices' clips, captions placed and scrims baked in (captions-plan.json)

# the product: one take on devnet, muted (FILM_BASE: the app, FILM_RPC: the RPC; verify5.ts `addresses` and
# `outcomes` print the market, the oracle and the open protection markets the capture takes)
python3 film/capture/product5.py <new-profile> film/clips/<take> <frames-dir> <sol-perp> <sol-oracle> <outcomes.json>
(cd web && pnpm exec tsx ../film/tools/verify5.ts verify ../film/clips/<take>/product5-marks.json ../film/clips/<take>/verify5.json)
FILM_CAPTURE=<take> FILM_TL_OUT=film/tools/product-v6.json python3 film/tools/timeline5.py --media

python3 film/tools/timeline6.py --final                    # the film's timeline (without --final: a placeholder product)
python3 film/tools/claims6.py film/clips/<take>/verify5.json  # CLAIMS.md
python3 film/audio/score.py --check                        # the soundtrack -> player/media/track.m4a
```

`timeline6.py` builds on `tools/base-v43.json` and takes the product from `tools/product-v6.json`. The capture reads
its page snippets from `capture/product4.py`; `tools/framesolve.py` solves each landing's frame for the capture, the
timeline and the landing check.

## Review

Serve `player/` over http with byte ranges (`python3 film/tools/serve.py film/player <port> [tailscale address]`) and
open it: one tap "Play with sound". Space plays and pauses, the arrows step a second (shift: five), C lists the scenes,
`?t=SECONDS` opens paused on that second. On a phone it plays letterboxed in portrait; Full screen or turning the phone
fills the screen.

Nothing is played on the build machine. The soundtrack is checked by analysis (`score.py --check`: loudness per
section, true peak, a spectrogram); the picture by paused frames (`capture/frames.py <player-url> <out.png>`); every
landing of the product by `FILM_CAPTURE=<take> python3 film/tools/check5.py <out-dir>`; the voices' captions against
their footage by `tools/captions.py measure <out.json>`.

## Render

```bash
python3 film/tools/render.py test <t,t,...>   # a few frames as PNG, to check
python3 film/tools/render.py all              # the master at 3840 x 2160 with its sound, and the 1080p copy -> film/out/
python3 film/tools/filecheck.py               # the rendered files checked as files -> film/out/checks.json
```
