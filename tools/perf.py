#!/usr/bin/env python3
"""Frame budget: where does the time go when the arena is busy?"""
import functools, http.server, json, os, socketserver, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8769


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


httpd = serve()
with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1440, "height": 900})
    page.goto(f"http://127.0.0.1:{PORT}/index.html")
    page.wait_for_timeout(400)
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    page.evaluate("""() => {
        const g = window.__overfit.game;
        g.wave = 8;
        for (let i = 0; i < 8; i++) g.spawnObserver();
        for (let i = 0; i < 6; i++) g.spawnHound();
        for (let i = 0; i < 2; i++) g.spawnNode();
        window.__prof = { upd: 0, draw: 0, hud: 0, net: 0, n: 0 };
        const upd = g.update.bind(g), draw = g.draw.bind(g);
        g.update = (dt) => { const t = performance.now(); upd(dt); window.__prof.upd += performance.now() - t; };
        g.draw = () => { const t = performance.now(); draw(); window.__prof.draw += performance.now() - t; window.__prof.n++; };
        window.__hud = window.__overfit.hud;
        const dn = window.__hud.drawNet.bind(window.__hud);
        window.__hud.drawNet = (a, b2, c, d) => { const t = performance.now(); dn(a, b2, c, d); window.__prof.net += performance.now() - t; };
    }""")
    # play a bit so the scene fills out
    page.keyboard.down("KeyD")
    page.wait_for_timeout(3000)
    page.keyboard.up("KeyD")
    page.evaluate("window.__prof = { upd: 0, draw: 0, net: 0, n: 0 }")
    page.wait_for_timeout(6000)
    print(json.dumps(page.evaluate("""() => {
        const p = window.__prof, g = window.__overfit.game;
        return {
            frames: p.n,
            avg_update_ms: +(p.upd / p.n).toFixed(2),
            avg_draw_ms: +(p.draw / p.n).toFixed(2),
            avg_netviz_ms: +(p.net / Math.max(1, p.net ? p.net : 1)).toFixed(2),
            net_draws: p.net,
            enemies: g.enemies.length, particles: g.fx.particles.length,
            bullets: g.bullets.length, ebullets: g.ebullets.length, shards: g.shards.length,
            dpr: g.dpr, world: [Math.round(g.w), Math.round(g.h)],
        };
    }"""), indent=1))
    b.close()
httpd.shutdown()
