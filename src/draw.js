/* ------------------------------------------------------------------
   draw.js — the arena floor and small drawing primitives.
   The static background is baked once per resize into an offscreen
   canvas; only cheap animated layers are drawn per frame.
   ------------------------------------------------------------------ */

export class Background {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.w = 0; this.h = 0; this.dpr = 1;
    this.dust = null;
  }

  resize(w, h, dpr) {
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.paint(ctx, w, h);
  }

  paint(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);

    // deep base
    const g = ctx.createLinearGradient(0, 0, w * 0.35, h);
    g.addColorStop(0, '#080d19');
    g.addColorStop(0.55, '#050810');
    g.addColorStop(1, '#03050b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // coloured washes
    const washA = ctx.createRadialGradient(w * 0.12, h * 0.08, 0, w * 0.12, h * 0.08, w * 0.7);
    washA.addColorStop(0, 'rgba(30,120,160,0.16)');
    washA.addColorStop(1, 'rgba(30,120,160,0)');
    ctx.fillStyle = washA;
    ctx.fillRect(0, 0, w, h);

    const washB = ctx.createRadialGradient(w * 0.92, h * 1.02, 0, w * 0.92, h * 1.02, w * 0.6);
    washB.addColorStop(0, 'rgba(180,30,90,0.13)');
    washB.addColorStop(1, 'rgba(180,30,90,0)');
    ctx.fillStyle = washB;
    ctx.fillRect(0, 0, w, h);

    // grid
    const step = 64;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(94,242,255,0.055)';
    ctx.beginPath();
    for (let x = (w % step) / 2; x < w; x += step) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, h);
    }
    for (let y = (h % step) / 2; y < h; y += step) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(w, Math.round(y) + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(94,242,255,0.085)';
    ctx.beginPath();
    for (let x = (w % (step * 4)) / 2; x < w; x += step * 4) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, h);
    }
    for (let y = (h % (step * 4)) / 2; y < h; y += step * 4) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(w, Math.round(y) + 0.5);
    }
    ctx.stroke();

    // arena anchor: concentric rings and ticks at the centre
    const cx = w / 2, cy = h / 2;
    const base = Math.min(w, h);
    ctx.save();
    for (let i = 1; i <= 3; i++) {
      ctx.strokeStyle = `rgba(94,242,255,${0.05 - i * 0.011})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, base * 0.12 * i, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(94,242,255,0.07)';
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const r0 = base * 0.36, r1 = r0 + (i % 3 === 0 ? 12 : 5);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.restore();

    // horizon glow
    const hz = ctx.createLinearGradient(0, h * 0.55, 0, h);
    hz.addColorStop(0, 'rgba(94,242,255,0)');
    hz.addColorStop(1, 'rgba(40,160,220,0.05)');
    ctx.fillStyle = hz;
    ctx.fillRect(0, h * 0.55, w, h * 0.45);

    // vignette
    const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32, w / 2, h / 2, Math.max(w, h) * 0.78);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(0.7, 'rgba(0,0,0,0.42)');
    v.addColorStop(1, 'rgba(0,0,0,0.82)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, w, h);

    // scanlines
    ctx.fillStyle = 'rgba(180,230,255,0.016)';
    for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
  }

  draw(ctx, w, h, t) {
    ctx.drawImage(this.canvas, 0, 0, w, h);

    // drifting motes for depth
    if (!this.dust || this.dustW !== w) {
      this.dustW = w;
      this.dust = Array.from({ length: 64 }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        z: 0.25 + Math.random() * 0.75,
      }));
    }
    for (const d of this.dust) {
      const y = ((d.y - t * d.z * 16) % h + h) % h;
      ctx.fillStyle = `rgba(150,220,255,${0.04 + d.z * 0.07})`;
      const s = d.z > 0.7 ? 1.6 : 1.1;
      ctx.fillRect(d.x, y, s, s);
    }

    // slow scanning sweep
    const y = ((t * 26) % (h + 260)) - 130;
    const sweep = ctx.createLinearGradient(0, y - 70, 0, y + 70);
    sweep.addColorStop(0, 'rgba(94,242,255,0)');
    sweep.addColorStop(0.5, 'rgba(94,242,255,0.035)');
    sweep.addColorStop(1, 'rgba(94,242,255,0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(0, y - 70, w, 140);
  }
}

/* ------------------------------------------------------------ shapes */

export function polygon(ctx, pts, fill, stroke, lineWidth = 1.5) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}

/* Glows are baked once per colour into a sprite and stretched — a
   radial gradient per entity per frame is the fastest way to lose 60 fps. */
const glowCache = new Map();
function glowSprite(color) {
  let c = glowCache.get(color);
  if (c) return c;
  const size = 128;
  c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, `rgba(${color},1)`);
  grad.addColorStop(0.42, `rgba(${color},0.34)`);
  grad.addColorStop(1, `rgba(${color},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  glowCache.set(color, c);
  return c;
}

export function glowCircle(ctx, x, y, r, color, alpha = 1) {
  if (alpha <= 0.002 || r <= 0) return;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = Math.min(1, prev * alpha);
  ctx.drawImage(glowSprite(color), x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = prev;
}

export function dashedCircle(ctx, x, y, r, color, dash = [5, 7], width = 1.5, offset = 0) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.lineDashOffset = offset;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export function crosshair(ctx, x, y, size, color, width = 1.5) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x - size, y); ctx.lineTo(x - size * 0.35, y);
  ctx.moveTo(x + size * 0.35, y); ctx.lineTo(x + size, y);
  ctx.moveTo(x, y - size); ctx.lineTo(x, y - size * 0.35);
  ctx.moveTo(x, y + size * 0.35); ctx.lineTo(x, y + size);
  ctx.stroke();
}

export function line(ctx, x1, y1, x2, y2, color, width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

export function bracket(ctx, x, y, w, h, len, color, width = 2) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
  ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
  ctx.stroke();
}
