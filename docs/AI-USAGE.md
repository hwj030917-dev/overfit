# How AI was used to build OVERFIT

The hackathon's main rule is that the README lists which tools and models were used and what each one did. Here is the honest, itemised version — including the parts where the AI was wrong.

## Tools and models

| Tool | Model / kind | What it did |
| --- | --- | --- |
| **Pickle** | LLM coding agent (assistant) | The whole build: design, code, tuning, testing, docs. Worked file-by-file in a Linux workspace and drove a headless Chromium through the playtests. |
| **Playwright 1.65 + Chromium** | Browser automation (not generative) | Automated playtests: booted the game, pressed keys, ran a `still` / `steady` / `jitter` bot benchmark, captured screenshots, collected console errors, measured `update()` / `draw()` cost. |
| **Chromium DevTools (headless)** | Runtime | Where every screenshot in `docs/` came from, and where the AI read its own output back to find visual bugs. |
| **Web Audio API** | Browser API | The music sequencer and every sound effect — synthesised from oscillators and noise buffers at runtime. |
| **Canvas 2D** | Browser API | Every visual: ships, drones, ghosts, particles, the HUD's live network view. |
| **No image model, no music model, no voice model** | — | There are no asset files in this repository. Nothing was generated outside the browser. |

## Build log (all 2026-12-12, KST)

**17:10–17:20 · Rules, first.** The AI opened the event page and the general hackathon-rules page, read the eligibility, allowed-work, submission and scoring sections, and checked whether an account existed to submit with. Decision: build first, register later (registration is the author's call, and the game is what needs to exist).

**17:20–17:35 · The idea.** The brief was "an AI-themed game a judge can understand in ten seconds". The hard part is making AI *visible* — a neural net running somewhere in the backend is invisible, and an enemy with fixed patterns is not AI. So: put the model on screen. The enemy aims at a prediction, the prediction is drawn as a ghost, and the meter is the model's real error. The player's verb becomes "be unpredictable", which is a new verb.

**17:35–17:55 · First implementation.** ~1,500 lines across nine modules: the MLP with online SGD, the sim, the renderer, the synth, input, HUD. Written to run with no build step and no dependency so it can be opened on any judge's laptop.

**17:55–18:00 · Playtest #1 — the game was silent.** The AI's own automated run scored **0 points in 12 seconds**: the first drone was spawning with `undefined` coordinates (a refactor left the spawn helper called with no arguments), so every distance was `NaN`, so the auto-cannon never found a target. Caught only because the playtest asserted on score and enemy HP rather than "does the page load". Fixed, plus a defensive `Number.isFinite` reset in the enemy loop.

**18:00–18:10 · Playtest #2 — nobody could be hit.** A `still` bot with a 100 % lock was surviving 28 seconds untouched. Two causes: drones were being killed before their first shot fired (spawn-to-shot delay longer than their lifetime under the auto-cannon), and the aim was leading by the ghost's 0.35 s *plus* the bolt's flight time — double-counted, so every shot sailed past a predictable player. Fixed the lead maths (`ghost + v·(flight − horizon)`) and shortened the first shot. Now: the stationary bot dies at 6.6 s; the straight-line bot eats a 97 % peak lock; the jitter bot stays under 40 %.

**18:10–18:20 · Visual pass from screenshots.** The AI took screenshots at 1440×900, read them back, and fixed what they showed: entities too small on a large monitor (introduced fixed world units with a responsive scale), a HUD that overlapped the enemy layer (added a panel behind the live model view), a player ship that read as an eye (redrew the hull and thinned the cooldown ring), and a serif title on machines without a mono font (font stack extended).

**18:20–18:30 · Performance.** Profiled the frame: `update()` 0.26 ms, `draw()` 0.43 ms at 15 enemies. The wins were baking glows into per-colour sprites instead of building a radial gradient per entity per frame, memoising polygon vertex rings, and painting the background once per resize. Headless software rendering went from 27 to 48 fps for the same scene.

## What the AI decided alone vs. what was left to the author

- Decided alone: the concept, the mechanics, the art direction, every line of code, the balance numbers, the copy, the file structure.
- Left to the author: whether to register a Starfield Labs account and accept the event rules, the team name, and the final submission (video, deck, form).

## Reproducing the evidence

```bash
python3 tools/playtest.py      # functional run + screenshots + console errors
python3 tools/botsim.py 30     # the still / steady / jitter lock benchmark
python3 tools/perf.py          # frame budget
```

The numbers quoted in the main README come from these scripts, run against this exact commit.
