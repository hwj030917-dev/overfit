/* ------------------------------------------------------------------
   input.js — keyboard, mouse and a thumb-stick for phones.
   Movement is analog on touch, digital on keys; jink is one button
   everywhere.
   ------------------------------------------------------------------ */

const MOVE_KEYS = {
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
  ArrowRight: [1, 0], KeyD: [1, 0],
};
const JINK_KEYS = new Set(['Space', 'ShiftLeft', 'ShiftRight']);

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.axis = { x: 0, y: 0 };
    this.dashQueued = false;
    this.keyHandler = null;
    this.touch = { active: false, id: null, ox: 0, oy: 0, x: 0, y: 0 };
    this.isTouch = false;
    this.anyInput = null;

    window.addEventListener('keydown', (e) => this.onKeyDown(e), { passive: false });
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('blur', () => { this.keys.clear(); this.touch.active = false; });

    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  onKeyDown(e) {
    const code = e.code;
    if (MOVE_KEYS[code] || JINK_KEYS.has(code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(code);
    if (this.anyInput) this.anyInput();
    if (JINK_KEYS.has(code)) this.dashQueued = true;
    if (this.keyHandler) this.keyHandler(code, e);
  }

  onKeyUp(e) {
    this.keys.delete(e.code);
  }

  onPointerDown(e) {
    if (this.anyInput) this.anyInput();
    // A mouse click is a jink; a finger on the left half becomes a thumb-stick.
    if (e.pointerType !== 'touch') {
      this.dashQueued = true;
      return;
    }
    this.isTouch = true;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < rect.width * 0.5 && !this.touch.active) {
      this.touch = { active: true, id: e.pointerId, ox: x, oy: y, x, y };
    } else {
      this.dashQueued = true;
    }
    this.canvas.setPointerCapture?.(e.pointerId);
  }

  onPointerMove(e) {
    if (!this.touch.active || e.pointerId !== this.touch.id) return;
    const rect = this.canvas.getBoundingClientRect();
    this.touch.x = e.clientX - rect.left;
    this.touch.y = e.clientY - rect.top;
  }

  onPointerUp(e) {
    if (this.touch.active && e.pointerId === this.touch.id) this.touch.active = false;
  }

  /** Current movement as a unit-ish vector. */
  getAxis() {
    let x = 0, y = 0;
    for (const code in MOVE_KEYS) {
      if (this.keys.has(code)) { x += MOVE_KEYS[code][0]; y += MOVE_KEYS[code][1]; }
    }
    if (this.touch.active) {
      const dx = this.touch.x - this.touch.ox;
      const dy = this.touch.y - this.touch.oy;
      const len = Math.hypot(dx, dy);
      const dead = 10;
      if (len > dead) {
        const scale = Math.min(1, (len - dead) / 55) / len;
        x += dx * scale * 1.6;
        y += dy * scale * 1.6;
      }
    }
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    this.axis.x = x;
    this.axis.y = y;
    return this.axis;
  }

  consumeDash() {
    if (!this.dashQueued) return false;
    this.dashQueued = false;
    return true;
  }

  clear() { this.dashQueued = false; this.keys.clear(); this.touch.active = false; }
}
