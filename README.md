# Job Portal

A full stack job portal where **recruiters** post jobs and review applicants, and **applicants** build a profile, upload a resume and apply with details that are auto-filled and editable.

**Tech stack:** Node.js, Express, SQLite (better-sqlite3), JWT authentication, bcrypt, Multer (file upload), pdf-parse, vanilla JavaScript frontend.

## Features

**Applicants**
- Profile page with optional photo: name, phone, city, college, degree, graduation year, CGPA, skills, experience, LinkedIn, GitHub, portfolio
- **Resume upload (PDF, max 2 MB) with auto-fill:** the resume text is parsed and empty profile fields are filled in (phone, graduation year, college, degree, CGPA, skills, LinkedIn, GitHub). Existing values are never overwritten, and everything stays editable
- Apply form is **pre-filled** with the details the company asked for; applicants review and edit them before submitting, with an optional "update my profile" checkbox and a confirmation tick
- The submitted details and resume are stored as a **snapshot**, so later profile changes do not alter an old application
- **Withdraw an application** (for example after a mistake) and apply again with corrected details
- Track status: pending / shortlisted / rejected / withdrawn
- Search jobs by keyword, location and type with pagination

**Recruiters**
- Post jobs and choose **which details to collect** (phone, graduation year, skills, ...), whether a resume is required, and add **custom questions** (short or long answer, required or optional)
- See each applicant's submitted details, cover letter and resume (PDF)
- Shortlist or reject; withdrawn applications disappear from the list
- Recruiters can only access their own jobs, applicants and resumes

**Security / quality**
- JWT authentication, bcrypt password hashing, role-based access control
- Resume files are validated (PDF signature, size limit), stored under random names outside the public folder, and served only to the owner or the recruiter of that job
- Server-side validation of phone, year and links
- Saved profile shows read-only with a popup confirmation and an Edit button
- Automatic database migration for databases created by older versions
- End-to-end API tests (`npm test`)

## Run locally

```bash
git clone https://github.com/<your-username>/job-portal.git
cd job-portal
npm install
npm start
```

Open http://localhost:3000. A sample PDF to try the auto-fill is in `samples/sample-resume.pdf`.

Optional environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Server port |
| `JWT_SECRET` | `dev-secret-change-me` | Secret used to sign tokens. **Set a strong value in production.** |
| `DB_FILE` | `./jobportal.db` | SQLite database file |
| `UPLOAD_DIR` | `./uploads` | Where resumes are stored |
| `SEED_DEMO` | on | Set to `false` to disable demo accounts and sample jobs |

## Demo data

When the database is empty (first run, or after a free-hosting reset) the app creates two demo accounts and six clearly-labelled sample jobs, so the site never looks empty. The login page shows one-click demo buttons.

| Role | Email | Password |
|---|---|---|
| Recruiter | `demo.recruiter@example.com` | `demo1234` |
| Applicant | `demo.student@example.com` | `demo1234` |

Set `SEED_DEMO=false` to turn this off.

## Run tests

```bash
npm test
```

## API overview

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/api/auth/register` | public | Create account (`recruiter` or `applicant`) |
| POST | `/api/auth/login` | public | Login, returns JWT |
| GET | `/api/fields` | public | Standard details a job can ask for |
| GET / PUT | `/api/profile` | applicant | Read / update my profile |
| POST | `/api/profile/resume` | applicant | Upload PDF resume, auto-fills empty fields |
| GET / DELETE | `/api/profile/resume` | applicant | View / remove my resume |
| GET | `/api/jobs?q=&location=&type=&page=` | public | Search jobs with pagination |
| GET | `/api/jobs/:id` | public | Job details (+ my application status if logged in) |
| POST | `/api/jobs` | recruiter | Post a job with required details and custom questions |
| GET | `/api/jobs/mine` | recruiter | My jobs with applicant counts |
| DELETE | `/api/jobs/:id` | recruiter (owner) | Delete a job |
| POST | `/api/jobs/:id/apply` | applicant | Apply (or re-apply after withdrawing) |
| POST | `/api/applications/:id/withdraw` | applicant (owner) | Withdraw an application |
| GET | `/api/applications/mine` | applicant | My applications and what I submitted |
| GET | `/api/jobs/:id/applications` | recruiter (owner) | Applicants of a job |
| GET | `/api/applications/:id/resume` | applicant or job's recruiter | Download the resume sent with an application |
| PATCH | `/api/applications/:id` | recruiter (owner) | Set status: pending / shortlisted / rejected |

## Database schema

- `users` (id, name, email, password_hash, role)
- `profiles` (user_id -> users, phone, location, college, degree, graduation_year, cgpa, skills, experience_summary, linkedin, github, portfolio, resume_file, resume_name)
- `jobs` (id, recruiter_id -> users, title, company, location, job_type, salary, description, `config` JSON: details to ask, custom questions, resume required)
- `applications` (id, job_id -> jobs, applicant_id -> users, cover_letter, `answers` JSON snapshot, resume_file, status, `UNIQUE(job_id, applicant_id)`)

## Project structure

```
server.js        Express app: routes, JWT middleware, RBAC, uploads
db.js            SQLite connection, schema and migrations
lib/fields.js    Profile fields and validation
lib/resume.js    PDF text extraction (in a killable child process) and field detection
lib/resume-worker.js  The child process that reads the PDF
public/          Frontend (single page app, vanilla JS)
samples/         Sample resume PDF for trying auto-fill
test.js          End-to-end API tests
```

## Deployment note

On free hosting tiers (for example Render) the disk is temporary: the SQLite database and uploaded resumes are lost when the service restarts, redeploys or wakes from sleep. Demo data is re-created automatically, but jobs posted by users are not kept. For permanent storage use a persistent disk or move to a hosted database.

## Future improvements

- Resume parsing for DOCX, and smarter field detection
- Email notifications on status change
- Job editing and recruiter company profiles
- Docker and CI
