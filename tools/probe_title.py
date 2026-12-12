#!/usr/bin/env python3
"""Why does the title screen look dim under the virtual clock?"""
import functools
import http.server
import io
import os
import socketserver
import threading

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8797

STUB = """
(() => {
  let vnow = 1000;
  Object.defineProperty(performance, 'now', { value: () => vnow, configurable: true });
  const q = [];
  window.requestAnimationFrame = (cb) => { q.push(cb); return q.length; };
  window.cancelAnimationFrame = () => {};
  window.__vt = { step(ms) { vnow += ms; const cbs = q.splice(0); for (const cb of cbs) cb(vnow); return q.length; } };
})();
"""


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def bright(png):
    im = Image.open(io.BytesIO(png)).convert("L")
    return float(np.asarray(im).mean())


socketserver.TCPServer.allow_reuse_address = True
httpd = socketserver.TCPServer(("127.0.0.1", PORT), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=httpd.serve_forever, daemon=True).start()

with sync_playwright() as p:
    b = p.chromium.launch()
    # 1. no stub: real time
    pg = b.new_page(viewport={"width": 1280, "height": 720})
    pg.goto(f"http://127.0.0.1:{PORT}/index.html")
    pg.wait_for_timeout(1200)
    s0 = pg.screenshot(type="jpeg", quality=93)
    print("no-stub 1.2s bright:", round(bright(s0), 2))
    pg.close()

    # 2. stub, no stepping
    pg = b.new_page(viewport={"width": 1280, "height": 720})
    pg.add_init_script(STUB)
    pg.goto(f"http://127.0.0.1:{PORT}/index.html")
    pg.wait_for_timeout(1200)
    s1 = pg.screenshot(type="jpeg", quality=93)
    print("stub, no step  bright:", round(bright(s1), 2))
    for i in range(60):
        pg.evaluate("window.__vt.step(41.67)")
    pg.wait_for_timeout(300)
    s2 = pg.screenshot(type="jpeg", quality=93)
    print("stub, 60 steps  bright:", round(bright(s2), 2))
    info = pg.evaluate("""() => {
        const cs = getComputedStyle(document.getElementById('title'));
        const el = document.elementFromPoint(640, 200);
        return { titleOpacity: cs.opacity, hit: el && (el.id || el.className || el.tagName),
                 anims: document.getAnimations().map(a => ({ n: a.animationName || a.transitionProperty, t: a.currentTime, st: a.playState })) };
    }""")
    print(info)
    pg.screenshot(path=os.path.join(ROOT, "tools", "shots", "probe-title.png"), type="jpeg", quality=93)
    b.close()

httpd.shutdown()
