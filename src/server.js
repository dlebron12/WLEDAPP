const path = require('path');
const express = require('express');
const q = require('./db');
const auth = require('./auth');
const devices = require('./devices');
const timezones = require('./timezones');

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const MIN_PASSWORD = 8;

app.use(express.json({ limit: '2mb' })); // presets files can be large
app.use(auth.loadUser);

// ---- Pages ----
app.get('/', (req, res) => {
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
  const { id, username, created_at: createdAt, selected_device_id: selectedDeviceId, theme, time_zone: timeZone } = req.user;
  res.json({ id, username, createdAt, selectedDeviceId, theme, timeZone });
});

// Settings tab. Send theme, or timeZone (null = use the device's own time zone; deviceZone is
// that zone, from the browser), or both. A time zone change moves enabled schedules to the new
// zone and re-sends them to their controllers; the response lists how each went.
const THEMES = ['auto', 'light', 'dark'];
app.put('/api/me/settings', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const body = req.body || {};
  const theme = 'theme' in body ? body.theme : req.user.theme;
  const changingZone = 'timeZone' in body;
  const timeZone = changingZone ? body.timeZone : req.user.time_zone;
  if (!THEMES.includes(theme)) return res.status(400).json({ error: 'Choose Automatic, Light or Dark.' });
  if (timeZone !== null && !timezones.isValidZone(timeZone)) return res.status(400).json({ error: 'Choose a time zone.' });
  if (changingZone && !timezones.isValidZone(body.deviceZone)) return res.status(400).json({ error: 'This device\'s time zone is missing.' });
  q.saveUserSettings.run(theme, timeZone, req.user.id);
  const schedules = changingZone ? await devices.resyncSchedules(req.user.id, timeZone || body.deviceZone) : [];
  res.json({ theme, timeZone, schedules });
});

// Remembers which controller the user picked on the Controls tab.
app.put('/api/me/selected-device', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const deviceId = Number(req.body?.deviceId);
  if (!q.findDevice(deviceId, req.user.id)) return res.status(404).json({ error: 'Device not found.' });
  q.setSelectedDevice.run(deviceId, req.user.id);
  res.json({ selectedDeviceId: deviceId });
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
