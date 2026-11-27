// Settings tab: appearance (Automatic / Light / Dark) and Sign out.
const settingsEls = {
  themeButtons: [...document.querySelectorAll('[data-theme-choice]')],
  themeNote: $('theme-note'),
};

const saveTheme = (theme) => api('/api/me/settings', { method: 'PUT', body: { theme } });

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

function showSettings() {
  showTheme(App.me.theme || 'auto');
}
App.onSettingsChanged(showSettings);
