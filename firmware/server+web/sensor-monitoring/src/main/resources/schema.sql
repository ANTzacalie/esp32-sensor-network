-- Browser accounts are stored separately from device API keys.
CREATE TABLE IF NOT EXISTS app_user (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL
);
-- Bank IDs and labels used in the dashboard's bank selector.
CREATE TABLE IF NOT EXISTS sensor_bank (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
-- Up to 25 modules per bank; GPS coordinates hold the latest location each module reported.
CREATE TABLE IF NOT EXISTS sensor_module (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_id INTEGER NOT NULL REFERENCES sensor_bank(id),
  module_number INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'online',
  latitude REAL,
  longitude REAL,
  UNIQUE(bank_id, module_number)
);
-- Sensor samples are append-only so charts and exports can use the full history.
CREATE TABLE IF NOT EXISTS sensor_reading (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id INTEGER NOT NULL REFERENCES sensor_module(id),
  recorded_at TEXT NOT NULL,
  temperature REAL NOT NULL,
  pressure REAL NOT NULL,
  humidity REAL,
  movement INTEGER,
  light REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_readings_module_time ON sensor_reading(module_id, recorded_at);

-- Preferințe comune și comentarii pe module sau bănci.
CREATE TABLE IF NOT EXISTS workspace_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  latitude REAL,
  longitude REAL,
  time_zone TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_comment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('banks', 'modules')),
  target_id INTEGER NOT NULL,
  author TEXT NOT NULL,
  comment TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_comment_target ON workspace_comment(kind,target_id,id);
