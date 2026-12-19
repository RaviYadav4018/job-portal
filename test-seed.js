// Tests the demo-data seeding. Run automatically by `npm test`.
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DB_FILE = ':memory:';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobportal-seed-'));
const assert = require('assert');
const db = require('./db');
const app = require('./server');
const { seedDemoIfEmpty, DEMO } = require('./lib/seed');

assert.equal(seedDemoIfEmpty({ db, uploadDir: process.env.UPLOAD_DIR }), true);
assert.equal(seedDemoIfEmpty({ db, uploadDir: process.env.UPLOAD_DIR }), false); // only seeds an empty database
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 2);
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM jobs').get().c, 6);

const server = app.listen(0, async () => {
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (method, p, body, token) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => ({})), res };
  };
  try {
    const demo = await call('GET', '/demo');
    assert.equal(demo.data.enabled, true);
    assert.equal(demo.data.recruiter.email, DEMO.recruiter.email);

    const list = await call('GET', '/jobs');
    assert.equal(list.data.total, 6);
    assert.equal(list.data.jobs[0].title, 'Full Stack Developer'); // newest = first listed
    assert.ok(list.data.jobs.every((j) => j.description.includes('Demo listing')));

    const rec = await call('POST', '/auth/login', { email: DEMO.recruiter.email, password: DEMO.recruiter.password });
    assert.equal(rec.status, 200);
    const mine = await call('GET', '/jobs/mine', null, rec.data.token);
    assert.equal(mine.data.jobs.length, 6);
    assert.equal(mine.data.jobs[0].applicants, 1);
    const apps = await call('GET', `/jobs/${mine.data.jobs[0].id}/applications`, null, rec.data.token);
    const resume = await fetch(`${base}/applications/${apps.data.applications[0].id}/resume`, { headers: { Authorization: 'Bearer ' + rec.data.token } });
    assert.equal(resume.status, 200);

    // the demo student can apply to another job immediately (profile + resume already there)
    const stu = await call('POST', '/auth/login', { email: DEMO.applicant.email, password: DEMO.applicant.password });
    assert.equal(stu.status, 200);
    const prof = await call('GET', '/profile', null, stu.data.token);
    assert.equal(prof.data.profile.resume_name, 'sample-resume.pdf');
    const target = list.data.jobs.find((j) => j.title === 'Frontend Developer (React)');
    // every detail any demo job asks for must already be on the demo profile (no manual typing needed)
    for (const j of list.data.jobs) j.config.fields.forEach((k) => assert.ok(prof.data.profile[k], `demo profile missing ${k} (asked by ${j.title})`));
    const answers = Object.fromEntries(target.config.fields.map((k) => [k, prof.data.profile[k]]));
    assert.equal((await call('POST', `/jobs/${target.id}/apply`, { answers }, stu.data.token)).status, 201);

    console.log('Seed tests passed');
    server.close();
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  } catch (e) {
    console.error('SEED TEST FAILED:', e.stack.split('\n').slice(0, 4).join('\n'));
    server.close();
    process.exit(1);
  }
});
