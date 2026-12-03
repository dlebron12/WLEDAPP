// Light / dark appearance (Option C's light and dark versions). Loaded in <head> so the page draws
// in the right theme straight away. The choice is 'auto' (follow the phone or computer), 'light'
// or 'dark'. It is saved to the account (Settings tab) and remembered on this device for the
// sign-in page and the first draw.
(function () {
  const KEY = 'lightops-theme';
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  let choice = 'auto';
  try { choice = localStorage.getItem(KEY) || 'auto'; } catch { /* private browsing: follow the device */ }

  function apply() {
    const theme = choice === 'auto' ? (dark.matches ? 'dark' : 'light') : choice;
    document.documentElement.setAttribute('data-theme', theme);
  }
  apply();
  dark.addEventListener('change', () => { if (choice === 'auto') apply(); });

  window.Theme = {
    get: () => choice,
    set(value) {
      choice = ['light', 'dark'].includes(value) ? value : 'auto';
      try { localStorage.setItem(KEY, choice); } catch { /* not remembered on this device */ }
      apply();
    },
  };
})();
