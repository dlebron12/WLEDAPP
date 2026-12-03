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

// Each controller can be added once per account: no two with the same MAC address or the same
// IP address / .local name. Returns an error message, or null.
function duplicateError(userId, { mac, host }, exceptId = null) {
  if (mac && q.findDevicesByMac.all(userId, mac).some((d) => d.id !== exceptId)) return 'You already added this controller.';
  const sameHost = q.findDevicesByHost.all(userId, host).find((d) => d.id !== exceptId);
  if (sameHost) return `"${sameHost.name}" already uses the address ${host}.`;
  return null;
}

router.get('/', (req, res) => {
  res.json(q.listDevices(req.user.id));
});

router.post('/', (req, res) => {
  let fields;
  try { fields = readDeviceBody(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  const dup = duplicateError(req.user.id, fields);
  if (dup) return res.status(409).json({ error: dup });
  const id = q.saveDevice({ userId: req.user.id, ...fields });
  res.status(201).json(q.findDevice(id, req.user.id));
});

router.put('/:id', (req, res) => {
  let fields;
  try { fields = readDeviceBody(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  const total = fields.stripLengths.reduce((a, b) => a + b, 0);
  const outside = req.device.zones.find((z) => z.end > total);
  if (outside) {
    return res.status(400).json({ error: `Zone "${outside.name}" uses lights ${outside.start}–${outside.end}, beyond the new total of ` +
      `${total.toLocaleString('en-US')} lights. Change or delete that zone on Controls first.` });
  }
  // Keep the MAC / mDNS name learned from discovery unless the form sends new ones.
  fields.mac = fields.mac || req.device.mac;
  fields.mdns = fields.mdns || req.device.mdns;
  const dup = duplicateError(req.user.id, fields, req.device.id);
  if (dup) return res.status(409).json({ error: dup });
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

// ---------- Sending looks to the controller ----------
// The saved look of every strip and zone (defaults where nothing is saved yet).
function savedLooks(device) {
  const looks = new Map();
  for (const r of q.listStripSettings.all(device.id)) if (r.settings) looks.set(`strip:${r.strip_number}`, JSON.parse(r.settings));
  for (const r of q.listZoneSettings.all(device.id)) if (r.settings) looks.set(`zone:${r.id}`, JSON.parse(r.settings));
  return (key) => ({ ...wled.DEFAULT_SETTINGS, ...(looks.get(key) || {}) });
}

// Sends `settings` to the target strips / zones (keys like 'strip:1', 'zone:4'); everything else
// keeps its look, or gets its saved look if the layout changed. Remembers the layout sent.
async function sendLooks(device, targets, settings, { skipSchedules = false } = {}) {
  const saved = savedLooks(device);
  const { result, movedTo } = await withController(device, (d) => wled.applyToDevice(d, {
    zones: device.zones,
    targets: new Set(targets),
    settingsFor: (key) => (targets.includes(key) && settings ? settings : saved(key)),
    appliedSignature: device.appliedLayout,
  }));
  q.setAppliedLayout.run(result.signature, device.id);
  // Segment numbers changed: zone schedules must point at the new ones.
  if (!skipSchedules && result.signature !== device.appliedLayout) {
    const rows = listSchedules(device);
    if (rows.some((s) => s.enabled && s.zones)) {
      const fresh = { ...device, appliedLayout: result.signature, host: movedTo || device.host };
      try {
        const r = await syncDeviceSchedules(fresh, rows, rows[0].timeZone);
        if (r.result.verified) q.markSchedulesSynced.run(device.id); else q.markSchedulesUnsynced.run(device.id);
      } catch { q.markSchedulesUnsynced.run(device.id); }
    }
  }
  return { warning: result.warning, layout: result.layout, movedTo };
}

const applyError = (device, e) => {
  const where = e instanceof wled.DeviceUnreachableError
    ? ' Check that it is powered on and that this computer is on the same Wi-Fi.' : '';
  return `Couldn't apply to ${device.name} (${device.host}): ${e.message.replace(/\.$/, '')}.${where}`;
};

// Sends the given settings to the strip(s) on the WLED controller (doesn't save them).
// "all" means every strip (zones keep their own looks). If the controller can't be reached,
// withController looks for it by MAC address (the router may have given it a new IP address).
router.post('/:id/strips/:strip/apply', async (req, res) => {
  let settings;
  try { settings = wled.validateSettings(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  try {
    const { warning, movedTo } = await sendLooks(req.device, req.stripNumbers.map((n) => `strip:${n}`), settings);
    res.json({ ok: true, warning, movedTo });
  } catch (e) {
    res.status(502).json({ error: applyError(req.device, e) });
  }
});

// ---------- Zones ----------
// A zone is a range of lights, numbered across the whole controller (1 to the total).
const MAX_ZONES = 30;

router.param('zone', (req, res, next, zone) => {
  req.zone = q.findZone.get(Number(zone), req.device.id);
  if (!req.zone) return res.status(404).json({ error: 'Zone not found.' });
  next();
});

function readZone(body, device, exceptId = null) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const start = Number(body?.start);
  const end = Number(body?.end);
  const total = device.totalLights;
  if (!name || name.length > 30) throw new Error('Give the zone a name of 1–30 characters.');
  if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error('Enter the first and last light as whole numbers.');
  if (start < 1 || end > total) throw new Error(`Lights go from 1 to ${total.toLocaleString('en-US')} on this controller.`);
  if (start > end) throw new Error('The first light must come before the last light.');
  const clash = device.zones.find((z) => z.id !== exceptId && start <= z.end && end >= z.start);
  if (clash) throw new Error(`That overlaps "${clash.name}" (lights ${clash.start}–${clash.end}). Zones can't share lights.`);
  if (device.zones.some((z) => z.id !== exceptId && z.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`There's already a zone called "${name}".`);
  }
  return { name, start, end };
}

const zoneJson = (zone) => ({ id: zone.id, name: zone.name, start: zone.start_light, end: zone.end_light, hasLook: Boolean(zone.settings) });

router.post('/:id/zones', (req, res) => {
  if (req.device.zones.length >= MAX_ZONES) return res.status(400).json({ error: `A controller can have up to ${MAX_ZONES} zones.` });
  let z;
  try { z = readZone(req.body, req.device); } catch (e) { return res.status(400).json({ error: e.message }); }
  const { lastInsertRowid } = q.insertZone.run(req.device.id, z.name, z.start, z.end);
  res.status(201).json(zoneJson(q.findZone.get(lastInsertRowid, req.device.id)));
});

router.put('/:id/zones/:zone', (req, res) => {
  let z;
  try { z = readZone(req.body, req.device, req.zone.id); } catch (e) { return res.status(400).json({ error: e.message }); }
  q.updateZone.run(z.name, z.start, z.end, req.zone.id, req.device.id);
  res.json(zoneJson(q.findZone.get(req.zone.id, req.device.id)));
});

router.delete('/:id/zones/:zone', (req, res) => {
  q.deleteZone.run(req.zone.id, req.device.id);
  res.json({ ok: true });
});

router.get('/:id/zones/:zone/settings', (req, res) => {
  res.json({
    settings: { ...wled.DEFAULT_SETTINGS, ...(req.zone.settings ? JSON.parse(req.zone.settings) : {}) },
    savedAt: req.zone.settings ? req.zone.updated_at : null,
  });
});

router.put('/:id/zones/:zone/settings', (req, res) => {
  let settings;
  try { settings = wled.validateSettings(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  q.saveZoneSettings.run(JSON.stringify(settings), req.zone.id);
  res.json({ settings, savedAt: q.findZone.get(req.zone.id, req.device.id).updated_at });
});

router.post('/:id/zones/:zone/apply', async (req, res) => {
  let settings;
  try { settings = wled.validateSettings(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  try {
    const { warning, movedTo } = await sendLooks(req.device, [`zone:${req.zone.id}`], settings);
    res.json({ ok: true, warning, movedTo });
  } catch (e) {
    res.status(502).json({ error: applyError(req.device, e) });
  }
});

// Turns one zone's lights on or off. If the controller doesn't have the current layout yet
// (zones added or changed since the last Apply), it is sent first, with everything's saved look.
router.post('/:id/zones/:zone/power', async (req, res) => {
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'Send { "on": true } or { "on": false }.' });
  const device = req.device;
  try {
    let layout = wled.buildLayout(device.stripLengths, device.zones);
    let movedTo;
    if (wled.layoutSignature(layout) !== device.appliedLayout) ({ layout, movedTo } = await sendLooks(device, [], null));
    const segId = layout.findIndex((p) => p.key === `zone:${req.zone.id}`);
    // The whole controller must be on for a zone to show.
    const body = { seg: [{ id: segId, on: req.body.on }] };
    if (req.body.on) body.on = true;
    await wled.request(movedTo || device.host, '/json/state', body);
    res.json({ ok: true, on: req.body.on, movedTo });
  } catch (e) {
    res.status(502).json({ error: controllerError(device, e, `turn ${req.body.on ? 'on' : 'off'} "${req.zone.name}" on`) });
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
    const layout = wled.buildLayout(req.device.stripLengths, req.device.zones);
    const current = wled.layoutSignature(layout) === req.device.appliedLayout;
    const segs = Array.isArray(state.seg) ? state.seg : [];
    const zones = req.device.zones.map((z) => {
      const seg = segs.find((sg) => sg.id === layout.findIndex((p) => p.key === `zone:${z.id}`));
      // null = the controller doesn't have this zone yet (Apply on Controls, or switch it on here)
      return { id: z.id, on: current && seg ? Boolean(seg.on) && Boolean(state.on) : null };
    });
    res.json({
      zones,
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

// ---------- Schedules ----------
// A controller can have several named schedules. Every change re-sends all of them, since
// they share the controller's timers and clock.
const scheduleJson = (row) => row && {
  id: row.id, name: row.name, enabled: Boolean(row.enabled), allDay: Boolean(row.all_day), start: row.start_time, end: row.end_time,
  days: row.days, timeZone: row.time_zone, zones: row.zones ? JSON.parse(row.zones) : null,
  syncedAt: row.synced_at, updatedAt: row.updated_at,
};
const scheduleRow = (s) => ({ ...s, enabled: s.enabled ? 1 : 0, allDay: s.allDay ? 1 : 0, zones: s.zones ? JSON.stringify(s.zones) : null });

// Zone ids must be this controller's zones.
function checkScheduleZones(s, device) {
  if (s.zones && !s.zones.every((id) => device.zones.some((z) => z.id === id))) throw new Error('That zone no longer exists.');
  return s;
}

// Writes the controller's schedules. Zone schedules switch segments by number, so the
// controller first gets the current zones layout if it doesn't have it. Returns { result, movedTo }.
async function syncDeviceSchedules(device, rows, timeZone) {
  let layout = wled.buildLayout(device.stripLengths, device.zones);
  let movedTo;
  if (rows.some((s) => s.enabled && s.zones) && wled.layoutSignature(layout) !== device.appliedLayout) {
    ({ layout, movedTo } = await sendLooks(device, [], null, { skipSchedules: true }));
  }
  const segIdFor = (zoneId) => {
    const i = layout.findIndex((p) => p.key === `zone:${zoneId}`);
    return i >= 0 ? i : undefined;
  };
  const target = movedTo ? { ...device, host: movedTo } : device;
  const r = await withController(target, (d) => schedule.syncSchedules(d, rows, timeZone, segIdFor));
  return { result: r.result, movedTo: r.movedTo || movedTo };
}
const listSchedules = (device) => q.listSchedules.all(device.id).map(scheduleJson);

router.param('schedule', (req, res, next, id) => {
  req.schedule = q.findSchedule.get(Number(id), req.device.id);
  if (!req.schedule) return res.status(404).json({ error: 'Schedule not found.' });
  next();
});

// How the app would set the controller's clock for a time zone (for the Dashboard to show).
router.get('/time-zone', (req, res) => {
  const name = String(req.query.name || '');
  if (!timezones.isValidZone(name)) return res.status(400).json({ error: 'Unknown time zone.' });
  const { label, exact } = timezones.toWled(name);
  res.json({ name, label, exact });
});

router.get('/:id/schedules', (req, res) => {
  res.json({ schedules: listSchedules(req.device) });
});

// Sends every schedule of the controller and answers with the list. savedId = the schedule
// just created or changed (null after a delete).
async function sendSchedules(req, res, savedId, timeZone) {
  const device = req.device;
  if (timeZone) q.setScheduleZone.run(timeZone, device.id);
  q.markSchedulesUnsynced.run(device.id);
  const rows = listSchedules(device);
  const zoneName = timeZone || rows[0]?.timeZone;
  if (!zoneName) return res.json({ verified: true, schedules: rows, savedId }); // nothing left to run
  try {
    const { result, movedTo } = await syncDeviceSchedules(device, rows, zoneName);
    if (result.verified) q.markSchedulesSynced.run(device.id);
    res.json({ ...result, movedTo, savedId, schedules: listSchedules(device) });
  } catch (e) {
    res.status(502).json({
      error: `${controllerError(device, e, 'send the schedules to')} They're saved in the app: tap **Save schedule** again once the controller is reachable.`,
      savedId, schedules: listSchedules(device),
    });
  }
}

router.post('/:id/schedules', async (req, res) => {
  if (q.listSchedules.all(req.device.id).length >= schedule.MAX_SCHEDULES) {
    return res.status(400).json({ error: `A controller can have up to ${schedule.MAX_SCHEDULES} schedules.` });
  }
  let s;
  try { s = checkScheduleZones(schedule.validateSchedule(req.body), req.device); } catch (e) { return res.status(400).json({ error: e.message }); }
  const { lastInsertRowid } = q.insertSchedule.run({ deviceId: req.device.id, ...scheduleRow(s) });
  await sendSchedules(req, res, Number(lastInsertRowid), s.timeZone);
});

router.put('/:id/schedules/:schedule', async (req, res) => {
  let s;
  try { s = checkScheduleZones(schedule.validateSchedule(req.body), req.device); } catch (e) { return res.status(400).json({ error: e.message }); }
  q.updateSchedule.run({ id: req.schedule.id, deviceId: req.device.id, ...scheduleRow(s) });
  await sendSchedules(req, res, req.schedule.id, s.timeZone);
});

router.delete('/:id/schedules/:schedule', async (req, res) => {
  q.deleteSchedule.run(req.schedule.id, req.device.id);
  // Last one gone: still clear its timers from the controller, using the zone it had.
  if (!q.listSchedules.all(req.device.id).length) {
    try {
      await withController(req.device, (d) => schedule.syncSchedules(d, [], req.schedule.time_zone));
    } catch (e) {
      return res.status(502).json({ error: `${controllerError(req.device, e, 'remove the schedule from')}`, schedules: [] });
    }
    return res.json({ verified: true, schedules: [] });
  }
  await sendSchedules(req, res, null, null);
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

module.exports = router;
