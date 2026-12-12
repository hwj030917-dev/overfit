#!/usr/bin/env python3
"""Headless playtest for OVERFIT.

Serves the game over HTTP, boots it in Chromium, plays a short run with
keyboard input, captures screenshots, and reports console errors, frame
timing and live game state.

Usage: python3 tools/playtest.py [--seconds 14]
"""
import argparse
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
PORT = 8765


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = functools.partial(QuietHandler, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=14)
    ap.add_argument("--headed", action="store_true")
    args = ap.parse_args()

    os.makedirs(SHOTS, exist_ok=True)
    httpd = serve()

    report = {"console_errors": [], "page_errors": [], "steps": {}}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=not args.headed,
                                    args=["--autoplay-policy=no-user-gesture-required"])
        page = browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1)

        page.on("console", lambda m: report["console_errors"].append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: report["page_errors"].append(str(e)))

        page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="networkidle")
        page.wait_for_timeout(900)
        page.screenshot(path=os.path.join(SHOTS, "01-title.png"))

        report["steps"]["title_state"] = page.evaluate("window.__overfit?.game?.state")

        # start the run
        page.keyboard.press("Enter")
        page.wait_for_timeout(1200)
        report["steps"]["after_start_state"] = page.evaluate("window.__overfit.game.state")
        page.screenshot(path=os.path.join(SHOTS, "02-start.png"))

        # frame timing sample before the arena fills up
        page.evaluate("""() => {
            window.__ft = { n: 0, t0: performance.now(), worst: 0, last: performance.now() };
            window.__ftStart = performance.now();
            const step = () => {
                const now = performance.now();
                const d = now - window.__ft.last;
                window.__ft.last = now;
                window.__ft.n++;
                if (d > window.__ft.worst) window.__ft.worst = d;
                if (now - window.__ftStart < 4000) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        }""")

        # play: move around with changes of direction, dash now and then
        moves = [
            (["KeyW", "KeyD"], 1.1), (["KeyA"], 0.7), (["KeyS", "KeyD"], 1.0),
            (["KeyW"], 0.8), (["KeyA", "KeyS"], 1.2), (["KeyD"], 0.9),
            (["KeyW", "KeyA"], 1.0), (["KeyS"], 0.6),
        ]
        elapsed = 0
        i = 0
        while elapsed < args.seconds:
            keys, dur = moves[i % len(moves)]
            for k in keys:
                page.keyboard.down(k)
            if i % 3 == 1:
                page.keyboard.press("Space")
            page.wait_for_timeout(int(dur * 1000))
            for k in keys:
                page.keyboard.up(k)
            elapsed += dur
            i += 1

        page.wait_for_timeout(500)
        page.screenshot(path=os.path.join(SHOTS, "03-play.png"))

        report["steps"]["fps"] = page.evaluate("""() => {
            const ft = window.__ft;
            const secs = (performance.now() - window.__ftStart) / 1000;
            return { frames: ft.n, seconds: +secs.toFixed(2), fps: +(ft.n / secs).toFixed(1), worstFrameMs: +ft.worst.toFixed(1) };
        }""")

        report["steps"]["game"] = page.evaluate("""() => {
            const g = window.__overfit.game;
            return {
                state: g.state,
                score: g.score,
                wave: g.wave,
                hp: g.player.hp,
                enemies: g.enemies.length,
                bullets: g.bullets.length,
                ebullets: g.ebullets.length,
                shards: g.shards.length,
                lock: +(g.conf * 100).toFixed(1),
                netSamples: g.net.samples,
                predictions: g.stats.predictions,
                dashes: g.stats.dashes,
                queue: g.queue.length,
                weightsFinite: Array.from(g.net.W1.slice(0, 8)).every(Number.isFinite),
                tells: g.buildReport(g.running, false).tells.length,
            };
        }""")

        # pause / resume
        page.keyboard.press("KeyP")
        page.wait_for_timeout(400)
        report["steps"]["paused"] = page.evaluate("window.__overfit.game.state")
        page.screenshot(path=os.path.join(SHOTS, "04-pause.png"))
        page.keyboard.press("KeyP")
        page.wait_for_timeout(400)
        report["steps"]["resumed"] = page.evaluate("window.__overfit.game.state")

        # force a death to check the report screen
        page.evaluate("""() => {
            const g = window.__overfit.game;
            g.player.invuln = 0; g.player.hp = 1; g.damagePlayer();
        }""")
        page.wait_for_timeout(2600)
        report["steps"]["after_death_state"] = page.evaluate("window.__overfit.game.state")
        report["steps"]["report_visible"] = page.evaluate(
            "!document.getElementById('report').classList.contains('is-hidden')")
        report["steps"]["report_text"] = page.evaluate(
            "document.getElementById('report').innerText.slice(0, 900)")
        page.screenshot(path=os.path.join(SHOTS, "05-report.png"))

        # retry
        page.keyboard.press("KeyR")
        page.wait_for_timeout(900)
        report["steps"]["after_retry_state"] = page.evaluate("window.__overfit.game.state")
        page.screenshot(path=os.path.join(SHOTS, "06-retry.png"))

        # mobile viewport sanity check
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(700)
        page.screenshot(path=os.path.join(SHOTS, "07-mobile.png"))
        report["steps"]["mobile"] = page.evaluate("""() => ({
            w: window.__overfit.game.w, h: window.__overfit.game.h,
            hudHidden: document.getElementById('hud').classList.contains('is-hidden')
        })""")

        browser.close()

    httpd.shutdown()
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
