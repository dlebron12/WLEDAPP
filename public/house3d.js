// The Brick Home in 3D: the snowy brick ranch (cream porch gable, chimney, one-car garage, pines)
// built with three.js, so the preview has real depth and perspective instead of a flat picture.
// The lights themselves stay as the page's own bulb elements laid over the canvas: each frame the
// 25 points along the roofline are projected to the screen and handed to `onPlace`, so the bulbs'
// look, tapping and painting work exactly as on the flat drawing. `setGlow` tints a few soft lights
// along the eave so the roof and brick pick up the color the bulbs are playing.
//
// Needs window.THREE (loaded as a module by the page; `three-ready` fires when it is there).
// House3D.mount(container, { count, mode, onPlace, active }) -> { setGlow, setMode, resize, destroy }
//   mode 'fixed': still three-quarter view; 'sway': slowly turns a little; 'drag': turn it with a finger.
//   active(): return false while the house isn't showing (Grid view, another tab) to skip drawing.
(() => {
  // The drawing's own coordinates (1000 x 640, ground at y 546) become metres: 100 units = 1 m,
  // x measured from the middle of the house, y up from the ground.
  const sx = (x) => (x - 500) / 100;
  const sy = (y) => (546 - y) / 100;
  const EAVE_Y = sy(342);           // 2.04
  const WALL_Z = 2;                 // front wall
  const EAVE_Z = 2.22;              // front eave edge
  const PORCH_Z = 2.95;             // front of the porch gable
  const RIDGE_Y = sy(246);          // 3.0
  const PEAK = [sx(392), sy(206)];  // porch gable peak
  const GABLE_L = sx(282);
  const GABLE_R = sx(502);

  // One run of lights, as installed: left eave, along the porch gable, up and over it, back, then
  // the right eave past the garage.
  const RUN = [
    [sx(132), EAVE_Y, EAVE_Z], [GABLE_L, EAVE_Y, EAVE_Z], [GABLE_L, EAVE_Y, PORCH_Z],
    [PEAK[0], PEAK[1], PORCH_Z], [GABLE_R, EAVE_Y, PORCH_Z], [GABLE_R, EAVE_Y, EAVE_Z],
    [sx(868), EAVE_Y, EAVE_Z],
  ];

  function spread(points, n) {
    const segs = [];
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      segs.push({ a, b, len, at: total });
      total += len;
    }
    const out = [];
    for (let k = 0; k < n; k++) {
      const d = n === 1 ? total / 2 : (k / (n - 1)) * total;
      const s = segs.find((g) => d <= g.at + g.len + 1e-9) || segs[segs.length - 1];
      const f = s.len ? (d - s.at) / s.len : 0;
      out.push(s.a.map((v, j) => v + (s.b[j] - v) * f));
    }
    return out;
  }

  // ---------- Canvas textures ----------
  function canvasTex(T, w, h, draw, repeat) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    if (repeat) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
    return t;
  }
  // Two bricks across, two courses down (0.68 m x 0.36 m), slightly varied like real brick.
  const brickDraw = (g, w, h) => {
    g.fillStyle = '#6e2f22'; g.fillRect(0, 0, w, h);
    const shades = ['#9a4a35', '#8c4230', '#a0503a', '#86402f', '#94472f', '#9d4c37'];
    const bw = w / 2; const bh = h / 2; const m = 4;
    let s = 0;
    for (let row = 0; row < 2; row++) {
      const off = row ? -bw / 2 : 0;
      for (let col = -1; col < 3; col++) {
        g.fillStyle = shades[(s++) % shades.length];
        g.fillRect(off + col * bw + m / 2, row * bh + m / 2, bw - m, bh - m);
      }
    }
  };
  const lapDraw = (g, w, h) => {
    g.fillStyle = '#e9dcc0'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) { g.fillStyle = '#c9b893'; g.fillRect(0, y + 13, w, 3); }
  };
  const warmDraw = (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#ffe2a6'); gr.addColorStop(1, '#f0a54a');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  };
  const paneDraw = (cross) => (g, w, h) => {
    warmDraw(g, w, h);
    g.fillStyle = '#f4efe4';
    g.fillRect(w / 2 - 3, 0, 6, h);
    if (cross) g.fillRect(0, h / 2 - 3, w, 6);
  };
  const doorDraw = (g, w, h) => {
    g.fillStyle = '#5a3a28'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#4c3021';
    for (const y of [0.08, 0.4, 0.7]) for (const x of [0.12, 0.54]) g.fillRect(x * w, y * h, 0.34 * w, 0.23 * h);
    g.fillStyle = '#d9b45a'; g.beginPath(); g.arc(0.85 * w, 0.52 * h, 4, 0, 7); g.fill();
  };
  const garageDraw = (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#7a5236'); gr.addColorStop(1, '#5e3d27');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    const cw = w / 4;
    for (let i = 0; i < 4; i++) {
      const x = i * cw + 6;
      const wg = g.createLinearGradient(0, 10, 0, 40);
      wg.addColorStop(0, '#ffe2a6'); wg.addColorStop(1, '#f0a54a');
      g.fillStyle = wg; g.fillRect(x, 12, cw - 12, 30);
      g.strokeStyle = '#4b2f1d'; g.lineWidth = 4;
      for (const y of [58, 128, 198]) g.strokeRect(x, y, cw - 12, 56);
    }
  };
  const skyDraw = (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#071a1d'); gr.addColorStop(0.6, '#103236'); gr.addColorStop(1, '#1d4a4a');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    const glow = g.createRadialGradient(w / 2, h * 0.2, 0, w / 2, h * 0.2, h * 0.6);
    glow.addColorStop(0, 'rgba(191,227,221,0.08)'); glow.addColorStop(1, 'rgba(191,227,221,0)');
    g.fillStyle = glow; g.fillRect(0, 0, w, h);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 140; i++) {
      g.fillStyle = `rgba(255,255,255,${0.3 + rnd() * 0.55})`;
      g.beginPath(); g.arc(rnd() * w, rnd() * h * 0.62, 0.6 + rnd() * 1.3, 0, 7); g.fill();
    }
  };
  const glowDraw = (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  };

  // ---------- The scene ----------
  function build(T) {
    const scene = new T.Scene();
    scene.background = canvasTex(T, 512, 512, skyDraw);
    scene.fog = new T.Fog(0x103236, 16, 34);

    const std = (color, extra = {}) => new T.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...extra });
    const lit = (map) => new T.MeshBasicMaterial({ map, fog: false });
    const snow = std(0xeef3f7, { roughness: 1 });
    const cream = std(0xf1ece2);
    const box = (w, h, d, mat, x, y, z) => {
      const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      scene.add(m);
      return m;
    };
    const plane = (w, h, mat, x, y, z, ry = 0) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), mat);
      m.position.set(x, y, z); m.rotation.y = ry;
      scene.add(m);
      return m;
    };
    const brickMat = (w, h) => std(0xffffff, { map: canvasTex(T, 256, 136, brickDraw, [w / 0.68, h / 0.36]) });

    // Ground, path and driveway
    const ground = new T.Mesh(new T.PlaneGeometry(80, 60), std(0xdfe8ee, { roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; scene.add(ground);
    const flat = (w, d, color, x, z) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, d), std(color, { roughness: 1 }));
      m.rotation.x = -Math.PI / 2; m.position.set(x, 0.005, z); scene.add(m);
    };
    flat(1.0, 4.4, 0xf3f6f9, sx(392), 4.7);
    flat(1.75, 5, 0xc8d3dc, sx(751), 4.5);

    // House body: brick on every side
    const W = sx(854) - sx(146); const H = sy(348); const D = 4;
    const body = new T.Mesh(new T.BoxGeometry(W, H, D), [
      brickMat(D, H), brickMat(D, H), std(0x6e2f22), std(0x6e2f22), brickMat(W, H), brickMat(W, H),
    ]);
    body.position.set(0, H / 2, 0); scene.add(body);

    // Hip roof under snow, with its soffit
    const A = [sx(128), EAVE_Y, EAVE_Z]; const B = [sx(872), EAVE_Y, EAVE_Z];
    const C = [sx(872), EAVE_Y, -EAVE_Z]; const Dd = [sx(128), EAVE_Y, -EAVE_Z];
    const R1 = [sx(290), RIDGE_Y, 0]; const R2 = [sx(790), RIDGE_Y, 0];
    const tri = (...p) => p.flat();
    const roofGeo = new T.BufferGeometry();
    roofGeo.setAttribute('position', new T.Float32BufferAttribute([
      ...tri(A, B, R2), ...tri(A, R2, R1), ...tri(C, Dd, R1), ...tri(C, R1, R2), ...tri(Dd, A, R1), ...tri(B, C, R2),
    ], 3));
    roofGeo.computeVertexNormals();
    scene.add(new T.Mesh(roofGeo, std(0xe9eff4, { roughness: 1, side: T.DoubleSide })));
    box(sx(872) - sx(128), 0.08, EAVE_Z * 2, std(0xb8c6d2), 0, EAVE_Y - 0.04, 0);

    // Chimney
    box(0.46, 1.3, 0.46, brickMat(0.46, 1.3), sx(629), 3.02, -0.7);
    box(0.58, 0.1, 0.58, snow, sx(629), 3.7, -0.7);

    // Porch gable: lap-siding triangle, snowy roof slabs, cream beam, ceiling and pillars
    const gw = GABLE_R - GABLE_L;
    const gableShape = new T.Shape();
    gableShape.moveTo(GABLE_L + 0.06, EAVE_Y); gableShape.lineTo(PEAK[0], PEAK[1] - 0.06); gableShape.lineTo(GABLE_R - 0.06, EAVE_Y);
    const gableGeo = new T.ShapeGeometry(gableShape);
    const uv = gableGeo.attributes.uv; const pos = gableGeo.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) - GABLE_L) / 0.6, (pos.getY(i) - EAVE_Y) / 0.6);
    const lap = std(0xffffff, { map: canvasTex(T, 64, 64, lapDraw, [1, 1]), side: T.DoubleSide });
    const front = new T.Mesh(gableGeo, lap); front.position.z = PORCH_Z - 0.06; scene.add(front);
    const back = new T.Mesh(gableGeo, lap); back.position.z = 0.4; scene.add(back);
    // the gable's roof: a snowy upside-down V, run back from the porch front into the main roof
    const rise = PEAK[1] - EAVE_Y; const half = gw / 2; const over = 0.14; const th = 0.12;
    const k = rise / half; // slope
    const vee = new T.Shape();
    vee.moveTo(GABLE_L - over, EAVE_Y - over * k);
    vee.lineTo(PEAK[0], PEAK[1]);
    vee.lineTo(GABLE_R + over, EAVE_Y - over * k);
    vee.lineTo(GABLE_R + over, EAVE_Y - over * k + th);
    vee.lineTo(PEAK[0], PEAK[1] + th * 1.3);
    vee.lineTo(GABLE_L - over, EAVE_Y - over * k + th);
    vee.closePath();
    const slabDepth = PORCH_Z + 0.08 - 0.4;
    const veeMesh = new T.Mesh(new T.ExtrudeGeometry(vee, { depth: slabDepth, bevelEnabled: false }), snow);
    veeMesh.position.z = 0.4; scene.add(veeMesh);
    // little window in the gable
    box(0.4, 0.44, 0.04, std(0xffffff), PEAK[0], sy(284), PORCH_Z - 0.05);
    plane(0.3, 0.34, lit(canvasTex(T, 32, 64, paneDraw(false))), PEAK[0], sy(284), PORCH_Z - 0.025);
    box(gw - 0.1, 0.1, 0.12, cream, PEAK[0], sy(351), PORCH_Z - 0.14);
    box(gw - 0.1, 0.04, PORCH_Z - WALL_Z, std(0xd9d3c6), PEAK[0], EAVE_Y - 0.1, (PORCH_Z + WALL_Z) / 2);
    for (const px of [sx(308), sx(476)]) {
      box(0.16, sy(350) - sy(490), 0.16, cream, px, (sy(350) + sy(490)) / 2, PORCH_Z - 0.17);
      box(0.32, sy(488), 0.32, std(0x8d8f93), px, sy(488) / 2, PORCH_Z - 0.17);
      box(0.34, 0.05, 0.34, std(0xa7a9ad), px, sy(488) + 0.02, PORCH_Z - 0.17);
    }
    box(sx(454) - sx(330), 0.1, 0.7, std(0x9da0a5), sx(392), 0.05, WALL_Z + 0.35);

    // Front door with a wreath
    box(0.72, 1.5, 0.05, std(0xffffff), sx(392), 0.75, WALL_Z + 0.02);
    plane(0.58, 1.43, std(0xffffff, { map: canvasTex(T, 116, 286, doorDraw) }), sx(392), 0.715, WALL_Z + 0.05);
    const wreath = new T.Mesh(new T.TorusGeometry(0.13, 0.045, 10, 28), std(0x2c5a34));
    wreath.position.set(sx(392), sy(424), WALL_Z + 0.08); scene.add(wreath);
    const bow = new T.Mesh(new T.SphereGeometry(0.04, 12, 8), std(0xc4372f));
    bow.position.set(sx(392), sy(437), WALL_Z + 0.12); scene.add(bow);

    // Glowing windows and the garage
    const windowAt = (x0, x1, y0, y1) => {
      const w = (x1 - x0) / 100; const h = (y1 - y0) / 100; const cx = sx((x0 + x1) / 2); const cy = sy((y0 + y1) / 2);
      box(w, h, 0.06, std(0xf4efe4), cx, cy, WALL_Z + 0.01);
      plane(w - 0.12, h - 0.12, lit(canvasTex(T, 128, 128, paneDraw(true))), cx, cy, WALL_Z + 0.045);
      box(w + 0.08, 0.06, 0.16, std(0xe6e0d4), cx, sy(487), WALL_Z + 0.06);
    };
    windowAt(166, 270, 380, 484);
    windowAt(534, 650, 380, 484);
    box(1.7, 1.54, 0.06, std(0xf4efe4), sx(751), 0.77, WALL_Z + 0.01);
    plane(1.54, 1.46, std(0xffffff, { map: canvasTex(T, 256, 256, garageDraw), emissive: 0x2a1608 }), sx(751), 0.73, WALL_Z + 0.045);

    // Shrubs with snow on top
    for (const [x, r] of [[180, 0.3], [250, 0.26], [520, 0.26], [588, 0.3], [636, 0.22], [872, 0.24]]) {
      const b = new T.Mesh(new T.SphereGeometry(r, 16, 10), std(0x163a2c));
      b.scale.y = 0.62; b.position.set(sx(x), r * 0.45, WALL_Z + 0.32); scene.add(b);
      const cap = new T.Mesh(new T.SphereGeometry(r * 0.8, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.2), snow);
      cap.scale.y = 0.45; cap.position.set(sx(x) - 0.02, r * 0.62, WALL_Z + 0.32); scene.add(cap);
    }

    // Pines, near and far
    const pine = (x, z, h) => {
      const tiers = 4;
      for (let i = 0; i < tiers; i++) {
        const r = (h * 0.34) * (1 - i * 0.2); const y = h * (0.12 + i * 0.2);
        const c = new T.Mesh(new T.ConeGeometry(r, h * 0.42, 9), std(0x0f2a2a, { flatShading: true }));
        c.position.set(x, y + h * 0.21, z); scene.add(c);
        const s = new T.Mesh(new T.ConeGeometry(r * 0.98, h * 0.08, 9, 1, true), snow);
        s.position.set(x, y + h * 0.04, z); scene.add(s);
      }
    };
    [[-4.8, -0.6, 3.8], [-5.9, 0.8, 3.1], [-4.0, -2.8, 4.4], [4.7, -0.4, 3.8], [5.8, 1.0, 3.0], [3.9, -2.9, 4.2],
      [-7.5, -3, 4.2], [7.6, -3.4, 4.6], [-1.5, -5.5, 4.8], [1.8, -6, 5.2], [-9.5, -7, 5], [9.8, -6.5, 5.2]]
      .forEach(([x, z, h]) => pine(x, z, h));

    // Lamp post with a warm lantern
    const lampX = sx(84); const lampZ = 3.6;
    box(0.07, 1.34, 0.07, std(0x1d2326), lampX, 0.67, lampZ);
    box(0.28, 0.07, 0.28, std(0x1d2326), lampX, 1.66, lampZ);
    box(0.22, 0.3, 0.22, new T.MeshBasicMaterial({ color: 0xffd58a }), lampX, 1.48, lampZ);
    const lampLight = new T.PointLight(0xffc37a, 3, 4, 1.6); lampLight.position.set(lampX, 1.5, lampZ + 0.1); scene.add(lampLight);
    const lampGlow = new T.Sprite(new T.SpriteMaterial({ map: canvasTex(T, 64, 64, glowDraw), color: 0xffcf7a, transparent: true, opacity: 0.55, depthWrite: false, blending: T.AdditiveBlending }));
    lampGlow.scale.set(1.1, 1.1, 1); lampGlow.position.set(lampX, 1.48, lampZ); scene.add(lampGlow);

    // Night light: cool moon from the upper left, soft sky fill, warm spill from the windows
    scene.add(new T.HemisphereLight(0x8fb0c0, 0x223036, 1.15));
    const moon = new T.DirectionalLight(0xcfe2f0, 1.1); moon.position.set(-6, 9, 7); scene.add(moon);
    for (const x of [sx(218), sx(592), sx(392)]) {
      const l = new T.PointLight(0xffb35a, 1.6, 3.2, 1.6); l.position.set(x, 1.0, WALL_Z + 0.9); scene.add(l);
    }
    return scene;
  }

  // ---------- Mounting ----------
  const BASE_YAW = -0.3;  // radians; looking slightly from the left so both front and side show
  const BASE_PITCH = 0.16;
  const GLOWS = 7;        // soft colored lights along the eave

  function mount(container, opts = {}) {
    const T = window.THREE;
    const count = opts.count || 25;
    const points = spread(RUN, count);
    let mode = opts.mode || 'fixed';
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = T.SRGBColorSpace;
    const canvas = renderer.domElement;
    canvas.className = 'house-3d';
    // three.js sets display: block on the canvas itself, which would beat the stylesheet that hides
    // it in Grid view and with My House. Leave showing and hiding to the stylesheet.
    canvas.style.display = '';
    canvas.setAttribute('aria-hidden', 'true');
    container.prepend(canvas);

    const scene = build(T);
    const camera = new T.PerspectiveCamera(30, 1000 / 640, 0.1, 80);
    const target = new T.Vector3(0.05, 1.55, 0.6);
    const DIST = 12.4;

    const glows = [];
    const glowAt = spread(RUN, GLOWS);
    for (const p of glowAt) {
      const l = new T.PointLight(0xffffff, 0, 2.6, 1.4);
      l.position.set(p[0], p[1] + 0.1, p[2] + 0.35);
      scene.add(l); glows.push(l);
    }

    let yaw = BASE_YAW; let pitch = BASE_PITCH; let wantYaw = yaw; let wantPitch = pitch;
    let dragging = null;
    const onDown = (e) => {
      if (mode !== 'drag') return;
      dragging = { x: e.clientX, y: e.clientY, yaw: wantYaw, pitch: wantPitch };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e) => {
      if (!dragging) return;
      const w = canvas.clientWidth || 1;
      wantYaw = Math.max(-0.75, Math.min(0.75, dragging.yaw - ((e.clientX - dragging.x) / w) * 1.6));
      wantPitch = Math.max(0.04, Math.min(0.42, dragging.pitch + ((e.clientY - dragging.y) / w) * 0.8));
    };
    const onUp = () => { dragging = null; };
    const onDbl = () => { wantYaw = BASE_YAW; wantPitch = BASE_PITCH; };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('dblclick', onDbl);

    let lastW = 0; let lastH = 0;
    function resize() {
      const w = container.clientWidth; const h = container.clientHeight;
      if (!w || !h || (opts.active && !opts.active())) return;
      lastW = w; lastH = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    const ro = new ResizeObserver(resize); ro.observe(container);
    let visible = true;
    const io = new IntersectionObserver((es) => { visible = es[0].isIntersecting; }); io.observe(container);

    const v = new T.Vector3();
    let raf = 0;
    const start = performance.now();
    function tick(now) {
      raf = requestAnimationFrame(tick);
      if (!visible || !container.clientWidth || (opts.active && !opts.active())) return;
      if (container.clientWidth !== lastW || container.clientHeight !== lastH) resize();
      const t = (now - start) / 1000;
      if (reduceMotion && mode === 'sway') { wantYaw = BASE_YAW; wantPitch = BASE_PITCH; }
      else if (mode === 'sway') { wantYaw = BASE_YAW + 0.26 * Math.sin(t * (Math.PI * 2) / 16); wantPitch = BASE_PITCH + 0.03 * Math.sin(t * (Math.PI * 2) / 23); }
      else if (mode === 'fixed') { wantYaw = BASE_YAW; wantPitch = BASE_PITCH; }
      yaw += (wantYaw - yaw) * 0.12; pitch += (wantPitch - pitch) * 0.12;
      camera.position.set(
        target.x + DIST * Math.sin(yaw) * Math.cos(pitch),
        target.y + DIST * Math.sin(pitch),
        target.z + DIST * Math.cos(yaw) * Math.cos(pitch),
      );
      camera.lookAt(target);
      camera.updateMatrixWorld();
      renderer.render(scene, camera);
      if (opts.onPlace) {
        opts.onPlace(points.map((p) => {
          v.set(p[0], p[1], p[2]).project(camera);
          return [(v.x + 1) * 50, (1 - v.y) * 50];
        }));
      }
    }
    resize();
    raf = requestAnimationFrame(tick);

    const tmp = new T.Color();
    return {
      // colors: [[css color, level 0..1], ...] for every light (same order as the bulbs)
      setGlow(colors) {
        const per = colors.length / GLOWS;
        glows.forEach((l, g) => {
          let r = 0; let gg = 0; let b = 0; let lv = 0;
          for (let i = Math.floor(g * per); i < Math.floor((g + 1) * per); i++) {
            const [c, level] = colors[i] || ['#000', 0];
            if (level <= 0.02) continue;
            tmp.setStyle(c);
            r += tmp.r * level; gg += tmp.g * level; b += tmp.b * level; lv += level;
          }
          if (lv > 0) l.color.setRGB(r / lv, gg / lv, b / lv);
          l.intensity = 2.2 * (lv / Math.max(1, Math.ceil(per)));
        });
      },
      setMode(m) { mode = m; },
      resize,
      destroy() {
        cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
        renderer.dispose(); canvas.remove();
      },
    };
  }

  // Mount once three.js has loaded (the page loads it as a module, which runs after classic scripts).
  function whenReady(fn) {
    if (window.THREE) fn();
    else window.addEventListener('three-ready', fn, { once: true });
  }

  window.House3D = { mount, whenReady, RUN_POINTS: spread(RUN, 25) };
})();
