#!/usr/bin/env python3
"""Capture the screens used in docs/ and the deck."""
import functools, http.server, os, socketserver, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "tools", "shots")
DOCS = os.path.join(ROOT, "docs")
PORT = 8771


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


httpd = serve()
with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1600, "height": 900})
    page.goto(f"http://127.0.0.1:{PORT}/index.html")
    page.wait_for_timeout(800)
    page.screenshot(path=os.path.join(SHOTS, "doc-title.png"))

    page.click("#infobtn")
    page.wait_for_timeout(500)
    page.screenshot(path=os.path.join(SHOTS, "doc-info.png"))
    page.click("#infoclose")
    page.wait_for_timeout(300)

    page.keyboard.press("Enter")
    page.wait_for_timeout(1200)
    page.evaluate("""() => {
        const g = window.__overfit.game;
        g.wave = 4; g.waveT = 0; window.__overfit.hud.setWave(4);
        for (let i = 0; i < 3; i++) g.spawnObserver();
        for (let i = 0; i < 2; i++) g.spawnHound();
        g.spawnNode();
        const dirs = [['KeyW','KeyD'],['KeyA'],['KeyS','KeyD'],['KeyW'],['KeyA','KeyS']];
        let i = 0;
        window.__capBot = setInterval(() => {
            g.input.keys.clear();
            for (const k of dirs[i % dirs.length]) g.input.keys.add(k);
            i++;
        }, 900);
    }""")
    page.wait_for_timeout(9000)
    page.evaluate("""() => {
        clearInterval(window.__capBot);
        const g = window.__overfit.game;
        g.input.keys.clear();
        g.player.hp = 3; window.__overfit.hud.setHearts(3, 5);
        g.player.invuln = 2;
        g.fx.flash = 0;
    }""")
    page.wait_for_timeout(1400)
    page.screenshot(path=os.path.join(SHOTS, "doc-arena.png"))

    # report
    page.evaluate("""() => {
        const g = window.__overfit.game;
        g.player.invuln = 0; g.player.hp = 1; g.damagePlayer();
    }""")
    page.wait_for_timeout(2600)
    page.screenshot(path=os.path.join(SHOTS, "doc-report.png"))

    # mobile landscape
    page.set_viewport_size({"width": 844, "height": 390})
    page.evaluate("window.__overfit.startRun()")
    page.wait_for_timeout(2500)
    page.screenshot(path=os.path.join(SHOTS, "doc-mobile.png"))
    b.close()
httpd.shutdown()

# compress into docs/
from PIL import Image

for src, dst, width in [
    ("doc-title.png", "screen-title.png", 1280),
    ("doc-arena.png", "screen-arena.png", 1280),
    ("doc-report.png", "screen-report.png", 1280),
    ("doc-info.png", "screen-info.png", 1280),
    ("doc-mobile.png", "screen-mobile.png", 900),
]:
    im = Image.open(os.path.join(SHOTS, src)).convert("RGB")
    h = round(im.height * width / im.width)
    im = im.resize((width, h), Image.LANCZOS)
    im.save(os.path.join(DOCS, dst), "PNG", optimize=True)
    print(dst, os.path.getsize(os.path.join(DOCS, dst)) // 1024, "KB")
