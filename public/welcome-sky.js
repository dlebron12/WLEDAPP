// Welcome page night sky (dark mode): small stars of different sizes, a few brighter ones with a soft
// sparkle, each twinkling slowly at its own pace. The gradient behind them is CSS (body.welcome).
// Draws nothing in light mode, and a still sky when the device asks for reduced motion.
(function () {
  const canvas = document.querySelector('.night-sky');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';
  let stars = [], W = 0, H = 0, dpr = 1, frame = 0;

  function rng(seed) { let s = seed; return () => ((s = s * 16807 % 2147483647) - 1) / 2147483646; }

  function build() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    const r = rng(1234);
    const count = Math.min(900, Math.round(W * H / 520));
    stars = [];
    for (let i = 0; i < count; i++) {
      const big = r();
      const size = big > 0.985 ? 1.55 : big > 0.93 ? 1.05 : 0.45 + r() * 0.45;
      const hue = r();
      stars.push({
        x: r() * W,
        y: Math.pow(r(), 1.35) * H * 0.97, // fewer stars down by the glowing horizon
        size,
        col: hue < 0.14 ? '255,224,190' : hue < 0.3 ? '200,215,255' : '255,255,255',
        base: 0.35 + r() * 0.55, amp: 0.25 + r() * 0.45, sp: 0.4 + r() * 1.4, ph: r() * 6.28,
        spark: size > 1.4,
      });
    }
  }

  function draw(t) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const sec = t / 1000;
    for (const st of stars) {
      const tw = reduce ? st.base
        : Math.max(0, Math.min(1, st.base + st.amp * Math.sin(sec * st.sp + st.ph) * Math.sin(sec * st.sp * 0.37 + st.ph * 2)));
      ctx.fillStyle = `rgba(${st.col},${tw})`;
      ctx.beginPath(); ctx.arc(st.x, st.y, st.size, 0, 7); ctx.fill();
      if (st.spark) {
        const g = ctx.createRadialGradient(st.x, st.y, 0, st.x, st.y, st.size * 5);
        g.addColorStop(0, `rgba(${st.col},${tw * 0.35})`); g.addColorStop(1, `rgba(${st.col},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(st.x, st.y, st.size * 5, 0, 7); ctx.fill();
        const L = st.size * 4.5 * tw;
        ctx.strokeStyle = `rgba(${st.col},${tw * 0.5})`; ctx.lineWidth = 0.5; ctx.beginPath();
        ctx.moveTo(st.x - L, st.y); ctx.lineTo(st.x + L, st.y); ctx.moveTo(st.x, st.y - L); ctx.lineTo(st.x, st.y + L); ctx.stroke();
      }
    }
  }

  function loop(t) { draw(t); frame = requestAnimationFrame(loop); }

  function start() {
    cancelAnimationFrame(frame);
    if (!isDark()) return;
    build();
    if (reduce) draw(0); else frame = requestAnimationFrame(loop);
  }

  window.addEventListener('resize', start);
  new MutationObserver(start).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAnimationFrame(frame); else start(); });
  start();
})();
