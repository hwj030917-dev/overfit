/* ------------------------------------------------------------------
   model.js — the swarm's brain.

   A 12-20-2 multi-layer perceptron with a linear skip path, trained
   *inside the running game*, one gradient step at a time, on the
   player's own movement. Nothing is pre-trained and nothing is
   downloaded: the network you see learning in the HUD is the one
   aiming at you.

   Input  : 12 normalised features of the player's current motion
   Hidden : 20 tanh units
   Output : predicted normalised velocity 0.35 s from now

   Training pair: features captured at t, labelled with the player's
   velocity at t + HORIZON. One sample leaves the queue every frame,
   which yields an honest 0.35 s-ahead error we can show on screen.
   ------------------------------------------------------------------ */

export const IN = 12;
export const HID = 20;
export const OUT = 2;
export const HORIZON = 0.35;      // seconds of lead
export const VEL_SCALE = 700;     // world px/s -> normalised units

const gauss = () => {
  // Box–Muller, cheap enough for weight init and poison
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export class Predictor {
  constructor() {
    this.W1 = new Float32Array(HID * IN);
    this.b1 = new Float32Array(HID);
    this.W2 = new Float32Array(OUT * HID);
    this.b2 = new Float32Array(OUT);
    this.skip = new Float32Array([1, 1]);   // vx -> vx, vy -> vy

    // momentum buffers
    this.mW1 = new Float32Array(HID * IN);
    this.mb1 = new Float32Array(HID);
    this.mW2 = new Float32Array(OUT * HID);
    this.mb2 = new Float32Array(OUT);
    this.mskip = new Float32Array(OUT);

    for (let i = 0; i < this.W1.length; i++) this.W1[i] = gauss() * 0.22;
    for (let i = 0; i < this.W2.length; i++) this.W2[i] = gauss() * 0.05;

    this.h = new Float32Array(HID);
    this.out = new Float32Array(OUT);
    this.dh = new Float32Array(HID);

    this.samples = 0;
    this.lr = 0.03;
    this.momentum = 0.85;

    this.conf = 0.15;          // EMA of prediction confidence, 0..1
    this.peakConf = 0;
    this.errEMA = 1;
    this.poisonedUntil = 0;
    this.lastY = new Float32Array(OUT);
  }

  forward(x) {
    const { W1, b1, W2, b2, h, out } = this;
    for (let j = 0; j < HID; j++) {
      let s = b1[j];
      const row = j * IN;
      for (let i = 0; i < IN; i++) s += W1[row + i] * x[i];
      h[j] = Math.tanh(s);
    }
    for (let o = 0; o < OUT; o++) {
      let s = b2[o];
      const row = o * HID;
      for (let j = 0; j < HID; j++) s += W2[row + j] * h[j];
      s += this.skip[o] * x[o];        // linear shortcut on (vx, vy)
      out[o] = s;
    }
    return out;
  }

  /** Predicted velocity in world px/s for feature vector x. */
  predict(x) {
    const o = this.forward(x);
    this.lastY[0] = o[0];
    this.lastY[1] = o[1];
    return [o[0] * VEL_SCALE, o[1] * VEL_SCALE];
  }

  /**
   * One online gradient step. `target` is the normalised velocity that
   * actually happened HORIZON seconds after `x` was captured.
   * Returns the squared error *before* the update.
   */
  train(x, target, dtScale = 1) {
    const o = this.forward(x);
    const e0 = o[0] - target[0];
    const e1 = o[1] - target[1];
    const err2 = e0 * e0 + e1 * e1;

    // learning-rate schedule: fast early, gentle once it has habits
    this.lr = Math.max(0.005, 0.03 / (1 + this.samples / 1800));
    const lr = this.lr * dtScale * 0.5;

    // backward through the output layer
    for (let j = 0; j < HID; j++) this.dh[j] = 0;
    for (let oi = 0; oi < OUT; oi++) {
      const err = oi === 0 ? e0 : e1;
      for (let j = 0; j < HID; j++) {
        const idx = oi * HID + j;
        this.dh[j] += this.W2[idx] * err;
        this.mW2[idx] = this.momentum * this.mW2[idx] - lr * err * this.h[j];
        this.W2[idx] += this.mW2[idx];
      }
      this.mb2[oi] = this.momentum * this.mb2[oi] - lr * err;
      this.b2[oi] += this.mb2[oi];
      const idxS = oi;
      this.mskip[idxS] = this.momentum * this.mskip[idxS] - lr * err * x[oi];
      this.skip[idxS] += this.mskip[idxS];
    }

    // backward through the hidden layer
    for (let j = 0; j < HID; j++) {
      const d = this.dh[j] * (1 - this.h[j] * this.h[j]);
      const row = j * IN;
      for (let i = 0; i < IN; i++) {
        const idx = row + i;
        this.mW1[idx] = this.momentum * this.mW1[idx] - lr * d * x[i];
        this.W1[idx] += this.mW1[idx];
        // keep weights in a range where tanh still discriminates
        if (this.W1[idx] > 6) this.W1[idx] = 6;
        else if (this.W1[idx] < -6) this.W1[idx] = -6;
      }
      this.mb1[j] = this.momentum * this.mb1[j] - lr * d;
      this.b1[j] += this.mb1[j];
    }

    this.samples++;
    this.errEMA += (Math.min(4, Math.sqrt(err2)) - this.errEMA) * 0.06;
    return err2;
  }

  /** Update the on-screen lock level from a measured 0.35 s-ahead error. */
  observe(err2, now) {
    const rms = Math.sqrt(err2);                     // normalised units
    const inst = Math.max(0, Math.min(1, Math.exp(-rms * 1.9)));
    this.conf += (inst - this.conf) * 0.08;
    if (now < this.poisonedUntil) this.conf *= 0.985; // noise keeps it honest
    if (this.conf > this.peakConf) this.peakConf = this.conf;
    return this.conf;
  }

  /**
   * Adversarial perturbation: the player's jink injects noise into the
   * weights, so the swarm's lock collapses for a moment. Same idea as an
   * adversarial example, played from the inside.
   */
  poison(strength = 1, now = 0) {
    const s1 = 0.16 * strength;
    const s2 = 0.10 * strength;
    for (let i = 0; i < this.W1.length; i++) this.W1[i] += gauss() * s1;
    for (let i = 0; i < this.W2.length; i++) this.W2[i] += gauss() * s2;
    this.skip[0] += gauss() * 0.08 * strength;
    this.skip[1] += gauss() * 0.08 * strength;
    this.conf *= 0.45;
    this.poisonedUntil = now + 0.75;
  }

  get alive() { return this.samples > 0; }
}
