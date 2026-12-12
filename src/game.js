/* ------------------------------------------------------------------
   game.js — the run itself.
   ------------------------------------------------------------------ */

import { Predictor, HORIZON, VEL_SCALE } from './model.js';
import { FX } from './fx.js';
import { Background, polygon, glowCircle, dashedCircle, crosshair, line, bracket } from './draw.js';

export const S = { TITLE: 'title', PLAYING: 'playing', PAUSED: 'paused', DEAD: 'dead' };

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

const CYAN = '94,242,255';
const PINK = '255,61,129';
const LIME = '184,255,94';
const AMBER = '255,196,94';

// vertex rings are built once — allocating arrays per enemy per frame is
// the cheapest way to make a 60 fps canvas stutter
const polyCache = new Map();
function ngon(n, r, offset = 0, squash = 1) {
  const key = `${n}|${r}|${offset}|${squash}`;
  let pts = polyCache.get(key);
  if (pts) return pts;
  pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + offset;
    const rr = r * (squash !== 1 && i % 2 === 1 ? squash : 1);
    pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  polyCache.set(key, pts);
  return pts;
}

export class Game {
  constructor({ canvas, hud, input, sound, netviz }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.hud = hud;
    this.input = input;
    this.sound = sound;
    this.netviz = netviz;

    this.bg = new Background();
    this.fx = new FX();
    this.net = new Predictor();

    this.state = S.TITLE;
    this.w = 960; this.h = 600; this.dpr = 1;
    this.t = 0;
    this.timeScale = 1;

    this.queue = [];          // training samples waiting for their label
    this.conf = 0;
    this.peakConf = 0;

    this.onDeath = null;

    this.best = Number(localStorage.getItem('overfit.best') || 0);
    this.runs = Number(localStorage.getItem('overfit.runs') || 0);

    this.player = null;
    this.bullets = [];
    this.ebullets = [];
    this.enemies = [];
    this.shards = [];
    this.bannerT = 0;

    this.tips = [];
    this.tipQueue = [];

    this.reset();
  }

  /* ----------------------------------------------------------- setup */

  resize(w, h, dpr) {
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.bg.resize(w, h, dpr);
    if (this.player) {
      this.player.x = clamp(this.player.x, 40, w - 40);
      this.player.y = clamp(this.player.y, 40, h - 40);
    }
  }

  reset() {
    this.t = 0;
    this.timeScale = 1;
    this.queue.length = 0;
    this.bullets.length = 0;
    this.ebullets.length = 0;
    this.enemies.length = 0;
    this.shards.length = 0;
    this.fx.reset();
    this.net = new Predictor();

    this.player = {
      x: this.w / 2, y: this.h / 2, vx: 0, vy: 0,
      r: 13, hitR: 9,
      hp: 3, maxHp: 5,
      invuln: 0, dashCd: 0, dashT: 0, dashVX: 0, dashVY: 0,
      fireCd: 0, angle: -Math.PI / 2,
      ax: 0, ay: 0, prevVX: 0, prevVY: 0,
      lastDash: -10,
    };

    this.score = 0;
    this.combo = 0;
    this.comboT = 0;
    this.mult = 1;
    this.wave = 1;
    this.waveT = 0;
    this.waveLen = 20;
    this.spawnT = 1.2;
    this.running = 0;
    this.prevDash = false;
    this.conf = 0;
    this.peakConf = 0;
    this.peakConfWave = 1;
    this.lockHold = 0;
    this.reinforced = false;
    this.reinforceT = 0;
    this.deathT = 0;

    this.stats = {
      predictions: 0, confSum: 0, confN: 0,
      cw: 0, ccw: 0,
      right: 0, left: 0, up: 0, down: 0, still: 0,
      dashes: 0, dodged: 0, kills: 0, shards: 0, damage: 0,
      quad: [0, 0, 0, 0],
    };

    this.hud.reset?.();
    this.hud.setScore(0, 1);
    this.hud.setWave(1);
    this.hud.setHearts(3, 5);
    this.hud.setLock(0, false);
    this.hud.setDash(1);
    this.hud.clearTips();
  }

  /* ------------------------------------------------------ lifecycle */

  begin() {
    this.reset();
    this.state = S.PLAYING;
    this.input.clear();
    this.hud.show(true);
    this.hud.setBest(this.best);
    this.sound.init();
    this.sound.resume();
    this.sound.intensity = 1;
    this.sound.startMusic();
    this.queueTips();
    this.hud.banner('WAVE 01');

    // a little something to do in the first second
    this.spawnObserver(this.w * 0.24, this.h * 0.3);
    this.spawnObserver(this.w * 0.78, this.h * 0.62);
    for (let i = 0; i < 6; i++) {
      this.shards.push({
        x: rnd(this.w * 0.2, this.w * 0.8),
        y: rnd(this.h * 0.2, this.h * 0.8),
        vx: rnd(-40, 40), vy: rnd(-40, 40),
        life: 26, phase: rnd(0, TAU), r: 7,
      });
    }
  }

  queueTips() {
    const touch = this.input.isTouch;
    this.tipQueue = [
      [0.4, touch ? 'Drag on the <b>left half</b> to move. Tap the right half to jink.'
        : 'Move with <b>WASD</b> or the <b>arrow keys</b>.'],
      [3.6, 'The magenta ghost is where the network predicts you will be in <b>0.35 s</b>.'],
      [7.4, 'Observers shoot at the ghost. <b>Change direction</b> and the shot misses.'],
      [11.2, touch ? 'Tap the <b>right half</b> to <b>JINK</b> — a dash that poisons its weights.'
        : 'Press <b>SPACE</b> to <b>JINK</b> — a dash that poisons its weights.'],
      [15.0, 'The meter top-right is its confidence. Keep it <b>low</b> to survive.'],
      [18.6, 'You fire automatically. <b>Green data</b> is score — chain it for a multiplier.'],
    ];
    this.tipT = 0;
  }

  pause() {
    if (this.state !== S.PLAYING) return;
    this.state = S.PAUSED;
    this.sound.stopMusic(0.25);
    this.hud.showPause(true);
  }

  resume() {
    if (this.state !== S.PAUSED) return;
    this.state = S.PLAYING;
    this.hud.showPause(false);
    this.sound.resume();
    this.sound.startMusic();
    this.input.clear();
  }

  die() {
    this.state = S.DEAD;
    this.deathT = 0;
    this.timeScale = 1;
    this.player.hp = 0;
    this.sound.death();
    this.sound.stopMusic(1.2);
    this.fx.burst(this.player.x, this.player.y, { count: 90, color: CYAN, speed: 420, life: 1.1, size: 3 });
    this.fx.burst(this.player.x, this.player.y, { count: 40, color: '255,255,255', speed: 260, life: 0.8, size: 2 });
    this.fx.ring(this.player.x, this.player.y, CYAN, 10, 260, 0.9, 4);
    this.fx.kick(26);
    this.fx.hitFlash(0.6, CYAN);

    const survived = this.running;
    const isBest = this.score > this.best;
    if (isBest) { this.best = this.score; localStorage.setItem('overfit.best', String(this.best)); }
    this.runs++; localStorage.setItem('overfit.runs', String(this.runs));

    const report = this.buildReport(survived, isBest);
    if (this.onDeath) this.onDeath(report);
  }

  buildReport(survived, isBest) {
    const st = this.stats;
    const total = st.cw + st.ccw || 1;
    const cwShare = st.cw / total;
    const movingTotal = st.right + st.left + st.up + st.down + st.still || 1;

    const dirs = [
      ['right', st.right], ['left', st.left],
      ['up', st.up], ['down', st.down], ['still', st.still],
    ].sort((a, b) => b[1] - a[1]);
    const favDir = dirs[0][0];
    const favShare = Math.round((dirs[0][1] / movingTotal) * 100);

    const quadNames = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    const qMax = st.quad.indexOf(Math.max(...st.quad));
    const qShare = Math.round((st.quad[qMax] / (st.quad.reduce((a, b) => a + b, 0) || 1)) * 100);

    const tells = [];
    const totalTurn = st.cw + st.ccw;
    if (totalTurn < 1.6) {
      tells.push(`You barely turned this run. A straight line needs <b>no model at all</b> to predict — any direction, held, is a gift.`);
    } else if (cwShare > 0.58) {
      tells.push(`Your tells are <b>clockwise</b>: ${Math.round(cwShare * 100)}% of your turns bent that way. It only needed a few seconds to find that.`);
    } else if (cwShare < 0.42) {
      tells.push(`Your tells are <b>counter-clockwise</b>: ${Math.round((1 - cwShare) * 100)}% of your turns bent that way. It only needed a few seconds to find that.`);
    } else {
      tells.push(`Your turning is genuinely <b>two-sided</b> (${Math.round(cwShare * 100)}% / ${Math.round((1 - cwShare) * 100)}%). That is why it kept missing.`);
    }

    if (favDir === 'still') {
      tells.push(`You spent <b>${favShare}%</b> of the run almost stationary. A stopped target has no velocity to hide behind.`);
    } else {
      tells.push(`Your default drift is <b>${favDir}</b> — ${favShare}% of your moving time. Its ghost leans that way before you decide.`);
    }

    if (qShare > 32) {
      tells.push(`You keep returning to the <b>${quadNames[qMax]}</b> of the arena (${qShare}% of your time). Predictable positions are free information.`);
    }

    tells.push(`Its lock peaked at <b>${Math.round(this.peakConf * 100)}%</b> during wave ${this.peakConfWave}. You dodged <b>${st.dodged}</b> shots and jinked <b>${st.dashes}</b> times.`);

    if (st.still / movingTotal > 0.22 && survived > 20) {
      tells.push(`Next run: when the lock passes 70%, <b>break the line</b> instead of waiting it out. Standing still is the one pattern you can never take back.`);
    } else if (cwShare > 0.58 || cwShare < 0.42) {
      tells.push(`Next run: reverse one turn out of every three. Same dodge, opposite direction — its next gradient step has nothing to hold on to.`);
    } else {
      tells.push(`Next run: keep switching axes. Turning is what broke it — it never learned a single path.`);
    }

    return {
      score: this.score, survived, wave: this.wave,
      lock: Math.round(this.conf * 100),
      peak: Math.round(this.peakConf * 100),
      tells, isBest, best: this.best,
      predictions: st.predictions, kills: st.kills, dodged: st.dodged, dashes: st.dashes,
    };
  }

  /* -------------------------------------------------------- helpers */

  playerFeatures() {
    const p = this.player;
    const hw = Math.max(1, (this.w - 80) / 2);
    const hh = Math.max(1, (this.h - 80) / 2);
    const cx = this.w / 2, cy = this.h / 2;
    const wallX = clamp(Math.min(p.x - 40, this.w - 40 - p.x) / 220, 0, 1) * 2 - 1;
    const wallY = clamp(Math.min(p.y - 40, this.h - 40 - p.y) / 220, 0, 1) * 2 - 1;
    const sp = Math.hypot(p.vx, p.vy);
    const heading = sp > 20 ? p.vx / sp : 0;
    const headingY = sp > 20 ? p.vy / sp : 0;

    const f = this._feat || (this._feat = new Float32Array(12));
    f[0] = clamp(p.vx / VEL_SCALE, -1.6, 1.6);
    f[1] = clamp(p.vy / VEL_SCALE, -1.6, 1.6);
    f[2] = clamp((p.x - cx) / hw, -1.4, 1.4);
    f[3] = clamp((p.y - cy) / hh, -1.4, 1.4);
    f[4] = clamp(p.ax / 2200, -1.5, 1.5);
    f[5] = clamp(p.ay / 2200, -1.5, 1.5);
    f[6] = wallX;
    f[7] = wallY;
    f[8] = clamp((this.t - p.lastDash) / 1.4, 0, 1);
    f[9] = heading;
    f[10] = headingY;
    f[11] = 1;
    return f;
  }

  ghostPoint() {
    const f = this.playerFeatures();
    const [pvx, pvy] = this.net.predict(f);
    const p = this.player;
    let gx = p.x + pvx * HORIZON;
    let gy = p.y + pvy * HORIZON;
    const maxLead = 190;
    const dx = gx - p.x, dy = gy - p.y;
    const d = Math.hypot(dx, dy);
    if (d > maxLead) { gx = p.x + (dx / d) * maxLead; gy = p.y + (dy / d) * maxLead; }
    return [clamp(gx, 18, this.w - 18), clamp(gy, 18, this.h - 18), pvx, pvy];
  }

  /** Where an observer will actually put its bolt: the ghost, plus the
   *  extra lead its own travel time buys. This is why standing still or
   *  running in a straight line loses. */
  aimPoint(e) {
    const [gx, gy, pvx, pvy] = this.ghostPoint();
    const sp = 640 + Math.min(200, this.wave * 14);
    const d = Math.hypot(gx - e.x, gy - e.y);
    const flight = Math.min(0.85, d / sp);
    // the ghost is 0.35 s ahead; a bolt needs `flight` more to arrive
    const extra = Math.max(0, flight - HORIZON);
    return [
      clamp(gx + pvx * extra, 12, this.w - 12),
      clamp(gy + pvy * extra, 12, this.h - 12),
    ];
  }

  spawnPoint(minDist = 280) {
    for (let i = 0; i < 24; i++) {
      const edge = (Math.random() * 4) | 0;
      let x, y;
      const pad = 56;
      if (edge === 0) { x = rnd(pad, this.w - pad); y = pad; }
      else if (edge === 1) { x = this.w - pad; y = rnd(pad, this.h - pad); }
      else if (edge === 2) { x = rnd(pad, this.w - pad); y = this.h - pad; }
      else { x = pad; y = rnd(pad, this.h - pad); }
      if (Math.hypot(x - this.player.x, y - this.player.y) > minDist) return [x, y];
    }
    return [this.w / 2, 60];
  }

  /* ------------------------------------------------------- spawning */

  spawnObserver(x, y, edge = false) {
    const [sx, sy] = (x === undefined || !Number.isFinite(x)) ? this.spawnPoint() : [x, y];
    this.enemies.push({
      type: 'observer', x: sx, y: sy, vx: 0, vy: 0, r: 17,
      hp: 42, maxHp: 42, hitT: 0,
      fireCd: rnd(0.55, 1.25), charge: 0, chargeMax: 1.05,
      aimX: sx, aimY: sy, strafe: Math.random() < 0.5 ? -1 : 1,
      phase: rnd(0, TAU), spawnT: 0.45, fired: false,
    });
    this.fx.ring(sx, sy, PINK, 4, 54, 0.5, 2);
  }

  spawnHound(x, y) {
    const [sx, sy] = (x === undefined || !Number.isFinite(x)) ? this.spawnPoint(240) : [x, y];
    this.enemies.push({
      type: 'hound', x: sx, y: sy, vx: 0, vy: 0, r: 11,
      hp: 24, maxHp: 24, hitT: 0,
      speed: 128 + Math.min(130, this.wave * 8), phase: rnd(0, TAU), spawnT: 0.35,
    });
    this.fx.ring(sx, sy, '255,120,90', 4, 40, 0.4, 2);
  }

  spawnNode(x, y) {
    const [sx, sy] = (x === undefined || !Number.isFinite(x)) ? this.spawnPoint(300) : [x, y];
    this.enemies.push({
      type: 'node', x: sx, y: sy, vx: 0, vy: 0, r: 24,
      hp: 62, maxHp: 62, hitT: 0, phase: rnd(0, TAU), spawnT: 0.6,
    });
    this.fx.ring(sx, sy, AMBER, 4, 70, 0.6, 2.5);
  }

  count(type) {
    let n = 0;
    for (const e of this.enemies) if (e.type === type) n++;
    return n;
  }

  spawnTick(dt) {
    this.spawnT -= dt;
    if (this.spawnT > 0) return;
    this.spawnT = Math.max(0.5, 1.5 - this.wave * 0.08) * rnd(0.8, 1.2);
    if (this.enemies.length >= 30) return;

    const maxObs = Math.min(8, 3 + Math.floor(this.wave * 0.7));
    const maxHound = this.wave >= 2 ? Math.min(10, Math.floor((this.wave - 1) * 1.1)) : 0;
    const maxNode = this.wave >= 5 ? Math.min(3, 1 + Math.floor((this.wave - 5) / 2)) : 0;

    if (this.count('observer') < maxObs) { this.spawnObserver(); return; }
    if (this.count('node') < maxNode) { this.spawnNode(); return; }
    if (this.count('hound') < maxHound) { this.spawnHound(); return; }
  }

  /* --------------------------------------------------------- update */

  update(dt) {
    this.t += dt;
    if (this.state === S.DEAD) { this.deathT += dt; dt *= this.timeScale; }

    if (this.state === S.PLAYING || this.state === S.DEAD) {
      if (this.state === S.PLAYING) this.running += dt;
      this.updatePlayer(dt);
      this.updateTraining(dt);
      if (this.state === S.PLAYING) {
        this.updateWaves(dt);
        this.updateTips(dt);
      }
      this.updateEnemies(dt);
      this.updateBullets(dt);
      this.updateShards(dt);
      this.updateCombo(dt);
    }

    this.fx.update(dt);
    this.conf = this.net.conf;
    this.updateHud();
  }

  updatePlayer(dt) {
    const p = this.player;
    if (this.state === S.DEAD) {
      p.vx *= Math.exp(-3 * dt); p.vy *= Math.exp(-3 * dt);
      p.x += p.vx * dt; p.y += p.vy * dt;
      return;
    }

    const axis = this.input.getAxis();
    const speed = 340;
    const wantDash = this.input.consumeDash();

    if (p.dashT > 0) {
      p.dashT -= dt;
      p.x += p.dashVX * dt;
      p.y += p.dashVY * dt;
      p.vx = p.dashVX * 0.55;
      p.vy = p.dashVY * 0.55;
      this.fx.trail(p.x, p.y, -p.dashVX, -p.dashVY, CYAN);
    } else {
      const tvx = axis.x * speed;
      const tvy = axis.y * speed;
      const k = 1 - Math.exp(-14 * dt);
      p.ax = (tvx - p.vx) / Math.max(dt, 0.001) * 0.15 + p.ax * 0.85;
      p.ay = (tvy - p.vy) / Math.max(dt, 0.001) * 0.15 + p.ay * 0.85;
      p.vx += (tvx - p.vx) * k;
      p.vy += (tvy - p.vy) * k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (Math.hypot(p.vx, p.vy) > 90 && Math.random() < 0.55) {
        this.fx.trail(p.x, p.y, -p.vx, -p.vy, CYAN);
      }
    }

    // dash
    if (wantDash && p.dashCd <= 0) {
      let dx = axis.x, dy = axis.y;
      const l = Math.hypot(dx, dy);
      if (l < 0.2) { dx = Math.cos(p.angle); dy = Math.sin(p.angle); }
      else { dx /= l; dy /= l; }
      p.dashT = 0.15;
      p.dashVX = dx * 980;
      p.dashVY = dy * 980;
      p.dashCd = 1.05;
      p.invuln = Math.max(p.invuln, 0.24);
      p.lastDash = this.t;
      this.stats.dashes++;
      this.net.poison(1, this.t);
      this.sound.jink();
      this.fx.ring(p.x, p.y, CYAN, 6, 66, 0.38, 2.5);
      this.fx.burst(p.x, p.y, { count: 16, color: CYAN, speed: 260, life: 0.4, size: 2.2, dir: Math.atan2(-dy, -dx), spread: 1.3 });
      this.hud.flashLock();
    }

    p.dashCd = Math.max(0, p.dashCd - dt);
    p.invuln = Math.max(0, p.invuln - dt);

    // arena bounds
    const m = 26;
    if (p.x < m) { p.x = m; p.vx = Math.abs(p.vx) * 0.3; }
    if (p.x > this.w - m) { p.x = this.w - m; p.vx = -Math.abs(p.vx) * 0.3; }
    if (p.y < m) { p.y = m; p.vy = Math.abs(p.vy) * 0.3; }
    if (p.y > this.h - m) { p.y = this.h - m; p.vy = -Math.abs(p.vy) * 0.3; }

    const sp = Math.hypot(p.vx, p.vy);
    if (sp > 30) p.angle = Math.atan2(p.vy, p.vx);

    // auto-fire at the nearest enemy
    p.fireCd -= dt;
    if (p.fireCd <= 0) {
      const target = this.nearestEnemy(p.x, p.y, 820);
      if (target) {
        const a = Math.atan2(target.y - p.y, target.x - p.x);
        const spread = 0.02;
        const ang = a + rnd(-spread, spread);
        this.bullets.push({
          x: p.x + Math.cos(ang) * 16, y: p.y + Math.sin(ang) * 16,
          vx: Math.cos(ang) * 1040, vy: Math.sin(ang) * 1040, life: 1.3, r: 3,
          dmg: 12,
        });
        p.fireCd = 0.185;
        this.sound.shoot();
        this.fx.burst(p.x + Math.cos(ang) * 18, p.y + Math.sin(ang) * 18, {
          count: 2, color: CYAN, speed: 60, life: 0.12, size: 1.8, dir: ang, spread: 0.5,
        });
      } else {
        p.fireCd = 0.06;
      }
    }

    // movement statistics for the report
    const st = this.stats;
    if (sp < 40) st.still += dt;
    else {
      if (p.vx > 60) st.right += dt; else if (p.vx < -60) st.left += dt;
      if (p.vy > 60) st.down += dt; else if (p.vy < -60) st.up += dt;
      const d = Math.atan2(p.vy, p.vx) - Math.atan2(p.prevVY, p.prevVX || 0.0001);
      const turn = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(turn) > 0.02) { if (turn > 0) st.cw += Math.abs(turn); else st.ccw += Math.abs(turn); }
    }
    st.quad[(p.y > this.h / 2 ? 2 : 0) + (p.x > this.w / 2 ? 1 : 0)] += dt;
    p.prevVX = p.vx; p.prevVY = p.vy;
  }

  updateTraining(dt) {
    const p = this.player;
    const f = this.playerFeatures();
    const copy = new Float32Array(f);      // features must be frozen in time
    this.queue.push({ f: copy, t: this.t, vx: p.vx, vy: p.vy });

    // Train on samples old enough to have a label (HORIZON seconds of lead)
    let guard = 0;
    while (this.queue.length && this.t - this.queue[0].t >= HORIZON && guard++ < 8) {
      const s = this.queue.shift();
      const target = [clamp(p.vx / VEL_SCALE, -1.6, 1.6), clamp(p.vy / VEL_SCALE, -1.6, 1.6)];
      // measure the prediction *before* learning from it
      const pred = this.net.predict(s.f);
      const predN = [pred[0] / VEL_SCALE, pred[1] / VEL_SCALE];
      const err2 = (predN[0] - target[0]) ** 2 + (predN[1] - target[1]) ** 2;
      this.net.train(s.f, target, 1);
      this.net.observe(err2, this.t);
      this.stats.predictions++;
      this.stats.confSum += this.net.conf;
      this.stats.confN++;
    }
    // queue safety valve (tab in background, huge dt, etc.)
    if (this.queue.length > 90) this.queue.splice(0, this.queue.length - 90);

    if (this.net.conf > this.peakConf) {
      this.peakConf = this.net.conf;
      this.peakConfWave = this.wave;
    }
  }

  updateWaves(dt) {
    this.waveT += dt;
    if (this.waveT >= this.waveLen) {
      this.waveT = 0;
      this.wave++;
      this.waveLen = Math.min(26, 20 + this.wave * 0.2);
      this.sound.intensity = Math.min(8, this.wave);
      this.hud.setWave(this.wave);
      this.hud.banner(`WAVE ${String(this.wave).padStart(2, '0')}`);
      this.sound.wave();
      if (this.wave % 3 === 0 && this.player.hp < this.player.maxHp) {
        this.player.hp++;
        this.hud.setHearts(this.player.hp, this.player.maxHp);
        this.hud.toast('+1 INTEGRITY');
      }
      this.reinforced = false;
    }

    // when the network's lock holds, reinforcements arrive
    if (this.conf > 0.78) {
      this.lockHold += dt;
      if (this.lockHold > 4.5 && !this.reinforced) {
        this.reinforced = true;
        this.lockHold = 0;
        this.spawnObserver();
        this.hud.toast('PREDICTION LOCKED · REINFORCEMENTS');
        this.sound.lock();
      }
    } else {
      this.lockHold = Math.max(0, this.lockHold - dt * 0.6);
    }

    this.spawnTick(dt);
  }

  updateTips(dt) {
    this.tipT += dt;
    while (this.tipQueue.length && this.tipT >= this.tipQueue[0][0]) {
      const [, text] = this.tipQueue.shift();
      this.hud.tip(text);
    }
  }

  updateEnemies(dt) {
    const p = this.player;
    const playing = this.state === S.PLAYING;

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.hitT = Math.max(0, e.hitT - dt * 3);
      if (e.spawnT > 0) { e.spawnT -= dt; continue; }
      if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) {
        const [rx, ry] = this.spawnPoint();
        e.x = rx; e.y = ry; e.vx = 0; e.vy = 0;
      }

      if (e.type === 'observer') {
        const dx = p.x - e.x, dy = p.y - e.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = dx / dist, ny = dy / dist;

        // hold a ring around the player and strafe — but close in if it has
        // drifted too far (a corner-camped sniper is not a fair enemy)
        const want = 330;
        const far = dist > want + 70;
        const radial = clamp((dist - want) * (far ? 3.1 : 1.9), -190, 190);
        const strafe = far ? 18 : 62;
        const tx = nx * radial + -ny * strafe * e.strafe;
        const ty = ny * radial + nx * strafe * e.strafe;
        const k = 1 - Math.exp(-2.4 * dt);
        e.vx += (tx - e.vx) * k;
        e.vy += (ty - e.vy) * k;
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        e.phase += dt * 1.6;

        e.fireCd -= dt;
        if (e.charge > 0) {
          e.charge -= dt;
          const [ax, ay] = this.aimPoint(e);
          e.aimX = ax; e.aimY = ay;              // recomputed every frame: a live lock
          if (e.charge <= 0) this.fireObserver(e);
        } else if (e.fireCd <= 0 && playing && dist < 780) {
          e.charge = clamp(1.15 - this.conf * 0.45, 0.5, 1.15);
          e.chargeMax = e.charge;
          this.sound.enemyCharge();
        }
      } else if (e.type === 'hound') {
        const dx = p.x - e.x, dy = p.y - e.y;
        const d = Math.hypot(dx, dy) || 1;
        const wob = Math.sin(this.t * 2.2 + e.phase) * 0.35;
        const ax = (dx / d) * e.speed * 2.6 + (-dy / d) * wob * 120;
        const ay = (dy / d) * e.speed * 2.6 + (dx / d) * wob * 120;
        e.vx += ax * dt;
        e.vy += ay * dt;
        const sp = Math.hypot(e.vx, e.vy);
        if (sp > e.speed) { e.vx = (e.vx / sp) * e.speed; e.vy = (e.vy / sp) * e.speed; }
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        e.phase += dt * 6;
        if (Math.random() < 0.5) this.fx.trail(e.x, e.y, e.vx * 0.2, e.vy * 0.2, '255,120,90');
      } else if (e.type === 'node') {
        const dx = p.x - e.x, dy = p.y - e.y;
        const d = Math.hypot(dx, dy) || 1;
        e.vx += (dx / d) * 46 * dt * 2;
        e.vy += (dy / d) * 46 * dt * 2;
        const sp = Math.hypot(e.vx, e.vy);
        if (sp > 62) { e.vx = (e.vx / sp) * 62; e.vy = (e.vy / sp) * 62; }
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        e.phase += dt * 1.2;
      }

      // keep them inside the arena
      const m = 20;
      if (e.x < m) { e.x = m; e.vx = Math.abs(e.vx); }
      if (e.x > this.w - m) { e.x = this.w - m; e.vx = -Math.abs(e.vx); }
      if (e.y < m) { e.y = m; e.vy = Math.abs(e.vy); }
      if (e.y > this.h - m) { e.y = this.h - m; e.vy = -Math.abs(e.vy); }

      // contact damage
      if (playing && (e.type === 'hound' || e.type === 'node')) {
        if (dist2(e, p) < (e.r + p.hitR) ** 2) {
          this.damagePlayer();
          if (e.type === 'hound') this.killEnemy(i, false);
          else { e.hp = 0; this.killEnemy(i, true); }
        }
      }
    }
  }

  fireObserver(e) {
    const p = this.player;
    const jitter = (1 - this.conf) * 92;
    const ax = e.aimX + rnd(-jitter, jitter);
    const ay = e.aimY + rnd(-jitter, jitter);
    const a = Math.atan2(ay - e.y, ax - e.x);
    const sp = 640 + Math.min(200, this.wave * 14);
    this.ebullets.push({
      x: e.x + Math.cos(a) * 20, y: e.y + Math.sin(a) * 20,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      r: 6, life: 2.6, dodged: false,
    });
    e.fireCd = clamp(2.0 - this.wave * 0.08, 1.0, 2.0) * rnd(0.85, 1.2);
    e.charge = 0;
    this.sound.enemyFire();
    this.fx.burst(e.x, e.y, { count: 6, color: PINK, speed: 150, life: 0.3, size: 2, dir: a, spread: 0.9 });
    this.fx.ring(e.x, e.y, PINK, 8, 34, 0.3, 2);
  }

  updateBullets(dt) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      if (b.life <= 0 || b.x < -40 || b.x > this.w + 40 || b.y < -40 || b.y > this.h + 40) {
        this.bullets.splice(i, 1); continue;
      }
      let hit = -1;
      for (let j = 0; j < this.enemies.length; j++) {
        const e = this.enemies[j];
        if (e.spawnT > 0) continue;
        if (dist2(b, e) < (e.r + b.r) ** 2) { hit = j; break; }
      }
      if (hit >= 0) {
        const e = this.enemies[hit];
        e.hp -= b.dmg;
        e.hitT = 1;
        this.fx.burst(b.x, b.y, { count: 5, color: PINK, speed: 150, life: 0.28, size: 2 });
        this.bullets.splice(i, 1);
        if (e.hp <= 0) this.killEnemy(hit, true);
      }
    }

    const p = this.player;
    for (let i = this.ebullets.length - 1; i >= 0; i--) {
      const b = this.ebullets[i];
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      if (b.life <= 0 || b.x < -60 || b.x > this.w + 60 || b.y < -60 || b.y > this.h + 60) {
        if (b.life <= 0 && !b.dodged) this.stats.dodged++;
        this.ebullets.splice(i, 1); continue;
      }
      if (this.state === S.PLAYING && dist2(b, p) < (b.r + p.hitR) ** 2) {
        this.ebullets.splice(i, 1);
        if (p.invuln <= 0) this.damagePlayer();
        else this.stats.dodged++;
      } else if (!b.near && dist2(b, p) < 44 * 44) {
        b.near = true;
        this.stats.dodged++;
        this.sound.nearMiss();
        this.fx.burst(p.x, p.y, { count: 3, color: '255,255,255', speed: 90, life: 0.2, size: 1.6 });
      }
    }
  }

  updateShards(dt) {
    const p = this.player;
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i];
      s.life -= dt;
      s.phase += dt * 3;
      const dx = p.x - s.x, dy = p.y - s.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < 150) {
        const pull = (1 - d / 150) * 1500;
        s.vx += (dx / d) * pull * dt;
        s.vy += (dy / d) * pull * dt;
      }
      const drag = Math.exp(-1.8 * dt);
      s.vx *= drag; s.vy *= drag;
      s.x += s.vx * dt; s.y += s.vy * dt;
      if (d < 24 || s.life <= 0) {
        if (d < 24) this.collectShard(s);
        this.shards.splice(i, 1);
      }
    }
  }

  collectShard() {
    this.combo++;
    this.comboT = 3.2;
    this.mult = Math.min(9, 1 + Math.floor(this.combo / 6));
    this.score += 15 * this.mult;
    this.stats.shards++;
    this.sound.pickup();
    this.fx.burst(this.player.x, this.player.y, { count: 5, color: LIME, speed: 110, life: 0.3, size: 2 });
    this.hud.bumpMult();
  }

  updateCombo(dt) {
    if (this.combo > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) { this.combo = 0; this.mult = 1; this.hud.setScore(this.score, 1); }
    }
  }

  nearestEnemy(x, y, maxD) {
    let best = null, bd = maxD * maxD;
    for (const e of this.enemies) {
      if (e.spawnT > 0) continue;
      const d = dist2({ x, y }, e);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  killEnemy(index, reward) {
    const e = this.enemies[index];
    if (!e) return;
    this.enemies.splice(index, 1);
    this.stats.kills++;

    const color = e.type === 'observer' ? PINK : e.type === 'node' ? AMBER : '255,120,90';
    this.fx.burst(e.x, e.y, { count: 18, color, speed: 240, life: 0.5, size: 2.6 });
    this.fx.burst(e.x, e.y, { count: 8, color: '255,255,255', speed: 140, life: 0.3, size: 2 });
    this.fx.ring(e.x, e.y, color, 6, e.type === 'node' ? 90 : 56, 0.4, 2);
    this.fx.kick(4);
    this.sound.kill();

    if (reward) {
      this.combo++;
      this.comboT = 3.2;
      this.mult = Math.min(9, 1 + Math.floor(this.combo / 6));
      this.score += (e.type === 'node' ? 70 : 40) * this.mult;
      this.fx.text(e.x, e.y - 18, `+${(e.type === 'node' ? 70 : 40) * this.mult}`, `rgba(230,247,255,1)`, 13);
      this.hud.bumpMult();
    }

    const drops = e.type === 'node' ? 4 : e.type === 'observer' ? 2 : 1;
    for (let i = 0; i < drops; i++) {
      this.shards.push({
        x: e.x, y: e.y, vx: rnd(-150, 150), vy: rnd(-150, 150),
        life: 9, phase: rnd(0, TAU), r: 7,
      });
    }

    if (e.type === 'node') {
      for (let i = 0; i < 2; i++) this.spawnHound(e.x + rnd(-24, 24), e.y + rnd(-24, 24));
    }
  }

  damagePlayer() {
    const p = this.player;
    if (p.invuln > 0 || this.state !== S.PLAYING) return;
    p.hp--;
    p.invuln = 1.5;
    this.stats.damage++;
    this.combo = 0; this.mult = 1;
    this.sound.hurt();
    this.fx.kick(18);
    this.fx.hitFlash(0.5);
    this.fx.ring(p.x, p.y, PINK, 8, 130, 0.5, 3);
    this.fx.burst(p.x, p.y, { count: 26, color: PINK, speed: 300, life: 0.55, size: 2.6 });
    this.hud.setHearts(Math.max(0, p.hp), p.maxHp);
    this.hud.setScore(this.score, 1);
    this.hud.toast(p.hp > 0 ? 'INTEGRITY -1' : '');
    if (p.hp <= 0) this.die();
  }

  /* ----------------------------------------------------------- HUD */

  updateHud() {
    this.hud.setScore(this.score, this.mult);
    this.hud.setLock(this.conf, this.conf > 0.75);
    this.hud.setDash(1 - this.player.dashCd / 1.05);
  }

  /* ---------------------------------------------------------- draw */

  draw() {
    const ctx = this.ctx;
    const w = this.w, h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.bg.draw(ctx, w, h, this.t);

    const [sx, sy] = this.fx.shakeOffset;
    ctx.save();
    ctx.translate(sx, sy);

    // arena frame
    bracket(ctx, 14, 14, w - 28, h - 28, 26, 'rgba(94,242,255,0.16)', 1.5);

    this.drawShards(ctx);
    this.drawEnemies(ctx);
    this.drawBullets(ctx);
    if (this.state !== S.DEAD || this.deathT < 0.2) this.drawPlayer(ctx);
    if (this.state !== S.DEAD) this.drawGhost(ctx);
    this.fx.draw(ctx);
    ctx.restore();

    // low-health warning
    if (this.player.hp === 1 && this.state === S.PLAYING) {
      const a = 0.12 + Math.sin(this.t * 6) * 0.06;
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
      g.addColorStop(0, 'rgba(255,61,129,0)');
      g.addColorStop(1, `rgba(255,61,129,${a})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    if (this.fx.flash > 0) {
      ctx.fillStyle = `rgba(${this.fx.flashColor},${this.fx.flash * 0.5})`;
      ctx.fillRect(0, 0, w, h);
    }

    // death fade
    if (this.state === S.DEAD) {
      const k = clamp(this.deathT / 1.2, 0, 1);
      ctx.fillStyle = `rgba(3,5,11,${k * 0.55})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  drawPlayer(ctx) {
    const p = this.player;
    ctx.save();
    ctx.translate(p.x, p.y);

    glowCircle(ctx, 0, 0, 46, CYAN, 0.16 + Math.sin(this.t * 4) * 0.03);

    const blink = p.invuln > 0 && Math.floor(this.t * 20) % 2 === 0;
    ctx.globalAlpha = blink ? 0.45 : 1;

    ctx.rotate(p.angle);
    const s = 16;
    polygon(ctx, [
      [s, 0], [-s * 0.7, -s * 0.74], [-s * 0.3, 0], [-s * 0.7, s * 0.74],
    ], 'rgba(4,20,30,0.95)', 'rgba(160,250,255,1)', 2);
    polygon(ctx, [[s * 0.62, 0], [-s * 0.22, -s * 0.32], [-s * 0.22, s * 0.32]], 'rgba(120,246,255,0.95)');
    ctx.rotate(-p.angle);

    // core
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 3, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;

    // dash cooldown ring
    const ready = 1 - p.dashCd / 1.05;
    ctx.strokeStyle = 'rgba(94,242,255,0.13)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = ready >= 1 ? 'rgba(94,242,255,0.85)' : 'rgba(255,196,94,0.6)';

    ctx.restore();
  }

  drawGhost(ctx) {
    const p = this.player;
    const [gx, gy] = this.ghostPoint();
    const conf = clamp(this.conf, 0.05, 1);

    // link from player to prediction
    const a = 0.05 + conf * 0.22;
    line(ctx, p.x, p.y, gx, gy, `rgba(255,61,129,${a})`, 1);

    ctx.save();
    ctx.translate(gx, gy);
    ctx.globalAlpha = 0.28 + conf * 0.62;
    dashedCircle(ctx, 0, 0, 17, `rgba(255,61,129,0.9)`, [4, 6], 1.5, -this.t * 30);
    crosshair(ctx, 0, 0, 11, 'rgba(255,61,129,0.95)', 1.2);
    ctx.fillStyle = `rgba(255,61,129,${0.10 + conf * 0.22})`;
    ctx.beginPath();
    ctx.arc(0, 0, 15, 0, TAU);
    ctx.fill();
    ctx.restore();

    // confidence halo around the player when the net is sure
    if (conf > 0.62) {
      const k = (conf - 0.62) / 0.38;
      ctx.strokeStyle = `rgba(255,61,129,${k * 0.25})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 30 + Math.sin(this.t * 5) * 3, 0, TAU);
      ctx.stroke();
    }
  }

  drawEnemies(ctx) {
    for (const e of this.enemies) {
      const spawnK = e.spawnT > 0 ? 1 - e.spawnT / 0.6 : 1;
      ctx.save();
      ctx.translate(e.x, e.y);
      ctx.globalAlpha = clamp(spawnK, 0.2, 1);

      if (e.type === 'observer') {
        const hit = e.hitT;
        const col = hit > 0 ? '255,255,255' : PINK;
        glowCircle(ctx, 0, 0, 44, col, 0.10 + hit * 0.2);

        // targeting beam
        if (e.charge > 0) {
          const k = 1 - e.charge / (e.chargeMax || 1);
          ctx.save();
          ctx.setLineDash([6, 6]);
          ctx.lineDashOffset = -this.t * 90;
          ctx.strokeStyle = `rgba(255,61,129,${0.25 + k * 0.55})`;
          ctx.lineWidth = 1 + k * 1.6;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(e.aimX - e.x, e.aimY - e.y);
          ctx.stroke();
          ctx.restore();
          // aim marker
          ctx.strokeStyle = `rgba(255,61,129,${0.4 + k * 0.5})`;
          ctx.lineWidth = 1.4;
          const mr = 16 - k * 8;
          ctx.beginPath();
          ctx.arc(e.aimX - e.x, e.aimY - e.y, mr, 0, TAU);
          ctx.stroke();
        }

        ctx.rotate(e.phase * 0.45);
        for (let i = 0; i < 3; i++) {
          ctx.rotate(TAU / 3);
          ctx.strokeStyle = `rgba(${col},${0.55 + hit * 0.4})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(0, 0, e.r + 8, -0.4, 0.4);
          ctx.stroke();
        }
        ctx.rotate(-e.phase * 0.45 * 3);

        polygon(ctx,
          ngon(6, e.r, -Math.PI / 2),
          `rgba(${col},${0.16 + hit * 0.3})`, `rgba(${col},0.95)`, 2);
        ctx.fillStyle = `rgba(${col},${0.8 + hit * 0.2})`;
        ctx.beginPath();
        ctx.arc(0, 0, 4 + Math.sin(this.t * 6 + e.phase) * 1.2, 0, TAU);
        ctx.fill();

      } else if (e.type === 'hound') {
        const col = e.hitT > 0 ? '255,255,255' : '255,120,90';
        glowCircle(ctx, 0, 0, 30, col, 0.12);
        const a = Math.atan2(e.vy, e.vx);
        ctx.rotate(a);
        polygon(ctx, [[15, 0], [-9, -10], [-4, 0], [-9, 10]], `rgba(${col},0.2)`, `rgba(${col},0.95)`, 2);
        ctx.fillStyle = `rgba(${col},0.9)`;
        ctx.beginPath(); ctx.arc(2, 0, 3, 0, TAU); ctx.fill();

      } else {
        const col = e.hitT > 0 ? '255,255,255' : AMBER;
        glowCircle(ctx, 0, 0, 62, col, 0.10);
        ctx.rotate(e.phase * 0.35);
        polygon(ctx, ngon(8, e.r, 0, 0.72),
          `rgba(${col},0.14)`, `rgba(${col},0.9)`, 2);
        ctx.rotate(-e.phase * 0.35);
        ctx.strokeStyle = `rgba(${col},0.85)`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 9 + Math.sin(e.phase * 2) * 2, 0, TAU);
        ctx.stroke();
      }

      // damage bar
      if (e.hp < e.maxHp) {
        const wdt = e.r * 2;
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(-wdt / 2, -e.r - 12, wdt, 3);
        ctx.fillStyle = `rgba(${e.type === 'observer' ? PINK : e.type === 'node' ? AMBER : '255,120,90'},0.9)`;
        ctx.fillRect(-wdt / 2, -e.r - 12, wdt * clamp(e.hp / e.maxHp, 0, 1), 3);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  drawBullets(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (const b of this.bullets) {
      const l = Math.hypot(b.vx, b.vy) || 1;
      ctx.strokeStyle = 'rgba(94,242,255,0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(b.x - (b.vx / l) * 18, b.y - (b.vy / l) * 18);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      glowCircle(ctx, b.x, b.y, 9, CYAN, 0.5);
    }

    for (const b of this.ebullets) {
      glowCircle(ctx, b.x, b.y, 20, PINK, 0.45);
      ctx.fillStyle = 'rgba(255,220,235,0.98)';
      ctx.beginPath();
      ctx.arc(b.x, b.y, 4.4, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,61,129,0.8)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 8, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawShards(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const s of this.shards) {
      const pulse = 0.7 + Math.sin(s.phase) * 0.3;
      glowCircle(ctx, s.x, s.y, 22 * pulse, LIME, 0.4);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.phase * 0.8);
      ctx.fillStyle = 'rgba(220,255,180,0.95)';
      ctx.fillRect(-3.5, -3.5, 7, 7);
      ctx.strokeStyle = 'rgba(184,255,94,0.9)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-6, -6, 12, 12);
      ctx.restore();
    }
    ctx.restore();
  }
}

function dist2(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y;
  return dx * dx + dy * dy;
}
