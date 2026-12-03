// Settings tab: appearance (Automatic / Light / Dark), house type (Brick Home or My House) and Sign out.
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
  window.Theme.preview(choice); // the app changes as soon as a choice is tapped; Apply keeps it
  for (const b of settingsEls.themeButtons) b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice));
  settingsEls.themeNote.textContent = THEME_NOTES[choice];
  const current = App.me.theme || 'auto';
  $('theme-apply').disabled = choice === current;
  setThemeStatus(choice === current ? '' : `Showing ${{ auto: 'Automatic', light: 'Light', dark: 'Dark' }[choice]}. Tap **Apply** to keep it.`);
}
function setThemeStatus(text, kind = '') {
  setRich($('theme-status'), text);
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

// Leaving Settings without tapping Apply goes back to the saved appearance.
tabListeners.push((name) => {
  if (name !== 'settings' && App.me && themeSelected !== (App.me.theme || 'auto')) showTheme(App.me.theme || 'auto');
});

function showSettings() {
  showTheme(App.me.theme || 'auto');
}
App.onSettingsChanged(showSettings);

// ---------- House type ----------
// Brick Home (default) is the drawing the preview has always used. My House: the user uploads a
// photo of their house and taps along the rooflines where their lights are; the preview on
// Controls then shows the lights on that photo.
const PREVIEW_LIGHTS = 25;           // lights in the preview (as on Controls)
const MAX_PHOTO_SIDE = 1600;         // the photo is shrunk to this before upload
const MAX_FILE_BYTES = 40 * 1024 * 1024;
const PHOTOS_ALLOWED_KEY = 'lightops-photos-allowed';

const house = {
  choices: [...document.querySelectorAll('[data-house]')],
  my: $('my-house'), upload: $('photo-upload'), input: $('photo-input'), hint: $('photo-hint'),
  editor: $('line-editor'), stage: $('photo-stage'), img: $('photo-img'), svg: $('photo-lines'),
  info: $('lines-info'), status: $('house-status'), save: $('house-save'), thumb: $('mine-thumb'),
  permission: $('photo-permission'),
};
let houseSelected = 'brick';
let draftLines = [[]];  // the lines being marked: [[[x, y], …], …], x and y from 0 to 1
let savedHouseJson = '';

const usableLines = () => draftLines.filter((l) => l.length >= 2);
const houseState = () => JSON.stringify({ type: houseSelected, lines: houseSelected === 'mine' ? usableLines() : null });

function setHouseStatus(text, kind = '') {
  setRich(house.status, text);
  house.status.className = `status ${kind}`;
}

function showHouse(h) {
  houseSelected = h.type;
  draftLines = h.lines.length ? h.lines.map((l) => l.map((p) => [...p])) : [[]];
  savedHouseJson = houseState();
  showHousePhoto(h.photoUrl);
  renderHouse();
  setHouseStatus('');
}

function showHousePhoto(url) {
  house.editor.hidden = !url;
  house.upload.textContent = url ? 'Choose a different photo' : 'Upload a photo of your house';
  if (url) {
    if (house.img.getAttribute('src') !== url) house.img.src = url;
    house.thumb.style.backgroundImage = `url("${url}")`;
    house.thumb.classList.add('has-photo');
  }
}

function renderHouse() {
  for (const b of house.choices) b.setAttribute('aria-pressed', String(b.dataset.house === houseSelected));
  house.my.hidden = houseSelected !== 'mine';
  drawLines();
  const changed = houseState() !== savedHouseJson;
  const mineReady = Boolean(App.me.house.photoUrl) && usableLines().length > 0;
  house.save.disabled = !changed || (houseSelected === 'mine' && !mineReady);
  if (houseSelected === 'mine' && !App.me.house.photoUrl) setHouseStatus('Tap **Upload a photo of your house** to start.');
  else if (houseSelected === 'mine' && !mineReady) setHouseStatus('Mark at least one light line on the photo.');
  else if (changed) setHouseStatus('Tap **Save house** to use this in the preview.');
  else if (!/Saved/.test(house.status.textContent)) setHouseStatus('');
}

for (const b of house.choices) b.addEventListener('click', () => { houseSelected = b.dataset.house; renderHouse(); });

// ----- Line editor -----
// The overlay uses the photo's own proportions: 1000 wide, height to match.
function stageSize() {
  const w = house.img.naturalWidth || 4;
  const h = house.img.naturalHeight || 3;
  return { W: 1000, H: Math.round((1000 * h) / w) };
}

function drawLines() {
  if (house.editor.hidden) return;
  const { W, H } = stageSize();
  const ns = 'http://www.w3.org/2000/svg';
  house.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  house.svg.innerHTML = '';
  const add = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    house.svg.appendChild(el);
    return el;
  };
  draftLines.forEach((line, li) => {
    const current = li === draftLines.length - 1;
    if (line.length >= 2) {
      add('polyline', { points: line.map(([x, y]) => `${x * W},${y * H}`).join(' '), class: `mark-line${current ? ' current' : ''}` });
    }
    line.forEach(([x, y], pi) => add('circle', { cx: x * W, cy: y * H, r: pi === line.length - 1 && current ? 11 : 8, class: `mark-point${current ? ' current' : ''}` }));
  });
  // Where the preview's lights will go.
  for (const [x, y] of HouseGeo.distribute(draftLines, PREVIEW_LIGHTS)) {
    add('circle', { cx: x * W, cy: y * H, r: 13, class: 'mark-glow' });
    add('circle', { cx: x * W, cy: y * H, r: 5, class: 'mark-bulb' });
  }
  const lines = usableLines().length;
  house.info.textContent = !lines
    ? (draftLines.at(-1).length === 1 ? 'Now tap the next corner of the roofline.' : 'Tap the photo where your lights start.')
    : `${lines} light ${lines === 1 ? 'line' : 'lines'} marked: the ${PREVIEW_LIGHTS} preview lights are spread along ${lines === 1 ? 'it' : 'them'}.`;
  $('line-undo').disabled = draftLines.every((l) => !l.length);
  $('line-clear').disabled = $('line-undo').disabled;
  $('line-new').disabled = draftLines.at(-1).length < 2 || draftLines.length >= 12;
}

house.stage.addEventListener('click', (e) => {
  const r = house.img.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  const line = draftLines.at(-1);
  if (line.length >= 60) return;
  line.push([Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
  renderHouse();
});
house.img.addEventListener('load', drawLines);
$('line-new').addEventListener('click', () => { draftLines.push([]); renderHouse(); });
$('line-undo').addEventListener('click', () => {
  if (!draftLines.at(-1).length && draftLines.length > 1) draftLines.pop();
  draftLines.at(-1).pop();
  renderHouse();
});
$('line-clear').addEventListener('click', () => { draftLines = [[]]; renderHouse(); });

// ----- Photo upload -----
// Ask first (once per device), then open the phone's photo library / camera.
function remembered() { try { return localStorage.getItem(PHOTOS_ALLOWED_KEY) === 'yes'; } catch { return false; } }
house.upload.addEventListener('click', () => {
  if (remembered()) { house.input.click(); return; }
  house.permission.showModal();
});
house.permission.addEventListener('close', () => {
  if (house.permission.returnValue !== 'allow') {
    setHouseStatus('No problem: you can upload a photo any time from here.');
    return;
  }
  try { localStorage.setItem(PHOTOS_ALLOWED_KEY, 'yes'); } catch { /* ask again next time */ }
  house.input.click();
});

// Reads any photo the browser can open (iPhone Safari opens HEIC), shrinks it and re-saves it as
// JPEG. Re-saving also drops the location and camera details stored in the original.
async function photoToJpeg(file) {
  let source;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('unreadable'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = source.width || source.naturalWidth;
  const h = source.height || source.naturalHeight;
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
}

house.input.addEventListener('change', async () => {
  const file = house.input.files[0];
  house.input.value = '';
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) { setHouseStatus('That photo is too large. Choose one under 40 MB.', 'error'); return; }
  house.upload.disabled = true;
  setHouseStatus('Preparing the photo…');
  try {
    let jpeg;
    try { jpeg = await photoToJpeg(file); } catch {
      throw new Error('This photo can\'t be opened here. Choose a JPEG or PNG photo (HEIC photos open on iPhone).');
    }
    setHouseStatus('Uploading…');
    const res = await fetch('/api/me/house-photo', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
    App.me.house = data.house;
    App.houseChanged();
    houseSelected = 'mine';
    draftLines = [[]];
    savedHouseJson = JSON.stringify({ type: data.house.type, lines: null });
    showHousePhoto(data.house.photoUrl);
    renderHouse();
    setHouseStatus('Photo uploaded. Now tap along the roofline where your lights are.', 'ok');
    house.stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    setHouseStatus(e.message, 'error');
  } finally {
    house.upload.disabled = false;
  }
});

house.save.addEventListener('click', async () => {
  house.save.disabled = true;
  try {
    const body = { type: houseSelected };
    if (houseSelected === 'mine') body.lines = usableLines();
    const { house: saved } = await api('/api/me/house', { method: 'PUT', body });
    App.me.house = saved;
    App.houseChanged();
    showHouse(saved);
    setHouseStatus(saved.type === 'mine'
      ? 'Saved. The **House** preview on **Controls** now shows your house.'
      : 'Saved. The **House** preview on **Controls** shows the **Brick Home**.', 'ok');
  } catch (e) {
    setHouseStatus(e.message, 'error');
    renderHouse();
  }
});

// Show the saved house on load, and after changes, unless there are unsaved edits here.
App.onHouseChanged((h) => { if (!savedHouseJson || houseState() === savedHouseJson) showHouse(h); });

// ---------- Account: change password and recovery code ----------
// Both ask for the current password. Three wrong ones in a row lock the account (as at sign-in)
// and sign it out everywhere, so the app goes back to the sign-in page.
function setAccountStatus(id, text, kind = '') {
  setRich($(id), text);
  $(id).className = `status ${kind}`;
}
function lockedOut(e) {
  if (!e.data?.locked) return false;
  sessionStorage.setItem('signinMessage', e.message);
  window.location.href = '/signin';
  return true;
}

function showRecoveryHint() {
  setRich($('recovery-hint'), App.me.hasRecoveryCode
    ? 'Your account has a recovery code. It resets your password on the sign-in page (**Forgot password?**). ' +
      'Lost it? Create a new one: the old one stops working.'
    : 'No recovery code yet. Create one so you can reset your password if you forget it.');
}
App.onSettingsChanged(showRecoveryHint);

$('password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (!f.current.value || !f.password.value) return setAccountStatus('password-status', 'Enter your current and new passwords.', 'error');
  if (f.password.value !== f.confirm.value) return setAccountStatus('password-status', 'New passwords do not match.', 'error');
  $('password-save').disabled = true;
  try {
    await api('/api/me/password', { method: 'PUT', body: { current: f.current.value, password: f.password.value } });
    f.reset();
    setAccountStatus('password-status', 'Password changed. Other phones and computers signed in to this account were signed out.', 'ok');
  } catch (err) {
    if (!lockedOut(err)) setAccountStatus('password-status', err.message, 'error');
  } finally {
    $('password-save').disabled = false;
  }
});

$('recovery-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (!f.current.value) return setAccountStatus('recovery-status', 'Enter your current password.', 'error');
  $('recovery-new').disabled = true;
  try {
    const { recoveryCode } = await api('/api/me/recovery-code', { method: 'POST', body: { current: f.current.value } });
    f.reset();
    App.me.hasRecoveryCode = true;
    showRecoveryHint();
    $('account-code').textContent = recoveryCode;
    $('account-code').hidden = false;
    setAccountStatus('recovery-status', 'Save this code somewhere safe. It is shown only once.', 'ok');
  } catch (err) {
    if (!lockedOut(err)) setAccountStatus('recovery-status', err.message, 'error');
  } finally {
    $('recovery-new').disabled = false;
  }
});

// ---------- Section tabs ----------
// Settings opens with its sections closed: tapping a tab shows that section, tapping it again
// closes it. Account Settings has its own tabs (Change Password, Recovery Code) that work the same way.
function sectionTabs(attr, onChange) {
  const tabs = [...document.querySelectorAll(`[${attr}]`)];
  const open = (id) => {
    for (const t of tabs) {
      const on = t.getAttribute(attr) === id;
      t.setAttribute('aria-selected', String(on));
      $(t.getAttribute(attr)).hidden = !on;
    }
    onChange?.(id);
  };
  for (const t of tabs) {
    t.addEventListener('click', () => open(t.getAttribute('aria-selected') === 'true' ? null : t.getAttribute(attr)));
  }
  return open;
}
const openSettingsSection = sectionTabs('data-settings-tab', (id) => { $('settings-pick').hidden = Boolean(id); });
sectionTabs('data-account-tab');
// The setup guide opens the section it is pointing at.
App.openSettingsSection = openSettingsSection;
