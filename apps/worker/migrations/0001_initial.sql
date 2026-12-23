-- Timestamps are ISO 8601 strings in UTC.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  -- SHA-256 of the cookie value. The value itself is never stored.
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- Not foreign keys: they would make the tables depend on each other in a circle.
  current_drawing_id TEXT,
  current_job_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX projects_user ON projects (user_id, updated_at DESC);

CREATE TABLE drawings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('dxf')),
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source_key TEXT NOT NULL,
  ir_key TEXT,
  summary TEXT,
  confirmed_unit TEXT,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX drawings_project ON drawings (project_id);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  drawing_id TEXT NOT NULL REFERENCES drawings (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('parse')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX jobs_drawing ON jobs (drawing_id);

CREATE TABLE job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'warning', 'error')),
  message TEXT NOT NULL
);
CREATE INDEX job_events_job ON job_events (job_id, id);
