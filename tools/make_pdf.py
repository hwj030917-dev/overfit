#!/usr/bin/env python3
"""Render docs/deck.html to docs/OVERFIT-deck.pdf and per-slide PNGs."""
import functools
import http.server
import os
import socketserver
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8793


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    out_pdf = os.path.join(ROOT, "docs", "OVERFIT-deck.pdf")
    slide_dir = os.path.join(ROOT, "tools", "deck")
    os.makedirs(slide_dir, exist_ok=True)

    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=2)
        page.goto(f"http://127.0.0.1:{PORT}/docs/deck.html", wait_until="networkidle")
        page.wait_for_timeout(400)
        page.pdf(path=out_pdf, width="1280px", height="720px", print_background=True,
                 margin={"top": "0", "bottom": "0", "left": "0", "right": "0"},
                 prefer_css_page_size=True)
        n = page.evaluate("document.querySelectorAll('.slide').length")
        # element screenshots at 2x for the video
        for i in range(n):
            el = page.query_selector_all(".slide")[i]
            el.screenshot(path=os.path.join(slide_dir, f"slide-{i+1:02d}.png"))
            boxes = el.bounding_box()
            print("slide", i + 1, boxes)
        print("slides:", n, "pdf:", os.path.getsize(out_pdf) // 1024, "KB")
        b.close()
    httpd.shutdown()


main()
