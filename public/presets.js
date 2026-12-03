// Presets tab: every effect as a card with its icon and a small row of lights playing it.
// Tap a card to choose it, then **Apply** sends it to every strip of the controller (zones keep
// their own looks), or **Edit in Controls** opens it there to change its color and speed.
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
pre.gallery.innerHTML = Effects.LIST.map((e) => `
  <button type="button" class="preset-card" role="option" data-id="${e.id}" aria-selected="false">
    <span class="preset-top"><span class="preset-medal">${Effects.iconSvg(e.id)}</span><strong>${e.name}</strong></span>
    <span class="preset-bed" aria-hidden="true">${'<span class="preset-bulb"></span>'.repeat(PRESET_BULBS)}</span>
    <small>${e.blurb}</small>
  </button>`).join('');
const cards = [...pre.gallery.querySelectorAll('.preset-card')].map((el) => ({
  el, id: el.dataset.id, bulbs: [...el.querySelectorAll('.preset-bulb')],
}));

function choosePreset(id) {
  presetChoice = id;
  for (const c of cards) c.el.setAttribute('aria-selected', String(c.id === id));
  setRich(pre.apply, `Apply **${Effects.get(id).name}**`);
  setPresetStatus('');
}
pre.gallery.addEventListener('click', (e) => {
  const card = e.target.closest('.preset-card');
  if (card) choosePreset(card.dataset.id);
});
// Arrow keys move between cards.
pre.gallery.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowDown: 2, ArrowLeft: -1, ArrowUp: -2 }[e.key];
  if (!step) return;
  e.preventDefault();
  const k = Math.min(cards.length - 1, Math.max(0, cards.findIndex((c) => c.id === presetChoice) + step));
  choosePreset(cards[k].id);
  cards[k].el.focus();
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
  setRich(pre.hint, `Tap a preset to see it, then **Apply** to send it to every strip.${zones} Use **Edit in Controls** to change its color or speed.`);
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
    const fx = Effects.get(c.id);
    c.bulbs.forEach((b, i) => { const [col, level] = fx.fx(i, PRESET_BULBS, t, fx.color); Effects.paint(b, col, level, true); });
  }
  if (!stillPresets) requestAnimationFrame(playPresets);
}
