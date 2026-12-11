/**
 * Sparse celebration confetti (PLA-32). Measured from Opal "Welcome to Opal!"
 * (60fps.design opal-setup-complete-welcome-gem-animation): ~1.5 s burst from
 * the centre, small geometric bits, gravity down, cleared by ~1.6 s. Not a
 * wall of paper. Same burst is used by Pinterest's tutorial finish.
 * Colors: PlaySave chalk, burnt orange, light orange, ink, field green.
 */
export const CONFETTI_COLORS = ["#F3F8F1", "#B84400", "#FF8B2E", "#0B2414", "#1A7338", "#FFFFFF"];

type Bit = { x: number; y: number; vx: number; vy: number; rot: number; vr: number; w: number; h: number; c: string; shape: 0 | 1 | 2 };

export function burstConfetti(canvas: HTMLCanvasElement, opts: { x: number; y: number; count?: number; colors?: string[]; durationMs?: number }) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const colors = opts.colors ?? CONFETTI_COLORS;
  const n = opts.count ?? 70;
  const dur = opts.durationMs ?? 1600;
  const bits: Bit[] = [];
  for (let i = 0; i < n; i++) {
    // Mostly upward/outward fan (−160°…−20°) with a few sideways pieces.
    const a = (-160 + Math.random() * 140) * Math.PI / 180;
    const sp = 380 + Math.random() * 520; // pt/s
    bits.push({ x: opts.x, y: opts.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 14,
      w: 5 + Math.random() * 5, h: 3 + Math.random() * 6, c: colors[i % colors.length], shape: (i % 3) as 0 | 1 | 2 });
  }
  const g = 1500; // pt/s² gravity
  const drag = 1.9;
  let raf = 0; let last = performance.now(); const t0 = last; let stopped = false;
  const frame = (now: number) => {
    if (stopped) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = now - t0;
    ctx.clearRect(0, 0, W, H);
    const fade = t > dur - 450 ? Math.max(0, (dur - t) / 450) : 1;
    for (const b of bits) {
      b.vx -= b.vx * drag * dt; b.vy += g * dt - b.vy * drag * dt * 0.6;
      b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.vr * dt;
      ctx.save(); ctx.globalAlpha = fade; ctx.translate(b.x, b.y); ctx.rotate(b.rot); ctx.fillStyle = b.c;
      if (b.shape === 0) ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      else if (b.shape === 1) { ctx.beginPath(); ctx.moveTo(0, -b.w / 2); ctx.lineTo(b.w / 2, b.w / 2); ctx.lineTo(-b.w / 2, b.w / 2); ctx.closePath(); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(0, 0, b.w / 2.6, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    }
    if (t < dur) raf = requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, H);
  };
  raf = requestAnimationFrame(frame);
  return () => { stopped = true; cancelAnimationFrame(raf); ctx.clearRect(0, 0, W, H); };
}
