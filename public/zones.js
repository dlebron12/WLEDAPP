// Zones on the Controls tab: ranges of lights (numbered across all strips) that get their own
// look. The "light thread" draws the controller's lights as a string of bulbs, colored by zone.
const ZONE_COLORS = ['#4fc3f7', '#81c784', '#f06292', '#ffb74d', '#ba68c8', '#4db6ac', '#ff8a65', '#9575cd'];
const THREAD_BULBS = 36;

const zoneEls = {
  section: $('zones-section'), thread: $('zone-thread'), list: $('zone-list'), empty: $('zone-empty'),
  form: $('zone-form'), title: $('zone-form-title'), name: $('zone-name'), start: $('zone-start'), end: $('zone-end'),
  hint: $('zone-form-hint'), error: $('zone-form-error'), save: $('zone-save'), status: $('zone-status'),
};
let editingZoneId = null; // zone being edited, or null when creating

const zoneColor = (d, z) => ZONE_COLORS[d.zones.findIndex((x) => x.id === z.id) % ZONE_COLORS.length];
function setZoneStatus(text, kind = '') { setRich(zoneEls.status, text); zoneEls.status.className = `status ${kind}`; }

// "in Strip 1" / "across Strips 1–2"
function zoneStrips(d, start, end) {
  let first = 1;
  const hit = [];
  d.stripLengths.forEach((len, i) => {
    if (start <= first + len - 1 && end >= first) hit.push(i + 1);
    first += len;
  });
  if (!hit.length) return '';
  return hit.length === 1 ? `in Strip ${hit[0]}` : `across Strips ${hit[0]}–${hit[hit.length - 1]}`;
}

// ---------- Light thread ----------
function drawThread(draft = null) {
  const d = currentDevice();
  const total = d.totalLights;
  const W = 600;
  const H = 128;
  const x0 = 18;
  const x1 = W - 18;
  const wireY = 64;
  const xAt = (light) => x0 + ((light - 1) / Math.max(1, total - 1)) * (x1 - x0); // light 1 … total
  const n = Math.min(total, THREAD_BULBS);
  const zoneAt = (light) => d.zones.find((z) => light >= z.start && light <= z.end);
  const parts = [];
  // Wire, slightly draped between strip boundaries.
  let first = 1;
  const bounds = [];
  d.stripLengths.forEach((len) => { bounds.push([first, first + len - 1]); first += len; });
  parts.push(`<path class="thread-wire" d="M${x0} ${wireY} ${bounds.map(([a, b]) => `Q ${(xAt(a) + xAt(b)) / 2} ${wireY + 10} ${xAt(b)} ${wireY}`).join(' ')}"/>`);
  // Strip boundaries and names (below the wire).
  bounds.forEach(([a, b], i) => {
    if (i > 0) parts.push(`<line class="thread-split" x1="${xAt(a) - (x1 - x0) / (2 * total)}" y1="${wireY - 22}" x2="${xAt(a) - (x1 - x0) / (2 * total)}" y2="${wireY + 30}"/>`);
    if (d.stripLengths.length > 1) parts.push(`<text class="thread-strip" x="${(xAt(a) + xAt(b)) / 2}" y="${wireY + 46}">Strip ${i + 1}</text>`);
  });
  parts.push(`<text class="thread-num" x="${x0}" y="${H - 4}" text-anchor="start">1</text>`);
  parts.push(`<text class="thread-num" x="${x1}" y="${H - 4}" text-anchor="end">${fmt(total)}</text>`);
  // Zone brackets and names (above the wire).
  const bracket = (start, end, label, cls, color) => {
    const a = xAt(start) - 6;
    const b = xAt(end) + 6;
    parts.push(`<path class="${cls}" style="stroke:${color}" d="M${a} ${wireY - 14} V${wireY - 24} H${b} V${wireY - 14}"/>`);
    parts.push(`<text class="thread-zone" style="fill:${color}" x="${(a + b) / 2}" y="${wireY - 32}">${label}</text>`);
  };
  for (const z of d.zones) bracket(z.start, z.end, escapeXml(z.name), 'thread-bracket', zoneColor(d, z));
  if (draft) bracket(draft.start, draft.end, escapeXml(draft.name || 'New zone'), 'thread-bracket draft', '#ffffff');
  // Bulbs: each stands for a stretch of lights; colored when its middle light is in a zone.
  for (let k = 0; k < n; k++) {
    const light = Math.round(1 + ((k + 0.5) * total) / n - 0.5);
    const x = x0 + ((k + 0.5) / n) * (x1 - x0);
    const z = zoneAt(light);
    const inDraft = draft && light >= draft.start && light <= draft.end;
    const color = z ? zoneColor(d, z) : null;
    parts.push(`<rect class="thread-socket" x="${x - 2.5}" y="${wireY - 1}" width="5" height="5" rx="1"/>`);
    if (color) parts.push(`<circle cx="${x}" cy="${wireY + 11}" r="11" fill="${color}" opacity="0.3"/>`);
    parts.push(`<circle class="${color ? 'thread-bulb lit' : 'thread-bulb'}${inDraft ? ' draft' : ''}" cx="${x}" cy="${wireY + 11}" r="6"${color ? ` style="fill:${color}"` : ''}/>`);
  }
  zoneEls.thread.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${fmt(total)} lights${d.zones.length ? `, ${d.zones.length} ${d.zones.length === 1 ? 'zone' : 'zones'}` : ''}">${parts.join('')}</svg>`;
}
const escapeXml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- Zone list ----------
function renderZones() {
  const d = currentDevice();
  zoneEls.section.hidden = !d;
  if (!d) return;
  drawThread(editingDraft());
  zoneEls.list.innerHTML = '';
  zoneEls.empty.hidden = d.zones.length > 0;
  for (const z of d.zones) {
    const li = document.createElement('li');
    li.className = 'zone-item';
    li.style.setProperty('--zc', zoneColor(d, z));
    li.innerHTML = '<span class="zone-swatch" aria-hidden="true"></span><div class="meta"><strong></strong><span></span><span class="hint"></span></div><div class="row zone-actions"></div>';
    const [name, range, look] = li.querySelector('.meta').children;
    name.textContent = z.name;
    const count = z.end - z.start + 1;
    range.textContent = `Lights ${fmt(z.start)}–${fmt(z.end)} · ${fmt(count)} ${count === 1 ? 'light' : 'lights'} ${zoneStrips(d, z.start, z.end)}`;
    look.textContent = z.hasLook ? 'Default look saved' : 'No default look yet: uses the standard warm amber look';
    const actions = li.querySelector('.zone-actions');
    const btn = (text, cls, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = `${cls} inline`; b.textContent = text; b.addEventListener('click', fn);
      actions.appendChild(b);
    };
    btn('Set default look', 'primary', () => { if (selectTarget(`z${z.id}`)) $('strip-field').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    btn('Edit', 'secondary', () => openZoneForm(z));
    btn('Delete', 'secondary', () => deleteZone(z));
    zoneEls.list.appendChild(li);
  }
}

// Chooses a strip or zone in the dropdown above and loads its look (asks first if there are unsaved edits).
function selectTarget(value) {
  setZoneStatus('');
  if (els.strip.value === value) return true;
  if (isDirty() && !confirm('Discard unsaved changes?')) return false;
  els.strip.value = value;
  loadSettings().catch((e) => setStatus(e.message, 'error'));
  return true;
}

// ---------- Create / edit ----------
function editingDraft() {
  if (zoneEls.form.hidden) return null;
  const start = Number(zoneEls.start.value);
  const end = Number(zoneEls.end.value);
  const total = currentDevice().totalLights;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > total || start > end) return null;
  return { start, end, name: zoneEls.name.value.trim() };
}

function updateZoneHint() {
  const d = currentDevice();
  const draft = editingDraft();
  zoneEls.hint.textContent = draft
    ? `${fmt(draft.end - draft.start + 1)} lights ${zoneStrips(d, draft.start, draft.end)}.`
    : `This controller's lights go from 1 to ${fmt(d.totalLights)}${d.stripCount > 1 ? ` (${d.stripLengths.map((len, i) => `Strip ${i + 1}: ${fmt(len)}`).join(', ')})` : ''}.`;
  drawThread(draft);
}

function openZoneForm(zone = null) {
  const d = currentDevice();
  editingZoneId = zone ? zone.id : null;
  zoneEls.title.textContent = zone ? `Edit "${zone.name}"` : 'Create zone';
  zoneEls.save.textContent = zone ? 'Save zone' : 'Create zone';
  zoneEls.name.value = zone ? zone.name : '';
  // A new zone starts on the first free stretch of lights, as a suggestion.
  let start = 1;
  for (const z of d.zones) if (start >= z.start && start <= z.end) start = z.end + 1;
  zoneEls.start.value = zone ? zone.start : Math.min(start, d.totalLights);
  zoneEls.end.value = zone ? zone.end : Math.min(start + 49, d.totalLights);
  zoneEls.start.max = d.totalLights;
  zoneEls.end.max = d.totalLights;
  zoneEls.error.textContent = '';
  zoneEls.form.hidden = false;
  setZoneStatus('');
  updateZoneHint();
  zoneEls.name.focus();
  zoneEls.form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeZoneForm() {
  zoneEls.form.hidden = true;
  editingZoneId = null;
  drawThread();
}

$('zone-add').addEventListener('click', () => openZoneForm());
$('zone-cancel').addEventListener('click', closeZoneForm);
[zoneEls.name, zoneEls.start, zoneEls.end].forEach((el) => el.addEventListener('input', updateZoneHint));

zoneEls.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  zoneEls.error.textContent = '';
  const d = currentDevice();
  const body = { name: zoneEls.name.value.trim(), start: Number(zoneEls.start.value), end: Number(zoneEls.end.value) };
  const creating = editingZoneId === null;
  zoneEls.save.disabled = true;
  try {
    const z = await api(creating ? `/api/devices/${d.id}/zones` : `/api/devices/${d.id}/zones/${editingZoneId}`,
      { method: creating ? 'POST' : 'PUT', body });
    closeZoneForm();
    await App.reloadDevices();
    if (creating && selectTarget(`z${z.id}`)) {
      setZoneStatus(`Zone "${z.name}" created and chosen above: set its default look, then tap **Save** and **Apply**.`, 'ok');
    } else {
      setZoneStatus(`Zone "${z.name}" saved. Tap **Apply** to send the change to the lights.`, 'ok');
    }
  } catch (err) {
    setRich(zoneEls.error, err.message);
  } finally {
    zoneEls.save.disabled = false;
  }
});

async function deleteZone(z) {
  if (!confirm(`Delete zone "${z.name}"? Its lights go back to their strip's look the next time you Apply.`)) return;
  try {
    if (els.strip.value === `z${z.id}`) { savedJson = JSON.stringify(settings); els.strip.value = '1'; }
    await api(`/api/devices/${currentDevice().id}/zones/${z.id}`, { method: 'DELETE' });
    await App.reloadDevices();
    loadSettings().catch(() => {});
    setZoneStatus(`Zone "${z.name}" deleted. Tap **Apply** to update the lights.`, 'ok');
  } catch (err) {
    setZoneStatus(err.message, 'error');
  }
}

// Dashboard → "Edit preset": open Controls on this controller and zone.
App.editZone = (deviceId, zoneId) => {
  if (String(deviceId) !== els.device.value) {
    if (isDirty() && !confirm('Discard unsaved changes?')) return;
    savedJson = JSON.stringify(settings);
    els.device.value = String(deviceId);
    App.selectDevice(deviceId, 'controls');
    const d = currentDevice();
    shownDevice = JSON.stringify({ id: d.id, stripLengths: d.stripLengths });
    showDeviceInfo();
    showStrips();
    renderZones();
  }
  showTab('controls');
  selectTarget(`z${zoneId}`); // loads the zone's look (unless it's already shown)
  requestAnimationFrame(() => $('strip-field').scrollIntoView({ behavior: 'smooth', block: 'start' }));
};
