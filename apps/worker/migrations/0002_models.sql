-- Jobs can now also be detections. SQLite cannot change a CHECK, so the table is built anew. The log
-- goes first: dropping `jobs` while it still refers to them would delete it as well.

CREATE TABLE jobs_new (
  id TEXT PRIMARY KEY,
  drawing_id TEXT NOT NULL REFERENCES drawings (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('parse', 'detect')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
INSERT INTO jobs_new SELECT * FROM jobs;

CREATE TABLE job_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs_new (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'warning', 'error')),
  message TEXT NOT NULL
);
INSERT INTO job_events_new SELECT * FROM job_events;

DROP TABLE job_events;
DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;
ALTER TABLE job_events_new RENAME TO job_events;
CREATE INDEX jobs_drawing ON jobs (drawing_id);
CREATE INDEX job_events_job ON job_events (job_id, id);

-- JSON `Roles`: what layers and blocks hold. The answers of the AI are kept, so it is asked only once.
ALTER TABLE drawings ADD COLUMN user_roles TEXT NOT NULL DEFAULT '{"layers":{},"blocks":{}}';
ALTER TABLE drawings ADD COLUMN ai_roles TEXT NOT NULL DEFAULT '{"layers":{},"blocks":{}}';

-- The building model of a drawing. The documents are in R2; this row says which ones are current.
CREATE TABLE models (
  drawing_id TEXT PRIMARY KEY REFERENCES drawings (id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL,
  -- The model with its resolution. Every save writes a new object.
  model_key TEXT NOT NULL,
  -- What the last detection reported.
  report_key TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
