// Dashboard tab: the controller in use, its on/off button, and its named light schedules.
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
  allDay: $('schedule-allday'), name: $('schedule-name'), section: $('schedule-section'), title: $('schedule-title'),
  list: $('schedule-list'), listStatus: $('schedules-status'), create: $('schedule-create'),
};

const deviceId = () => Number(dash.device.value);
const dashDevice = () => App.devices.find((d) => d.id === deviceId());
const setText = (el, text, kind = '') => { setRich(el, text); el.className = `status ${kind}`; };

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
  loadSchedules();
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
  // The label always reads On/Off; the button is filled gold when the lights are on, outlined when off.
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
  if (!dash.enabled.checked) { dash.summary.textContent = 'Paused: this schedule is saved but doesn\'t turn the lights on or off.'; return; }
  if (!days) { dash.summary.textContent = 'Choose at least one day.'; return; }
  if (dash.allDay.checked) { dash.summary.textContent = `${daysText(days)}: on all day, from midnight to midnight.`; return; }
  const overnight = dash.end.value && dash.start.value && dash.end.value <= dash.start.value;
  dash.summary.textContent = `${daysText(days)}: on at ${timeText(dash.start.value)}, off at ${timeText(dash.end.value)}` +
    `${overnight ? ' the next morning' : ''}.`;
}

// ---------- Available Schedules ----------
let schedules = [];        // the controller's schedules, as last loaded/saved
let editingId = null;      // schedule open in the form (null = a new one)
let savedSchedule = null;  // JSON of the form as opened, to spot unsaved changes

// Applies to: the whole controller (zones: null) or the ticked zones.
const appliesBtns = [...$('schedule-applies').children];
const zonePicks = $('schedule-zones');
const appliesZones = () => appliesBtns[1].getAttribute('aria-pressed') === 'true';
const pickedZones = () => [...zonePicks.querySelectorAll('input:checked')].map((i) => Number(i.value));
function setApplies(zoneIds) {
  const d = dashDevice();
  const zones = d?.zones || [];
  const useZones = Boolean(zoneIds) && zones.length > 0;
  appliesBtns.forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.applies === 'zones') === useZones)));
  appliesBtns[1].disabled = zones.length === 0;
  zonePicks.innerHTML = '';
  for (const z of zones) {
    const lab = document.createElement('label');
    lab.className = 'zone-pick';
    lab.style.setProperty('--zc', zoneColor(d, z));
    lab.innerHTML = '<input type="checkbox"><span></span><span class="hint"></span>';
    const box = lab.querySelector('input');
    box.value = z.id;
    box.checked = Boolean(zoneIds?.includes(z.id));
    box.addEventListener('change', scheduleChanged);
    lab.querySelector('span').textContent = z.name;
    lab.querySelector('.hint').textContent = `Lights ${z.start}–${z.end}`;
    zonePicks.appendChild(lab);
  }
  showApplies();
}
function showApplies() {
  const zones = dashDevice()?.zones || [];
  zonePicks.hidden = !appliesZones();
  const hint = $('schedule-zones-hint');
  hint.hidden = false;
  setRich(hint, !zones.length ? 'No zones yet: create zones in **Zones** on the **Controls** tab to schedule parts of your lights.'
    : appliesZones() ? 'Only the ticked zones turn on and off; the rest of the lights are left as they are.'
    : 'All of this controller\'s lights turn on and off.');
}
appliesBtns.forEach((b) => b.addEventListener('click', () => {
  if (b.disabled) return;
  appliesBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  showApplies();
  scheduleChanged();
}));

const currentSchedule = () => ({
  name: dash.name.value.trim(), enabled: dash.enabled.checked, allDay: dash.allDay.checked, start: dash.start.value, end: dash.end.value,
  days: getDays(), timeZone: dash.tz.value, zones: appliesZones() ? pickedZones() : null,
});

// "Whole controller", "Porch, Garage" (zones deleted since are left out)
function scheduleFor(s) {
  if (!s.zones) return 'Whole controller';
  const names = (dashDevice()?.zones || []).filter((z) => s.zones.includes(z.id)).map((z) => z.name);
  return names.length ? `Zones: ${names.join(', ')}` : 'Its zones were deleted';
}
function scheduleChanged() {
  updateSummary();
  if (savedSchedule && JSON.stringify(currentSchedule()) !== savedSchedule) {
    setText(dash.status, 'Unsaved changes: tap **Save schedule** to send them to the controller.');
  } else if (dash.status.textContent.startsWith('Unsaved')) setText(dash.status, '');
}

function scheduleWhen(s) {
  if (s.allDay) return `All day · ${daysText(s.days)}`;
  const overnight = s.end <= s.start;
  return `${timeText(s.start)} – ${timeText(s.end)}${overnight ? ' (next day)' : ''} · ${daysText(s.days)}`;
}

function renderSchedules() {
  dash.list.innerHTML = '';
  for (const s of schedules) {
    const li = document.createElement('li');
    li.className = 'sched' + (s.id === editingId && !dash.section.hidden ? ' editing' : '');
    li.dataset.id = s.id;
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'sched-delete'; del.textContent = 'Delete'; del.tabIndex = -1;
    del.setAttribute('aria-label', `Delete ${s.name}`);
    del.addEventListener('click', () => deleteSchedule(s));
    const main = document.createElement('div');
    main.className = 'sched-main'; main.tabIndex = 0; main.setAttribute('role', 'button');
    main.setAttribute('aria-label', `${s.name}, ${scheduleFor(s)}, ${scheduleWhen(s)}, ${s.enabled ? 'active' : 'paused'}. Tap to edit, swipe left to delete.`);
    main.innerHTML = '<span class="sched-name"></span><span class="sched-state"></span><span class="sched-for"></span><span class="sched-when"></span>';
    main.querySelector('.sched-name').textContent = s.name;
    main.querySelector('.sched-for').textContent = scheduleFor(s);
    main.querySelector('.sched-when').textContent = scheduleWhen(s);
    const state = main.querySelector('.sched-state');
    state.textContent = s.enabled ? 'Active' : 'Paused';
    state.classList.toggle('on', s.enabled);
    addSwipe(li, main, () => openSchedule(s));
    // Keyboard: Enter edits, Delete / Backspace shows the Delete button.
    main.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSchedule(s); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeSwipes(li); li.classList.add('open'); del.tabIndex = 0; del.focus(); }
    });
    li.append(del, main);
    dash.list.appendChild(li);
  }
  $('schedules-empty').hidden = schedules.length > 0;
  $('schedules-tip').hidden = schedules.length === 0;
}

// Swipe left to show Delete; swipe right or tap elsewhere to hide it; tap to edit.
const SWIPE_OPEN = 92;
function closeSwipes(except) {
  for (const li of dash.list.querySelectorAll('.sched.open')) if (li !== except) li.classList.remove('open');
}
function addSwipe(li, main, onTap) {
  let x0 = null, y0 = 0, dx = 0, moved = false;
  main.addEventListener('pointerdown', (e) => {
    x0 = e.clientX; y0 = e.clientY; dx = 0; moved = false;
  });
  main.addEventListener('pointermove', (e) => {
    if (x0 === null) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!moved && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
      moved = true; li.classList.add('dragging'); main.setPointerCapture(e.pointerId);
    }
    if (!moved) return;
    const base = li.classList.contains('open') ? -SWIPE_OPEN : 0;
    dx = Math.max(-SWIPE_OPEN - 20, Math.min(0, base + mx));
    main.style.transform = `translateX(${dx}px)`;
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    li.classList.remove('dragging');
    main.style.transform = '';
    if (!moved) {
      if (li.classList.contains('open')) li.classList.remove('open');
      else { closeSwipes(); onTap(); }
      return;
    }
    const open = dx < -SWIPE_OPEN / 2;
    closeSwipes(li);
    li.classList.toggle('open', open);
    li.querySelector('.sched-delete').tabIndex = open ? 0 : -1;
  };
  main.addEventListener('pointerup', end);
  main.addEventListener('pointercancel', end);
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.sched')) closeSwipes(); });

function openSchedule(s) {
  editingId = s ? s.id : null;
  dash.title.textContent = s ? `Edit “${s.name}”` : 'New schedule';
  dash.name.value = s?.name || '';
  dash.enabled.checked = s ? s.enabled : true;
  dash.allDay.checked = Boolean(s?.allDay);
  showTimes();
  dash.start.value = s && !s.allDay ? s.start : '18:00';
  dash.end.value = s && !s.allDay ? s.end : '23:00';
  setDays(s?.days ?? EVERY_DAY);
  setApplies(s?.zones || null);
  fillZones(s?.timeZone || schedules[0]?.timeZone || detectedZone);
  setText(dash.status, s && !s.syncedAt ? 'Saved in the app but not on the controller yet: tap **Save schedule**.' : '', s && !s.syncedAt ? 'warn' : '');
  savedSchedule = JSON.stringify(currentSchedule());
  dash.section.hidden = false;
  dash.create.hidden = true;
  updateSummary();
  describeZone();
  renderSchedules();
  dash.section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!s) dash.name.focus({ preventScroll: true });
}
function closeSchedule() {
  dash.section.hidden = true;
  dash.create.hidden = false;
  editingId = null;
  savedSchedule = null;
  renderSchedules();
}

async function loadSchedules() {
  const d = dashDevice();
  closeSchedule();
  setText(dash.listStatus, '');
  try {
    const r = await api(`/api/devices/${d.id}/schedules`);
    if (d.id !== deviceId()) return;
    schedules = r.schedules;
  } catch (e) { schedules = []; setText(dash.listStatus, e.message, 'error'); }
  renderSchedules();
  if (schedules.some((s) => !s.syncedAt)) setText(dash.listStatus, 'Some changes aren\'t on the controller yet: open a schedule in **Available Schedules** and tap **Save schedule** again.', 'warn');
}

function syncedText(r, what) {
  if (!r.verified) return ['Sent, but the controller didn\'t confirm it. Check **Config → Time & Macros** in WLED, or tap **Save schedule** again.', 'warn'];
  return [`${what} The controller runs the active schedules by itself, even when this computer is off.${r.zone && !r.zone.exact ? ' ' + r.zone.label + '.' : ''}`, 'ok'];
}

async function deleteSchedule(s) {
  const d = dashDevice();
  setText(dash.listStatus, `Deleting “${s.name}”…`);
  try {
    const r = await api(`/api/devices/${d.id}/schedules/${s.id}`, { method: 'DELETE' });
    schedules = r.schedules;
    if (editingId === s.id) closeSchedule();
    setText(dash.listStatus, ...(r.verified ? [`Deleted “${s.name}”.`, 'ok'] : syncedText(r, '')));
  } catch (err) {
    if (err.data?.schedules) schedules = err.data.schedules;
    setText(dash.listStatus, err.message, 'error');
  }
  renderSchedules();
}

[dash.enabled, dash.start, dash.end, dash.name].forEach((el) => el.addEventListener('input', scheduleChanged));
dash.enabled.addEventListener('change', scheduleChanged);
dash.tz.addEventListener('change', () => { scheduleChanged(); describeZone(); });
dash.create.addEventListener('click', () => openSchedule(null));
function showTimes() { $('schedule-times').hidden = dash.allDay.checked; }
dash.allDay.addEventListener('change', () => { showTimes(); scheduleChanged(); });
$('schedule-cancel').addEventListener('click', closeSchedule);

$('schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = dashDevice();
  const body = currentSchedule();
  if (!body.name) { setText(dash.status, 'Give the schedule a name.', 'error'); dash.name.focus(); return; }
  if (body.zones && !body.zones.length) { setText(dash.status, 'Tick at least one zone, or choose Whole controller.', 'error'); return; }
  if (!body.days) { setText(dash.status, 'Choose at least one day.', 'error'); return; }
  if (!body.allDay && body.start === body.end) { setText(dash.status, 'The on and off times must be different.', 'error'); return; }
  dash.save.disabled = true;
  setText(dash.status, 'Sending the schedules to the controller…');
  const url = editingId ? `/api/devices/${d.id}/schedules/${editingId}` : `/api/devices/${d.id}/schedules`;
  try {
    const r = await api(url, { method: editingId ? 'PUT' : 'POST', body });
    schedules = r.schedules;
    closeSchedule();
    setText(dash.listStatus, ...syncedText(r, `Saved “${body.name}”.`));
  } catch (err) {
    if (err.data?.schedules) {
      // Saved in the app, but the controller couldn't be reached.
      schedules = err.data.schedules;
      closeSchedule();
      setText(dash.listStatus, err.message, 'error');
    } else setText(dash.status, err.message, 'error');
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
