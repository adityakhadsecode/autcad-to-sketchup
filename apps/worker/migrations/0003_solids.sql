-- Jobs can now also build the 3D model. As in 0002, the table is built anew, and the log goes first.

CREATE TABLE jobs_new (
  id TEXT PRIMARY KEY,
  drawing_id TEXT NOT NULL REFERENCES drawings (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('parse', 'detect', 'build')),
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

-- The last 3D model of a drawing. The GLB file is in R2.
CREATE TABLE solids (
  drawing_id TEXT PRIMARY KEY REFERENCES drawings (id) ON DELETE CASCADE,
  -- The revision of the building model it was made from.
  revision INTEGER NOT NULL,
  file_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  -- JSON `SolidSummary`.
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
