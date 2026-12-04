// Presets tab: every effect as a card with its icon and a small row of lights playing it.
// The chosen preset also plays on the house at the top of the tab, which stays in view while the
// cards scroll. Tap a card to choose it, then **Apply** sends it to every strip of the controller (zones keep
// their own looks), or **Edit in Controls** opens it there to change its color and speed.
// The bookmark in each card's corner saves it to **My Presets** (kept on the account); the
// **All** / **My Presets** buttons switch the gallery between every preset and the saved ones.
const PRESET_BULBS = 8;
const pre = {
  device: $('presets-device'), gallery: $('preset-gallery'), status: $('presets-status'),
  apply: $('preset-apply'), edit: $('preset-edit'), hint: $('presets-hint'),
};
let presetChoice = 'solid';
let presetsVisible = false;

const presetDevice = () => App.devices.find((d) => String(d.id) === pre.device.value);
const setPresetStatus = (text, kind = '') => { setRich(pre.status, text); pre.status.className = `status ${kind}`; };

// ---------- Cards ----------
const RIBBON = '<svg viewBox="0 0 18 24" aria-hidden="true"><path d="M2 1h14v21l-7-5-7 5z"/></svg>';
let favorites = new Set();
let presetFilter = null; // 'all' | 'mine'; chosen when the account loads

pre.gallery.innerHTML = Effects.LIST.map((e) => `
  <div class="preset-card" role="button" tabindex="0" data-id="${e.id}" aria-pressed="false" aria-label="${e.name}: ${e.blurb}">
    <button type="button" class="preset-mark" data-mark="${e.id}" aria-pressed="false">${RIBBON}</button>
    <span class="preset-top"><span class="preset-medal">${Effects.iconSvg(e.id)}</span><strong>${e.name}</strong></span>
    <span class="preset-bed" aria-hidden="true">${'<span class="preset-bulb"></span>'.repeat(PRESET_BULBS)}</span>
    <small>${e.blurb}</small>
  </div>`).join('');
const cards = [...pre.gallery.querySelectorAll('.preset-card')].map((el) => ({
  el, id: el.dataset.id, bulbs: [...el.querySelectorAll('.preset-bulb')], mark: el.querySelector('.preset-mark'),
}));

// ---------- The house ----------
// The chosen preset plays on the house at the top of the tab: the 3D Brick Home (house3d.js, drag
// sideways to turn it), or
// the user's own photo with the lights where they marked them if they picked **My House**.
// Until three.js loads (or without WebGL) it shows the flat Brick Home drawing from Controls.
const STAGE_LIGHTS = 25;
const stage = { el: $('preset-house'), photo: $('preset-photo'), name: $('preset-playing'), house3d: null };
stage.el.insertAdjacentHTML('beforeend', '<span class="bulb"><span class="glow"></span></span>'.repeat(STAGE_LIGHTS));
stage.bulbs = [...stage.el.querySelectorAll('.bulb')];
stage.glows = stage.bulbs.map((b) => b.querySelector('.glow'));
const drawing = $('preview').querySelector('.house-art');
if (drawing) stage.el.prepend(drawing.cloneNode(true));

function placeStageLights(points) {
  stage.bulbs.forEach((el, i) => {
    const [x, y] = points[i] || points[points.length - 1] || [50, 50];
    el.style.setProperty('--hx', `${x}%`);
    el.style.setProperty('--hy', `${y}%`);
  });
}
function showStageHouse(house) {
  const mine = house && house.type === 'mine' && house.photoUrl && house.lines && house.lines.length;
  stage.el.classList.toggle('photo', Boolean(mine));
  stage.photo.hidden = !mine;
  if (mine) {
    placeStageLights(HouseGeo.distribute(house.lines, STAGE_LIGHTS).map(([x, y]) => [x * 100, y * 100]));
    stage.photo.onload = () => stage.el.style.setProperty('--photo-ratio', `${stage.photo.naturalWidth} / ${stage.photo.naturalHeight}`);
    if (stage.photo.getAttribute('src') !== house.photoUrl) stage.photo.src = house.photoUrl;
    else if (stage.photo.complete) stage.photo.onload();
  } else if (!stage.house3d) {
    placeStageLights(HouseGeo.distribute(ROOFLINES, STAGE_LIGHTS).map(([x, y]) => [(x / HOUSE_W) * 100, (y / HOUSE_H) * 100]));
  }
}
showStageHouse(null);
App.onHouseChanged(showStageHouse);
House3D.whenReady(() => {
  try {
    stage.house3d = House3D.mount(stage.el, {
      count: STAGE_LIGHTS,
      mode: 'drag',
      active: () => presetsVisible && !stage.el.classList.contains('photo'),
      onPlace: placeStageLights,
    });
    stage.el.classList.add('three');
  } catch { /* no WebGL: keep the drawing */ }
});

// ---------- My Presets ----------
function showFavorites() {
  for (const c of cards) {
    const on = favorites.has(c.id);
    c.mark.setAttribute('aria-pressed', String(on));
    c.mark.setAttribute('aria-label', `${on ? 'Remove' : 'Save'} ${Effects.get(c.id).name} ${on ? 'from' : 'to'} My Presets`);
    c.mark.title = on ? 'Remove from My Presets' : 'Save to My Presets';
  }
  $('preset-count-all').textContent = String(cards.length);
  $('preset-count-mine').textContent = String(favorites.size);
  showFilter();
}
function showFilter() {
  const mine = presetFilter === 'mine';
  document.querySelectorAll('.preset-chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === presetFilter)));
  for (const c of cards) c.el.hidden = mine && !favorites.has(c.id);
  const empty = $('preset-empty');
  empty.hidden = !(mine && favorites.size === 0);
  if (!empty.hidden) setRich(empty, 'Nothing saved yet. Switch to **All** and tap the bookmark on a preset to keep it here.');
}
document.querySelectorAll('.preset-chip').forEach((b) => b.addEventListener('click', () => {
  presetFilter = b.dataset.filter;
  try { localStorage.setItem('presetFilter', presetFilter); } catch { /* not remembered: fine */ }
  showFilter();
}));
async function toggleFavorite(id) {
  const saved = !favorites.has(id);
  // Show it straight away; put it back if the server says no.
  if (saved) favorites.add(id); else favorites.delete(id);
  showFavorites();
  try {
    const r = await api('/api/me/favorite-presets', { method: 'PUT', body: { effect: id, saved } });
    favorites = new Set(r.favoritePresets);
    App.me.favoritePresets = r.favoritePresets;
    showFavorites();
  } catch (e) {
    if (saved) favorites.delete(id); else favorites.add(id);
    showFavorites();
    setPresetStatus(`Couldn't update **My Presets**: ${e.message}`, 'error');
  }
}
App.onSettingsChanged(() => {
  favorites = new Set(App.me.favoritePresets || []);
  if (!presetFilter) {
    let remembered = null;
    try { remembered = localStorage.getItem('presetFilter'); } catch { /* use the default */ }
    presetFilter = remembered === 'all' || remembered === 'mine' ? remembered : favorites.size ? 'mine' : 'all';
  }
  showFavorites();
});

function choosePreset(id) {
  presetChoice = id;
  for (const c of cards) c.el.setAttribute('aria-pressed', String(c.id === id));
  setRich(pre.apply, `Apply **${Effects.get(id).name}**`);
  stage.name.textContent = Effects.get(id).name;
  setPresetStatus('');
}
pre.gallery.addEventListener('click', (e) => {
  const mark = e.target.closest('.preset-mark');
  if (mark) { toggleFavorite(mark.dataset.mark); return; }
  const card = e.target.closest('.preset-card');
  if (card) choosePreset(card.dataset.id);
});
// Enter or Space picks the focused card; arrow keys move between the cards on show.
pre.gallery.addEventListener('keydown', (e) => {
  if (e.target.closest('.preset-mark')) return;
  const card = e.target.closest('.preset-card');
  if ((e.key === 'Enter' || e.key === ' ') && card) { e.preventDefault(); choosePreset(card.dataset.id); return; }
  const step = { ArrowRight: 1, ArrowDown: 2, ArrowLeft: -1, ArrowUp: -2 }[e.key];
  if (!step || !card) return;
  e.preventDefault();
  const shown = cards.filter((c) => !c.el.hidden);
  const k = Math.min(shown.length - 1, Math.max(0, shown.findIndex((c) => c.id === card.dataset.id) + step));
  choosePreset(shown[k].id);
  shown[k].el.focus();
});
choosePreset(presetChoice);

// ---------- Controller ----------
function onPresetDevices(devices) {
  const has = devices.length > 0;
  $('presets-empty').hidden = has;
  pre.apply.disabled = !has;
  pre.edit.disabled = !has;
  $('presets-device-field').hidden = !has;
  if (!has) { setRich(pre.hint, 'Previews play below. Add a controller in **Setup** to send them to your lights.'); return; }
  pre.device.innerHTML = '';
  for (const d of devices) pre.device.add(new Option(`${d.name} (${d.host})`, d.id));
  pre.device.value = String(App.selectedDevice().id);
  pre.device.closest('.field').classList.toggle('single', devices.length === 1);
  showPresetHint();
}
function showPresetHint() {
  const d = presetDevice();
  const zones = d && d.zones.length ? ' Zones keep their own looks.' : '';
  setRich(pre.hint, `Tap a preset to choose it, then **Apply** to send it to every strip.${zones} Tap the bookmark to save it to **My Presets**.`);
}
App.onDevicesChanged(onPresetDevices);
pre.device.addEventListener('focus', () => { pre.device.dataset.last = pre.device.value; });
pre.device.addEventListener('change', () => {
  if (!App.canSwitch()) { pre.device.value = pre.device.dataset.last; return; }
  App.selectDevice(pre.device.value, 'presets');
  showPresetHint();
  setPresetStatus('');
});
App.onSelectionChanged((id, from) => {
  if (from === 'presets' || !App.devices.some((d) => d.id === id)) return;
  pre.device.value = String(id);
  showPresetHint();
});

// ---------- Apply / Edit ----------
pre.apply.addEventListener('click', async () => {
  const d = presetDevice();
  if (!d) return;
  const fx = Effects.get(presetChoice);
  pre.apply.disabled = true;
  setPresetStatus(`Sending **${fx.name}** to ${d.name}…`);
  try {
    // Keep each strip's saved brightness and speed; only the effect and color change.
    const { settings } = await api(`/api/devices/${d.id}/strips/all/settings`);
    const body = { ...settings, effect: fx.id, color: Effects.ownColors.has(fx.id) ? settings.color : fx.color };
    const r = await api(`/api/devices/${d.id}/strips/all/apply`, { method: 'POST', body });
    if (r.movedTo) await App.reloadDevices();
    setPresetStatus(r.warning || `**${fx.name}** is on ${d.name}.`, r.warning ? 'warn' : 'ok');
  } catch (e) {
    setPresetStatus(e.message, 'error');
  } finally {
    pre.apply.disabled = false;
  }
});
pre.edit.addEventListener('click', () => App.editInControls(presetChoice, Effects.get(presetChoice).color));

// ---------- Previews ----------
// Only animate while the tab is on screen.
tabListeners.push((name) => {
  const was = presetsVisible;
  presetsVisible = name === 'presets';
  if (presetsVisible && !was) requestAnimationFrame(playPresets);
});
const stillPresets = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function playPresets(ms) {
  if (!presetsVisible) return;
  const t = stillPresets ? 2.2 : ms / 1000;
  for (const c of cards) {
    if (c.el.hidden) continue;
    const fx = Effects.get(c.id);
    c.bulbs.forEach((b, i) => { const [col, level] = fx.fx(i, PRESET_BULBS, t, fx.color); Effects.paint(b, col, level, true); });
  }
  const chosen = Effects.get(presetChoice);
  const glow = stage.glows.map((g, i) => {
    const [col, level] = chosen.fx(i, STAGE_LIGHTS, t, chosen.color);
    Effects.paint(g, col, level, true);
    return [col, level];
  });
  if (stage.house3d) stage.house3d.setGlow(glow);
  if (!stillPresets) requestAnimationFrame(playPresets);
}
