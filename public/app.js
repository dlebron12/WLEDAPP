// Shared by the Setup and Controls tabs: API calls, the list of controllers, tabs, account.
const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmt = (n) => n.toLocaleString();

// Sets an element's text; parts written **like this** are shown in bold. The app's text uses this
// for the names of tabs, sections and buttons, so they stand out wherever they're mentioned.
function setRich(el, text) {
  el.replaceChildren(...String(text ?? '').split(/\*\*(.+?)\*\*/).map((part, i) => (i % 2
    ? Object.assign(document.createElement('strong'), { textContent: part })
    : document.createTextNode(part))));
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 401) { window.location.href = '/'; throw new Error('Signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { data });
  return data;
}

// "4 strips: 300 + 300 + 250 + 120 = 970 lights"
function stripSummary(d) {
  const sum = d.stripCount > 1 ? `: ${d.stripLengths.map(fmt).join(' + ')}` : '';
  return `${plural(d.stripCount, 'strip')}${sum} = ${fmt(d.totalLights)} lights`;
}

// The signed-in user's controllers. Tabs subscribe with App.onDevicesChanged.
const App = {
  me: null,
  devices: [],
  listeners: [],
  onDevicesChanged(fn) { this.listeners.push(fn); },
  // The controller in use, shared by Dashboard and Controls (and remembered for next time).
  selectionListeners: [],
  switchGuards: [],
  onSelectionChanged(fn) { this.selectionListeners.push(fn); },
  // A tab can refuse a switch, e.g. Controls with unsaved changes (after asking).
  guardSwitch(fn) { this.switchGuards.push(fn); },
  canSwitch() { return this.switchGuards.every((fn) => fn()); },
  selectedDevice() {
    return this.devices.find((d) => d.id === this.me.selectedDeviceId) || this.devices[0] || null;
  },
  selectDevice(id, from) {
    id = Number(id);
    if (!id || this.me.selectedDeviceId === id) return;
    this.me.selectedDeviceId = id;
    api('/api/me/selected-device', { method: 'PUT', body: { deviceId: id } }).catch(() => {});
    this.selectionListeners.forEach((fn) => fn(id, from));
  },
  // The house shown in the preview changed (Settings → House type).
  houseListeners: [],
  onHouseChanged(fn) { this.houseListeners.push(fn); },
  houseChanged() { this.houseListeners.forEach((fn) => fn(this.me.house)); },
  settingsListeners: [],
  onSettingsChanged(fn) { this.settingsListeners.push(fn); },
  settingsChanged() { this.settingsListeners.forEach((fn) => fn()); },
  async reloadDevices() {
    this.devices = await api('/api/devices');
    this.listeners.forEach((fn) => fn(this.devices));
    return this.devices;
  },
};

// ---------- Tabs ----------
function showTab(name) {
  if (!['dashboard', 'controls', 'setup', 'settings'].includes(name)) name = 'dashboard';
  document.querySelectorAll('[data-tab]').forEach((t) => {
    const active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  $('tab-dashboard').hidden = name !== 'dashboard';
  $('tab-controls').hidden = name !== 'controls';
  $('tab-setup').hidden = name !== 'setup';
  $('tab-settings').hidden = name !== 'settings';
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  tabListeners.forEach((fn) => fn(name));
}
const tabListeners = [];
document.querySelectorAll('[data-tab]').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.goto)));
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

// ---------- Account ----------
async function signOut() {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/';
}
$('logout').addEventListener('click', signOut);
$('settings-logout').addEventListener('click', signOut);

// ---------- Start ----------
// DOMContentLoaded fires after all the scripts have run, so every tab has subscribed by then.
window.addEventListener('DOMContentLoaded', async () => {
  App.me = await api('/api/me');
  $('username').textContent = App.me.username;
  $('settings-username').textContent = App.me.username;
  document.querySelector('#password-form [name=username]').value = App.me.username;
  window.Theme.set(App.me.theme); // the account's choice wins over what this device remembered
  App.settingsChanged();
  App.houseChanged();
  await App.reloadDevices();
  // Open the getting-started guide's tab, else the tab from the URL, else Setup when there's
  // nothing to control yet.
  showTab(App.guideTab?.() || location.hash.slice(1) || (App.devices.length ? 'dashboard' : 'setup'));
});
