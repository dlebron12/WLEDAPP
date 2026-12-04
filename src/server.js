const path = require('path');
const fs = require('fs');
const express = require('express');
const q = require('./db');
const auth = require('./auth');
const devices = require('./devices');
const wled = require('./wled');

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const MIN_PASSWORD = 8;

app.use(express.json({ limit: '2mb' })); // presets files can be large
app.use(auth.loadUser);

// ---- Pages ----
// Welcome page (logo, slogan, Get Started) → sign-in page → the app.
app.get('/', (req, res) => {
  if (req.user) return res.redirect('/home');
  res.sendFile(path.join(PUBLIC, 'welcome.html'));
});

app.get('/signin', (req, res) => {
  if (req.user) return res.redirect('/home');
  res.sendFile(path.join(PUBLIC, 'index.html'));
});

app.get('/home', (req, res) => {
  if (!req.user) return res.redirect('/');
  res.sendFile(path.join(PUBLIC, 'home.html'));
});

app.use(express.static(PUBLIC, { index: false }));

// ---- API ----
app.post('/api/signup', (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 3–32 characters: letters, numbers, _ . -' });
  }
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters.` });
  }
  if (q.findUserByUsername.get(username)) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }
  const { lastInsertRowid } = q.insertUser.run(username, auth.hashPassword(password));
  q.setOnboardingStep.run(1, lastInsertRowid); // new accounts start the getting-started guide
  auth.createSession(res, lastInsertRowid);
  res.status(201).json({ username });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Username and password are required.' });
  }
  const user = q.findUserByUsername.get(username);
  const ok = auth.verifyPassword(password, user ? user.password_hash : auth.DUMMY_HASH);
  if (!user || !ok) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }
  auth.createSession(res, user.id);
  res.json({ username: user.username });
});

app.post('/api/logout', (req, res) => {
  auth.destroySession(req, res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const { id, username, created_at: createdAt, selected_device_id: selectedDeviceId, theme } = req.user;
  res.json({
    id, username, createdAt, selectedDeviceId, theme, onboardingStep: req.user.onboarding_step, house: houseJson(req.user),
    favoritePresets: favoritePresets(req.user.id),
  });
});

// ---------- Getting-started guide ----------
// step: 1–4 = the step being shown, null = finished or skipped.
app.put('/api/me/onboarding', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const step = req.body?.step ?? null;
  if (step !== null && !(Number.isInteger(step) && step >= 1 && step <= 4)) return res.status(400).json({ error: 'Invalid step.' });
  q.setOnboardingStep.run(step, req.user.id);
  res.json({ onboardingStep: step });
});

// ---------- House shown in the preview ----------
// 'brick' = the Brick Home drawing (default); 'mine' = the user's photo with the light lines
// they marked on it (points from 0 to 1 across and down the photo).
function houseJson(user) {
  return {
    type: user.house_type,
    photoUrl: user.house_photo ? `/api/me/house-photo?v=${encodeURIComponent(user.house_photo)}` : null,
    lines: user.house_lines ? JSON.parse(user.house_lines) : [],
  };
}

function readLines(lines) {
  if (!Array.isArray(lines) || lines.length > 12) throw new Error('Mark up to 12 light lines.');
  return lines.map((line) => {
    if (!Array.isArray(line) || line.length < 2 || line.length > 60) throw new Error('Each light line needs 2 to 60 points.');
    return line.map((p) => {
      if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && v >= 0 && v <= 1)) {
        throw new Error('Light line points must be inside the photo.');
      }
      return [Math.round(p[0] * 10000) / 10000, Math.round(p[1] * 10000) / 10000];
    });
  });
}

app.put('/api/me/house', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const type = req.body?.type;
  if (!['brick', 'mine'].includes(type)) return res.status(400).json({ error: 'Choose Brick Home or My House.' });
  let lines = req.user.house_lines ? JSON.parse(req.user.house_lines) : [];
  if (req.body.lines !== undefined) {
    try { lines = readLines(req.body.lines); } catch (e) { return res.status(400).json({ error: e.message }); }
  }
  if (type === 'mine') {
    if (!req.user.house_photo) return res.status(400).json({ error: 'Upload a photo of your house first.' });
    if (!lines.length) return res.status(400).json({ error: 'Mark where your lights are on the photo first.' });
  }
  q.saveHouse.run(type, JSON.stringify(lines), req.user.id);
  res.json({ house: houseJson(q.findUserById.get(req.user.id)) });
});

// The photo arrives as a JPEG: the app shrinks and re-saves it on the phone first (which also
// drops the location and other details stored in the original photo).
const UPLOADS = path.join(q.dataDir, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const MAX_PHOTO = 8 * 1024 * 1024;

app.post('/api/me/house-photo', express.raw({ type: 'image/jpeg', limit: MAX_PHOTO }), (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    return res.status(400).json({ error: 'That file isn\'t a photo the app can use. Choose a JPEG, PNG, HEIC or WebP photo.' });
  }
  const name = `house-${req.user.id}-${Date.now()}.jpg`;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  const old = req.user.house_photo;
  // A new photo means the old light lines no longer match it.
  q.setHousePhoto.run(name, req.user.id);
  q.saveHouse.run(req.user.house_type === 'mine' ? 'brick' : req.user.house_type, '[]', req.user.id);
  if (old && old !== name) fs.rm(path.join(UPLOADS, path.basename(old)), { force: true }, () => {});
  res.status(201).json({ house: houseJson(q.findUserById.get(req.user.id)) });
});

app.get('/api/me/house-photo', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  if (!req.user.house_photo) return res.status(404).json({ error: 'No photo yet.' });
  res.set('Cache-Control', 'private, max-age=31536000, immutable'); // the URL changes with each new photo
  res.sendFile(path.join(UPLOADS, path.basename(req.user.house_photo)));
});

// Settings tab: appearance. 'auto' follows the device's light / dark setting.
const THEMES = ['auto', 'light', 'dark'];
app.put('/api/me/settings', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const theme = req.body?.theme;
  if (!THEMES.includes(theme)) return res.status(400).json({ error: 'Choose Automatic, Light or Dark.' });
  q.saveUserSettings.run(theme, req.user.id);
  res.json({ theme });
});

// Remembers which controller the user picked on the Controls tab.
app.put('/api/me/selected-device', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const deviceId = Number(req.body?.deviceId);
  if (!q.findDevice(deviceId, req.user.id)) return res.status(404).json({ error: 'Device not found.' });
  q.setSelectedDevice.run(deviceId, req.user.id);
  res.json({ selectedDeviceId: deviceId });
});

// ---------- My Presets (bookmarks on the Presets tab) ----------
// Only effects that play on their own can be bookmarked (not Individual Light or Repeated Pattern).
const PRESET_EFFECTS = Object.keys(wled.EFFECTS).filter((e) => wled.EFFECTS[e] !== null);
const favoritePresets = (userId) => q.listFavoritePresets.all(userId).map((r) => r.effect).filter((e) => PRESET_EFFECTS.includes(e));

// { effect: 'candle', saved: true } adds it to My Presets; saved: false removes it.
app.put('/api/me/favorite-presets', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const { effect, saved } = req.body || {};
  if (!PRESET_EFFECTS.includes(effect) || typeof saved !== 'boolean') return res.status(400).json({ error: 'Unknown preset.' });
  if (saved) q.addFavoritePreset.run(req.user.id, effect); else q.removeFavoritePreset.run(req.user.id, effect);
  res.json({ favoritePresets: favoritePresets(req.user.id) });
});

app.use('/api/devices', devices);

// Clean up expired sessions hourly.
setInterval(() => q.deleteExpiredSessions.run(Date.now()), 60 * 60 * 1000).unref();

app.listen(PORT, () => {
  console.log(`Light Ops app running at http://localhost:${PORT}`);
  // Other devices on the same Wi-Fi (e.g. a phone) can open it at this computer's local address.
  const lan = Object.values(require('os').networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
  for (const a of lan) console.log(`On your phone (same Wi-Fi): http://${a.address}:${PORT}`);
});
