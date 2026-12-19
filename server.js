const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { FIELDS, FIELD_KEYS, cleanValue } = require('./lib/fields');
const { extractFromResume } = require('./lib/resume');
const { seedDemoIfEmpty, DEMO } = require('./lib/seed');

const app = express();
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Resumes are kept in memory first so we can check they really are PDFs before saving.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

app.use(express.json({ limit: '400kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers / middleware ----------

function sign(user) {
  return jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
}

function readToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

// Requires "Authorization: Bearer <token>" and attaches req.user
function auth(req, res, next) {
  const token = readToken(req);
  if (!token) return res.status(401).json({ error: 'Login required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Like auth, but anonymous visitors are allowed through
function optionalAuth(req, res, next) {
  try {
    const token = readToken(req);
    if (token) req.user = jwt.verify(token, JWT_SECRET);
  } catch {
    /* ignore bad token on public routes */
  }
  next();
}

// Role-based access control
const requireRole = (role) => (req, res, next) =>
  req.user.role === role ? next() : res.status(403).json({ error: `Only ${role}s can do this` });

const need = (body, fields) => fields.filter((f) => !body[f] || !String(body[f]).trim());
const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

// ---------- profile + resume helpers ----------

const ensureProfile = (userId) => db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(userId);
const getProfileRow = (userId) => db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId) || {};

function profileView(userId) {
  const p = getProfileRow(userId);
  const u = db.prepare('SELECT name, email FROM users WHERE id = ?').get(userId);
  return {
    name: u.name,
    email: u.email,
    ...Object.fromEntries(FIELD_KEYS.map((k) => [k, p[k] || ''])),
    resume_name: p.resume_name || null,
    resume_uploaded_at: p.resume_uploaded_at || null,
    photo: p.photo || '',
  };
}

const safeFileName = (name) =>
  (path.basename(String(name || 'resume.pdf')).replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'resume.pdf');

// Delete a stored resume only if no application still points at it
function removeFileIfUnused(file) {
  if (!file) return;
  const inUse = db.prepare('SELECT 1 FROM applications WHERE resume_file = ? LIMIT 1').get(file);
  const isCurrent = db.prepare('SELECT 1 FROM profiles WHERE resume_file = ? LIMIT 1').get(file);
  if (inUse || isCurrent) return;
  fs.rm(path.join(UPLOAD_DIR, path.basename(file)), { force: true }, () => {});
}

function sendResume(res, file, name) {
  const full = path.join(UPLOAD_DIR, path.basename(file || ''));
  if (!file || !fs.existsSync(full)) return res.status(404).json({ error: 'Resume file not found' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${safeFileName(name)}"`);
  fs.createReadStream(full).pipe(res);
}

// ---------- job helpers ----------

function shapeJob(row) {
  if (!row) return row;
  const c = parseJson(row.config, {});
  return {
    ...row,
    config: {
      fields: Array.isArray(c.fields) ? c.fields : [],
      questions: Array.isArray(c.questions) ? c.questions : [],
      require_resume: c.require_resume !== false,
    },
  };
}

// Which standard details to ask + custom questions, as chosen by the recruiter
function buildConfig(body) {
  const fields = [...new Set(Array.isArray(body.fields) ? body.fields : [])].filter((k) => FIELD_KEYS.includes(k));
  const questions = (Array.isArray(body.questions) ? body.questions : [])
    .slice(0, 10)
    .map((q) => ({
      label: String((q && q.label) || '').trim().slice(0, 200),
      type: q && q.type === 'textarea' ? 'textarea' : 'text',
      required: !q || q.required !== false,
    }))
    .filter((q) => q.label)
    .map((q, i) => ({ id: `q${i + 1}`, ...q }));
  return { fields, questions, require_resume: body.require_resume !== false };
}

// ---------- auth routes ----------

app.post('/api/auth/register', (req, res) => {
  const missing = need(req.body, ['name', 'email', 'password', 'role']);
  if (missing.length) return res.status(400).json({ error: `Missing: ${missing.join(', ')}` });
  const { name, email, password, role } = req.body;
  if (!['recruiter', 'applicant'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
  if (exists) return res.status(409).json({ error: 'Email already registered' });

  const hash = bcrypt.hashSync(password, 10);
  const info = db
    .prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(name.trim(), email.toLowerCase(), hash, role);
  const user = { id: info.lastInsertRowid, name: name.trim(), role };
  if (role === 'applicant') ensureProfile(user.id);
  res.status(201).json({ token: sign(user), user });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  res.json({ token: sign(user), user: { id: user.id, name: user.name, role: user.role } });
});

// ---------- profile routes (applicant) ----------

app.get('/api/fields', (req, res) => res.json({ fields: FIELDS }));

app.get('/api/profile', auth, requireRole('applicant'), (req, res) => {
  ensureProfile(req.user.id);
  res.json({ profile: profileView(req.user.id) });
});

app.put('/api/profile', auth, requireRole('applicant'), (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const f of FIELDS) {
    if (!(f.key in body)) continue;
    const r = cleanValue(f, body[f.key]);
    if (r.error) return res.status(400).json({ error: `${f.label}: ${r.error}` });
    updates[f.key] = r.value || null;
  }
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 100) : null;
  if (name === '') return res.status(400).json({ error: 'Name cannot be empty' });

  ensureProfile(req.user.id);
  db.transaction(() => {
    const keys = Object.keys(updates);
    if (keys.length) {
      db.prepare(`UPDATE profiles SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @uid`).run({
        ...updates,
        uid: req.user.id,
      });
    }
    if (name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  })();
  res.json({ profile: profileView(req.user.id) });
});

// Optional profile photo. The browser resizes it to a small JPEG and sends it as a data URL.
app.post('/api/profile/photo', auth, requireRole('applicant'), (req, res) => {
  const photo = String((req.body || {}).photo || '');
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo)) return res.status(400).json({ error: 'Please choose a valid image' });
  if (photo.length > 300000) return res.status(400).json({ error: 'Photo is too large' });
  ensureProfile(req.user.id);
  db.prepare('UPDATE profiles SET photo = ? WHERE user_id = ?').run(photo, req.user.id);
  res.json({ ok: true });
});

app.delete('/api/profile/photo', auth, requireRole('applicant'), (req, res) => {
  db.prepare('UPDATE profiles SET photo = NULL WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// Upload a PDF resume. Empty profile fields are auto-filled from its text (existing values are never overwritten).
app.post('/api/profile/resume', auth, requireRole('applicant'), upload.single('resume'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose a PDF file to upload' });
    const buf = req.file.buffer;
    if (buf.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'Only PDF resumes are supported' });

    let found = {};
    let parsed = true;
    try {
      found = await extractFromResume(buf, { timeoutMs: Number(process.env.PDF_PARSE_TIMEOUT_MS) || 6000 });
    } catch (e) {
      parsed = false; // scanned / protected / slow PDF: keep the file, just skip auto-fill
    }

    const file = crypto.randomBytes(16).toString('hex') + '.pdf';
    fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);

    ensureProfile(req.user.id);
    const before = getProfileRow(req.user.id);
    const updates = { resume_file: file, resume_name: safeFileName(req.file.originalname), resume_uploaded_at: new Date().toISOString() };
    const filled = [];
    for (const f of FIELDS) {
      if (before[f.key] || !found[f.key]) continue;
      const r = cleanValue(f, found[f.key]);
      if (r.value) {
        updates[f.key] = r.value;
        filled.push(f.key);
      }
    }
    db.prepare(`UPDATE profiles SET ${Object.keys(updates).map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @uid`).run({
      ...updates,
      uid: req.user.id,
    });
    removeFileIfUnused(before.resume_file);

    res.json({ profile: profileView(req.user.id), filled, parsed });
  } catch (e) {
    next(e);
  }
});

app.delete('/api/profile/resume', auth, requireRole('applicant'), (req, res) => {
  const p = getProfileRow(req.user.id);
  db.prepare('UPDATE profiles SET resume_file = NULL, resume_name = NULL, resume_uploaded_at = NULL WHERE user_id = ?').run(req.user.id);
  removeFileIfUnused(p.resume_file);
  res.json({ ok: true });
});

app.get('/api/profile/resume', auth, requireRole('applicant'), (req, res) => {
  const p = getProfileRow(req.user.id);
  sendResume(res, p.resume_file, p.resume_name);
});

// ---------- job routes ----------

// Public: search + filter + pagination
app.get('/api/jobs', (req, res) => {
  const { q = '', location = '', type = '' } = req.query;
  const page = Math.max(parseInt(req.query.page) || 1, 1);
  const limit = Math.min(parseInt(req.query.limit) || 10, 50);

  const where = ['(title LIKE @q OR company LIKE @q OR description LIKE @q)', 'location LIKE @loc'];
  const params = { q: `%${q}%`, loc: `%${location}%` };
  if (type) {
    where.push('job_type = @type');
    params.type = type;
  }
  const clause = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS c FROM jobs WHERE ${clause}`).get(params).c;
  const jobs = db
    .prepare(`SELECT * FROM jobs WHERE ${clause} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset: (page - 1) * limit })
    .map(shapeJob);
  res.json({ jobs, total, page, pages: Math.ceil(total / limit) });
});

// Recruiter: my posted jobs (with active applicant counts)
app.get('/api/jobs/mine', auth, requireRole('recruiter'), (req, res) => {
  const jobs = db
    .prepare(
      `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status != 'withdrawn') AS applicants
       FROM jobs j WHERE j.recruiter_id = ? ORDER BY j.created_at DESC, j.id DESC`
    )
    .all(req.user.id)
    .map(shapeJob);
  res.json({ jobs });
});

app.get('/api/jobs/:id', optionalAuth, (req, res) => {
  const job = shapeJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id));
  if (!job) return res.status(404).json({ error: 'Job not found' });
  const out = { job };
  if (req.user && req.user.role === 'applicant') {
    out.my_application =
      db.prepare('SELECT id, status FROM applications WHERE job_id = ? AND applicant_id = ?').get(job.id, req.user.id) || null;
  }
  res.json(out);
});

app.post('/api/jobs', auth, requireRole('recruiter'), (req, res) => {
  const missing = need(req.body, ['title', 'company', 'location', 'description']);
  if (missing.length) return res.status(400).json({ error: `Missing: ${missing.join(', ')}` });
  const { title, company, location, description, job_type = 'Full-time', salary = null } = req.body;
  const config = JSON.stringify(buildConfig(req.body));
  const info = db
    .prepare(
      'INSERT INTO jobs (recruiter_id, title, company, location, job_type, salary, description, config) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(req.user.id, title, company, location, job_type, salary, description, config);
  res.status(201).json({ job: shapeJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(info.lastInsertRowid)) });
});

app.delete('/api/jobs/:id', auth, requireRole('recruiter'), (req, res) => {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.recruiter_id !== req.user.id) return res.status(403).json({ error: 'Not your job post' });
  const files = db.prepare('SELECT DISTINCT resume_file FROM applications WHERE job_id = ? AND resume_file IS NOT NULL').all(job.id);
  db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
  files.forEach((f) => removeFileIfUnused(f.resume_file));
  res.json({ ok: true });
});

// ---------- application routes ----------

// Apply (or re-apply after withdrawing). The submitted details are stored as a snapshot.
app.post('/api/jobs/:id/apply', auth, requireRole('applicant'), (req, res) => {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Job not found' });
  const job = shapeJob(row);
  const body = req.body || {};
  const input = body.answers && typeof body.answers === 'object' ? body.answers : {};

  const answers = [];
  const cleaned = {};
  for (const key of job.config.fields) {
    const f = FIELDS.find((x) => x.key === key);
    const r = cleanValue(f, input[key]);
    if (r.error) return res.status(400).json({ error: `${f.label}: ${r.error}` });
    if (!r.value) return res.status(400).json({ error: `${f.label} is required` });
    cleaned[key] = r.value;
    answers.push({ key, label: f.label, value: r.value });
  }
  for (const q of job.config.questions) {
    const value = String(input[q.id] ?? '').trim().slice(0, 1000);
    if (q.required && !value) return res.status(400).json({ error: `"${q.label}" is required` });
    answers.push({ key: q.id, label: q.label, value });
  }

  ensureProfile(req.user.id);
  const profile = getProfileRow(req.user.id);
  if (job.config.require_resume && !profile.resume_file) {
    return res.status(400).json({ error: 'This job needs a resume. Please upload your resume first.' });
  }

  const existing = db.prepare('SELECT * FROM applications WHERE job_id = ? AND applicant_id = ?').get(job.id, req.user.id);
  if (existing && existing.status !== 'withdrawn') return res.status(409).json({ error: 'You already applied' });

  const cover = String(body.cover_letter || '').trim().slice(0, 3000) || null;
  const data = {
    cover,
    answers: JSON.stringify(answers),
    resume_file: profile.resume_file || null,
    resume_name: profile.resume_name || null,
  };

  db.transaction(() => {
    if (existing) {
      db.prepare(
        `UPDATE applications SET status = 'pending', cover_letter = @cover, answers = @answers, resume_file = @resume_file,
         resume_name = @resume_name, created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = @id`
      ).run({ ...data, id: existing.id });
    } else {
      db.prepare(
        `INSERT INTO applications (job_id, applicant_id, cover_letter, answers, resume_file, resume_name)
         VALUES (@job_id, @applicant_id, @cover, @answers, @resume_file, @resume_name)`
      ).run({ ...data, job_id: job.id, applicant_id: req.user.id });
    }
    // Optionally keep the edited details on the profile for next time
    const keys = Object.keys(cleaned);
    if (body.save_to_profile && keys.length) {
      db.prepare(`UPDATE profiles SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @uid`).run({
        ...cleaned,
        uid: req.user.id,
      });
    }
  })();
  res.status(201).json({ ok: true });
});

// Applicant withdraws an application (e.g. after a mistake). They can apply again later.
app.post('/api/applications/:id/withdraw', auth, requireRole('applicant'), (req, res) => {
  const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(req.params.id);
  if (!a || a.applicant_id !== req.user.id) return res.status(404).json({ error: 'Application not found' });
  if (a.status === 'withdrawn') return res.status(409).json({ error: 'Already withdrawn' });
  if (a.status === 'rejected') return res.status(400).json({ error: 'A rejected application cannot be withdrawn' });
  db.prepare(`UPDATE applications SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(a.id);
  res.json({ ok: true });
});

// Applicant: jobs I applied to
app.get('/api/applications/mine', auth, requireRole('applicant'), (req, res) => {
  const rows = db
    .prepare(
      `SELECT a.id, a.status, a.created_at, a.cover_letter, a.answers, a.resume_name,
              j.id AS job_id, j.title, j.company, j.location
       FROM applications a JOIN jobs j ON j.id = a.job_id
       WHERE a.applicant_id = ? ORDER BY a.updated_at DESC, a.id DESC`
    )
    .all(req.user.id);
  res.json({ applications: rows.map((r) => ({ ...r, answers: parseJson(r.answers, []) })) });
});

// Recruiter: active applicants for one of my jobs (withdrawn ones are hidden)
app.get('/api/jobs/:id/applications', auth, requireRole('recruiter'), (req, res) => {
  const job = shapeJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id));
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.recruiter_id !== req.user.id) return res.status(403).json({ error: 'Not your job post' });
  const rows = db
    .prepare(
      `SELECT a.id, a.status, a.cover_letter, a.answers, a.resume_name, a.created_at, u.name, u.email
       FROM applications a JOIN users u ON u.id = a.applicant_id
       WHERE a.job_id = ? AND a.status != 'withdrawn' ORDER BY a.created_at DESC, a.id DESC`
    )
    .all(job.id);
  res.json({ job, applications: rows.map((r) => ({ ...r, answers: parseJson(r.answers, []) })) });
});

// Resume attached to an application: visible to that applicant, or to the recruiter who owns the job
app.get('/api/applications/:id/resume', auth, (req, res) => {
  const a = db
    .prepare(
      `SELECT a.*, j.recruiter_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`
    )
    .get(req.params.id);
  if (!a) return res.status(404).json({ error: 'Application not found' });
  const isOwner = req.user.id === a.applicant_id;
  const isRecruiter = req.user.role === 'recruiter' && req.user.id === a.recruiter_id && a.status !== 'withdrawn';
  if (!isOwner && !isRecruiter) return res.status(403).json({ error: 'Not allowed' });
  sendResume(res, a.resume_file, a.resume_name);
});

// Recruiter: shortlist / reject an application
app.patch('/api/applications/:id', auth, requireRole('recruiter'), (req, res) => {
  const { status } = req.body;
  if (!['pending', 'shortlisted', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const row = db
    .prepare('SELECT a.id, a.status, j.recruiter_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?')
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Application not found' });
  if (row.recruiter_id !== req.user.id) return res.status(403).json({ error: 'Not your job post' });
  if (row.status === 'withdrawn') return res.status(409).json({ error: 'The applicant withdrew this application' });
  db.prepare(`UPDATE applications SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(status, row.id);
  res.json({ ok: true });
});

// ---------- demo accounts (shown on the login page when demo data exists) ----------

app.get('/api/demo', (req, res) => {
  const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(DEMO.recruiter.email);
  if (!exists) return res.json({ enabled: false });
  res.json({
    enabled: true,
    recruiter: { email: DEMO.recruiter.email, password: DEMO.recruiter.password },
    applicant: { email: DEMO.applicant.email, password: DEMO.applicant.password },
  });
});

// ---------- errors ----------

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Resume must be under 2 MB' : err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

if (require.main === module) {
  // On an empty database (e.g. after a free-hosting reset) create demo accounts + sample jobs.
  if (process.env.SEED_DEMO !== 'false' && seedDemoIfEmpty({ db, uploadDir: UPLOAD_DIR })) {
    console.log('Empty database: added demo accounts and sample jobs');
  }
  app.listen(PORT, () => console.log(`Job portal running on http://localhost:${PORT}`));
}

module.exports = app;
