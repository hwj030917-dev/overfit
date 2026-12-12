/* ------------------------------------------------------------------
   main.js — boot, game loop, screens.
   ------------------------------------------------------------------ */

import { Game, S } from './game.js';
import { HUD } from './ui.js';
import { Input } from './input.js';
import { Sound } from './audio.js';

const canvas = document.getElementById('game');
const hud = new HUD();
const input = new Input(canvas);
const sound = new Sound();

const game = new Game({
  canvas, hud, input, sound,
  netviz: document.getElementById('netviz'),
});

/* ----------------------------------------------------------- sizing */

let dpr = Math.min(2, window.devicePixelRatio || 1);

/* The sim runs in world units so the arena feels identical on a 13" laptop
   and a 27" monitor. A reference viewport of 1180x700 is scaled to fit the
   window; the world simply grows or shrinks around it. */
function resize() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(340, window.innerWidth);
  const h = Math.max(320, window.innerHeight);
  let s = Math.min(w / 1180, h / 700);
  if (w < h) s = Math.min(w / 640, h / 980);        // portrait phones
  s = Math.max(0.42, Math.min(1.8, s));
  game.resize(w / s, h / s, dpr * s);
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));
resize();

/* ------------------------------------------------------------ screens */

const el = {
  title: document.getElementById('title'),
  report: document.getElementById('report'),
  pause: document.getElementById('pause'),
  startbtn: document.getElementById('startbtn'),
  retrybtn: document.getElementById('retrybtn'),
  menubtn: document.getElementById('menubtn'),
  resumebtn: document.getElementById('resumebtn'),
  rScore: document.getElementById('r-score'),
  rTime: document.getElementById('r-time'),
  rWave: document.getElementById('r-wave'),
  rLock: document.getElementById('r-lock'),
  rTells: document.getElementById('r-tells'),
  rBest: document.getElementById('r-best'),
  rTitle: document.getElementById('report-title'),
  info: document.getElementById('info'),
  infobtn: document.getElementById('infobtn'),
  infoclose: document.getElementById('infoclose'),
};

let reportTimer = null;

function startRun() {
  if (reportTimer) { clearTimeout(reportTimer); reportTimer = null; }
  el.title.classList.add('is-hidden');
  el.report.classList.add('is-hidden');
  el.pause.classList.add('is-hidden');
  sound.init();
  sound.resume();
  game.begin();
}

game.onDeath = (report) => {
  if (reportTimer) clearTimeout(reportTimer);
  reportTimer = setTimeout(() => showReport(report), 1900);
};

function showReport(r) {
  const mm = Math.floor(r.survived / 60);
  const ss = Math.floor(r.survived % 60);
  el.rScore.textContent = r.score.toLocaleString('en-US');
  el.rTime.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
  el.rWave.textContent = String(r.wave).padStart(2, '0');
  el.rLock.textContent = `${r.lock}%`;

  el.rTitle.textContent =
    r.score >= 4000 ? 'UNPREDICTABLE'
      : r.score >= 2000 ? 'ANOMALY'
        : r.score >= 800 ? 'CONTAINED'
          : 'DELETED';

  el.rTells.innerHTML = r.tells.map((t) => `<li>${t}</li>`).join('');
  el.rBest.innerHTML = (r.isBest ? 'NEW RECORD · ' : `BEST ${r.best.toLocaleString('en-US')} · `)
    + `${r.predictions.toLocaleString('en-US')} online updates · ${r.dodged} shots dodged · ${r.dashes} jinks`;

  hud.show(false);
  el.report.classList.remove('is-hidden');
  sound.ui();
}

hud.setBest(game.best);

el.startbtn.addEventListener('click', (e) => { e.stopPropagation(); startRun(); });
el.retrybtn.addEventListener('click', () => startRun());
el.menubtn.addEventListener('click', () => {
  el.report.classList.add('is-hidden');
  el.title.classList.remove('is-hidden');
  game.state = S.TITLE;
  game.reset();
  hud.show(false);
  hud.setBest(game.best);
  sound.stopMusic(0.3);
});
el.resumebtn.addEventListener('click', () => game.resume());

const toggleInfo = (on) => {
  const show = on === undefined ? el.info.classList.contains('is-hidden') : on;
  el.info.classList.toggle('is-hidden', !show);
  sound.ui();
};
el.infobtn.addEventListener('click', (e) => { e.stopPropagation(); toggleInfo(true); });
el.infoclose.addEventListener('click', () => toggleInfo(false));

// "press any key" on the title, and audio unlock everywhere
let startArmed = true;
window.addEventListener('keydown', (e) => {
  if (e.code === 'Tab' || e.code === 'F5' || e.code === 'F12') return;
  if (e.code === 'KeyI' || e.code === 'KeyM' || e.code === 'Escape') return;
  const onTitle = !el.title.classList.contains('is-hidden');
  if (onTitle && startArmed && el.info.classList.contains('is-hidden')) {
    startArmed = false;
    setTimeout(() => { startArmed = true; }, 400);
    startRun();
  }
});
el.title.addEventListener('click', () => {
  if (!el.info.classList.contains('is-hidden')) return;
  if (startArmed) startRun();
});
canvas.addEventListener('pointerdown', () => {
  if (!el.title.classList.contains('is-hidden') && startArmed) {
    startArmed = false;
    setTimeout(() => { startArmed = true; }, 400);
    startRun();
  }
});

/* -------------------------------------------------------- key actions */

input.keyHandler = (code, e) => {
  if (code === 'KeyM') {
    const on = sound.toggle();
    hud.toast(on ? 'SOUND ON' : 'SOUND OFF');
  }
  if (code === 'KeyI') toggleInfo();
  if (code === 'KeyP' || code === 'Escape') {
    if (game.state === S.PLAYING) game.pause();
    else if (game.state === S.PAUSED) game.resume();
  }
  if (code === 'KeyR' && game.state === S.DEAD) startRun();
  if ((code === 'Enter' || code === 'Space') && game.state === S.DEAD) startRun();
};

document.addEventListener('visibilitychange', () => {
  if (document.hidden && game.state === S.PLAYING) game.pause();
});

/* --------------------------------------------------------------- loop */

let last = performance.now();
let netAccum = 0;

function frame(now) {
  const raw = (now - last) / 1000;
  last = now;
  const dt = Math.min(0.05, Math.max(0, raw));

  game.update(dt);
  game.draw();

  if (game.state !== S.TITLE) {
    netAccum += dt;
    if (netAccum > 1 / 18) {
      netAccum = 0;
      try { hud.drawNet(game.net, game.playerFeatures()); } catch (_) { /* viz is optional */ }
    }
  }

  requestAnimationFrame(frame);
}

// small debug/QA hook used by the automated playtest
window.__overfit = { game, hud, sound, startRun };

requestAnimationFrame(frame);
