/* ------------------------------------------------------------------
   fx.js — the juice layer: particles, shockwaves, floating numbers,
   screen shake and flashes. Cheap, capped, additive.
   ------------------------------------------------------------------ */

const rnd = (a, b) => a + Math.random() * (b - a);

export class FX {
  constructor() {
    this.particles = [];
    this.rings = [];
    this.texts = [];
    this.shake = 0;
    this.shakeT = 0;
    this.flash = 0;
    this.flashColor = '255,61,129';
    this.maxParticles = 420;
  }

  reset() {
    this.particles.length = 0;
    this.rings.length = 0;
    this.texts.length = 0;
    this.shake = 0;
    this.flash = 0;
  }

  burst(x, y, opts = {}) {
    const {
      count = 12, color = '94,242,255', speed = 180, speedVar = 0.7,
      life = 0.5, size = 2.2, drag = 2.2, spread = Math.PI * 2, dir = 0,
    } = opts;
    const n = Math.min(count, this.maxParticles - this.particles.length);
    for (let i = 0; i < n; i++) {
      const a = dir + rnd(-spread / 2, spread / 2);
      const s = speed * rnd(1 - speedVar, 1 + speedVar);
      const l = life * rnd(0.65, 1.25);
      this.particles.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: l, max: l, color, size: size * rnd(0.6, 1.4), drag,
      });
    }
  }

  trail(x, y, vx, vy, color = '94,242,255') {
    if (this.particles.length >= this.maxParticles) return;
    const l = rnd(0.18, 0.3);
    this.particles.push({
      x, y, vx: vx * 0.08 + rnd(-14, 14), vy: vy * 0.08 + rnd(-14, 14),
      life: l, max: l, color, size: rnd(1.4, 2.8), drag: 3.5,
    });
  }

  ring(x, y, color = '94,242,255', r0 = 6, r1 = 80, life = 0.45, width = 2.5) {
    this.rings.push({ x, y, color, r0, r1, life, max: life, width });
  }

  text(x, y, str, color = '230,247,255', size = 15) {
    this.texts.push({ x, y, str, color, size, life: 0.9, max: 0.9, vy: -46 });
  }

  kick(amount) {
    this.shake = Math.min(22, this.shake + amount);
  }

  hitFlash(amount = 0.35, color = '255,61,129') {
    this.flash = Math.min(0.7, this.flash + amount);
    this.flashColor = color;
  }

  update(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d; p.vy *= d;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) this.rings.splice(i, 1);
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      t.y += t.vy * dt;
      t.vy *= 0.94;
      if (t.life <= 0) this.texts.splice(i, 1);
    }
    if (this.shakeT > 0) {
      this.shakeT -= dt;
      if (this.shakeT <= 0) this.shake = 0;
    }
    if (this.shake > 0) {
      this.shakeT = 0.05;
      this.shake *= Math.exp(-7 * dt);
      if (this.shake < 0.15) this.shake = 0;
    }
    this.flash *= Math.exp(-5.5 * dt);
    if (this.flash < 0.004) this.flash = 0;
  }

  get shakeOffset() {
    if (this.shake <= 0) return [0, 0];
    return [rnd(-this.shake, this.shake) * 0.6, rnd(-this.shake, this.shake) * 0.6];
  }

  draw(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (const p of this.particles) {
      const k = p.life / p.max;
      ctx.globalAlpha = k * 0.9;
      ctx.fillStyle = `rgba(${p.color},1)`;
      const s = p.size * (0.4 + k * 0.6);
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }

    for (const r of this.rings) {
      const k = 1 - r.life / r.max;
      const rad = r.r0 + (r.r1 - r.r0) * (1 - Math.pow(1 - k, 2.2));
      ctx.globalAlpha = (1 - k) * 0.85;
      ctx.strokeStyle = `rgba(${r.color},1)`;
      ctx.lineWidth = r.width * (1 - k * 0.7);
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.life / t.max;
      ctx.globalAlpha = Math.min(1, k * 1.6);
      ctx.fillStyle = `rgba(${t.color},1)`;
      ctx.font = `700 ${t.size}px ui-monospace, "SF Mono", monospace`;
      ctx.fillText(t.str, t.x, t.y);
    }
    ctx.restore();
  }
}
