#!/usr/bin/env python3
"""Record the OVERFIT demo video (MP4, <5 min).

The game is stepped frame by frame on a virtual clock, so the footage is
deterministic and smooth no matter how slow software rendering is: every
video frame advances the simulation by exactly 1/fps seconds, then we
screenshot the page (canvas + HUD + injected caption bar) and pipe it to
ffmpeg. Audio is generated separately with numpy and muxed in.

The capture is split into parts so one run stays inside the shell budget:
    python3 tools/make_video.py --part A     # cold open .. jink
    python3 tools/make_video.py --part B     # report .. close
    python3 tools/make_video.py --assemble   # concat + music -> docs/OVERFIT-demo.mp4
"""
import argparse
import functools
import http.server
import io
import math
import os
import random
import socketserver
import subprocess
import threading
import wave

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "tools", "build")
PORT = 8795
W, H = 1280, 720

STUB = """
(() => {
  let vnow = 1000;
  Object.defineProperty(performance, 'now', { value: () => vnow, configurable: true });
  const q = [];
  window.requestAnimationFrame = (cb) => { q.push(cb); return q.length; };
  window.cancelAnimationFrame = () => {};
  window.__vt = {
    step(ms) { vnow += ms; const cbs = q.splice(0); for (const cb of cbs) cb(vnow); return q.length; },
    now() { return vnow; }
  };
  window.__setkeys = (codes) => { const g = window.__overfit && window.__overfit.game; if (g) { g.input.keys.clear(); for (const c of codes) g.input.keys.add(c); } };
  window.__jink = () => { const g = window.__overfit && window.__overfit.game; if (g) g.input.dashQueued = true; };
  window.__kill = () => { const g = window.__overfit.game; if (g.state === 'playing') { g.player.invuln = 0; g.player.hp = 1; g.damagePlayer(); } };
})();
"""

OVERLAY = """
() => {
  if (document.getElementById('__vstyle')) return;
  const st = document.createElement('style');
  st.id = '__vstyle';
  st.textContent = `
    #__cap { position:fixed; left:50%; transform:translateX(-50%); bottom:64px;
      max-width:980px; padding:13px 20px 14px; z-index:90; pointer-events:none;
      background:rgba(4,7,14,.80); border-left:3px solid #ff3d81;
      box-shadow:0 0 30px rgba(0,0,0,.55);
      font-family:"Liberation Sans","DejaVu Sans",Arial,sans-serif; font-size:21px; line-height:1.35;
      color:#e6f7ff; letter-spacing:.01em; opacity:0; transition:opacity .18s linear; }
    #__cap.on { opacity:1; }
    #__big { position:fixed; left:50%; top:15%; transform:translateX(-50%); z-index:91; pointer-events:none;
      font-family:"Liberation Mono","DejaVu Sans Mono",monospace; font-size:15px; letter-spacing:.42em;
      color:#5ef2ff; text-transform:uppercase; opacity:0; transition:opacity .3s linear;
      text-shadow:0 0 18px rgba(94,242,255,.55); white-space:nowrap; }
    #__big.on { opacity:.92; }
  `;
  document.head.appendChild(st);
  const cap = document.createElement('div'); cap.id = '__cap';
  const big = document.createElement('div'); big.id = '__big';
  document.body.appendChild(cap); document.body.appendChild(big);
}
"""

SET_CAPTION = """
(text) => {
  const cap = document.getElementById('__cap');
  if (!cap) return;
  if (text) { cap.textContent = text; cap.classList.add('on'); }
  else { cap.classList.remove('on'); }
}
"""

SET_BIG = """
(text) => {
  const big = document.getElementById('__big');
  if (!big) return;
  if (text) { big.textContent = text; big.classList.add('on'); }
  else { big.classList.remove('on'); }
}
"""

FADE = """
(a) => {
  let f = document.getElementById('__fade');
  if (!f) {
    f = document.createElement('div'); f.id = '__fade';
    f.style.cssText = 'position:fixed;inset:0;background:#000;z-index:99;pointer-events:none;opacity:0';
    document.body.appendChild(f);
  }
  f.style.opacity = a;
}
"""


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


DIRS = [["KeyW"], ["KeyW", "KeyD"], ["KeyD"], ["KeyS", "KeyD"],
        ["KeyS"], ["KeyS", "KeyA"], ["KeyA"], ["KeyW", "KeyA"]]


# ------------------------------------------------------------------- music

def build_music(seconds, path):
    """Dark synth bed: pad + arp + bass + drums, synthesised from scratch."""
    sr = 44100
    n = int(sr * seconds)
    out = np.zeros((n, 2), dtype=np.float32)

    bpm = 96.0
    beat = 60.0 / bpm
    bar = beat * 4
    chords = [
        (220.00, [261.63, 329.63, 440.00]),   # Am
        (174.61, [261.63, 349.23, 440.00]),   # F
        (261.63, [261.63, 329.63, 392.00]),   # C
        (196.00, [246.94, 293.66, 392.00]),   # G
    ]

    def env_ad(x, a=0.01, d=0.2):
        return np.minimum(1.0, x / a) * np.exp(-x / d)

    # pad
    for b in range(int(math.ceil(seconds / bar))):
        t0 = b * bar
        root, tones = chords[b % len(chords)]
        dur = min(bar * 1.05, seconds - t0)
        if dur <= 0:
            break
        i0 = int(t0 * sr)
        i1 = min(n, int((t0 + dur) * sr))
        tt = np.arange(i1 - i0) / sr
        e = np.clip(np.minimum(1.0, tt / 0.9) * np.minimum(1.0, (dur - tt) / 0.6), 0, 1) ** 1.4
        sig = np.zeros_like(tt)
        for k, f in enumerate(tones):
            for h, amp in ((1, 1.0), (2, 0.16), (3, 0.06)):
                sig += amp / (k + 1.3) * np.sin(2 * np.pi * f * h * tt + h * 0.3)
        sig += 0.35 * np.sin(2 * np.pi * root * 0.5 * tt)
        sig *= e * 0.10
        out[i0:i1, 0] += sig
        out[i0:i1, 1] += sig * 0.94

    # arpeggio
    step = beat / 4
    k = 0
    while k * step < seconds - 0.2:
        t0 = k * step
        root, tones = chords[int(t0 // bar) % len(chords)]
        note = tones[k % 3] * (2 if (k // 3) % 4 == 3 else 1)
        dur = 0.26
        i0 = int(t0 * sr)
        i1 = min(n, int((t0 + dur) * sr))
        tt = np.arange(i1 - i0) / sr
        e = env_ad(tt, 0.004, 0.085)
        sig = (np.sin(2 * np.pi * note * tt) * 0.6 +
               0.3 * np.sign(np.sin(2 * np.pi * note * 2 * tt)) * np.exp(-tt / 0.05))
        sig *= e * 0.055 * (1.0 + 0.25 * math.sin(k * 0.7))
        pan = 0.5 + 0.5 * math.sin(k * 0.9)
        out[i0:i1, 0] += sig * (1.0 - 0.45 * pan)
        out[i0:i1, 1] += sig * (0.55 + 0.45 * pan)
        k += 1

    # bass
    for b in range(int(math.ceil(seconds / bar))):
        root, _ = chords[b % len(chords)]
        for j in (0, 2):
            t0 = b * bar + j * beat
            if t0 >= seconds - 0.3:
                continue
            dur = beat * 0.9
            i0 = int(t0 * sr)
            i1 = min(n, int((t0 + dur) * sr))
            tt = np.arange(i1 - i0) / sr
            e = env_ad(tt, 0.008, 0.22)
            f = root / 2
            sig = np.sin(2 * np.pi * f * tt) * 0.9 + 0.25 * np.sin(2 * np.pi * f * 2 * tt)
            out[i0:i1, :] += (sig * e * 0.16)[:, None]

    # drums
    rng = np.random.default_rng(7)
    for b in range(int(math.ceil(seconds / bar))):
        for j in range(4):
            t0 = b * bar + j * beat
            if t0 >= seconds - 0.2:
                continue
            if j in (0, 2):
                dur = 0.16
                i0 = int(t0 * sr)
                i1 = min(n, int((t0 + dur) * sr))
                tt = np.arange(i1 - i0) / sr
                f = 95 * np.exp(-tt / 0.035) + 42
                sig = np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-tt / 0.055) * 0.34
                out[i0:i1, :] += sig[:, None]
            for off in (0.0, beat / 2):
                t1 = t0 + off
                if t1 >= seconds - 0.1:
                    continue
                dur = 0.05
                i0 = int(t1 * sr)
                i1 = min(n, int((t1 + dur) * sr))
                m = i1 - i0
                if m <= 0:
                    continue
                noise = rng.normal(0, 1, m).astype(np.float32)
                noise = np.diff(noise, prepend=0.0)
                e = np.exp(-np.arange(m) / sr / 0.012)
                sig = noise * e * 0.030
                out[i0:i1, 0] += sig
                out[i0:i1, 1] += sig * 0.9

    fade = int(sr * 1.2)
    out[:fade] *= np.linspace(0, 1, fade)[:, None]
    tail = int(sr * 2.5)
    out[-tail:] *= np.linspace(1, 0, tail)[:, None]

    peak = float(np.max(np.abs(out))) or 1.0
    out = out / peak * 0.30
    pcm = (out * 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


# ---------------------------------------------------------------- recorder

class Video:
    def __init__(self, page, ff, fps):
        self.page = page
        self.ff = ff
        self.fps = fps
        self.n = 0

    def step(self):
        self.page.evaluate(f"window.__vt.step({1000.0 / self.fps:.4f})")
        shot = self.page.screenshot(type="jpeg", quality=93)
        img = Image.open(io.BytesIO(shot)).convert("RGB")
        if img.size != (W, H):
            img = img.resize((W, H), Image.LANCZOS)
        self.ff.stdin.write(img.tobytes())
        self.n += 1

    def caption(self, text):
        self.page.evaluate(SET_CAPTION, text)

    def big(self, text):
        self.page.evaluate(SET_BIG, text)

    def keys(self, codes):
        self.page.evaluate("(c) => window.__setkeys(c)", codes)

    def jink(self):
        self.page.evaluate("window.__jink()")

    def kill(self):
        self.page.evaluate("window.__kill()")

    def fade(self, a):
        self.page.evaluate(FADE, a)

    def overlay(self):
        self.page.evaluate(OVERLAY)

    def run(self, frames, cues=None, actor=None, start=None):
        cues = list(cues or [])
        ci = 0
        for i in range(frames):
            if start and i == 0:
                start()
            if cues and ci < len(cues) and i >= cues[ci][0]:
                self.caption(cues[ci][1])
                ci += 1
            if actor:
                actor(i)
            self.step()

    def home(self):
        self.page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="load")
        self.page.wait_for_timeout(180)
        self.overlay()

    def play(self):
        self.page.evaluate("window.__overfit.startRun()")

    def slide(self, idx):
        page = self.page
        page.goto(f"http://127.0.0.1:{PORT}/docs/deck.html", wait_until="load")
        page.wait_for_timeout(200)
        self.overlay()
        page.evaluate("""(i) => {
            const s = document.querySelectorAll('.slide')[i];
            document.documentElement.style.overflow = 'hidden';
            window.scrollTo(0, s.offsetTop);
            s.style.transformOrigin = '50% 45%';
            s.dataset.zoom = '1';
        }""", idx)

    def zoom(self, progress):
        self.page.evaluate("""(p) => {
            const s = document.querySelector('.slide[data-zoom]');
            if (s) s.style.transform = `scale(${1 + 0.035 * p})`;
        }""", progress)


# ------------------------------------------------------------------- parts

def make_segments(v, page, fps, rng):
    """Return an ordered dict name -> (frames, callable)."""
    def human(period=16, jink_every=54):
        st = {"dir": rng.randrange(8)}

        def act(i):
            if i % period == 0:
                st["dir"] = rng.randrange(8)
                v.keys(DIRS[st["dir"]])
            if jink_every and i % jink_every == 0 and i > 0:
                v.jink()
        return act

    def steady(turn_every=72):
        st = {"dir": 2, "sign": 1}

        def act(i):
            if i % turn_every == 0:
                st["dir"] = (st["dir"] + st["sign"]) % 8
                if rng.random() < 0.35:
                    st["sign"] *= -1
                v.keys(DIRS[st["dir"]])
        return act

    def jitter(period=6):
        st = {"dir": 1}

        def act(i):
            if i % period == 0:
                st["dir"] = rng.randrange(8)
                v.keys(DIRS[st["dir"]])
            if i % 34 == 0 and i > 0:
                v.jink()
        return act

    def cold():
        v.home(); v.play(); v.fade(1.0)
        v.run(14, actor=lambda i: v.fade(max(0.0, 1 - i / 13)))
        v.big("00 · cold open")
        v.run(int(9.5 * fps) - 14,
              cues=[(20, "Every enemy on screen is aiming at the same place."),
                    (120, "It isn't you. It's where a neural network thinks you will be.")],
              actor=human(period=13, jink_every=48))
        v.big(None)

    def title():
        v.home()
        v.run(int(6 * fps),
              cues=[(12, "A browser arcade game whose enemy is learning you while you play."),
                    (110, "No install, no account, no server. It runs in the tab.")])

    def ghost():
        v.home(); v.play()
        v.big("01 · the ghost")
        v.run(int(21 * fps),
              cues=[(10, "The magenta ring is the ghost: the model's prediction of you, 0.35 s ahead."),
                    (150, "It is a 12→20→2 network training one gradient step per frame on your last half-second of movement."),
                    (330, "The top-right meter is its real prediction error. Past 75% the swarm calls reinforcements."),
                    (450, "Your gun fires itself. The only skill in the game is being unreadable.")],
              actor=human(period=20, jink_every=70))
        v.big(None)

    def still():
        v.home(); v.play()
        v.big("02 · stand still")
        v.run(int(14 * fps),
              cues=[(10, "Stand still and see what it does."),
                    (70, "Lock 100%. Observers aim at the ghost, plus the flight time of their bolt."),
                    (210, "Dead inside eight seconds.")],
              actor=lambda i: v.keys([]))
        v.big(None)

    def steady_seg():
        v.home(); v.play()
        v.big("03 · straight lines")
        v.run(int(15 * fps),
              cues=[(10, "Now move like a person: one heading, a turn every few seconds."),
                    (120, "It reads you. Mean lock about 63%, peaking near 90%."),
                    (300, "A straight line is a gift.")],
              actor=steady())
        v.big(None)

    def jitter_seg():
        v.home(); v.play()
        v.big("04 · move like noise")
        v.run(int(18 * fps),
              cues=[(10, "Now move like noise: a new direction every quarter second."),
                    (120, "Mean lock about 45%, and the bolts start landing behind you."),
                    (320, "Predictability is the health bar.")],
              actor=jitter())
        v.big(None)

    def jink_seg():
        v.home(); v.play()
        v.big("05 · jink")
        v.run(int(13 * fps),
              cues=[(10, "When the lock is on you: JINK."),
                    (80, "The dash also pushes Gaussian noise into every weight of the network: an adversarial perturbation, aimed from the inside."),
                    (240, "The lock collapses for a moment. You spend your escape to poison the thing that is learning you.")],
              actor=jitter(period=9))
        v.big(None)

    def report():
        v.home(); v.play()
        # a real run first, so the report has something to say
        v.run(int(16 * fps), actor=jitter(period=7))
        v.kill()
        frames = 0
        while frames < int(5 * fps):
            v.step()
            frames += 1
            if frames > 30 and page.evaluate(
                    "!document.getElementById('report').classList.contains('is-hidden')"):
                break
        v.big("06 · training report")
        v.run(int(20 * fps) - frames,
              cues=[(10, "Every run ends with a training report."),
                    (110, "Which way you turn. Which corner you retreat to. How still you stand when you are scared."),
                    (330, "It remembers how you move, so the next run is a different game.")])
        v.big(None)

    def info():
        v.home(); v.play()
        v.run(int(4 * fps), actor=human(period=22, jink_every=0))
        page.keyboard.press("KeyI")
        v.big("07 · under the hood")
        v.run(int(15 * fps),
              cues=[(10, "Press I at any time and the game explains its own AI."),
                    (140, "No pretraining, no download, no API key: the model starts naive and becomes yours.")])
        v.big(None)

    def slide_evidence():
        v.slide(5)
        v.big("08 · evidence")
        n = int(11 * fps)
        v.run(n, cues=[(10, "One build, three scripted players, and the model's own error decides."),
                       (130, "Still 99.7% mean lock. Steady 62.8%. Noise 44.6%.")],
              actor=lambda i: v.zoom(i / n))
        v.big(None)

    def slide_arch():
        v.slide(7)
        v.big("09 · architecture")
        n = int(11 * fps)
        v.run(n, cues=[(10, "Nine modules, no framework, no build step, no server."),
                       (130, "0.26 ms update, 0.43 ms draw at 15 enemies and 400 particles. Zero network requests at runtime.")],
              actor=lambda i: v.zoom(i / n))
        v.big(None)

    def slide_ai():
        v.slide(8)
        v.big("10 · how it was built")
        n = int(10 * fps)
        v.run(n, cues=[(10, "An LLM coding agent wrote the game and drove the headless tests that found its bugs."),
                       (120, "No art, music or sample assets: every sprite and note is generated by code.")],
              actor=lambda i: v.zoom(i / n))
        v.big(None)

    def close():
        v.slide(9)
        n = int(11 * fps)
        v.run(n, cues=[(12, "OVERFIT — free in the browser, no account, desktop or phone."),
                       (110, "hwj030917-dev.github.io/overfit")],
              actor=lambda i: v.zoom(i / n))
        v.run(int(fps), actor=lambda i: v.fade((i + 1) / fps))
        v.big(None)

    return {
        "cold": cold, "title": title, "ghost": ghost, "still": still,
        "steady": steady_seg, "jitter": jitter_seg, "jink": jink_seg,
        "report": report, "info": info, "s6": slide_evidence,
        "s8": slide_arch, "s9": slide_ai, "close": close,
    }


PARTS = {
    "A1": ["cold", "title", "ghost"],
    "A2": ["still", "steady", "jitter", "jink"],
    "B1": ["report", "info"],
    "B2": ["s6", "s8", "s9", "close"],
    "T": ["title", "s6"],       # smoke test: 17 s
}
ORDER = PARTS["A1"] + PARTS["A2"] + PARTS["B1"] + PARTS["B2"]


def record(part, fps, crf=20):
    os.makedirs(BUILD, exist_ok=True)
    out = os.path.join(BUILD, f"part{part}.mp4")

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    ff = subprocess.Popen(
        ["ffmpeg", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
         "-s", f"{W}x{H}", "-r", str(fps), "-i", "-",
         "-c:v", "libx264", "-preset", "fast", "-crf", str(crf),
         "-pix_fmt", "yuv420p", out],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    rng = random.Random(11)
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required",
                                    "--force-color-profile=srgb"])
        page = b.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
        page.add_init_script(STUB)
        v = Video(page, ff, fps)
        segs = make_segments(v, page, fps, rng)
        for name in PARTS[part]:
            t0 = v.n
            segs[name]()
            print(f"  {name:8s} frames {v.n - t0:5d}  t={(v.n - t0) / fps:5.1f}s", flush=True)
        b.close()

    ff.stdin.close()
    ff.wait()
    httpd.shutdown()
    print(f"part {part}: {v.n} frames, {v.n / fps:.1f}s -> {out}", flush=True)
    return out


def assemble(fps, out):
    parts = [os.path.join(BUILD, f"part{p}.mp4") for p in ("A1", "A2", "B1", "B2")]
    for f in parts:
        if not os.path.exists(f):
            raise SystemExit(f"missing {f}")
    lst = os.path.join(BUILD, "concat.txt")
    with open(lst, "w") as fh:
        for f in parts:
            fh.write(f"file '{f}'\n")
    silent = os.path.join(BUILD, "silent.mp4")
    subprocess.run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst,
                    "-c", "copy", silent], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                "-of", "default=nw=1:nk=1", silent],
                               capture_output=True, text=True).stdout.strip())
    music = os.path.join(BUILD, "music.wav")
    build_music(dur + 0.5, music)
    subprocess.run(["ffmpeg", "-y", "-i", silent, "-i", music,
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                    "-shortest", "-movflags", "+faststart", out], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f"wrote {out}  {os.path.getsize(out) / 1048576:.1f} MB  {dur:.1f}s ({dur/60:.2f} min)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fps", type=int, default=24)
    ap.add_argument("--part", choices=["A1", "A2", "B1", "B2", "T"])
    ap.add_argument("--assemble", action="store_true")
    ap.add_argument("--out", default=os.path.join(ROOT, "docs", "OVERFIT-demo.mp4"))
    args = ap.parse_args()
    if args.part:
        record(args.part, args.fps)
    if args.assemble:
        assemble(args.fps, args.out)
    if not args.part and not args.assemble:
        ap.print_help()


if __name__ == "__main__":
    main()
