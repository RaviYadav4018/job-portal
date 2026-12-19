const Database = require('better-sqlite3');
const path = require('path');
const { FIELD_KEYS } = require('./lib/fields');

const db = new Database(process.env.DB_FILE || path.join(__dirname, 'jobportal.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const APPLICATIONS_SQL = `
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  applicant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cover_letter TEXT,
  answers TEXT NOT NULL DEFAULT '[]',        -- snapshot of the details submitted: [{key, label, value}]
  resume_file TEXT,                          -- snapshot of the resume that was attached
  resume_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'shortlisted', 'rejected', 'withdrawn')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (job_id, applicant_id)
);`;

// Schema: users 1--1 profiles, users 1--N jobs (recruiter), jobs 1--N applications, users 1--N applications (applicant)
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('recruiter', 'applicant')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ${FIELD_KEYS.map((k) => `${k} TEXT`).join(',\n  ')},
  resume_file TEXT,
  resume_name TEXT,
  resume_uploaded_at TEXT,
  photo TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recruiter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  job_type TEXT NOT NULL DEFAULT 'Full-time',
  salary TEXT,
  description TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',          -- JSON: which details to ask, custom questions, resume required
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
${APPLICATIONS_SQL}
`);

// ---- migrations for databases created by the first version ----
const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

if (!columns('jobs').includes('config')) {
  db.exec(`ALTER TABLE jobs ADD COLUMN config TEXT NOT NULL DEFAULT '{}'`);
}

if (!columns('profiles').includes('photo')) {
  db.exec('ALTER TABLE profiles ADD COLUMN photo TEXT');
}

const appsSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'`).get().sql;
if (!appsSql.includes("'withdrawn'")) {
  // SQLite cannot alter a CHECK constraint, so rebuild the table and copy the rows across.
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec('ALTER TABLE applications RENAME TO applications_old');
    db.exec(APPLICATIONS_SQL);
    db.exec(`INSERT INTO applications (id, job_id, applicant_id, cover_letter, status, created_at, updated_at)
             SELECT id, job_id, applicant_id, cover_letter, status, created_at, created_at FROM applications_old`);
    db.exec('DROP TABLE applications_old');
  })();
  db.pragma('foreign_keys = ON');
}

db.exec(`
CREATE INDEX IF NOT EXISTS idx_jobs_title ON jobs(title);
CREATE INDEX IF NOT EXISTS idx_apps_job ON applications(job_id);
CREATE INDEX IF NOT EXISTS idx_apps_applicant ON applications(applicant_id);
`);

module.exports = db;
