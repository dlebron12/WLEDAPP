// Time zones for the controller's clock. WLED doesn't use the usual time zone names
// ("America/New_York"): it has a fixed list of zones, each with its own daylight saving
// rules, plus an extra offset in seconds (cfg.json: if.ntp.tz and if.ntp.offset).
// Source: wled00/ntp.cpp (TZ_UTC = 0 … TZ_AUSTRALIA_WESTERN = 24).
//
// - Zones that change for daylight saving use the WLED zone with the same rules.
// - Zones without daylight saving (Puerto Rico, Arizona, Hawaii, …) use UTC plus their exact offset.
// - Any other zone with daylight saving gets UTC plus its standard offset, which is an hour off
//   during daylight saving: describe() says so.

const WLED_ZONES = {
  1: 'UK (GMT/BST)',
  2: 'Central Europe (CET/CEST)',
  3: 'Eastern Europe (EET/EEST)',
  4: 'US Eastern (EST/EDT)',
  5: 'US Central (CST/CDT)',
  6: 'US Mountain (MST/MDT)',
  8: 'US Pacific (PST/PDT)',
  11: 'Australia Eastern (AEST/AEDT)',
  12: 'New Zealand (NZST/NZDT)',
  17: 'Australia Southern (ACST/ACDT)',
  20: 'Alaska (AKST/AKDT)',
};

const BY_NAME = {};
const add = (tz, names) => names.forEach((n) => { BY_NAME[n] = tz; });
add(1, ['Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Guernsey', 'Europe/Isle_of_Man', 'Europe/Jersey',
  'Atlantic/Canary', 'Atlantic/Faroe', 'Atlantic/Madeira', 'GB', 'Eire', 'Portugal']);
add(2, ['Europe/Amsterdam', 'Europe/Andorra', 'Europe/Belgrade', 'Europe/Berlin', 'Europe/Bratislava', 'Europe/Brussels',
  'Europe/Budapest', 'Europe/Busingen', 'Europe/Copenhagen', 'Europe/Gibraltar', 'Europe/Ljubljana', 'Europe/Luxembourg',
  'Europe/Madrid', 'Europe/Malta', 'Europe/Monaco', 'Europe/Oslo', 'Europe/Paris', 'Europe/Podgorica', 'Europe/Prague',
  'Europe/Rome', 'Europe/San_Marino', 'Europe/Sarajevo', 'Europe/Skopje', 'Europe/Stockholm', 'Europe/Tirane',
  'Europe/Vaduz', 'Europe/Vatican', 'Europe/Vienna', 'Europe/Warsaw', 'Europe/Zagreb', 'Europe/Zurich',
  'Africa/Ceuta', 'Arctic/Longyearbyen', 'CET', 'Poland']);
add(3, ['Europe/Athens', 'Europe/Bucharest', 'Europe/Helsinki', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Mariehamn',
  'Europe/Riga', 'Europe/Sofia', 'Europe/Tallinn', 'Europe/Uzhgorod', 'Europe/Vilnius', 'Europe/Zaporozhye',
  'Asia/Nicosia', 'Asia/Famagusta', 'Europe/Nicosia', 'EET']);
add(4, ['America/New_York', 'America/Detroit', 'America/Toronto', 'America/Montreal', 'America/Nassau',
  'America/Iqaluit', 'America/Nipigon', 'America/Thunder_Bay', 'America/Port-au-Prince', 'America/Grand_Turk',
  'America/Indiana/Indianapolis', 'America/Indianapolis', 'America/Indiana/Marengo', 'America/Indiana/Petersburg',
  'America/Indiana/Vevay', 'America/Indiana/Vincennes', 'America/Indiana/Winamac', 'America/Kentucky/Louisville',
  'America/Louisville', 'America/Kentucky/Monticello', 'US/Eastern', 'US/Michigan', 'Canada/Eastern', 'EST5EDT']);
add(5, ['America/Chicago', 'America/Winnipeg', 'America/Menominee', 'America/Indiana/Knox', 'America/Indiana/Tell_City',
  'America/North_Dakota/Beulah', 'America/North_Dakota/Center', 'America/North_Dakota/New_Salem', 'America/Rainy_River',
  'America/Rankin_Inlet', 'America/Resolute', 'America/Matamoros', 'US/Central', 'Canada/Central', 'CST6CDT']);
add(6, ['America/Denver', 'America/Boise', 'America/Edmonton', 'America/Cambridge_Bay', 'America/Inuvik',
  'America/Yellowknife', 'America/Ciudad_Juarez', 'America/Ojinaga', 'US/Mountain', 'Canada/Mountain', 'MST7MDT']);
add(8, ['America/Los_Angeles', 'America/Vancouver', 'America/Tijuana', 'US/Pacific', 'Canada/Pacific', 'PST8PDT']);
add(11, ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Hobart', 'Australia/Canberra', 'Australia/Currie',
  'Australia/ACT', 'Australia/NSW', 'Australia/Victoria', 'Australia/Tasmania']);
add(12, ['Pacific/Auckland', 'Antarctica/McMurdo', 'NZ']);
add(17, ['Australia/Adelaide', 'Australia/Broken_Hill', 'Australia/South']);
add(20, ['America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Nome', 'America/Yakutat',
  'America/Metlakatla', 'US/Alaska']);

function isValidZone(name) {
  if (typeof name !== 'string' || !name || name.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return true; } catch { return false; }
}

// Minutes from UTC for a zone at a given moment, e.g. -240 for UTC−04:00.
function offsetMinutes(name, date) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: name, timeZoneName: 'longOffset' })
    .formatToParts(date).find((p) => p.type === 'timeZoneName').value; // "GMT-04:00" or "GMT"
  const m = part.match(/GMT([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

const formatOffset = (min) => `UTC${min < 0 ? '−' : '+'}${String(Math.floor(Math.abs(min) / 60)).padStart(2, '0')}:${String(Math.abs(min) % 60).padStart(2, '0')}`;

// What to write to the controller for a time zone name, and a sentence describing it.
// { tz, offset (seconds), exact, label }
function toWled(name) {
  if (BY_NAME[name] !== undefined) {
    return { tz: BY_NAME[name], offset: 0, exact: true, label: `${WLED_ZONES[BY_NAME[name]]}, with daylight saving` };
  }
  const year = new Date().getUTCFullYear();
  const jan = offsetMinutes(name, new Date(Date.UTC(year, 0, 15)));
  const jul = offsetMinutes(name, new Date(Date.UTC(year, 6, 15)));
  if (jan === jul) return { tz: 0, offset: jan * 60, exact: true, label: `${formatOffset(jan)}, no daylight saving` };
  const standard = Math.min(jan, jul); // daylight saving adds time, in either hemisphere
  return {
    tz: 0, offset: standard * 60, exact: false,
    label: `${formatOffset(standard)}. The controller can't follow this zone's daylight saving, so scheduled times run an hour late while it's in effect`,
  };
}

module.exports = { isValidZone, toWled };
