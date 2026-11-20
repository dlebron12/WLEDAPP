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

function validateSchedule(body = {}) {
  const enabled = Boolean(body.enabled);
  const start = String(body.start || '');
  const end = String(body.end || '');
  const days = Number(body.days);
  const timeZone = String(body.timeZone || '');
  if (!TIME.test(start)) throw new Error('Choose a start time.');
  if (!TIME.test(end)) throw new Error('Choose an end time.');
  if (start === end) throw new Error('The start and end times must be different.');
  if (!Number.isInteger(days) || days < 1 || days > EVERY_DAY) throw new Error('Choose at least one day.');
  if (!timezones.isValidZone(timeZone)) throw new Error('Choose a time zone.');
  return { enabled, start, end, days, timeZone };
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
  const overnight = schedule.end <= schedule.start;
  return [
    timer(schedule.start, ids.on, schedule.days),
    timer(schedule.end, ids.off, overnight ? nextDays(schedule.days) : schedule.days),
  ];
}

// ---------- Presets ----------
// Reuses the app's presets if they exist; otherwise takes the highest free preset numbers,
// so presets made in WLED (which usually start at 1) aren't touched.
function choosePresetIds(presets) {
  const ids = {};
  const used = new Set(Object.keys(presets || {}).map(Number).filter((n) => n > 0 && Object.keys(presets[n] || {}).length));
  for (const key of ['on', 'off']) {
    const found = Object.entries(presets || {}).find(([, p]) => p && p.n === PRESET_NAMES[key]);
    if (found) ids[key] = Number(found[0]);
  }
  for (const key of ['on', 'off']) {
    if (ids[key]) continue;
    let id = MAX_PRESET_ID;
    while (id > 0 && (used.has(id) || Object.values(ids).includes(id))) id--;
    if (!id) throw new wled.DeviceError('all of the controller\'s 250 presets are in use. Delete one in WLED and try again');
    ids[key] = id;
  }
  return ids;
}

async function savePresets(host, ids) {
  for (const key of ['on', 'off']) {
    // "o" saves exactly these commands as the preset (instead of the controller's current look).
    await wled.request(host, '/json/state', { psave: ids[key], n: PRESET_NAMES[key], o: true, ...PRESET_BODIES[key] });
  }
}

// ---------- Timers ----------
const isLegacy = (info) => Number.parseInt(String(info?.ver || '0'), 10) < 16;
const isSunTimer = (t) => Number(t.hour) >= 254;

// The full timers.ins list to write: the controller's other timers kept as they are, ours
// replaced (or removed when the schedule is off), sunrise / sunset timers last.
function buildTimerList(existing, ourTimers, ourIds, legacy) {
  const ours = (t) => Object.values(ourIds).includes(Number(t.macro));
  const others = (existing || []).filter((t) => !ours(t));
  const regular = [...others.filter((t) => !isSunTimer(t)), ...ourTimers];
  const sun = others.filter(isSunTimer);
  if (legacy) {
    if (regular.length > LEGACY_REGULAR_SLOTS) {
      throw new wled.DeviceError(`the controller already has ${regular.length - ourTimers.length} of its ${LEGACY_REGULAR_SLOTS} schedule slots in use. ` +
        'Remove one in WLED (Config → Time & Macros) and try again');
    }
    // Fill every slot so leftovers from earlier writes are cleared (preset 0 = unused slot).
    while (regular.length < LEGACY_REGULAR_SLOTS) regular.push({ en: 0, hour: 0, min: 0, macro: 0, dow: EVERY_DAY });
  }
  return [...regular, ...sun];
}

// Writes the schedule to the controller and reads it back to check. Returns
// { verified, zone: {label, exact}, presetIds }.
async function syncSchedule(device, schedule) {
  const { host } = device;
  const info = await wled.request(host, '/json/info');
  const legacy = isLegacy(info);
  let presets = {};
  try { presets = await wled.request(host, '/presets.json'); } catch (e) {
    if (!(e instanceof wled.DeviceError)) throw e; // no presets file yet (new controller)
  }
  const ids = choosePresetIds(presets);
  const zone = timezones.toWled(schedule.timeZone);

  if (schedule.enabled) await savePresets(host, ids);

  const cfg = await wled.request(host, '/json/cfg');
  const ourTimers = schedule.enabled ? scheduleTimers(schedule, ids) : [];
  const list = buildTimerList(cfg?.timers?.ins, ourTimers, ids, legacy);
  const timers = { ...(cfg?.timers || {}), ins: list };
  if (legacy) {
    // Older firmware only reads "en" when "dow" changes: write once with no days, then for real.
    await wled.request(host, '/json/cfg', { timers: { ...timers, ins: list.map((t) => (isSunTimer(t) ? t : { ...t, dow: 0 })) } });
  }
  await wled.request(host, '/json/cfg', {
    if: { ntp: { en: true, tz: zone.tz, offset: zone.offset } },
    timers,
  });

  // Check what the controller saved.
  const saved = await wled.request(host, '/json/cfg');
  const savedTimers = saved?.timers?.ins || [];
  const matches = (want) => savedTimers.some((t) => Number(t.macro) === want.macro && Number(t.hour) === want.hour &&
    Number(t.min) === want.min && Number(t.dow) === want.dow && Number(t.en) === 1);
  const timersOk = schedule.enabled
    ? ourTimers.every(matches)
    : !savedTimers.some((t) => Object.values(ids).includes(Number(t.macro)) && Number(t.en) === 1);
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

module.exports = { validateSchedule, syncSchedule, scheduleTimers, buildTimerList, choosePresetIds, nextDays, describeDays, EVERY_DAY };
