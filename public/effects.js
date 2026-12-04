// WLED effects as the app shows them: name, icon, a sample color, and how each one animates in
// the on-screen previews (Presets cards and the Controls grid). The WLED effect numbers that are
// sent to the controller live in src/wled.js (EFFECTS); the ids here match those keys.
(() => {
  const COLORFUL = ['#ff2000', '#ffaa00', '#00ff40', '#0040ff']; // WLED's "Colorful" palette
  // A repeatable pseudo-random number from 0 to 1 for a light and a moment.
  const hash = (a, b) => { const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return x - Math.floor(x); };
  const flicker = (i, t, a, b) => 0.5 + 0.25 * Math.sin(t * a + i * 2.1) + 0.25 * Math.sin(t * b + i * 5.3);

  // Each animation takes (light index, number of lights, time in seconds already scaled by
  // speed, chosen color) and returns [color, level from 0 = off to 1 = full].
  const LIST = [
    { id: 'solid', name: 'Solid', blurb: 'One steady color', color: '#ffb347',
      icon: '<circle cx="12" cy="12" r="6" fill="currentColor"/><circle cx="12" cy="12" r="9.5"/>',
      fx: (i, n, t, c) => [c, 1] },
    { id: 'breathe', name: 'Breathe', blurb: 'Slowly brightens and dims', color: '#ff4d6d',
      icon: '<path d="M2 12c2.5-6 5-6 7.5 0s5 6 7.5 0 3.5-4 5-2"/>',
      fx: (i, n, t, c) => [c, 0.12 + 0.88 * (0.5 + 0.5 * Math.sin(t * 2))] },
    { id: 'candle', name: 'Candle', blurb: 'Soft, flickering warmth', color: '#ff9a3c',
      icon: '<rect x="9" y="11" width="6" height="10" rx="1"/><path d="M12 3c2 2.5 2.4 4.2 0 6-2.4-1.8-2-3.5 0-6z"/>',
      fx: (i, n, t, c) => [c, 0.55 + 0.45 * flicker(i, t, 9, 15.7)] },
    { id: 'twinkle', name: 'Twinkle', blurb: 'Lights fade in and out', color: '#fff4c2',
      icon: '<path d="M12 3l1.8 7.2L21 12l-7.2 1.8L12 21l-1.8-7.2L3 12l7.2-1.8z"/>',
      fx: (i, n, t, c) => {
        const v = Math.sin(t * (1.2 + hash(i, 1)) * 2 + hash(i, 2) * 10);
        return [c, v > 0.3 ? (v - 0.3) / 0.7 : 0];
      } },
    { id: 'sparkle', name: 'Sparkle', blurb: 'Quick, bright glints', color: '#4dd4ff',
      icon: '<path d="M9 4l1.2 4.8L15 10l-4.8 1.2L9 16l-1.2-4.8L3 10l4.8-1.2z"/><path d="M18 13l.7 2.3L21 16l-2.3.7L18 19l-.7-2.3L15 16l2.3-.7z"/>',
      fx: (i, n, t, c) => [c, hash(i, Math.floor(t * 9)) < 0.16 ? 1 : 0] },
    { id: 'fireworks', name: 'Fireworks', blurb: 'Bursts of color', color: '#ffffff',
      icon: '<path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.3 6.3l2.8 2.8M14.9 14.9l2.8 2.8M6.3 17.7l2.8-2.8M14.9 9.1l2.8-2.8"/>',
      fx: (i, n, t) => {
        const k = Math.floor(t * 1.4); const age = t * 1.4 - k;
        const centre = Math.floor(hash(k, 3) * n); const ring = age * n * 0.35;
        return [COLORFUL[Math.floor(hash(k, 4) * 4)], Math.max(0, 1 - Math.abs(Math.abs(i - centre) - ring) / 1.6) * (1 - age)];
      } },
    { id: 'blink', name: 'Blink', blurb: 'On, off, on', color: '#7c7cff',
      icon: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z"/>',
      fx: (i, n, t, c) => [c, Math.floor(t * 2) % 2 === 0 ? 1 : 0] },
    { id: 'wipe', name: 'Wipe', blurb: 'Color sweeps across, then away', color: '#ff4d6d',
      icon: '<rect x="2.5" y="8" width="19" height="8" rx="2"/><path d="M9 8v8M5 12h2M14 10l2 2-2 2"/>',
      fx: (i, n, t, c) => {
        const p = (t * 0.5) % 2; const filling = p < 1; const front = (p % 1) * (n + 1);
        return [c, (i < front) === filling ? 1 : 0];
      } },
    { id: 'chase', name: 'Chase', blurb: 'Lights run in a line', color: '#ffb347',
      icon: '<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2" fill="currentColor"/><path d="M4 7h13l-2-2M17 7l-2 2"/>',
      fx: (i, n, t, c) => [c, (i + Math.floor(t * 6)) % 3 === 0 ? 1 : 0] },
    { id: 'meteor', name: 'Meteor', blurb: 'A bright head with a fading tail', color: '#e8f4ff',
      icon: '<circle cx="17" cy="7" r="3" fill="currentColor"/><path d="M14.5 9.5L4 20M12 7L6 13M17 12l-6 6"/>',
      fx: (i, n, t, c) => { const d = ((t * 9) % (n + 6)) - i; return [c, d >= 0 && d < 5 ? 1 - d / 5 : 0]; } },
    { id: 'rainbow', name: 'Rainbow', blurb: 'Every color, rolling along', color: '#ff2000',
      icon: '<path d="M3 18a9 9 0 0 1 18 0"/><path d="M6.5 18a5.5 5.5 0 0 1 11 0"/><path d="M10 18a2 2 0 0 1 4 0"/>',
      fx: (i, n, t) => [`hsl(${(i / n * 360 + t * 90) % 360} 100% 55%)`, 1] },
    { id: 'colorful', name: 'Colorful', blurb: 'Red, amber, green and blue', color: '#ff2000',
      icon: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><circle cx="8" cy="16" r="3"/><circle cx="16" cy="16" r="3" fill="currentColor"/>',
      fx: (i, n, t) => [COLORFUL[(i + Math.floor(t * 3)) % COLORFUL.length], 1] },
    { id: 'fire', name: 'Fire', blurb: 'Red and orange flames', color: '#ff4500',
      icon: '<path d="M12 21c-4 0-6.5-2.7-6.5-6 0-3.5 3-5.5 3.5-9 2 1.3 3 3 3 5 1-.8 1.6-2 1.7-3.3C16.5 9.6 18.5 12 18.5 15c0 3.3-2.5 6-6.5 6z"/>',
      fx: (i, n, t) => { const f = flicker(i, t, 8, 13); return [`hsl(${8 + 32 * f} 100% ${42 + 14 * f}%)`, 0.45 + 0.55 * f]; } },
  ];
  const BY_ID = Object.fromEntries(LIST.map((e) => [e.id, e]));

  window.Effects = {
    LIST,
    get: (id) => BY_ID[id],
    // These play their own colors, so the color picker doesn't apply to them.
    ownColors: new Set(['rainbow', 'colorful', 'fire', 'fireworks']),
    iconSvg: (id, cls = 'fx-icon') =>
      `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${BY_ID[id] ? BY_ID[id].icon : ''}</svg>`,
    // speed 0–255 -> 0.25x … 4x
    speedFactor: (s) => 0.25 * Math.pow(16, s / 255),
    frame: (id, i, n, t, color) => (BY_ID[id] ? BY_ID[id].fx(i, n, t, color) : [color, 1]),
    // Glass marble look shared by every preview: lit bulbs take the color with a soft glow;
    // unlit bulbs fall back to the stylesheet's white bulb.
    paint(el, color, level, small = false) {
      if (level <= 0.02) {
        el.style.background = '';
        el.style.boxShadow = '';
        el.style.opacity = '';
        el.classList.remove('lit');
        return;
      }
      el.classList.add('lit');
      el.style.background = color;
      const shade = small ? 'inset -1px -2px 3px rgba(0, 0, 0, 0.42)' : 'inset -3px -5px 9px rgba(0, 0, 0, 0.42)';
      el.style.boxShadow = `${shade}, 0 0 ${(small ? 3 : 4) + (small ? 8 : 12) * level}px ${1 + (small ? 2 : 3) * level}px ${color}`;
      el.style.opacity = String(0.25 + 0.75 * level);
    },
  };
})();
