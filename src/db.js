// SQLite database: a single file at data/wledapp.db, created on first run.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'wledapp.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Base tables (as first released).
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS devices (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    host       TEXT    NOT NULL,          -- controller IP address (or .local name)
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// Schema changes, applied once each, in order. PRAGMA user_version records how many have run.
const MIGRATIONS = [
  // 1: strips per controller, and light settings saved per strip.
  `
  ALTER TABLE devices ADD COLUMN strip_count  INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE devices ADD COLUMN strip_length INTEGER NOT NULL DEFAULT 300;
  ALTER TABLE devices ADD COLUMN total_lights INTEGER GENERATED ALWAYS AS (strip_count * strip_length) VIRTUAL;

  CREATE TABLE strip_settings (
    device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    strip_number INTEGER NOT NULL,        -- 1-based; WLED segment id = strip_number - 1
    settings     TEXT    NOT NULL,        -- JSON: { effect, color, brightness, speed, pixels }
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (device_id, strip_number)
  );

  -- Earlier versions saved one set of settings per device: keep them as strip 1.
  CREATE TABLE IF NOT EXISTS device_settings (device_id INTEGER PRIMARY KEY, settings TEXT NOT NULL, updated_at TEXT NOT NULL);
  INSERT INTO strip_settings (device_id, strip_number, settings, updated_at)
    SELECT device_id, 1, settings, updated_at FROM device_settings;
  DROP TABLE device_settings;
  `,

  // 2: each strip has its own length; remember the controller's mDNS name and MAC so it can be
  //    found again if its IP address changes.
  `
  CREATE TABLE strips (
    device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    strip_number INTEGER NOT NULL,        -- 1-based; WLED segment id = strip_number - 1
    length       INTEGER NOT NULL,        -- number of lights on this strip / data line
    settings     TEXT,                    -- JSON { effect, color, brightness, speed, pixels }; NULL until saved
    updated_at   TEXT,
    PRIMARY KEY (device_id, strip_number)
  );

  -- Expand every device's equal-length strips into rows, keeping saved settings.
  INSERT INTO strips (device_id, strip_number, length, settings, updated_at)
    WITH RECURSIVE n(device_id, k, count, length) AS (
      SELECT id, 1, strip_count, strip_length FROM devices
      UNION ALL SELECT device_id, k + 1, count, length FROM n WHERE k < count
    )
    SELECT n.device_id, n.k, n.length, ss.settings, ss.updated_at
    FROM n LEFT JOIN strip_settings ss ON ss.device_id = n.device_id AND ss.strip_number = n.k;
  DROP TABLE strip_settings;

  ALTER TABLE devices DROP COLUMN total_lights;
  ALTER TABLE devices DROP COLUMN strip_count;
  ALTER TABLE devices DROP COLUMN strip_length;
  ALTER TABLE devices ADD COLUMN mdns TEXT;  -- e.g. wled-ab12cd (reachable as wled-ab12cd.local)
  ALTER TABLE devices ADD COLUMN mac  TEXT;  -- lowercase hex without separators, e.g. a4cf12ab12cd
  `,

  // 3: remember which controller each user last selected on the Controls tab.
  `
  ALTER TABLE users ADD COLUMN selected_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL;
  `,

  // 4: when the app last wrote the standard LED setup to the controller ("Set up controller").
  `
  ALTER TABLE devices ADD COLUMN configured_at TEXT;
  ALTER TABLE devices ADD COLUMN configured_lengths TEXT; -- JSON strip lengths written at that time
  `,

  // 5: a daily on/off schedule per controller (run by the controller's own timers).
  `
  CREATE TABLE schedules (
    device_id  INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    enabled    INTEGER NOT NULL DEFAULT 0,
    start_time TEXT    NOT NULL,          -- 'HH:MM', lights on
    end_time   TEXT    NOT NULL,          -- 'HH:MM', lights off (at or before start = the next day)
    days       INTEGER NOT NULL DEFAULT 127, -- bit mask, Monday = 1 … Sunday = 64
    time_zone  TEXT    NOT NULL,          -- e.g. 'America/New_York'
    synced_at  TEXT,                      -- when it was last written to the controller and checked
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  `,

  // 6: Settings tab: light / dark appearance.
  `
  ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'auto'; -- 'auto' (follow the device), 'light' or 'dark'
  `,

  // 7: the getting-started guide, and the house shown in the preview.
  `
  ALTER TABLE users ADD COLUMN onboarding_step INTEGER;                -- guide step 1–4; NULL = finished or skipped
  ALTER TABLE users ADD COLUMN house_type  TEXT NOT NULL DEFAULT 'brick'; -- 'brick' (Brick Home) or 'mine' (My House)
  ALTER TABLE users ADD COLUMN house_photo TEXT;                       -- file name in data/uploads
  ALTER TABLE users ADD COLUMN house_lines TEXT;                       -- JSON [[[x, y], …], …], x and y from 0 to 1
  `,

  // 8: zones: ranges of lights (whole-controller numbering) controlled separately, each with its
  //    own look. applied_layout = the strips-and-zones layout the controller last got from the app.
  `
  CREATE TABLE zones (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    start_light INTEGER NOT NULL,          -- first light, 1-based, counted across all strips
    end_light   INTEGER NOT NULL,          -- last light (inclusive)
    settings    TEXT,                      -- JSON look, like a strip's; NULL until saved
    updated_at  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE devices ADD COLUMN applied_layout TEXT;
  `,

  // 9: named schedules: a controller can have several (listed under Available Schedules on the
  //    Dashboard). All of a controller's schedules share its clock, so they share one time zone.
  `
  CREATE TABLE named_schedules (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    start_time TEXT    NOT NULL,          -- 'HH:MM', lights on
    end_time   TEXT    NOT NULL,          -- 'HH:MM', lights off (at or before start = the next day)
    days       INTEGER NOT NULL DEFAULT 127, -- bit mask, Monday = 1 … Sunday = 64
    time_zone  TEXT    NOT NULL,
    zones      TEXT,                      -- JSON zone ids it switches; NULL = the whole controller
    synced_at  TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO named_schedules (device_id, name, enabled, start_time, end_time, days, time_zone, synced_at, updated_at)
    SELECT device_id, 'My schedule', enabled, start_time, end_time, days, time_zone, synced_at, updated_at FROM schedules;
  DROP TABLE schedules;
  `,

  // 10: all-day schedules (on from midnight to midnight on the chosen days).
  `
  ALTER TABLE named_schedules ADD COLUMN all_day INTEGER NOT NULL DEFAULT 0;
  `,

  // 11: sign-in security. An account locks after 3 wrong passwords in a row; a recovery code
  //     (shown once, stored only as a hash) resets a forgotten password. The extra unique index
  //     makes sure no two accounts can share a username, whatever its upper / lower case.
  `
  ALTER TABLE users ADD COLUMN failed_logins       INTEGER NOT NULL DEFAULT 0; -- wrong passwords in a row
  ALTER TABLE users ADD COLUMN locked_until        INTEGER;                    -- ms since 1970; NULL = not locked
  ALTER TABLE users ADD COLUMN recovery_hash       TEXT;                       -- scrypt hash of the recovery code
  ALTER TABLE users ADD COLUMN reset_failures      INTEGER NOT NULL DEFAULT 0; -- wrong recovery codes in a row
  ALTER TABLE users ADD COLUMN reset_locked_until  INTEGER;
  CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (username COLLATE NOCASE);
  `,
];

const version = db.pragma('user_version', { simple: true });
for (let v = version; v < MIGRATIONS.length; v++) {
  db.transaction(() => {
    db.exec(MIGRATIONS[v]);
    db.pragma(`user_version = ${v + 1}`);
  })();
}

// Devices with their strips. strip_lengths is a JSON array in strip order, e.g. [300, 250].
const DEVICE_SELECT = `
  SELECT d.id, d.name, d.host, d.mdns, d.mac, d.configured_at, d.configured_lengths, d.applied_layout,
         (SELECT json_group_array(length) FROM (
            SELECT length FROM strips WHERE device_id = d.id ORDER BY strip_number)) AS strip_lengths,
         (SELECT json_group_array(json_object('id', id, 'name', name, 'start', start_light, 'end', end_light,
                                              'hasLook', settings IS NOT NULL)) FROM (
            SELECT * FROM zones WHERE device_id = d.id ORDER BY start_light)) AS zones
  FROM devices d`;

// Turns a row into the shape the API returns.
function toDevice(row) {
  if (!row) return undefined;
  const stripLengths = JSON.parse(row.strip_lengths);
  return {
    id: row.id, name: row.name, host: row.host, mdns: row.mdns, mac: row.mac,
    stripLengths,
    // Set up with the current strips? (false if strips were edited after the last setup)
    configuredAt: row.configured_at,
    setupCurrent: Boolean(row.configured_at) && row.configured_lengths === JSON.stringify(stripLengths),
    stripCount: stripLengths.length,
    zones: JSON.parse(row.zones).map((z) => ({ ...z, hasLook: Boolean(z.hasLook) })),
    appliedLayout: row.applied_layout,
    totalLights: stripLengths.reduce((a, b) => a + b, 0),
  };
}

const stmt = {
  listDevices: db.prepare(`${DEVICE_SELECT} WHERE d.user_id = ? ORDER BY d.name COLLATE NOCASE`),
  findDevice: db.prepare(`${DEVICE_SELECT} WHERE d.id = ? AND d.user_id = ?`),
  insertDevice: db.prepare('INSERT INTO devices (user_id, name, host, mdns, mac) VALUES (@userId, @name, @host, @mdns, @mac)'),
  updateDevice: db.prepare('UPDATE devices SET name = @name, host = @host, mdns = @mdns, mac = @mac WHERE id = @id AND user_id = @userId'),
  upsertStripLength: db.prepare(`
    INSERT INTO strips (device_id, strip_number, length) VALUES (?, ?, ?)
    ON CONFLICT(device_id, strip_number) DO UPDATE SET length = excluded.length
  `),
  deleteStripsAbove: db.prepare('DELETE FROM strips WHERE device_id = ? AND strip_number > ?'),
};

// Creates or updates a device and its strip lengths together. Returns the device id.
const saveDevice = db.transaction(({ id, userId, name, host, mdns, mac, stripLengths }) => {
  let deviceId = id;
  if (id) stmt.updateDevice.run({ id, userId, name, host, mdns, mac });
  else deviceId = stmt.insertDevice.run({ userId, name, host, mdns, mac }).lastInsertRowid;
  stripLengths.forEach((len, i) => stmt.upsertStripLength.run(deviceId, i + 1, len));
  stmt.deleteStripsAbove.run(deviceId, stripLengths.length); // forget removed strips
  return deviceId;
});

module.exports = {
  db,
  dataDir,
  findUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  findUserById: db.prepare('SELECT id, username, created_at, selected_device_id, theme, onboarding_step, house_type, house_photo, house_lines, recovery_hash IS NOT NULL AS has_recovery FROM users WHERE id = ?'),
  setOnboardingStep: db.prepare('UPDATE users SET onboarding_step = ? WHERE id = ?'),
  saveHouse: db.prepare('UPDATE users SET house_type = ?, house_lines = ? WHERE id = ?'),
  setHousePhoto: db.prepare('UPDATE users SET house_photo = ? WHERE id = ?'),
  saveUserSettings: db.prepare('UPDATE users SET theme = ? WHERE id = ?'),
  setSelectedDevice: db.prepare('UPDATE users SET selected_device_id = ? WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (username, password_hash, recovery_hash) VALUES (?, ?, ?)'),

  // Sign-in lockout and password recovery.
  recordFailedLogin: db.prepare('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ? RETURNING failed_logins'),
  lockUser: db.prepare('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?'),
  clearFailedLogins: db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?'),
  recordFailedReset: db.prepare('UPDATE users SET reset_failures = reset_failures + 1 WHERE id = ? RETURNING reset_failures'),
  lockResets: db.prepare('UPDATE users SET reset_failures = 0, reset_locked_until = ? WHERE id = ?'),
  setPassword: db.prepare(`UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL,
    reset_failures = 0, reset_locked_until = NULL WHERE id = ?`),
  setRecoveryHash: db.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?'),
  deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  deleteOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'),
  findSession: db.prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

  listDevices: (userId) => stmt.listDevices.all(userId).map(toDevice),
  findDevice: (id, userId) => toDevice(stmt.findDevice.get(id, userId)),
  findDevicesByMac: db.prepare('SELECT id FROM devices WHERE user_id = ? AND mac = ?'),
  findDevicesByHost: db.prepare('SELECT id, name FROM devices WHERE user_id = ? AND host = ? COLLATE NOCASE'),
  saveDevice,
  updateHost: db.prepare('UPDATE devices SET host = ? WHERE id = ?'),
  markConfigured: db.prepare("UPDATE devices SET configured_at = datetime('now'), configured_lengths = ? WHERE id = ?"),
  deleteDevice: db.prepare('DELETE FROM devices WHERE id = ? AND user_id = ?'),

  findZone: db.prepare('SELECT * FROM zones WHERE id = ? AND device_id = ?'),
  insertZone: db.prepare('INSERT INTO zones (device_id, name, start_light, end_light) VALUES (?, ?, ?, ?)'),
  updateZone: db.prepare('UPDATE zones SET name = ?, start_light = ?, end_light = ? WHERE id = ? AND device_id = ?'),
  deleteZone: db.prepare('DELETE FROM zones WHERE id = ? AND device_id = ?'),
  saveZoneSettings: db.prepare("UPDATE zones SET settings = ?, updated_at = datetime('now') WHERE id = ?"),
  listZoneSettings: db.prepare('SELECT id, settings FROM zones WHERE device_id = ?'),
  listStripSettings: db.prepare('SELECT strip_number, settings FROM strips WHERE device_id = ?'),
  setAppliedLayout: db.prepare('UPDATE devices SET applied_layout = ? WHERE id = ?'),

  getStripSettings: db.prepare(
    'SELECT settings, updated_at FROM strips WHERE device_id = ? AND strip_number = ? AND settings IS NOT NULL'
  ),
  listSchedules: db.prepare('SELECT * FROM named_schedules WHERE device_id = ? ORDER BY start_time, id'),
  findSchedule: db.prepare('SELECT * FROM named_schedules WHERE id = ? AND device_id = ?'),
  insertSchedule: db.prepare(`
    INSERT INTO named_schedules (device_id, name, enabled, all_day, start_time, end_time, days, time_zone, zones)
    VALUES (@deviceId, @name, @enabled, @allDay, @start, @end, @days, @timeZone, @zones)`),
  updateSchedule: db.prepare(`
    UPDATE named_schedules SET name = @name, enabled = @enabled, all_day = @allDay, start_time = @start, end_time = @end,
      days = @days, time_zone = @timeZone, zones = @zones, updated_at = datetime('now') WHERE id = @id AND device_id = @deviceId`),
  deleteSchedule: db.prepare('DELETE FROM named_schedules WHERE id = ? AND device_id = ?'),
  // The controller has one clock: every schedule on it uses the time zone saved last.
  setScheduleZone: db.prepare('UPDATE named_schedules SET time_zone = ? WHERE device_id = ?'),
  markSchedulesUnsynced: db.prepare('UPDATE named_schedules SET synced_at = NULL WHERE device_id = ?'),
  markSchedulesSynced: db.prepare("UPDATE named_schedules SET synced_at = datetime('now') WHERE device_id = ?"),

  saveStripSettings: db.prepare(
    "UPDATE strips SET settings = ?, updated_at = datetime('now') WHERE device_id = ? AND strip_number = ?"
  ),
};
