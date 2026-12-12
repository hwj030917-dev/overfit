#!/usr/bin/env python3
"""Probe: deterministic frame stepping + screenshot latency at a given size."""
import functools
import http.server
import os
import socketserver
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8791

STUB = """
(() => {
  let vnow = 1000;
  performance.now = () => vnow;
  const q = [];
  window.requestAnimationFrame = (cb) => { q.push(cb); return q.length; };
  window.cancelAnimationFrame = () => {};
  window.__vt = {
    step(ms) { vnow += ms; const cbs = q.splice(0); for (const cb of cbs) { cb(vnow); } return q.length; },
    now() { return vnow; },
    queue() { return q.length; }
  };
})();
"""


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        page = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
        page.add_init_script(STUB)
        errs = []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="load")
        page.wait_for_timeout(500)
        print("queue after load:", page.evaluate("window.__vt.queue()"))
        page.evaluate("window.__overfit.startRun()")
        t0 = time.time()
        for i in range(40):
            page.evaluate("window.__vt.step(1000/30)")
            page.screenshot(type="jpeg", quality=90)
        dt = time.time() - t0
        print(f"40 frames in {dt:.2f}s -> {dt/40*1000:.0f} ms/frame")
        print("state:", page.evaluate("({s: window.__overfit.game.state, t: window.__overfit.game.time, e: window.__overfit.game.enemies.length})"))
        page.screenshot(path="/workspace/work/hackathons/ultimate-ai-game/tools/shots/probe-step.png", type="jpeg", quality=90)
        print("errors:", errs[:5])
        browser.close()
    httpd.shutdown()


main()
