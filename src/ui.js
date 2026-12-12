/* ------------------------------------------------------------------
   ui.js — DOM HUD, overlay state, and the live model view.
   ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);

export class HUD {
  constructor() {
    this.el = {
      hud: $('hud'),
      score: $('score'),
      multi: $('multi'),
      wave: $('wave'),
      meterfill: $('meterfill'),
      conf: $('conf'),
      lockBlock: document.querySelector('.lock-block'),
      hearts: $('hearts'),
      dashfill: $('dashfill'),
      tips: $('tips'),
      banner: $('banner'),
      toast: $('toast'),
      title: $('title'),
      pause: $('pause'),
      report: $('report'),
      netviz: $('netviz'),
    };
    this.lastScore = -1;
    this.lastMult = -1;
    this.lastHearts = '';
    this.lastLock = -1;
    this.netT = 0;
    this.ctx = this.el.netviz.getContext('2d');
    this.heartEls = [];
    this.setHearts(3, 5);
  }

  show(on) {
    this.el.hud.classList.toggle('is-hidden', !on);
    this.el.hud.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  reset() {
    this.clearTips();
    this.lastScore = -1; this.lastMult = -1; this.lastLock = -1;
  }

  setScore(score, mult) {
    const s = Math.floor(score);
    if (s !== this.lastScore) { this.el.score.textContent = s.toLocaleString('en-US'); this.lastScore = s; }
    if (mult !== this.lastMult) {
      this.el.multi.textContent = `×${mult}`;
      this.el.multi.style.opacity = mult > 1 ? '1' : '0.45';
      this.lastMult = mult;
    }
  }

  bumpMult() {
    const m = this.el.multi;
    m.classList.remove('bump');
    void m.offsetWidth;
    m.classList.add('bump');
    setTimeout(() => m.classList.remove('bump'), 140);
  }

  setWave(n) {
    this.el.wave.textContent = String(n).padStart(2, '0');
  }

  setHearts(hp, max) {
    const key = `${hp}/${max}`;
    if (this.heartEls.length !== max) {
      this.el.hearts.innerHTML = '';
      this.heartEls = [];
      for (let i = 0; i < max; i++) {
        const d = document.createElement('div');
        d.className = 'heart';
        this.el.hearts.appendChild(d);
        this.heartEls.push(d);
      }
    }
    if (key === this.lastHearts) return;
    this.lastHearts = key;
    this.heartEls.forEach((el, i) => el.classList.toggle('dead', i >= hp));
  }

  setLock(conf, locked) {
    const pct = Math.round(conf * 100);
    if (pct !== this.lastLock) {
      this.el.meterfill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      this.el.conf.textContent = `${pct}%`;
      this.lastLock = pct;
    }
    this.el.lockBlock.classList.toggle('is-locked', !!locked);
  }

  flashLock() {
    this.el.lockBlock.style.transition = 'none';
    this.el.lockBlock.style.transform = 'translateX(-4px)';
    requestAnimationFrame(() => {
      this.el.lockBlock.style.transition = 'transform .25s ease';
      this.el.lockBlock.style.transform = '';
    });
  }

  setDash(k) {
    const pct = Math.max(0, Math.min(1, k));
    const q = Math.round(pct * 50) / 50;
    if (q === this.lastDash) return;
    this.lastDash = q;
    this.el.dashfill.style.width = `${pct * 100}%`;
    this.el.dashfill.classList.toggle('charging', pct < 0.999);
  }

  banner(text) {
    const el = this.el.banner;
    el.textContent = text;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }

  toast(text) {
    if (!text) return;
    const el = this.el.toast;
    el.textContent = text;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }

  tip(html) {
    const d = document.createElement('div');
    d.className = 'tip';
    d.innerHTML = html;
    this.el.tips.appendChild(d);
    while (this.el.tips.children.length > 2) this.el.tips.removeChild(this.el.tips.firstChild);
    setTimeout(() => {
      d.style.transition = 'opacity .5s ease, transform .5s ease';
      d.style.opacity = '0';
      d.style.transform = 'translateY(-6px)';
      setTimeout(() => d.remove(), 500);
    }, 6200);
  }

  clearTips() { this.el.tips.innerHTML = ''; }

  showPause(on) { this.el.pause.classList.toggle('is-hidden', !on); }

  setBest(n) {
    const el = $('bestscore');
    if (el) el.textContent = Math.floor(n).toLocaleString('en-US');
  }

  /* -------------------------------------------------- live model view */

  drawNet(net, features, w, h) {
    const ctx = this.ctx;
    const cw = 440, ch = 200;
    ctx.clearRect(0, 0, cw, ch);

    // forward pass for activations (read only)
    net.forward(features);
    const act = net.h;

    const x0 = 34, x1 = 220, x2 = 406;
    const yin = (i) => 16 + (i * (ch - 32)) / 11;
    const yhid = (j) => 10 + (j * (ch - 20)) / 19;
    const yout = (o) => ch / 2 - 26 + o * 52;

    // connections
    for (let j = 0; j < 20; j++) {
      for (let i = 0; i < 12; i++) {
        const wv = net.W1[j * 12 + i];
        const a = Math.min(0.42, Math.abs(wv) * 0.28);
        if (a < 0.035) continue;
        ctx.strokeStyle = wv >= 0 ? `rgba(94,242,255,${a})` : `rgba(255,61,129,${a})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(x0, yin(i));
        ctx.lineTo(x1, yhid(j));
        ctx.stroke();
      }
    }
    for (let o = 0; o < 2; o++) {
      for (let j = 0; j < 20; j++) {
        const wv = net.W2[o * 20 + j];
        const a = Math.min(0.6, Math.abs(wv) * 0.5);
        if (a < 0.04) continue;
        ctx.strokeStyle = wv >= 0 ? `rgba(94,242,255,${a})` : `rgba(255,61,129,${a})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x1, yhid(j));
        ctx.lineTo(x2, yout(o));
        ctx.stroke();
      }
    }

    // nodes
    for (let i = 0; i < 12; i++) {
      const v = Math.min(1, Math.abs(features[i]));
      ctx.fillStyle = `rgba(94,242,255,${0.25 + v * 0.6})`;
      ctx.beginPath();
      ctx.arc(x0, yin(i), 2.2 + v * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let j = 0; j < 20; j++) {
      const a = Math.abs(act[j]);
      ctx.fillStyle = act[j] >= 0
        ? `rgba(120,240,255,${0.2 + a * 0.75})`
        : `rgba(255,80,150,${0.2 + a * 0.75})`;
      ctx.beginPath();
      ctx.arc(x1, yhid(j), 2.4 + a * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let o = 0; o < 2; o++) {
      const v = net.lastY[o];
      ctx.fillStyle = v >= 0 ? 'rgba(184,255,94,0.9)' : 'rgba(255,120,150,0.9)';
      ctx.beginPath();
      ctx.arc(x2, yout(o), 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(230,247,255,0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x2, yout(o), 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // labels
    ctx.fillStyle = 'rgba(125,147,168,0.75)';
    ctx.font = '14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('STATE', x0, ch - 2);
    ctx.fillText('HIDDEN', x1, ch - 2);
    ctx.fillText('v̂', x2, ch - 2);
  }
}
