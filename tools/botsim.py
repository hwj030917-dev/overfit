#!/usr/bin/env python3
"""Bot playtest: does the swarm actually read a predictable player?

Runs two bots for the same duration and compares the live model's lock:
  steady  — long straight runs, turns every ~3 s (predictable)
  jitter  — changes direction every ~0.25 s (unpredictable)
Also exercises a longer run to check balance and rendering under load.
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "tools", "shots")
PORT = 8767

BOT_JS = """
(mode) => {
  window.__bot && clearInterval(window.__bot.timer);
  const g = window.__overfit.game;
  const input = g.input;
  const dirs = [['KeyW'],['KeyS'],['KeyA'],['KeyD'],['KeyW','KeyD'],['KeyW','KeyA'],['KeyS','KeyD'],['KeyS','KeyA']];
  let cur = 0, lastTurn = performance.now();
  const period = mode === 'steady' ? 3000 : 250;
  const bot = { mode, samples: [], timer: null };
  const step = () => {
    const now = performance.now();
    if (mode === 'still') { input.keys.clear(); return; }
    if (mode === 'steady') {
      // keep the same heading for ~3s, then pick an adjacent heading
      if (now - lastTurn > period) { cur = (cur + (Math.random() < 0.5 ? 1 : 7)) % 8; lastTurn = now; }
    } else if (now - lastTurn > period) {
      cur = (Math.random() * 8) | 0; lastTurn = now;
    }
    input.keys.clear();
    for (const k of dirs[cur]) input.keys.add(k);
    if (Math.random() < 0.08) input.dashQueued = true;
  };
  bot.timer = setInterval(step, 60);
  window.__bot = bot;
  return true;
}
"""

COLLECT_JS = """
() => {
  const g = window.__overfit.game;
  return {
    state: g.state, t: +g.running.toFixed(1), wave: g.wave, score: g.score,
    hp: g.player.hp, lock: +(g.conf * 100).toFixed(1), peak: +(g.peakConf * 100).toFixed(1),
    enemies: g.enemies.length, kills: g.stats.kills, dodged: g.stats.dodged,
    damage: g.stats.damage, samples: g.net.samples, dashes: g.stats.dashes,
  };
}
"""


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def run_bot(page, mode, seconds):
    page.evaluate(BOT_JS, mode)
    marks = []
    t0 = time.time()
    while time.time() - t0 < seconds:
        page.wait_for_timeout(1000)
        marks.append(page.evaluate(COLLECT_JS))
        if marks[-1]["state"] != "playing":
            break
    page.evaluate("() => { clearInterval(window.__bot.timer); window.__overfit.game.input.keys.clear(); }")
    return marks


def summarize(marks):
    playing = [m for m in marks if m["state"] == "playing"]
    if not playing:
        return {"note": "no playing samples"}
    locks = [m["lock"] for m in playing]
    return {
        "samples": len(playing),
        "final": playing[-1],
        "mean_lock": round(sum(locks) / len(locks), 1),
        "max_lock": max(locks),
        "min_lock": min(locks),
    }


def main():
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 30
    os.makedirs(SHOTS, exist_ok=True)
    httpd = serve()
    out = {"steady": {}, "jitter": {}}
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page(viewport={"width": 1440, "height": 900})
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append("console:" + m.text) if m.type == "error" else None)

        for mode in ("still", "steady", "jitter"):
            page.goto(f"http://127.0.0.1:{PORT}/index.html")
            page.wait_for_timeout(500)
            page.keyboard.press("Enter")
            page.wait_for_timeout(600)
            marks = run_bot(page, mode, seconds)
            out[mode] = summarize(marks)
            page.screenshot(path=os.path.join(SHOTS, f"bot-{mode}.png"))
            # wait for the report screen, then read it
            page.wait_for_timeout(2400)
            out[mode]["report"] = page.evaluate(
                "document.getElementById('report').classList.contains('is-hidden') ? null : document.getElementById('r-tells').innerText")
            page.keyboard.press("Enter")   # dismiss (restart or nothing)
            page.wait_for_timeout(300)

        # long run for load / balance
        page.goto(f"http://127.0.0.1:{PORT}/index.html")
        page.wait_for_timeout(400)
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        page.evaluate("""() => {
            const g = window.__overfit.game;
            g.wave = 6; g.waveT = 0;
            window.__ft = { n: 0, t0: performance.now(), worst: 0, last: performance.now() };
            const step = () => {
                const now = performance.now();
                const d = now - window.__ft.last; window.__ft.last = now;
                window.__ft.n++; if (d > window.__ft.worst) window.__ft.worst = d;
                window.__ft.running = true; requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        }""")
        marks = run_bot(page, "jitter", 25)
        page.screenshot(path=os.path.join(SHOTS, "bot-busy.png"))
        out["busy"] = summarize(marks)
        out["busy"]["fps"] = page.evaluate("""() => {
            const ft = window.__ft;
            const secs = (performance.now() - ft.t0) / 1000;
            return { frames: ft.n, seconds: +secs.toFixed(1), fps: +(ft.n / secs).toFixed(1), worstMs: +ft.worst.toFixed(1) };
        }""")
        out["errors"] = errs
        b.close()
    httpd.shutdown()
    print(json.dumps(out, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
