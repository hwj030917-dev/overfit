#!/usr/bin/env python3
"""Check the live GitHub Pages build: loads, boots, plays, no console errors."""
import json
import os
import sys

from playwright.sync_api import sync_playwright

URL = "https://hwj030917-dev.github.io/overfit/"
SHOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "screen-live.png")


def main():
    out = {"url": URL, "console_errors": [], "page_errors": [], "requests": 0}
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        page = b.new_page(viewport={"width": 1440, "height": 900})
        page.on("console", lambda m: out["console_errors"].append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: out["page_errors"].append(str(e)))
        page.on("request", lambda r: out.__setitem__("requests", out["requests"] + 1))
        resp = page.goto(URL, wait_until="networkidle", timeout=45000)
        out["http_status"] = resp.status if resp else None
        out["title"] = page.title()
        page.wait_for_timeout(800)
        page.screenshot(path=SHOT)
        page.keyboard.press("Enter")
        page.wait_for_timeout(1500)
        out["state_after_start"] = page.evaluate("window.__overfit && window.__overfit.game.state")
        seq = [("KeyW", 700), ("KeyD", 600), ("KeyS", 500), ("KeyA", 900), ("KeyW", 400)]
        for key, ms in seq:
            page.keyboard.down(key)
            if key == "KeyA":
                page.keyboard.press("Space")
            page.wait_for_timeout(ms)
            page.keyboard.up(key)
        out["game"] = page.evaluate("""() => {
            const g = window.__overfit.game;
            return { state: g.state, score: g.score, wave: g.wave, hp: g.player.hp,
                     lock: +(g.conf*100).toFixed(1), netSamples: g.net.samples,
                     enemies: g.enemies.length, weightsFinite: Array.from(g.net.W1).every(Number.isFinite) };
        }""")
        page.screenshot(path=SHOT.replace("screen-live", "screen-live-play"))
        b.close()
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0 if not out["console_errors"] and not out["page_errors"] else 1


sys.exit(main())
