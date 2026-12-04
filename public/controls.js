// Controls tab: pick a controller (remembered), choose a strip and effect, preview it live, save and apply.
const GRID = 25;

const els = {
  device: $('device'), effect: $('effect'), color: $('color'),
  brightness: $('brightness'), speed: $('speed'),
  brightnessVal: $('brightness-val'), speedVal: $('speed-val'),
  settings: $('settings'), preview: $('preview'), status: $('status'),
  noDevices: $('no-devices'), strip: $('strip'),
  numLightsRp: $('num_lights_rp'), rpColors: $('rp-colors'),
};

// Repeated Pattern: the grid/house only shows the pattern after "Preview" is clicked.
// rpShown is a snapshot { num_lights_rp, pattern } of what was previewed, or null.
let rpShown = null;

let settings = null;      // current (possibly unsaved) settings
let savedJson = null;     // settings as last loaded/saved, to detect unsaved changes

function setStatus(text, kind = '') {
  setRich(els.status, text);
  els.status.className = `status ${kind}`;
}

// ---------- Controller selection ----------
const currentDevice = () => App.devices.find((d) => String(d.id) === els.device.value);
// The Strip dropdown holds strips ("all", "1", "2", …) and zones ("z4" = zone id 4).
const selectedZoneId = () => (els.strip.value.startsWith('z') ? Number(els.strip.value.slice(1)) : null);
const selectedZone = () => currentDevice().zones.find((z) => z.id === selectedZoneId());
const settingsUrl = (suffix = 'settings') => (selectedZoneId()
  ? `/api/devices/${els.device.value}/zones/${selectedZoneId()}/${suffix}`
  : `/api/devices/${els.device.value}/strips/${els.strip.value}/${suffix}`);
// "strip 2", "all strips", "zone "Front door""
function targetName() {
  if (els.strip.value === 'all') return 'all strips';
  const z = selectedZone();
  return z ? `zone "${z.name}"` : `strip ${els.strip.value}`;
}

// Saves the selection so Controls opens on this controller next time (on any browser).
function rememberSelection() {
  App.selectDevice(els.device.value, 'controls');
}

// Switching controller on the Dashboard: ask first if there are unsaved changes here.
App.guardSwitch(() => !isDirty() || confirm('Discard unsaved changes on Controls?'));
App.onSelectionChanged((id, from) => {
  if (from === 'controls' || els.device.value === String(id)) return;
  els.device.value = String(id);
  showSelectedDevice();
});

// Called whenever the list of controllers changes (page load, or added/edited/removed in Setup).
let shownDevice = null; // JSON of the device the controls were last loaded for
function onDevicesChanged(devices) {
  const previous = els.device.value;
  els.device.innerHTML = '';
  for (const d of devices) els.device.add(new Option(`${d.name} (${d.host})`, d.id));

  const has = devices.length > 0;
  els.noDevices.hidden = has;
  $('device-field').hidden = !has;
  els.settings.hidden = !has;
  if (!has) {
    els.settings.disabled = true; settings = null; shownDevice = null;
    setStatus('');
    return;
  }

  // Keep the current choice; otherwise the remembered one; otherwise the first controller.
  const ids = devices.map((d) => String(d.id));
  const remembered = String(App.me.selectedDeviceId);
  els.device.value = ids.includes(previous) ? previous : ids.includes(remembered) ? remembered : ids[0];
  rememberSelection();

  // Only reload the controls if the selected controller itself changed (e.g. its strips were
  // edited in Setup); renaming another controller shouldn't throw away unsaved edits here.
  const d = currentDevice();
  const key = JSON.stringify({ id: d.id, stripLengths: d.stripLengths });
  showDeviceInfo();
  renderZones();
  if (key === shownDevice) {
    // Same controller and strips: zones may have changed. Refresh the list, keeping the choice.
    const before = els.strip.value;
    showStrips(before);
    if (els.strip.value !== before) loadSettings().catch((e) => setStatus(e.message, 'error'));
    return;
  }
  shownDevice = key;
  showStrips();
  loadSettings().catch((e) => setStatus(e.message, 'error'));
}
App.onDevicesChanged(onDevicesChanged);

function showDeviceInfo() {
  $('device-info').textContent = `${stripSummary(currentDevice())} total`;
}

// Fills the Strip dropdown for the selected controller: strips, then its zones.
function showStrips(keep = null) {
  const d = currentDevice();
  els.strip.innerHTML = '';
  if (d.stripCount > 1) els.strip.add(new Option('All strips', 'all'));
  let first = 1;
  d.stripLengths.forEach((len, i) => {
    els.strip.add(new Option(`Strip ${i + 1}: ${fmt(len)} lights (${fmt(first)}–${fmt(first + len - 1)})`, i + 1));
    first += len;
  });
  if (d.zones.length) {
    const group = document.createElement('optgroup');
    group.label = 'Zones';
    for (const z of d.zones) group.appendChild(new Option(`Zone: ${z.name} (lights ${fmt(z.start)}–${fmt(z.end)})`, `z${z.id}`));
    els.strip.appendChild(group);
  }
  const values = [...els.strip.options].map((o) => o.value);
  els.strip.value = keep && values.includes(keep) ? keep : '1';
  $('strip-field').hidden = d.stripCount === 1 && !d.zones.length;
  $('strip-label').textContent = d.zones.length ? 'Strip or zone' : 'Strip';
}

// "each bulb ≈ 12 lights" for the selected strip (or the range across all strips).
function updateScale() {
  const d = currentDevice();
  if (settings && settings.effect === 'repeated') {
    $('preview-scale').textContent = '· the first 25 lights';
    return;
  }
  const z = selectedZone();
  const lens = z ? [z.end - z.start + 1] : els.strip.value === 'all' ? d.stripLengths : [d.stripLengths[els.strip.value - 1]];
  const per = (len) => { const v = len / GRID; return Number.isInteger(v) ? v : Number(v.toFixed(1)); };
  const lo = per(Math.min(...lens));
  const hi = per(Math.max(...lens));
  $('preview-scale').textContent = hi <= 1 ? '' : `· each bulb ≈ ${lo === hi ? lo : `${lo}–${hi}`} lights`;
}

async function loadSettings() {
  els.settings.disabled = true;
  updateScale();
  const { settings: s, savedAt } = await api(settingsUrl());
  settings = s;
  savedJson = JSON.stringify(s); // baseline for detecting unsaved edits
  rpShown = null;
  syncInputs();
  els.settings.disabled = false;
  const which = els.strip.value === 'all'
    ? `Strip 1 settings shown; **Save** and **Apply** will set every strip${currentDevice().zones.length ? ' (zones keep their own looks)' : ''}.` : '';
  updateStatus([savedAt ? `Saved settings loaded (${savedAt} UTC).` : 'No saved settings yet: showing defaults.', which].join(' ').trim());
}

const isDirty = () => settings && JSON.stringify(settings) !== savedJson;

// Switching controller/strip discards unsaved edits, so confirm first.
let lastDevice = null;
let lastStrip = null;
els.device.addEventListener('focus', () => { lastDevice = els.device.value; });
els.strip.addEventListener('focus', () => { lastStrip = els.strip.value; });

els.device.addEventListener('change', () => {
  if (isDirty() && !confirm('Discard unsaved changes?')) { els.device.value = lastDevice; return; }
  rememberSelection();
  showSelectedDevice();
});

function showSelectedDevice() {
  const d = currentDevice();
  shownDevice = JSON.stringify({ id: d.id, stripLengths: d.stripLengths });
  showDeviceInfo();
  renderZones();
  showStrips();
  loadSettings().catch((e) => setStatus(e.message, 'error'));
}
els.strip.addEventListener('change', () => {
  if (isDirty() && !confirm('Discard unsaved changes?')) { els.strip.value = lastStrip; return; }
  loadSettings().catch((e) => setStatus(e.message, 'error'));
});

// Presets tab → **Edit in Controls**: open this tab on the same controller with every strip
// (or the only strip) set to the preset, as unsaved changes to fine-tune, then Save or Apply.
App.editInControls = async (effect, color) => {
  if (isDirty() && !confirm('Discard unsaved changes on Controls?')) return;
  showTab('controls');
  const d = App.selectedDevice();
  if (!d) return;
  els.device.value = String(d.id);
  shownDevice = JSON.stringify({ id: d.id, stripLengths: d.stripLengths });
  showDeviceInfo();
  renderZones();
  showStrips();
  if ([...els.strip.options].some((o) => o.value === 'all')) els.strip.value = 'all';
  try { await loadSettings(); } catch (e) { setStatus(e.message, 'error'); return; }
  settings.effect = effect;
  if (!Effects.ownColors.has(effect)) settings.color = color;
  syncInputs();
  updateStatus(`**${Effects.get(effect)?.name || effect}** from **Presets**: adjust it, then **Save** or **Apply**.`);
};

// ---------- Settings inputs ----------
function syncInputs() {
  els.effect.value = settings.effect;
  els.color.value = settings.color;
  els.brightness.value = settings.brightness;
  els.speed.value = settings.speed;
  els.numLightsRp.value = String(settings.num_lights_rp);
  renderPatternInputs();
  updateVisibility();
}

// Brightness slider: the filled part of the track runs from dim to bright yellow, and the handle
// takes the yellow of the current brightness (CSS variables, see .brightness-slider).
const DIM_YELLOW = [92, 76, 0];      // #5c4c00 at the lowest brightness
const BRIGHT_YELLOW = [255, 236, 0]; // #ffec00 at full brightness
function paintBrightness(value) {
  const t = (value - 1) / 254;
  const rgb = DIM_YELLOW.map((c, i) => Math.round(c + (BRIGHT_YELLOW[i] - c) * t));
  els.brightness.style.setProperty('--fill', `${(t * 100).toFixed(1)}%`);
  els.brightness.style.setProperty('--thumb', `rgb(${rgb.join(', ')})`);
  els.brightness.style.setProperty('--glow', `rgba(255, 236, 0, ${(0.15 + 0.6 * t).toFixed(2)})`);
}

function updateVisibility() {
  const e = settings.effect;
  els.brightnessVal.textContent = Math.round((settings.brightness / 255) * 100) + '%';
  paintBrightness(settings.brightness);
  els.speedVal.textContent = Math.round((settings.speed / 255) * 100) + '%';
  $('speed-field').hidden = e === 'solid' || e === 'individual' || e === 'repeated';
  $('color-field').hidden = Effects.ownColors.has(e) || e === 'repeated' || e === 'individual';
  $('individual-tools').hidden = e !== 'individual';
  if (e !== 'individual' && pickerAnchor) closeLightPicker();
  $('rp-field').hidden = e !== 'repeated';
  $('rp-box').hidden = e !== 'repeated';
  updateRpNote();
  updateScale();
  els.preview.classList.toggle('paintable', e === 'individual');
}

function updateStatus(prefix) {
  setStatus(prefix || (isDirty() ? 'Unsaved changes.' : 'All changes saved.'));
}

function onChange() {
  settings.effect = els.effect.value;
  settings.color = els.color.value;
  settings.brightness = Number(els.brightness.value);
  settings.speed = Number(els.speed.value);
  const n = Number(els.numLightsRp.value);
  if (n !== settings.num_lights_rp) {
    settings.num_lights_rp = n;
    renderPatternInputs();
  }
  updateVisibility();
  updateStatus();
}
['effect', 'color', 'brightness', 'speed', 'numLightsRp'].forEach((k) => els[k].addEventListener('input', onChange));

// ---------- Repeated Pattern ----------
// One color picker per light in the pattern (num_lights_rp of them).
function renderPatternInputs() {
  const n = settings.num_lights_rp;
  $('rp-title').textContent = `Pattern for ${n} lights (lights 1–${n}, then it repeats)`;
  els.rpColors.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const cell = document.createElement('label');
    cell.className = 'rp-cell';
    cell.innerHTML = `<input type="color" aria-label="Pattern light ${i + 1}"><span>${i + 1}</span>`;
    const input = cell.querySelector('input');
    input.value = settings.pattern[i];
    input.addEventListener('input', () => {
      settings.pattern[i] = input.value;
      updateRpNote();
      updateStatus();
    });
    els.rpColors.appendChild(cell);
  }
}

const rpSnapshot = () => ({ num_lights_rp: settings.num_lights_rp, pattern: settings.pattern.slice(0, settings.num_lights_rp) });

function updateRpNote() {
  if (!settings || settings.effect !== 'repeated') return;
  const current = JSON.stringify(rpSnapshot());
  setRich($('rp-note'), !rpShown ? 'Tap **Preview** to see the pattern on the lights below.'
    : JSON.stringify(rpShown) === current ? 'Showing this pattern below.'
      : 'Pattern changed: tap **Preview** to update.');
}

$('rp-preview').addEventListener('click', () => {
  rpShown = rpSnapshot();
  updateRpNote();
});

// ---------- Save / Apply ----------
$('save').addEventListener('click', async () => {
  try {
    const { settings: s, savedAt } = await api(settingsUrl(), { method: 'PUT', body: settings });
    settings = s;
    savedJson = JSON.stringify(s);
    setStatus(`Saved${els.strip.value === 'all' ? ' to all strips' : selectedZone() ? ` for zone "${selectedZone().name}"` : ''} (${savedAt} UTC).`, 'ok');
    if (selectedZone() && !selectedZone().hasLook) App.reloadDevices().catch(() => {});
  } catch (e) { setStatus(e.message, 'error'); }
});

$('apply').addEventListener('click', async () => {
  const btn = $('apply');
  btn.disabled = true;
  setStatus('Sending to the controller…');
  try {
    const r = await api(settingsUrl('apply'), { method: 'POST', body: settings });
    let msg = `Applied to ${targetName()}.`;
    if (r.movedTo) {
      // The router gave the controller a new IP address: we found it and saved the new one.
      msg += ` The controller had moved to ${r.movedTo}; the app updated it.`;
      const d = currentDevice();
      d.host = r.movedTo;
      els.device.selectedOptions[0].textContent = `${d.name} (${d.host})`;
    }
    if (r.warning) setStatus(`${msg} Warning: ${r.warning}`, 'warn');
    else setStatus(msg, 'ok');
  } catch (e) {
    setStatus(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------- Live preview ----------
const bulbs = [];
for (let i = 0; i < GRID; i++) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'bulb';
  b.setAttribute('aria-label', `Light ${i + 1}`);
  b.innerHTML = `<span class="glow"></span><span class="num">${i + 1}</span>`;
  b.addEventListener('click', () => {
    if (!settings || settings.effect !== 'individual') return;
    openLightPicker(i, b);
  });
  els.preview.appendChild(b);
  bulbs.push(b.querySelector('.glow')); // paintBulb lights the glow; the number stays readable
}

// ---------- Individual Light: color panel per light ----------
// Tapping a light opens a small panel next to it (a sheet along the bottom on phones) with
// swatches and a "More colors" input. The panel is a real, visible element, so it opens on
// every browser; the color input inside it is tapped by the user directly.
const SWATCHES = ['#ffffff', '#fff1d0', '#ffd27a', '#efc07b', '#ff9a3c', '#ff5a1f',
  '#ff0000', '#ff3d7f', '#c0399b', '#8a2be2', '#3f51ff', '#0f3460',
  '#00a2ff', '#00e5ff', '#00c896', '#00ff40', '#9be000', '#000000'];
const popover = $('light-popover');
const picker = $('light-picker');
let pickerTarget = null;
let pickerAnchor = null;

$('light-swatches').innerHTML = SWATCHES.map((c) =>
  `<button type="button" data-color="${c}" style="--sw:${c}" aria-label="${c === '#000000' ? 'Off' : c}" aria-pressed="false"></button>`).join('');

function setLightColor(color) {
  if (pickerTarget === null || !settings) return;
  settings.pixels[pickerTarget] = color;
  picker.value = color;
  markSwatch(color);
  updateStatus();
}
function markSwatch(color) {
  for (const btn of $('light-swatches').children) btn.setAttribute('aria-pressed', String(btn.dataset.color === color.toLowerCase()));
}

function openLightPicker(target, anchor) {
  if (pickerAnchor) pickerAnchor.classList.remove('picking');
  pickerTarget = target;
  pickerAnchor = anchor;
  anchor.classList.add('picking');
  const color = settings.pixels[target];
  picker.value = color;
  markSwatch(color);
  $('light-popover-title').textContent = `Light ${target + 1}`;
  popover.hidden = false;
  // Below the light (above it if there's no room), kept inside the window.
  const r = anchor.getBoundingClientRect();
  const w = popover.offsetWidth, h = popover.offsetHeight;
  const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8));
  const top = r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
  Object.assign(popover.style, { left: `${left}px`, top: `${top}px` });
  // Phones show the panel as a sheet along the bottom: scroll so the light stays visible above it.
  if (!matchMedia('(max-width: 480px)').matches) return;
  document.body.classList.add('sheet-open');
  document.body.style.setProperty('--sheet-h', `${popover.offsetHeight + 16}px`);
  const sheetTop = popover.getBoundingClientRect().top;
  if (r.bottom + 16 > sheetTop) scrollBy({ top: r.bottom + 16 - sheetTop, behavior: 'smooth' });
}

function closeLightPicker() {
  if (pickerAnchor) pickerAnchor.classList.remove('picking');
  pickerAnchor = null;
  pickerTarget = null;
  popover.hidden = true;
  document.body.classList.remove('sheet-open');
}

$('light-swatches').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-color]');
  if (btn) setLightColor(btn.dataset.color);
});
picker.addEventListener('input', () => setLightColor(picker.value));
$('light-popover-done').addEventListener('click', closeLightPicker);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !popover.hidden) closeLightPicker(); });
// Tapping anywhere else (except another light, which moves the panel) closes it.
document.addEventListener('pointerdown', (e) => {
  if (popover.hidden || popover.contains(e.target) || e.target.closest('.preview.paintable .bulb')) return;
  closeLightPicker();
});

// ---------- Grid / House view ----------
// House view, Brick Home (default): the snowy brick ranch with a cream gable over the porch and a
// one-car garage. The 25 lights run along its roof edges, in the drawing's own 1000 x 640
// coordinates: the left eave, up and over the porch gable, then the right eave past the garage.
// House view, My House: the user's photo, with the lights along the lines they marked on it in
// Settings (points from 0 to 1 across and down the photo).
const HOUSE_W = 1000;
const HOUSE_H = 640;
const ROOFLINES = [
  // one run: left eave, up and over the porch gable, then the right eave past the garage
  [[132, 342], [282, 342], [392, 210], [502, 342], [868, 342]],
];
const previewPhoto = $('preview-photo');

function placeHouseLights(house) {
  const mine = house && house.type === 'mine' && house.photoUrl && house.lines.length;
  const points = mine
    ? HouseGeo.distribute(house.lines, GRID).map(([x, y]) => [x * 100, y * 100])
    : HouseGeo.distribute(ROOFLINES, GRID).map(([x, y]) => [(x / HOUSE_W) * 100, (y / HOUSE_H) * 100]);
  els.preview.querySelectorAll('.bulb').forEach((el, i) => {
    const [x, y] = points[i] || points[points.length - 1];
    el.style.setProperty('--hx', `${x}%`);
    el.style.setProperty('--hy', `${y}%`);
  });
  els.preview.classList.toggle('photo', Boolean(mine));
  previewPhoto.hidden = !mine;
  if (mine) {
    previewPhoto.onload = () => els.preview.style.setProperty('--photo-ratio', `${previewPhoto.naturalWidth} / ${previewPhoto.naturalHeight}`);
    if (previewPhoto.getAttribute('src') !== house.photoUrl) previewPhoto.src = house.photoUrl;
    else if (previewPhoto.complete) previewPhoto.onload();
  }
}
placeHouseLights(null);
App.onHouseChanged(placeHouseLights);

// Brick Home in 3D (house3d.js): the model replaces the flat drawing once three.js has loaded, and
// the lights follow its roofline. Drag sideways to turn the house (double-tap to reset); it goes back
// to the front three-quarter view and holds still while lights are being painted.
// Without WebGL the flat drawing above stays.
let house3d = null;
const houseBulbs = [...els.preview.querySelectorAll('.bulb')];
House3D.whenReady(() => {
  try {
    house3d = House3D.mount(els.preview, {
      count: GRID,
      mode: 'drag',
      active: () => els.preview.classList.contains('house') && !els.preview.classList.contains('photo'),
      onPlace: (pts) => pts.forEach(([x, y], i) => {
        houseBulbs[i].style.setProperty('--hx', `${x}%`);
        houseBulbs[i].style.setProperty('--hy', `${y}%`);
      }),
    });
    els.preview.classList.add('three');
  } catch { /* no WebGL: keep the drawing */ }
});

function setView(view) {
  els.preview.classList.toggle('house', view === 'house');
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  try { localStorage.setItem('previewView', view); } catch { /* not available: fine */ }
}
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
let savedView = 'grid';
try { savedView = localStorage.getItem('previewView') || 'grid'; } catch { /* use grid */ }
setView(savedView === 'house' ? 'house' : 'grid');

function frame(ms) {
  if (settings) {
    const { effect, color, speed, brightness, pixels } = settings;
    const t = (ms / 1000) * Effects.speedFactor(speed);
    const bri = 0.35 + 0.65 * (brightness / 255); // keep dim settings visible on screen

    const glow = house3d ? [] : null;
    for (let i = 0; i < GRID; i++) {
      let c = color;
      let level = 1;
      if (effect === 'individual') c = pixels[i];
      else if (effect === 'repeated') {
        if (rpShown) c = rpShown.pattern[i % rpShown.num_lights_rp];
        else level = 0; // nothing previewed yet
      } else [c, level] = Effects.frame(effect, i, GRID, t, color); // effects.js
      paintBulb(bulbs[i], c, level * bri);
      if (glow) glow.push([c, level * bri]);
    }
    if (house3d) {
      house3d.setGlow(glow);
      house3d.setMode(els.preview.classList.contains('paintable') ? 'fixed' : 'drag');
    }
  }
  requestAnimationFrame(frame);
}

function paintBulb(el, color, level) {
  if (level <= 0.02) {
    el.style.background = '';
    el.style.boxShadow = '';
    el.style.opacity = '';
    return;
  }
  // Glass marble: solid color, shaded lower right (inset), with a soft glow around it.
  el.style.background = color;
  const house = el.closest('.preview.house');
  const shade = house ? 'inset -1px -2px 3px rgba(0, 0, 0, 0.42)' : 'inset -3px -5px 9px rgba(0, 0, 0, 0.42)';
  el.style.boxShadow = `${shade}, 0 0 ${4 + 12 * level}px ${1 + 3 * level}px ${color}`;
  el.style.opacity = String(0.25 + 0.75 * level);
}

requestAnimationFrame(frame);
