// Settings tab: appearance (Automatic / Light / Dark), the account's time zone, and Sign out.
const settingsEls = {
  themeButtons: [...document.querySelectorAll('[data-theme-choice]')],
  themeNote: $('theme-note'),
  tzDevice: $('tz-device'), tz: $('settings-tz'), tzNote: $('settings-tz-note'),
  tzStatus: $('tz-status'), tzResults: $('tz-results'), tzSave: $('tz-save'),
};
const tzMode = () => document.querySelector('input[name="tz-mode"]:checked').value;

// Saves a setting. A time zone change also updates the schedules on the controllers.
const saveTheme = (theme) => api('/api/me/settings', { method: 'PUT', body: { theme } });
const saveTimeZone = (timeZone) => api('/api/me/settings', { method: 'PUT', body: { timeZone, deviceZone } });

// ---------- Appearance ----------
const THEME_NOTES = {
  auto: 'Matches this phone or computer: light or dark, whichever it is set to.',
  light: 'Always light.',
  dark: 'Always dark.',
};
// Tapping a choice only selects it; Apply switches the look and saves it to the account.
let themeSelected = 'auto';
function showTheme(choice) {
  themeSelected = choice;
  for (const b of settingsEls.themeButtons) b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice));
  settingsEls.themeNote.textContent = THEME_NOTES[choice];
  const current = App.me.theme || 'auto';
  $('theme-apply').disabled = choice === current;
  setThemeStatus(choice === current ? '' : 'Tap Apply to use this appearance.');
}
function setThemeStatus(text, kind = '') {
  $('theme-status').textContent = text;
  $('theme-status').className = `status ${kind}`;
}

for (const b of settingsEls.themeButtons) {
  b.addEventListener('click', () => showTheme(b.dataset.themeChoice));
}

$('theme-apply').addEventListener('click', async () => {
  const choice = themeSelected;
  const apply = $('theme-apply');
  apply.disabled = true;
  try {
    await saveTheme(choice);
    App.me.theme = choice;
    window.Theme.set(choice);
    showTheme(choice);
    setThemeStatus(`Applied: ${{ auto: 'Automatic', light: 'Light', dark: 'Dark' }[choice]}.`, 'ok');
  } catch (e) {
    apply.disabled = false;
    setThemeStatus(e.message, 'error');
  }
});

// ---------- Time zone ----------
function fillZoneList() {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* older browsers: just this device's and the saved one */ }
  const list = [...new Set([deviceZone, App.me.timeZone, ...zones].filter(Boolean))];
  settingsEls.tz.innerHTML = '';
  for (const z of list) settingsEls.tz.add(new Option(zoneName(z) + (z === deviceZone ? ' (this device)' : ''), z));
}

const chosenZone = () => (tzMode() === 'auto' ? null : settingsEls.tz.value);

async function describeSettingsZone() {
  const name = chosenZone() || deviceZone;
  settingsEls.tz.disabled = tzMode() === 'auto';
  try {
    const z = await api(`/api/devices/time-zone?name=${encodeURIComponent(name)}`);
    if ((chosenZone() || deviceZone) !== name) return;
    settingsEls.tzNote.textContent = `Controller clock: ${z.label}.`;
    settingsEls.tzNote.classList.toggle('warn', !z.exact);
  } catch { settingsEls.tzNote.textContent = ''; }
  const changed = chosenZone() !== (App.me.timeZone || null);
  if (changed) setTzStatus('Unsaved change: tap Save time zone.');
  else if (settingsEls.tzStatus.textContent.startsWith('Unsaved')) setTzStatus('');
}

function setTzStatus(text, kind = '') {
  settingsEls.tzStatus.textContent = text;
  settingsEls.tzStatus.className = `status ${kind}`;
}

function showSettings() {
  showTheme(App.me.theme || 'auto');
  settingsEls.tzDevice.textContent = `(${zoneName(deviceZone)})`;
  fillZoneList();
  document.querySelector(`input[name="tz-mode"][value="${App.me.timeZone ? 'manual' : 'auto'}"]`).checked = true;
  settingsEls.tz.value = App.me.timeZone || deviceZone;
  describeSettingsZone();
}
App.onSettingsChanged(showSettings);

document.querySelectorAll('input[name="tz-mode"]').forEach((r) => r.addEventListener('change', describeSettingsZone));
settingsEls.tz.addEventListener('change', describeSettingsZone);

$('tz-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const timeZone = chosenZone();
  settingsEls.tzSave.disabled = true;
  settingsEls.tzResults.innerHTML = '';
  setTzStatus('Saving, and updating the schedules on your controllers…');
  try {
    const r = await saveTimeZone(timeZone);
    App.me.timeZone = r.timeZone;
    const failed = r.schedules.filter((x) => !x.ok);
    const zone = zoneName(App.timeZone());
    if (!r.schedules.length) setTzStatus(`Saved: ${zone}.`, 'ok');
    else setTzStatus(`Saved: ${zone}. ${failed.length ? 'Some schedules need attention:' : 'Schedules updated:'}`, failed.length ? 'warn' : 'ok');
    for (const x of r.schedules) {
      const li = document.createElement('li');
      li.className = x.ok ? 'ok' : 'error';
      li.textContent = `${x.name}: ${x.message}`;
      settingsEls.tzResults.appendChild(li);
    }
    App.settingsChanged();
  } catch (err) {
    setTzStatus(err.message, 'error');
  } finally {
    settingsEls.tzSave.disabled = false;
  }
});
