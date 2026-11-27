// /api/devices: a signed-in user's WLED controllers, their strips, and light settings.
const express = require('express');
const q = require('./db');
const wled = require('./wled');
const discovery = require('./discovery');
const controllerSetup = require('./controllerSetup');
const schedule = require('./schedule');
const timezones = require('./timezones');

const router = express.Router();

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  next();
});

// Finds WLED controllers on the local network. Marks ones this user already added.
router.get('/discover', async (req, res) => {
  const { controllers, notResponding, searched } = await discovery.discover({ scan: req.query.scan !== '0' });
  const mine = q.listDevices(req.user.id);
  res.json({
    controllers: controllers.map((d) => {
      const existing = mine.find((m) => (d.mac && m.mac === d.mac) || m.host === d.host);
      return { ...d, addedAs: existing ? { id: existing.id, name: existing.name } : null };
    }),
    notResponding,
    searched,
  });
});

// What "Set up controller" writes, for the Setup tab to show before writing.
router.get('/setup-profile', (req, res) => {
  res.json({ pins: controllerSetup.PROFILE.pins, summary: controllerSetup.PROFILE_SUMMARY });
});

// Loads the device for :id if it belongs to the signed-in user.
router.param('id', (req, res, next, id) => {
  req.device = q.findDevice(Number(id), req.user.id);
  if (!req.device) return res.status(404).json({ error: 'Device not found.' });
  next();
});

// :strip is "all" or a strip number from 1 to the device's strip count.
router.param('strip', (req, res, next, strip) => {
  if (strip === 'all') {
    req.stripNumbers = req.device.stripLengths.map((_, i) => i + 1);
    req.allStrips = true;
    return next();
  }
  const n = Number(strip);
  if (!Number.isInteger(n) || n < 1 || n > req.device.stripCount) {
    return res.status(404).json({ error: 'Strip not found.' });
  }
  req.stripNumbers = [n];
  next();
});

// Validates the device form: name, host, stripLengths, and optional mdns / mac from discovery.
function readDeviceBody(body = {}) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const host = typeof body.host === 'string' ? body.host.trim() : '';
  const stripLengths = Array.isArray(body.stripLengths) ? body.stripLengths.map(Number) : [300];
  const mdns = typeof body.mdns === 'string' && /^[a-z0-9-]{1,32}$/i.test(body.mdns) ? body.mdns.toLowerCase() : null;
  const mac = discovery.normalizeMac(body.mac);
  if (!name || name.length > 40) throw new Error('Name must be 1–40 characters.');
  if (!wled.isLocalHost(host)) throw new Error('Enter the controller\'s local IP address (e.g. 192.168.1.50) or a .local name.');
  if (stripLengths.length < 1 || stripLengths.length > wled.MAX_STRIPS) {
    throw new Error(`Add between 1 and ${wled.MAX_STRIPS} strips.`);
  }
  stripLengths.forEach((len, i) => {
    if (!Number.isInteger(len) || len < 1 || len > wled.MAX_STRIP_LENGTH) {
      throw new Error(`Strip ${i + 1}: lights must be a whole number from 1 to ${wled.MAX_STRIP_LENGTH}.`);
    }
  });
  if (mac && mac.length !== 12) throw new Error('Invalid MAC address.');
  return { name, host, stripLengths, mdns, mac };
}

router.get('/', (req, res) => {
  res.json(q.listDevices(req.user.id));
});

router.post('/', (req, res) => {
  let fields;
  try { fields = readDeviceBody(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (fields.mac && q.findDevicesByMac.get(req.user.id, fields.mac)) {
    return res.status(409).json({ error: 'You already added this controller.' });
  }
  const id = q.saveDevice({ userId: req.user.id, ...fields });
  res.status(201).json(q.findDevice(id, req.user.id));
});

router.put('/:id', (req, res) => {
  let fields;
  try { fields = readDeviceBody(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  // Keep the MAC / mDNS name learned from discovery unless the form sends new ones.
  fields.mac = fields.mac || req.device.mac;
  fields.mdns = fields.mdns || req.device.mdns;
  q.saveDevice({ id: req.device.id, userId: req.user.id, ...fields });
  res.json(q.findDevice(req.device.id, req.user.id));
});

router.delete('/:id', (req, res) => {
  q.deleteDevice.run(req.device.id, req.user.id);
  res.json({ ok: true });
});

// Saved settings for a strip (for "all", strip 1's settings), or defaults.
router.get('/:id/strips/:strip/settings', (req, res) => {
  const row = q.getStripSettings.get(req.device.id, req.stripNumbers[0]);
  res.json({
    settings: { ...wled.DEFAULT_SETTINGS, ...(row ? JSON.parse(row.settings) : {}) }, // fills newer fields
    savedAt: row ? row.updated_at : null,
  });
});

router.put('/:id/strips/:strip/settings', (req, res) => {
  let settings;
  try { settings = wled.validateSettings(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  const json = JSON.stringify(settings);
  q.db.transaction(() => {
    for (const n of req.stripNumbers) q.saveStripSettings.run(json, req.device.id, n);
  })();
  res.json({ settings, savedAt: q.getStripSettings.get(req.device.id, req.stripNumbers[0]).updated_at });
});

// Sends the given settings to the strip(s) on the WLED controller (doesn't save them).
// If the controller can't be reached and we know its MAC address, look for it on the network:
// routers sometimes give devices a new IP address. If found, remember the new address and retry.
router.post('/:id/strips/:strip/apply', async (req, res) => {
  let settings;
  try { settings = wled.validateSettings(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  const strips = req.stripNumbers.map((number) => ({ number, settings }));
  const options = { removeExtraSegments: req.allStrips };
  const device = req.device;

  try {
    const { warning } = await wled.applyToDevice(device, strips, options);
    return res.json({ ok: true, warning });
  } catch (e) {
    if (!(e instanceof wled.DeviceUnreachableError) || !device.mac) {
      return res.status(502).json({ error: `Couldn't apply to ${device.name} (${device.host}): ${e.message.replace(/\.$/, '')}.` });
    }
    const found = await discovery.findByMac(device.mac);
    if (!found || found.host === device.host) {
      return res.status(502).json({
        error: `Couldn't reach ${device.name} (${device.host}): ${e.message}, and it wasn't found elsewhere on the network. ` +
          'Check that it is powered on and that this computer is on the same Wi-Fi.',
      });
    }
    q.updateHost.run(found.host, device.id);
    try {
      const { warning } = await wled.applyToDevice({ ...device, host: found.host }, strips, options);
      return res.json({ ok: true, movedTo: found.host, warning });
    } catch (e2) {
      return res.status(502).json({ error: `Found ${device.name} at its new address ${found.host}, but couldn't apply: ${e2.message}.` });
    }
  }
});

// Runs fn(device) against the controller. If it can't be reached and we know its MAC address,
// looks for it on the network (the router may have given it a new IP address), remembers the
// new address and runs fn again. Returns { result, movedTo }.
async function withController(device, fn) {
  try {
    return { result: await fn(device) };
  } catch (e) {
    if (!(e instanceof wled.DeviceUnreachableError) || !device.mac) throw e;
    const found = await discovery.findByMac(device.mac);
    if (!found || found.host === device.host) throw e;
    q.updateHost.run(found.host, device.id);
    return { result: await fn({ ...device, host: found.host }), movedTo: found.host };
  }
}

const controllerError = (device, e, doing) => {
  const where = e instanceof wled.DeviceUnreachableError
    ? ' Check that it is powered on and on the same Wi-Fi as this computer.' : '';
  return `Couldn't ${doing} ${device.name} (${device.host}): ${e.message.replace(/\.$/, '')}.${where}`;
};

// ---------- Dashboard ----------
// What the controller reports right now: on/off, brightness, its clock, firmware, Wi-Fi signal.
router.get('/:id/status', async (req, res) => {
  try {
    const { result, movedTo } = await withController(req.device, async (d) => {
      const info = await wled.request(d.host, '/json/info');
      const state = await wled.request(d.host, '/json/state');
      return { info, state };
    });
    const { info, state } = result;
    res.json({
      online: true,
      movedTo,
      on: Boolean(state.on),
      brightness: Number.isInteger(state.bri) ? state.bri : null,
      name: info.name || null,
      version: info.ver || null,
      ledCount: info.leds?.count ?? null,
      time: info.time || null,       // the controller's clock, e.g. "2026-11-20, 18:05:09"
      signal: info.wifi?.signal ?? null, // percent
    });
  } catch (e) {
    res.json({ online: false, error: controllerError(req.device, e, 'reach') });
  }
});

// Turns the lights on or off.
router.post('/:id/power', async (req, res) => {
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'Send { "on": true } or { "on": false }.' });
  try {
    const { result, movedTo } = await withController(req.device,
      (d) => wled.request(d.host, '/json/state', { on: req.body.on, v: true })); // v: reply with the new state
    res.json({ ok: true, on: typeof result.on === 'boolean' ? result.on : req.body.on, movedTo });
  } catch (e) {
    res.status(502).json({ error: controllerError(req.device, e, `turn ${req.body.on ? 'on' : 'off'}`) });
  }
});

// ---------- Schedule ----------
const scheduleJson = (row) => row && {
  enabled: Boolean(row.enabled), start: row.start_time, end: row.end_time, days: row.days,
  timeZone: row.time_zone, syncedAt: row.synced_at, updatedAt: row.updated_at,
};

// How the app would set the controller's clock for a time zone (for the Dashboard to show).
router.get('/time-zone', (req, res) => {
  const name = String(req.query.name || '');
  if (!timezones.isValidZone(name)) return res.status(400).json({ error: 'Unknown time zone.' });
  const { label, exact } = timezones.toWled(name);
  res.json({ name, label, exact });
});

router.get('/:id/schedule', (req, res) => {
  res.json({ schedule: scheduleJson(q.getSchedule.get(req.device.id)) });
});

// Saves the schedule, then writes it to the controller and checks it there.
router.put('/:id/schedule', async (req, res) => {
  let s;
  try { s = schedule.validateSchedule(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  q.saveSchedule.run({ deviceId: req.device.id, ...s, enabled: s.enabled ? 1 : 0 });
  try {
    const { result, movedTo } = await withController(req.device, (d) => schedule.syncSchedule(d, s));
    if (result.verified) q.markScheduleSynced.run(req.device.id);
    res.json({ ...result, movedTo, schedule: scheduleJson(q.getSchedule.get(req.device.id)) });
  } catch (e) {
    res.status(502).json({
      error: `${controllerError(req.device, e, 'send the schedule to')} The schedule is saved in the app: Save again once the controller is reachable.`,
      schedule: scheduleJson(q.getSchedule.get(req.device.id)),
    });
  }
});

// Writes the standard LED setup (setup guide steps 13–23) to the controller, using this
// device's strip lengths, and optionally uploads a presets file (steps 28–31).
router.post('/:id/setup', async (req, res) => {
  const device = req.device;
  let presetsText = null;
  if (req.body?.presets != null) {
    presetsText = String(req.body.presets);
    try {
      const parsed = JSON.parse(presetsText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    } catch {
      return res.status(400).json({ error: 'The presets file is not valid WLED presets JSON.' });
    }
  }
  try {
    const result = await controllerSetup.setupController(device, { presetsText });
    if (result.verified) q.markConfigured.run(JSON.stringify(device.stripLengths), device.id);
    res.json({ ...result, device: q.findDevice(device.id, req.user.id) });
  } catch (e) {
    const where = e instanceof wled.DeviceUnreachableError
      ? ' Check that it is powered on and that this computer is on the same Wi-Fi.' : '';
    res.status(502).json({ error: `Couldn't set up ${device.name} (${device.host}): ${e.message.replace(/\.$/, '')}.${where}` });
  }
});

// Settings changed the time zone: move each enabled schedule that uses another zone to the new
// one and send it to its controller. Returns [{ deviceId, name, ok, message }].
router.resyncSchedules = async (userId, zone) => {
  const results = [];
  for (const row of q.listSchedules.all(userId)) {
    if (row.time_zone === zone) continue;
    q.setScheduleZone.run(zone, row.device_id);
    const device = q.findDevice(row.device_id, userId);
    if (!row.enabled) continue; // nothing on the controller to change; saved for next time
    const s = { enabled: true, start: row.start_time, end: row.end_time, days: row.days, timeZone: zone };
    try {
      const { result } = await withController(device, (d) => schedule.syncSchedule(d, s));
      if (result.verified) q.markScheduleSynced.run(device.id);
      results.push({ deviceId: device.id, name: device.name, ok: result.verified,
        message: result.verified ? 'schedule updated' : 'sent, but the controller didn\'t confirm it' });
    } catch (e) {
      results.push({ deviceId: device.id, name: device.name, ok: false,
        message: `${controllerError(device, e, 'update')} Open the Dashboard and Save the schedule once it's reachable.` });
    }
  }
  return results;
};

module.exports = router;
