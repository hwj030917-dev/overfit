/* ------------------------------------------------------------------
   audio.js — everything you hear is synthesised at runtime with the
   Web Audio API. No samples, no downloads, no licences to check.
   A four-chord minor loop runs under the arena and every action has a
   voice of its own.
   ------------------------------------------------------------------ */

const CHORDS = [
  { root: 55.00, notes: [220.0, 261.63, 329.63] },   // A minor
  { root: 43.65, notes: [174.61, 220.0, 261.63] },   // F major
  { root: 65.41, notes: [261.63, 329.63, 392.0] },   // C major
  { root: 49.0,  notes: [196.0, 246.94, 293.66] },   // G major
];

export class Sound {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.musicTimer = null;
    this.step = 0;
    this.nextNoteTime = 0;
    this.intensity = 0;
    this.started = false;
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { this.enabled = false; return; }
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 0.75 : 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 24;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    this.master.connect(comp).connect(ctx.destination);

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0.0;
    this.musicGain.connect(this.master);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = 0.9;
    this.sfxGain.connect(this.master);

    // shared noise buffer
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;
  }

  resume() {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setEnabled(on) {
    this.enabled = on;
    if (!this.ctx) return;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.linearRampToValueAtTime(on ? 0.75 : 0, this.ctx.currentTime + 0.12);
  }

  toggle() { this.setEnabled(!this.enabled); return this.enabled; }

  /* ------------------------------------------------------------ music */

  startMusic() {
    if (!this.ctx || this.musicTimer) return;
    this.started = true;
    this.step = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.08;
    this.musicGain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.musicGain.gain.linearRampToValueAtTime(0.5, this.ctx.currentTime + 1.6);
    this.musicTimer = setInterval(() => this.schedule(), 25);
  }

  stopMusic(fade = 0.6) {
    if (!this.ctx) return;
    if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
    this.musicGain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.musicGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, fade / 3);
  }

  schedule() {
    if (!this.ctx) return;
    const bpm = 96 + Math.min(26, this.intensity * 3);
    const spb = 60 / bpm / 4;                   // one 16th
    while (this.nextNoteTime < this.ctx.currentTime + 0.12) {
      this.playStep(this.step, this.nextNoteTime);
      this.nextNoteTime += spb;
      this.step = (this.step + 1) % 64;         // 4 bars of 16
    }
  }

  playStep(step, t) {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const chord = CHORDS[bar % 4];
    const inten = this.intensity;

    // kick
    if (s === 0 || s === 8 || (s === 14 && inten > 2)) this.kick(t, s === 0 ? 1 : 0.8);
    // snare
    if (s === 4 || s === 12) this.snare(t);
    // hats — denser as the swarm escalates
    if (s % 2 === 0 ? inten > 0 : inten > 3) this.hat(t, s % 4 === 0 ? 0.6 : 0.35);

    // bass: driving eighths with syncopated push
    const bassPattern = [0, 1, 1, 0, 2, 0, 1, 0, 0, 1, 0, 1, 2, 0, 1, 0];
    const oct = bassPattern[s];
    if (oct > 0) this.bass(t, chord.root * (oct === 2 ? 4 : 2), s === 0 ? 0.26 : 0.18);

    // arpeggio over chord tones
    if (inten >= 0) {
      const idx = (s + bar) % chord.notes.length;
      const up = s % 8 < 4 ? 2 : 4;
      this.arp(t, chord.notes[idx] * up, 0.05 + Math.min(0.03, inten * 0.008));
    }
  }

  /* --------------------------------------------------------- voices */

  env(node, t, a, d, peak) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    node.connect(g);
    return g;
  }

  kick(t, v) {
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.16);
    const g = this.env(o, t, 0.004, 0.32, 0.95 * v);
    g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.4);
  }

  snare(t) {
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 1600;
    n.connect(hp);
    const g = this.env(hp, t, 0.002, 0.16, 0.22);
    g.connect(this.musicGain);
    n.start(t); n.stop(t + 0.22);
  }

  hat(t, v) {
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 7200;
    n.connect(hp);
    const g = this.env(hp, t, 0.001, 0.045, 0.08 * v);
    g.connect(this.musicGain);
    n.start(t); n.stop(t + 0.08);
  }

  bass(t, f, v) {
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(260 + this.intensity * 60, t);
    lp.Q.value = 6;
    o.connect(lp);
    const g = this.env(lp, t, 0.006, 0.2, 0.34 * v);
    g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.26);
  }

  arp(t, f, v) {
    const o = this.ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2600;
    o.connect(lp);
    const g = this.env(lp, t, 0.004, 0.13, v);
    g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.2);
  }

  /* ------------------------------------------------------------ sfx */

  blip(type, f0, f1, dur, peak, dest, filter) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    let node = o;
    if (filter) {
      const f = this.ctx.createBiquadFilter();
      f.type = filter.type; f.frequency.value = filter.freq; f.Q.value = filter.q || 1;
      o.connect(f); node = f;
    }
    const g = this.env(node, t, 0.004, dur, peak);
    g.connect(dest || this.sfxGain);
    o.start(t); o.stop(t + dur + 0.05);
  }

  noiseHit(dur, peak, freq, type = 'lowpass', q = 1) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(80, freq * 0.25), t + dur);
    f.Q.value = q;
    n.connect(f);
    const g = this.env(f, t, 0.003, dur, peak);
    g.connect(this.sfxGain);
    n.start(t); n.stop(t + dur + 0.05);
  }

  shoot() { this.blip('square', 920, 420, 0.06, 0.05, null, { type: 'lowpass', freq: 2200 }); }

  enemyCharge() { this.blip('sawtooth', 180, 620, 0.55, 0.045, null, { type: 'lowpass', freq: 900, q: 6 }); }

  enemyFire() { this.blip('sawtooth', 640, 130, 0.2, 0.09, null, { type: 'lowpass', freq: 1400, q: 3 }); }

  kill() { this.noiseHit(0.28, 0.16, 1800, 'bandpass', 1.4); this.blip('sine', 220, 60, 0.22, 0.1); }

  pickup() { this.blip('sine', 1180, 1760, 0.09, 0.07); }

  nearMiss() { this.blip('sine', 2400, 900, 0.09, 0.035); }

  jink() {
    this.noiseHit(0.24, 0.14, 2600, 'bandpass', 0.8);
    this.blip('triangle', 300, 1200, 0.14, 0.05);
  }

  hurt() {
    this.noiseHit(0.4, 0.3, 900, 'lowpass', 0.8);
    this.blip('sawtooth', 160, 40, 0.36, 0.22, null, { type: 'lowpass', freq: 420 });
  }

  death() {
    this.noiseHit(1.1, 0.34, 1400, 'lowpass', 0.6);
    this.blip('sawtooth', 420, 32, 1.2, 0.2, null, { type: 'lowpass', freq: 700 });
  }

  wave() {
    [523, 659, 784].forEach((f, i) => {
      setTimeout(() => this.blip('triangle', f, f, 0.16, 0.06), i * 70);
    });
  }

  lock() { this.blip('square', 1600, 1600, 0.05, 0.04); }

  ui() { this.blip('square', 700, 900, 0.05, 0.05); }
}
