# OVERFIT

**The swarm runs a neural network trained on you — live, while you play. It aims where it thinks you'll be. Make it wrong.**

▶ **Play now: https://hwj030917-dev.github.io/overfit/** — free, no install, no account, desktop or phone.

▶ **Demo video (3:15): [`docs/OVERFIT-demo.mp4`](docs/OVERFIT-demo.mp4)** · **Deck: [`docs/OVERFIT-deck.pdf`](docs/OVERFIT-deck.pdf)**

Built for the **Ultimate AI Game Hackathon** (Starfield Labs, 2026).

---

## What it is

A neon arcade survival game with an unusual opponent: every enemy is aiming at the same thing — a small magenta ring called **the ghost**.

The ghost is the output of a **12 → 20 → 2 multi-layer perceptron that is training on you right now**, in your browser, one gradient step per frame. It takes your last half-second of motion and predicts where you will be **0.35 seconds from now**. Observers don't shoot at you; they shoot at the ghost, plus the travel time of their bolt.

So the game is not about aiming — your gun fires itself. It is about **being unreadable**. Hold a direction and the network pins you, the lock meter climbs, and the bolts start landing exactly where you were about to be. Change your pattern and the ghost starts missing by a body length.

When you have nothing left, you **JINK**: a dash that also injects Gaussian noise into every weight of the model — an adversarial perturbation aimed from the inside. The lock collapses for a moment, and you get out.

Every run ends with a **training report** that tells you what the model learned about you: which way you turn, which corner you retreat to, how still you stand when you're scared, and what it peaked at before you died. Then you run again, and try to be a harder person to predict.

## How to play

| Action | Keys |
| --- | --- |
| Move | `WASD` / arrow keys (or drag on the left half of a phone screen) |
| Jink (dash + poison the model) | `Space` (or tap the right half) |
| Pause | `P` / `Esc` |
| Sound on/off | `M` |
| How the AI works | `I` |
| Run again | `R` |

- Your cannon fires automatically at the nearest threat.
- **Green data shards** are score. Chain them for a multiplier (`×N`). Killing things also pays.
- **Watch the top-right meter.** That is the model's confidence in its prediction of you. Above ~75% the swarm calls reinforcements.
- Three points of integrity. One is restored every third wave.

Three enemy types: **Observers** (hold a ring around you and snipe the ghost), **Hounds** (kamikaze straight at you, so you can't camp), **Nodes** (slow, tanky, split into two hounds when they die).

## The AI, in detail

| Piece | What it does |
| --- | --- |
| **Model** | 12 inputs → 20 tanh hidden units → 2 outputs, plus a trainable linear skip path. **304 parameters.** Initialised so the skip path means "velocity stays the same", then learned outward from there. |
| **Inputs** | normalised velocity, acceleration, arena position, wall proximity, time since last jink, heading (cos/sin), bias |
| **Target** | the player's normalised velocity **0.35 s** after the features were captured |
| **Learning** | one SGD step with momentum per frame, learning rate decayed over the run (`0.03 → 0.005`). A feature vector is frozen at capture time and labelled 0.35 s later, so the training signal is honest — nothing peeks at the future. |
| **Measurement** | before each update the model's prediction is scored against what actually happened; that error is smoothed and shown as the lock meter. **The meter is the model's real error, not a scripted number.** |
| **The ghost** | predicted velocity × 0.35 s, clamped to 190 px of lead |
| **Aim** | ghost + predicted velocity × the bolt's own flight time, plus jitter proportional to `1 − confidence` |
| **Jink** | Gaussian noise injected into all weights (σ ≈ 0.16 / 0.10) and the skip path, confidence × 0.45, 0.75 s of degraded lock |

Nothing is pre-trained, downloaded, or called over the network. The network that aims at you is the one you watch learning in the bottom-left corner of the screen.

### Does it actually work? (automated evidence)

Three scripted bots, same build, 28 s each, in headless Chromium (`tools/botsim.py`):

| Bot | Behaviour | Mean lock | Peak lock | Damage taken |
| --- | --- | --- | --- | --- |
| `still` | never moves | **99.7 %** | 100 % | died in **under 8 s** |
| `steady` | holds a heading, turns every 3 s | **62.8 %** | 89.9 % | 0, but pinned |
| `jitter` | new direction ~4×/s | **44.6 %** | 64.7 % | 0 |

The mechanic is real: stand still and you are deleted in seconds; move like a human and the model tracks you; move like noise and it can't. These are one 28 s run per bot from `tools/botsim.py`; the bots pick directions at random, so the means move by a few points between runs — re-run the script for your own numbers.

## Screens

| | |
| --- | --- |
| ![Title](docs/screen-title.png) | ![Arena](docs/screen-arena.png) |
| ![Training report](docs/screen-report.png) | ![How it works](docs/screen-info.png) |

## Architecture

No framework, no build step, no dependencies, no server. Plain ES modules served as static files.

```
index.html        markup + HUD / overlays
style.css         the interface layer (HUD, title, report, info)
src/main.js       boot, responsive world scaling, game loop, screens
src/game.js       simulation: player, 3 enemy types, bullets, waves, scoring,
                  the training loop, the report generator, all canvas drawing
src/model.js      the MLP: forward pass, online SGD, confidence, poisoning
src/audio.js      procedural music sequencer + ~15 synthesised SFX (Web Audio)
src/fx.js         particles, shockwaves, floating text, screen shake, flashes
src/draw.js       baked background, glow sprites, shape primitives
src/input.js      keyboard, mouse, and a thumb-stick for phones
src/ui.js         HUD binding and the live model visualisation
tools/            the headless playtest, bot benchmark and perf harness
```

Design notes worth a judge's minute:

- **Fixed world units, responsive camera scale.** The sim runs at ~1180×700 world units and the whole canvas is scaled to the window (with a portrait variant), so entity sizes, speeds and spawn rings feel identical on a laptop and a 27-inch monitor.
- **Frame-rate independent.** A clamped accumulator with `dt`-based physics; the game slows rather than teleports under load.
- **Draw budget.** The background is painted once per resize into an offscreen canvas (grid, vignette, scanlines, arena rings); glows are baked into 128 px sprites per colour and stretched; polygon rings are cached. Measured `update()` 0.26 ms and `draw()` 0.43 ms per frame with 15 enemies and 400 particles in headless software rendering.
- **No allocations in the hot loops** where it matters (feature vectors are reused, polygon vertex arrays are memoised).
- **The model is a first-class module** with no rendering or DOM knowledge, so `tools/` can benchmark it from a script.
- **Zero network requests at runtime.** No fonts, no images, no CDNs — the whole game is code. It also means the page works offline and loads in ~40 ms.

## Run it locally

```bash
git clone https://github.com/hwj030917-dev/overfit.git
cd overfit
python3 -m http.server 8000
# open http://localhost:8000
```

(Any static file server works; ES modules just need HTTP rather than `file://`.)

Run the automated playtest (needs Python + Playwright):

```bash
python3 tools/playtest.py      # boots the game, plays it, screenshots, reports console errors
python3 tools/botsim.py 30     # still vs steady vs jitter bot benchmark
python3 tools/perf.py          # frame budget under a forced late-game load
```

The demo video and the deck are generated from the same sources:

```bash
python3 tools/make_video.py --part A1   # also A2 / B1 / B2, then --assemble
python3 tools/make_pdf.py               # docs/deck.html -> docs/OVERFIT-deck.pdf
```

## How AI was used

Full log: [`docs/AI-USAGE.md`](docs/AI-USAGE.md). Summary:

| Tool / model | What it did |
| --- | --- |
| **Pickle** (LLM coding agent) | Everything code: the design, all HTML/CSS/JS, the MLP, the synth engine, the game loop, the tuning passes, the docs. It also drove the headless browser through the playtests, read the screenshots back, and fixed what they exposed. |
| **Playwright + Chromium** | Not a generator: the harness that boots the game, plays it with synthetic input, captures screenshots, counts console errors, and benchmarks `update()`/`draw()`. |
| **Web Audio API / Canvas 2D** | Every note, every sound effect, every sprite and every surface in the game is generated by code at runtime. **No image, music or voice model was used** — there are no asset files at all. |

No APIs are called at runtime and no keys exist in this repository.

## Originality and rights

Everything here was written for this hackathon, inside the build window: no GTA assets (or assets from any other game), no stock art, no sample packs, no template. **Nothing was reused from earlier work** — no engine, library, model, boilerplate or personal tool of mine predates this build; the only third-party pieces are the browser APIs (Canvas 2D, Web Audio) and Playwright/Chromium, used for testing. "Inspired by" is the ambition, not the content. All sound is synthesised from oscillators and noise buffers; all visuals are drawn with Canvas 2D paths.

## Licence

MIT — see [LICENSE](LICENSE).
