// Light schedules, run by the controller itself: WLED's time-controlled presets ("timers").
// The app writes two presets ("Light Ops: lights on" / "lights off") and two timers that trigger
// them, plus the controller's time zone. The controller keeps time over the internet (NTP), so
// the schedule keeps working when this computer is off.
//
// Timers in cfg.json (timers.ins): { en, hour, min, macro (preset id), dow, start: {mon, day}, end: {mon, day} }.
// dow is a bit mask, Monday = bit 0 … Sunday = bit 6 (127 = every day).
// WLED before 16.0 keeps 8 fixed timer slots plus 2 for sunrise / sunset, filled in order
// (an entry with hour 255 jumps to the sunrise / sunset slots), and ignores a timer's "en" unless
// its "dow" changed in the same write. WLED 16+ keeps a list. The code below works with both.
const wled = require('./wled');
const timezones = require('./timezones');

const PRESET_NAMES = { on: 'Light Ops: lights on', off: 'Light Ops: lights off' };
const PRESET_BODIES = { on: { on: true }, off: { on: false } };
const MAX_PRESET_ID = 250;
const LEGACY_REGULAR_SLOTS = 8;
const EVERY_DAY = 127;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ---------- Validation ----------
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const MAX_SCHEDULES = 8;

function validateSchedule(body = {}) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 40) throw new Error('Give the schedule a name (up to 40 characters).');
  const enabled = Boolean(body.enabled);
  // All day: on from midnight to midnight on the chosen days (the times are ignored).
  const allDay = Boolean(body.allDay);
  const start = allDay ? '00:00' : String(body.start || '');
  const end = allDay ? '00:00' : String(body.end || '');
  const days = Number(body.days);
  const timeZone = String(body.timeZone || '');
  if (!TIME.test(start)) throw new Error('Choose a start time.');
  if (!TIME.test(end)) throw new Error('Choose an end time.');
  if (!allDay && start === end) throw new Error('The start and end times must be different.');
  if (!Number.isInteger(days) || days < 1 || days > EVERY_DAY) throw new Error('Choose at least one day.');
  if (!timezones.isValidZone(timeZone)) throw new Error('Choose a time zone.');
  // zones: null = the whole controller; otherwise the ids of the zones it switches.
  let zones = null;
  if (body.zones != null) {
    if (!Array.isArray(body.zones) || !body.zones.length || !body.zones.every((z) => Number.isInteger(z) && z > 0)) {
      throw new Error('Choose at least one zone, or the whole controller.');
    }
    zones = [...new Set(body.zones)];
  }
  return { name, enabled, allDay, start, end, days, timeZone, zones };
}

// Ending at or before the start time means the lights stay on past midnight: they turn off the next day.
const nextDays = (days) => ((days << 1) | (days >> 6)) & EVERY_DAY;
const parseTime = (t) => t.split(':').map(Number);

function timer(time, presetId, days) {
  const [hour, min] = parseTime(time);
  return { en: 1, hour, min, macro: presetId, dow: days, start: { mon: 1, day: 1 }, end: { mon: 12, day: 31 } };
}

// The timers for a schedule: [on, off].
function scheduleTimers(schedule, ids) {
  if (schedule.allDay) {
    // On at midnight of each chosen day; off at midnight only after the last day of a run
    // (chosen days in a row stay on). Every day = always on, so no off timer.
    const offDays = nextDays(schedule.days) & ~schedule.days;
    const timers = [timer('00:00', ids.on, schedule.days)];
    if (offDays) timers.push(timer('00:00', ids.off, offDays));
    return timers;
  }
  const overnight = schedule.end <= schedule.start;
  return [
    timer(schedule.start, ids.on, schedule.days),
    timer(schedule.end, ids.off, overnight ? nextDays(schedule.days) : schedule.days),
  ];
}

// ---------- Presets ----------
// Whole-controller schedules share two presets ("Light Ops: lights on" / "lights off").
// A zone schedule gets its own pair that switches just its zones' segments, named after the
// schedule's id ("Light Ops: schedule 3 on"). Every preset named "Light Ops: …" is the app's.
const APP_PREFIX = 'Light Ops: ';
const zonePresetName = (scheduleId, key) => `${APP_PREFIX}schedule ${scheduleId} ${key}`;

// The presets the schedules need: [{ key, name, body }]. segIds = segment numbers of the zones.
function wantedPresets(zoneSchedules) {
  const list = [
    { key: 'on', name: PRESET_NAMES.on, body: PRESET_BODIES.on },
    { key: 'off', name: PRESET_NAMES.off, body: PRESET_BODIES.off },
  ];
  for (const s of zoneSchedules) {
    // The controller must be on for a zone to show; turning zones off leaves the rest as it is.
    list.push({ key: `${s.id}:on`, name: zonePresetName(s.id, 'on'), body: { on: true, seg: s.segIds.map((id) => ({ id, on: true })) } });
    list.push({ key: `${s.id}:off`, name: zonePresetName(s.id, 'off'), body: { seg: s.segIds.map((id) => ({ id, on: false })) } });
  }
  return list;
}

// Reuses the app's presets (by name) if they exist; otherwise takes the highest free preset
// numbers, so presets made in WLED (which usually start at 1) aren't touched. Returns { key: id }.
function choosePresetIds(presets, wanted = wantedPresets([])) {
  const ids = {};
  const entries = Object.entries(presets || {});
  const used = new Set(entries.map(([n]) => Number(n)).filter((n) => n > 0 && Object.keys(presets[n] || {}).length));
  for (const w of wanted) {
    const found = entries.find(([, p]) => p && p.n === w.name);
    if (found) ids[w.key] = Number(found[0]);
  }
  for (const w of wanted) {
    if (ids[w.key]) continue;
    let id = MAX_PRESET_ID;
    while (id > 0 && (used.has(id) || Object.values(ids).includes(id))) id--;
    if (!id) throw new wled.DeviceError('all of the controller\'s 250 presets are in use. Delete one in WLED and try again');
    ids[w.key] = id;
  }
  return ids;
}

// Preset numbers of every app preset on the controller (including ones no longer needed).
const appPresetIds = (presets) => Object.entries(presets || {})
  .filter(([, p]) => p && typeof p.n === 'string' && p.n.startsWith(APP_PREFIX)).map(([n]) => Number(n));

async function savePresets(host, wanted, ids) {
  for (const w of wanted) {
    // "o" saves exactly these commands as the preset (instead of the controller's current look).
    await wled.request(host, '/json/state', { psave: ids[w.key], n: w.name, o: true, ...w.body });
  }
}

// ---------- Timers ----------
const isLegacy = (info) => Number.parseInt(String(info?.ver || '0'), 10) < 16;
const isSunTimer = (t) => Number(t.hour) >= 254;

// The full timers.ins list to write: the controller's other timers kept as they are, ours
// replaced (or removed when the schedule is off), sunrise / sunset timers last.
function buildTimerList(existing, ourTimers, ourIds, legacy) {
  const ours = (t) => Object.values(ourIds).includes(Number(t.macro));
  // Empty slots (preset 0) are padding from earlier writes on older firmware, not someone's timer.
  const others = (existing || []).filter((t) => !ours(t) && Number(t.macro) > 0);
  const regular = [...others.filter((t) => !isSunTimer(t)), ...ourTimers];
  const sun = others.filter(isSunTimer);
  if (legacy) {
    if (regular.length > LEGACY_REGULAR_SLOTS) {
      throw new wled.DeviceError(`this controller's WLED version has ${LEGACY_REGULAR_SLOTS} timer slots and each active schedule takes 2` +
        `${regular.length > ourTimers.length ? ` (${regular.length - ourTimers.length} are used in WLED)` : ''}. ` +
        'Pause or delete a schedule, or update WLED to 16 or newer, and try again');
    }
    // Fill every slot so leftovers from earlier writes are cleared (preset 0 = unused slot).
    while (regular.length < LEGACY_REGULAR_SLOTS) regular.push({ en: 0, hour: 0, min: 0, macro: 0, dow: EVERY_DAY });
  }
  return [...regular, ...sun];
}

// Writes all of a controller's schedules (the enabled ones become timers) and its time zone,
// then reads them back to check. segIdFor(zoneId) = the zone's segment number on the
// controller (undefined if the zone is gone). Returns { verified, zone: {label, exact}, presetIds }.
async function syncSchedules(device, schedules, timeZone, segIdFor = () => undefined) {
  // A zone schedule whose zones were all deleted has nothing left to switch.
  const resolved = schedules.filter((s) => s.enabled).map((s) => (s.zones
    ? { ...s, segIds: s.zones.map(segIdFor).filter((id) => Number.isInteger(id) && id >= 0) } : s));
  const active = resolved.filter((s) => !s.zones || s.segIds.length);
  const zoneSchedules = active.filter((s) => s.zones);
  const { host } = device;
  const info = await wled.request(host, '/json/info');
  const legacy = isLegacy(info);
  let presets = {};
  try { presets = await wled.request(host, '/presets.json'); } catch (e) {
    if (!(e instanceof wled.DeviceError)) throw e; // no presets file yet (new controller)
  }
  const wanted = wantedPresets(zoneSchedules);
  const ids = choosePresetIds(presets, wanted);
  const zone = timezones.toWled(timeZone);

  if (active.length) await savePresets(host, wanted, ids);

  const cfg = await wled.request(host, '/json/cfg');
  const presetPair = (s) => (s.zones ? { on: ids[`${s.id}:on`], off: ids[`${s.id}:off`] } : ids);
  const ourTimers = active.flatMap((s) => scheduleTimers(s, presetPair(s)));
  // Timers that run any app preset are ours (also those of deleted schedules).
  const ourIds = [...new Set([...Object.values(ids), ...appPresetIds(presets)])];
  const list = buildTimerList(cfg?.timers?.ins, ourTimers, ourIds, legacy);
  const timers = { ...(cfg?.timers || {}), ins: list };
  if (legacy) {
    // Older firmware only reads "en" when "dow" changes: write once with no days, then for real.
    await wled.request(host, '/json/cfg', { timers: { ...timers, ins: list.map((t) => (isSunTimer(t) ? t : { ...t, dow: 0 })) } });
  }
  await wled.request(host, '/json/cfg', {
    if: { ntp: { en: true, tz: zone.tz, offset: zone.offset } },
    timers,
  });

  // Remove presets of deleted (or now whole-controller) zone schedules; their timers are gone.
  for (const id of appPresetIds(presets)) {
    if (!Object.values(ids).includes(id)) await wled.request(host, '/json/state', { pdel: id });
  }

  // Check what the controller saved.
  const saved = await wled.request(host, '/json/cfg');
  const savedTimers = saved?.timers?.ins || [];
  const matches = (want) => savedTimers.some((t) => Number(t.macro) === want.macro && Number(t.hour) === want.hour &&
    Number(t.min) === want.min && Number(t.dow) === want.dow && Number(t.en) === 1);
  const timersOk = active.length
    ? ourTimers.every(matches)
    : !savedTimers.some((t) => ourIds.includes(Number(t.macro)) && Number(t.en) === 1);
  const ntp = saved?.if?.ntp || {};
  const zoneOk = Boolean(ntp.en) && Number(ntp.tz) === zone.tz && Number(ntp.offset || 0) === zone.offset;
  return { verified: timersOk && zoneOk, zone: { label: zone.label, exact: zone.exact }, presetIds: ids };
}

// "Every day", "Weekdays", "Mon, Wed, Fri"
function describeDays(days) {
  if (days === EVERY_DAY) return 'Every day';
  if (days === 31) return 'Weekdays';
  if (days === 96) return 'Weekends';
  return DAY_NAMES.filter((_, i) => days & (1 << i)).join(', ');
}

module.exports = { validateSchedule, syncSchedules, MAX_SCHEDULES, scheduleTimers, buildTimerList, choosePresetIds, nextDays, describeDays, EVERY_DAY };
