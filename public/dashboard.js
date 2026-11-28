// Dashboard tab: the controller in use, its on/off button, and the lights schedule.
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EVERY_DAY = 127;
const REFRESH_MS = 15000;

const dash = {
  device: $('dash-device'), online: $('dash-online'), facts: $('dash-facts'),
  power: $('power'), powerState: $('power-state'),
  powerStatus: $('power-status'), clock: $('dash-clock'),
  enabled: $('schedule-enabled'), start: $('schedule-start'), end: $('schedule-end'),
  days: $('schedule-days'), tz: $('schedule-tz'), tzNote: $('schedule-tz-note'),
  summary: $('schedule-summary'), status: $('schedule-status'), save: $('schedule-save'),
};

const deviceId = () => Number(dash.device.value);
const dashDevice = () => App.devices.find((d) => d.id === deviceId());
const setText = (el, text, kind = '') => { el.textContent = text; el.className = `status ${kind}`; };

// ---------- Controller ----------
function onDashDevices(devices) {
  const has = devices.length > 0;
  $('dash-empty').hidden = has;
  $('dash-body').hidden = !has;
  if (!has) return;
  dash.device.innerHTML = '';
  for (const d of devices) dash.device.add(new Option(`${d.name} (${d.host})`, d.id));
  dash.device.value = String(App.selectedDevice().id);
  dash.device.closest('.field').classList.toggle('single', devices.length === 1);
  showDevice();
}
App.onDevicesChanged(onDashDevices);

dash.device.addEventListener('focus', () => { dash.device.dataset.last = dash.device.value; });
dash.device.addEventListener('change', () => {
  if (!App.canSwitch()) { dash.device.value = dash.device.dataset.last; return; }
  App.selectDevice(dash.device.value, 'dashboard');
  showDevice();
});
App.onSelectionChanged((id, from) => {
  if (from === 'dashboard' || deviceId() === id) return;
  dash.device.value = String(id);
  showDevice();
});

function showDevice() {
  const d = dashDevice();
  if (!d) return;
  showFacts(d, null);
  dash.online.textContent = 'Checking…';
  dash.online.className = 'pill';
  dash.power.disabled = true;
  setText(dash.powerStatus, '');
  renderDashZones(null);
  refreshStatus();
  loadSchedule();
}

function showFacts(d, status) {
  const facts = [`IP ${d.host}`, `${fmt(d.totalLights)} lights`];
  if (status?.version) facts.push(`WLED ${status.version}`);
  if (Number.isFinite(status?.signal)) facts.push(`Wi-Fi ${status.signal}%`);
  dash.facts.innerHTML = '';
  for (const f of facts) dash.facts.appendChild(Object.assign(document.createElement('li'), { textContent: f }));
}

function showPower(on) {
  dash.power.setAttribute('aria-pressed', String(on));
  dash.power.classList.toggle('on', on);
  // The label always reads On/Off; the button is filled gold when the lights are on, filled blue when off.
  dash.power.setAttribute('aria-label', on ? 'Lights on: turn off' : 'Lights off: turn on');
  dash.powerState.textContent = on ? 'Lights are on' : 'Lights are off';
}

// "2026-11-20, 18:05:09" → "6:05 PM"
function clockText(time) {
  const m = /(\d{1,2}):(\d{2})/.exec(time || '');
  if (!m) return '';
  const h = Number(m[1]);
  return `${(h % 12) || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

let statusSeq = 0;
async function refreshStatus() {
  const d = dashDevice();
  if (!d) return;
  const seq = ++statusSeq;
  let s;
  try { s = await api(`/api/devices/${d.id}/status`); } catch { return; }
  if (seq !== statusSeq || d.id !== deviceId()) return; // another controller was chosen meanwhile
  if (s.movedTo) { d.host = s.movedTo; dash.device.selectedOptions[0].textContent = `${d.name} (${d.host})`; }
  dash.online.textContent = s.online ? 'Online' : 'Offline';
  dash.online.className = `pill ${s.online ? 'ok' : 'off'}`;
  showFacts(d, s);
  renderDashZones(s.online ? s.zones : null);
  dash.power.disabled = !s.online;
  if (s.online) {
    showPower(s.on);
    const t = clockText(s.time);
    dash.clock.textContent = t ? `Controller clock: ${t}` : '';
    if (dash.powerStatus.classList.contains('error')) setText(dash.powerStatus, '');
  } else {
    dash.powerState.textContent = 'Can\'t reach the controller';
    dash.clock.textContent = '';
    setText(dash.powerStatus, s.error, 'error');
  }
}

dash.power.addEventListener('click', async () => {
  const d = dashDevice();
  const turnOn = dash.power.getAttribute('aria-pressed') !== 'true';
  dash.power.disabled = true;
  setText(dash.powerStatus, turnOn ? 'Turning on…' : 'Turning off…');
  try {
    const r = await api(`/api/devices/${d.id}/power`, { method: 'POST', body: { on: turnOn } });
    showPower(r.on);
    setText(dash.powerStatus, '');
  } catch (e) {
    setText(dash.powerStatus, e.message, 'error');
  } finally {
    dash.power.disabled = false;
  }
});

// Keep the on/off state and clock current while the Dashboard is open (the schedule or
// someone else may switch the lights).
setInterval(() => {
  if (!$('tab-dashboard').hidden && !document.hidden && dashDevice()) refreshStatus();
}, REFRESH_MS);
tabListeners.push((name) => { if (name === 'dashboard' && dashDevice()) refreshStatus(); });

// ---------- Schedule ----------
const detectedZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();

// Day buttons, Monday first (bit 0 = Monday … bit 6 = Sunday, as on the controller).
DAY_NAMES.forEach((name, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = name;
  b.dataset.bit = String(1 << i);
  b.setAttribute('aria-pressed', 'true');
  b.addEventListener('click', () => {
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    scheduleChanged();
  });
  dash.days.appendChild(b);
});
const getDays = () => [...dash.days.children].reduce((m, b) => m | (b.getAttribute('aria-pressed') === 'true' ? Number(b.dataset.bit) : 0), 0);
function setDays(days) {
  for (const b of dash.days.children) b.setAttribute('aria-pressed', String(Boolean(days & Number(b.dataset.bit))));
}

// Time zone list: every zone the browser knows, with this phone's zone first.
function fillZones(selected) {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* older browsers: just the detected / saved zones */ }
  const list = [...new Set([detectedZone, selected, ...zones].filter(Boolean))];
  dash.tz.innerHTML = '';
  for (const z of list) {
    const label = z.replace(/_/g, ' ') + (z === detectedZone ? ' (this device)' : '');
    dash.tz.add(new Option(label, z));
  }
  dash.tz.value = selected || detectedZone;
}

async function describeZone() {
  const name = dash.tz.value;
  try {
    const z = await api(`/api/devices/time-zone?name=${encodeURIComponent(name)}`);
    if (dash.tz.value !== name) return;
    dash.tzNote.textContent = `Controller clock: ${z.label}.`;
    dash.tzNote.classList.toggle('warn', !z.exact);
  } catch { dash.tzNote.textContent = ''; }
}

// "6:00 PM"
function timeText(hhmm) {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return '…';
  const [h, m] = hhmm.split(':').map(Number);
  return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function daysText(days) {
  if (days === EVERY_DAY) return 'Every day';
  if (days === 31) return 'Weekdays';
  if (days === 96) return 'Weekends';
  return DAY_NAMES.filter((_, i) => days & (1 << i)).join(', ');
}

function updateSummary() {
  const days = getDays();
  if (!dash.enabled.checked) { dash.summary.textContent = 'The schedule is off: the lights only change when you use the app or WLED.'; return; }
  if (!days) { dash.summary.textContent = 'Choose at least one day.'; return; }
  const overnight = dash.end.value && dash.start.value && dash.end.value <= dash.start.value;
  dash.summary.textContent = `${daysText(days)}: on at ${timeText(dash.start.value)}, off at ${timeText(dash.end.value)}` +
    `${overnight ? ' the next morning' : ''}.`;
}

let savedSchedule = null; // JSON of the schedule as last loaded/saved
const currentSchedule = () => ({
  enabled: dash.enabled.checked, start: dash.start.value, end: dash.end.value, days: getDays(), timeZone: dash.tz.value,
});
function scheduleChanged() {
  updateSummary();
  const fields = [dash.start, dash.end, dash.tz, ...dash.days.children];
  fields.forEach((f) => { f.disabled = !dash.enabled.checked; });
  if (savedSchedule && JSON.stringify(currentSchedule()) !== savedSchedule) {
    setText(dash.status, 'Unsaved changes: tap Save schedule to send them to the controller.');
  } else if (dash.status.textContent.startsWith('Unsaved')) setText(dash.status, '');
}

async function loadSchedule() {
  const d = dashDevice();
  setText(dash.status, '');
  let s = null;
  try { ({ schedule: s } = await api(`/api/devices/${d.id}/schedule`)); } catch (e) { setText(dash.status, e.message, 'error'); }
  if (d.id !== deviceId()) return;
  dash.enabled.checked = Boolean(s?.enabled);
  dash.start.value = s?.start || '18:00';
  dash.end.value = s?.end || '23:00';
  setDays(s?.days ?? EVERY_DAY);
  fillZones(s?.timeZone || detectedZone);
  savedSchedule = JSON.stringify(currentSchedule());
  scheduleChanged();
  describeZone();
  if (s && !s.syncedAt) setText(dash.status, 'Saved in the app but not on the controller yet: tap Save schedule.', 'warn');
  else if (s?.enabled) setText(dash.status, 'The controller is running this schedule.', 'ok');
}

[dash.enabled, dash.start, dash.end].forEach((el) => el.addEventListener('input', scheduleChanged));
dash.enabled.addEventListener('change', scheduleChanged);
dash.tz.addEventListener('change', () => { scheduleChanged(); describeZone(); });

$('schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = dashDevice();
  const body = currentSchedule();
  if (body.enabled && !body.days) { setText(dash.status, 'Choose at least one day.', 'error'); return; }
  if (body.start === body.end) { setText(dash.status, 'The on and off times must be different.', 'error'); return; }
  dash.save.disabled = true;
  setText(dash.status, 'Sending the schedule to the controller…');
  try {
    const r = await api(`/api/devices/${d.id}/schedule`, { method: 'PUT', body });
    savedSchedule = JSON.stringify(body);
    if (!r.verified) setText(dash.status, 'Sent, but the controller didn\'t confirm it. Check Config → Time & Macros in WLED, or Save again.', 'warn');
    else if (body.enabled) setText(dash.status, `Saved. The controller turns the lights on and off by itself, even when this computer is off.${r.zone.exact ? '' : ' ' + r.zone.label + '.'}`, 'ok');
    else setText(dash.status, 'Schedule turned off on the controller.', 'ok');
  } catch (err) {
    setText(dash.status, err.message, 'error');
  } finally {
    dash.save.disabled = false;
  }
});

// ---------- Zones ----------
// Each zone: its color and range, an on/off switch, and Edit preset (opens it on Controls).
// zoneStates: [{ id, on }] from the controller (on: null = not on the controller yet), or null
// while checking / offline.
function renderDashZones(zoneStates) {
  const d = dashDevice();
  const list = $('dash-zone-list');
  list.innerHTML = '';
  $('dash-zones-empty').hidden = d.zones.length > 0;
  $('dash-zones-manage').hidden = !d.zones.length;
  for (const z of d.zones) {
    const state = zoneStates?.find((x) => x.id === z.id);
    const li = document.createElement('li');
    li.className = 'dash-zone';
    li.style.setProperty('--zc', zoneColor(d, z));
    li.innerHTML = `<span class="zone-swatch" aria-hidden="true"></span>
      <div class="meta"><strong></strong><span class="hint"></span></div>
      <label class="switch zone-switch"><input type="checkbox"><span class="switch-track" aria-hidden="true"></span><span class="switch-text"></span></label>
      <button type="button" class="secondary inline zone-edit">Edit preset</button>`;
    li.querySelector('strong').textContent = z.name;
    li.querySelector('.meta .hint').textContent = state && state.on === null
      ? `Lights ${fmt(z.start)}–${fmt(z.end)} · not on the controller yet`
      : `Lights ${fmt(z.start)}–${fmt(z.end)}`;
    const box = li.querySelector('input');
    const text = li.querySelector('.switch-text');
    const show = (on) => { box.checked = on; text.textContent = on ? 'On' : 'Off'; li.classList.toggle('on', on); };
    show(Boolean(state?.on));
    box.disabled = !zoneStates; // checking, or the controller is offline
    box.setAttribute('aria-label', `${z.name} on or off`);
    box.addEventListener('change', async () => {
      const on = box.checked;
      show(on);
      box.disabled = true;
      setText($('dash-zones-status'), `Turning ${on ? 'on' : 'off'} "${z.name}"…`);
      try {
        await api(`/api/devices/${d.id}/zones/${z.id}/power`, { method: 'POST', body: { on } });
        setText($('dash-zones-status'), '');
        refreshStatus(); // the whole controller may have come on too
      } catch (e) {
        show(!on);
        setText($('dash-zones-status'), e.message, 'error');
      } finally {
        box.disabled = false;
      }
    });
    li.querySelector('.zone-edit').addEventListener('click', () => App.editZone(d.id, z.id));
    list.appendChild(li);
  }
}
$('dash-zones-manage').addEventListener('click', () => {
  showTab('controls');
  requestAnimationFrame(() => $('zones-section').scrollIntoView({ behavior: 'smooth', block: 'start' }));
});
