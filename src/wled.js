// Talking to WLED controllers through their JSON API (POST http://<host>/json/state).
// Docs: https://kno.wled.ge/interfaces/json-api/

const GRID_SIZE = 25; // 5 x 5 preview = first 25 LEDs on the strip

// App effect name -> WLED effect ID (see wled00/FX.h). "individual" uses per-LED control instead.
const EFFECTS = {
  individual: null, // per-LED colors (seg.i), 25 preview bulbs spread along the strip
  repeated: null,   // per-LED colors (seg.i): a pattern of num_lights_rp colors repeated along the strip
  solid: 0,
  blink: 1,
  twinkle: 17,
  colorful: 34,
  // More built-in effects, offered on the Presets tab (and in Controls)
  breathe: 2,
  wipe: 3,
  rainbow: 9,    // "Rainbow" (rainbow cycle) in WLED's list
  chase: 13,     // "Theater"
  sparkle: 20,
  fireworks: 42,
  fire: 66,      // "Fire 2012"
  meteor: 76,
  candle: 88,
};

const HEX_RE = /^#[0-9a-f]{6}$/i;

const DEFAULT_SETTINGS = {
  effect: 'solid',
  color: '#ffaa33',
  brightness: 200,
  speed: 128,
  pixels: Array(GRID_SIZE).fill('#ffaa33'),
  // Repeated Pattern: the pattern is num_lights_rp lights long; pattern holds up to 10 colors.
  num_lights_rp: 2,
  pattern: ['#ff0000', '#00c853', '#2962ff', '#ffffff', '#ffd600', '#aa00ff', '#ff6d00', '#00e5ff', '#ff4081', '#76ff03'],
};

const RP_OPTIONS = [2, 3, 5, 10]; // allowed values of num_lights_rp
const RP_MAX = 10;

// Returns cleaned settings, or throws an Error with a user-facing message.
function validateSettings(s) {
  if (!s || typeof s !== 'object') throw new Error('Settings are missing.');
  if (!Object.hasOwn(EFFECTS, s.effect)) throw new Error('Unknown effect.');
  if (!HEX_RE.test(s.color)) throw new Error('Color must look like #RRGGBB.');
  const brightness = Number(s.brightness);
  const speed = Number(s.speed);
  if (!Number.isInteger(brightness) || brightness < 1 || brightness > 255) throw new Error('Brightness must be 1–255.');
  if (!Number.isInteger(speed) || speed < 0 || speed > 255) throw new Error('Speed must be 0–255.');
  if (!Array.isArray(s.pixels) || s.pixels.length !== GRID_SIZE || !s.pixels.every((c) => HEX_RE.test(c))) {
    throw new Error(`Individual lights must be ${GRID_SIZE} colors like #RRGGBB.`);
  }
  // Settings saved before Repeated Pattern existed don't have these: use the defaults.
  const numLightsRp = s.num_lights_rp == null ? DEFAULT_SETTINGS.num_lights_rp : Number(s.num_lights_rp);
  if (!RP_OPTIONS.includes(numLightsRp)) throw new Error(`Repeat every must be ${RP_OPTIONS.join(', ')} lights.`);
  const pattern = s.pattern == null ? DEFAULT_SETTINGS.pattern : s.pattern;
  if (!Array.isArray(pattern) || pattern.length !== RP_MAX || !pattern.every((c) => HEX_RE.test(c))) {
    throw new Error(`The pattern must be ${RP_MAX} colors like #RRGGBB.`);
  }
  return {
    effect: s.effect,
    color: s.color.toLowerCase(),
    brightness,
    speed,
    pixels: s.pixels.map((c) => c.toLowerCase()),
    num_lights_rp: numLightsRp,
    pattern: pattern.map((c) => c.toLowerCase()),
  };
}

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// Sanity limits only. The real limit on strips is the controller's own segment limit
// (info.leds.maxseg, usually 16 or 32), which is checked when applying.
const MAX_STRIPS = 256;
const MAX_STRIP_LENGTH = 5000;

// Thrown when the controller can't be reached at all (wrong/changed IP, powered off, timeout).
class DeviceUnreachableError extends Error {}
// Thrown when the controller answered but refused or can't do what was asked.
class DeviceError extends Error {}

// Where each strip starts: strip N begins right after strip N-1 ends.
function stripOffsets(lengths) {
  const offsets = [];
  let total = 0;
  for (const len of lengths) { offsets.push(total); total += len; }
  return offsets;
}

// Spreads the 25 preview colors across a strip of `length` lights as WLED ranges:
// [start, stop, "RRGGBB", ...] (stop is exclusive; indexes are relative to the segment).
// Neighboring bulbs with the same color are merged into one range.
function pixelRanges(pixels, length) {
  const out = [];
  for (let b = 0; b < GRID_SIZE; b++) {
    const start = Math.floor((b * length) / GRID_SIZE);
    const stop = Math.floor(((b + 1) * length) / GRID_SIZE);
    if (stop <= start) continue;
    const hex = pixels[b].slice(1).toUpperCase();
    const n = out.length;
    if (n && out[n - 1] === hex && out[n - 2] === start) out[n - 2] = stop;
    else out.push(start, stop, hex);
  }
  return out;
}

// WLED takes at most ~256 per-LED colors per request: "i": [startIndex, "RRGGBB", "RRGGBB", ...]
// sets consecutive LEDs from startIndex (relative to the segment).
const LED_CHUNK = 256;

// The colors of a strip of `length` lights with the first `n` pattern colors repeated.
function repeatedColors(pattern, n, length) {
  return Array.from({ length }, (_, k) => pattern[k % n].slice(1).toUpperCase());
}

// ---------- Layout: strips and zones as WLED segments ----------
// Zones are ranges of lights in whole-controller numbering (1 to the total, across strips).
// Each zone is one WLED segment; the parts of each strip outside the zones are segments too.
// A piece is { start, stop (exclusive, 0-based light indexes), key: 'strip:N' | 'zone:ID',
// ownerStart, ownerLen } where owner is the whole strip or zone the piece belongs to, so
// per-light colors are worked out along the whole strip and then cut to each piece.
function buildLayout(stripLengths, zones = []) {
  const offsets = stripOffsets(stripLengths);
  const total = stripLengths.reduce((a, b) => a + b, 0);
  const zs = zones
    .map((z) => ({ key: `zone:${z.id}`, a: z.start - 1, b: z.end }))
    .filter((z) => z.a >= 0 && z.b <= total && z.a < z.b)
    .sort((x, y) => x.a - y.a);
  const pieces = zs.map((z) => ({ start: z.a, stop: z.b, key: z.key, ownerStart: z.a, ownerLen: z.b - z.a }));
  stripLengths.forEach((len, i) => {
    const s = offsets[i];
    const e = s + len;
    const piece = (start, stop) => pieces.push({ start, stop, key: `strip:${i + 1}`, ownerStart: s, ownerLen: len });
    let c = s;
    for (const z of zs) {
      if (z.b <= c || z.a >= e) continue;
      if (z.a > c) piece(c, z.a);
      c = Math.max(c, z.b);
    }
    if (c < e) piece(c, e);
  });
  return pieces.sort((x, y) => x.start - y.start);
}

// A short fingerprint of a layout, to know whether the controller has the current one.
const layoutSignature = (layout) => JSON.stringify(layout.map((p) => [p.start, p.stop, p.key]));

// The segment settings for one piece (effect, color, brightness, speed).
function pieceSegment(p, id, s) {
  const seg = { id, start: p.start, stop: p.stop, on: true, bri: s.brightness };
  if (s.effect === 'individual' || s.effect === 'repeated') {
    seg.fx = EFFECTS.solid; // per-LED colors are sent in the following requests
  } else {
    seg.fx = EFFECTS[s.effect];
    seg.frz = false; // un-freeze in case Individual Light was used before
    seg.sx = s.speed;
    seg.col = [hexToRgb(s.color)];
  }
  return seg;
}

// Individual Light colors for one piece: the 25 colors spread along the whole owner, cut to the piece.
function pieceRanges(p, s) {
  const lo = p.start - p.ownerStart;
  const hi = p.stop - p.ownerStart;
  const all = pixelRanges(s.pixels, p.ownerLen);
  const out = [];
  for (let k = 0; k < all.length; k += 3) {
    const a = Math.max(all[k], lo);
    const b = Math.min(all[k + 1], hi);
    if (a < b) out.push(a - lo, b - lo, all[k + 2]);
  }
  return out;
}

// Builds the JSON bodies to POST to /json/state, in order. Every request carries the whole
// layout (each segment's start and stop, and leftover segments deleted), so segment numbers on
// the controller always match the app's layout. Pieces get their settings when they are a
// target, or always when `full` (the layout changed, so every piece is re-sent).
// settingsFor(key) returns the settings for a strip or zone.
// WLED ignores per-LED colors sent in the same request that turns the lights on,
// so Individual Light colors go in a second request.
function buildRequests(layout, settingsFor, { targets = new Set(), full = false, maxSegments = 16 } = {}) {
  const sent = layout.map((p) => (full || targets.has(p.key) ? settingsFor(p.key) : null));
  const segs = layout.map((p, id) => (sent[id] ? pieceSegment(p, id, sent[id]) : { id, start: p.start, stop: p.stop }));
  for (let id = layout.length; id < maxSegments; id++) segs.push({ id, stop: 0 }); // stop: 0 deletes a segment
  const requests = [{ on: true, bri: 255, seg: segs }];

  const individual = layout
    .map((p, id) => (sent[id]?.effect === 'individual' ? { id, i: pieceRanges(p, sent[id]) } : null))
    .filter(Boolean);
  if (individual.length) requests.push({ seg: individual });

  // Repeated Pattern: every light gets its color, in chunks of LED_CHUNK per request.
  layout.forEach((p, id) => {
    const s = sent[id];
    if (s?.effect !== 'repeated') return;
    const colors = repeatedColors(s.pattern, s.num_lights_rp, p.ownerLen).slice(p.start - p.ownerStart, p.stop - p.ownerStart);
    for (let start = 0; start < colors.length; start += LED_CHUNK) {
      requests.push({ seg: [{ id, i: [start, ...colors.slice(start, start + LED_CHUNK)] }] });
    }
  });
  return requests;
}

// Is this /json/info reply from WLED? Official builds say brand "WLED"; installer or vendor builds
// of WLED may use another brand name, so also accept the shape of WLED's info (version + LEDs).
function looksLikeWled(info) {
  if (!info || typeof info !== 'object') return false;
  if (info.brand === 'WLED') return true;
  return typeof info.ver === 'string' && info.leds && typeof info.leds === 'object' && 'count' in info.leds;
}

// Only local-network addresses: an IPv4 address in a private/loopback range,
// a single-word hostname, or a name ending in .local — each with an optional port.
function isLocalHost(host) {
  const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(host || '');
  if (!m) return false;
  const [, name, port] = m;
  if (port && (Number(port) < 1 || Number(port) > 65535)) return false;
  const ip = name.split('.').map(Number);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) {
    if (ip.some((n) => n > 255)) return false;
    return ip[0] === 10 || ip[0] === 127 ||
      (ip[0] === 192 && ip[1] === 168) ||
      (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
      (ip[0] === 169 && ip[1] === 254);
  }
  return /^[a-z0-9-]+$/i.test(name) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(name);
}

async function request(host, path, body) {
  let res;
  try {
    res = await fetch(`http://${host}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    throw new DeviceUnreachableError(e.name === 'TimeoutError' ? 'it didn\'t respond within 5 seconds' : 'it couldn\'t be reached');
  }
  if (!res.ok) throw new DeviceError(`it responded with HTTP ${res.status}`);
  return res.json().catch(() => ({}));
}

// Checks the controller's segment limit, then sends the requests one after another
// (WLED handles sequential calls best). `appliedSignature` is the layout the controller last got
// from the app: if it differs, every strip and zone is re-sent. Returns { warning, signature }.
async function applyToDevice(device, { zones = [], targets = new Set(), settingsFor, appliedSignature = null }) {
  const info = await request(device.host, '/json/info');
  const maxSegments = info?.leds?.maxseg || 16;
  const layout = buildLayout(device.stripLengths, zones);
  if (layout.length > maxSegments) {
    throw new DeviceError(
      `this controller can control at most ${maxSegments} separate sections, but these strips and zones need ` +
      `${layout.length}. Remove a zone, or reduce the number of strips`
    );
  }
  const signature = layoutSignature(layout);
  const full = signature !== appliedSignature;
  for (const body of buildRequests(layout, settingsFor, { targets, full, maxSegments })) {
    await request(device.host, '/json/state', body);
  }
  // Lights beyond the controller's configured LED count are ignored by WLED: tell the user.
  const ledCount = info?.leds?.count;
  const warning = Number.isInteger(ledCount) && ledCount !== device.totalLights
    ? `The app has ${device.totalLights.toLocaleString('en-US')} lights set up, but the controller is configured for ` +
      `${ledCount.toLocaleString('en-US')}. Make them match (Edit here, or LED Preferences in WLED).`
    : null;
  return { warning, signature, layout };
}

module.exports = {
  EFFECTS, DEFAULT_SETTINGS, RP_OPTIONS, MAX_STRIPS, MAX_STRIP_LENGTH, DeviceUnreachableError, DeviceError,
  validateSettings, stripOffsets, pixelRanges, repeatedColors, buildLayout, layoutSignature, buildRequests, isLocalHost, applyToDevice, request, looksLikeWled,
};
