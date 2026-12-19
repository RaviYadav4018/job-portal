// End-to-end API test. Run: npm test  (uses a temporary database and upload folder, your real data is untouched)
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DB_FILE = ':memory:';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobportal-test-'));
const assert = require('assert');
const app = require('./server');

const server = app.listen(0, async () => {
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (method, p, body, token) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  const uploadResume = async (token, buffer, name = 'resume.pdf') => {
    const fd = new FormData();
    fd.append('resume', new Blob([buffer], { type: 'application/pdf' }), name);
    const res = await fetch(base + '/profile/resume', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    return { status: res.status, data: await res.json() };
  };
  const download = (p, token) => fetch(base + p, { headers: { Authorization: 'Bearer ' + token } });

  try {
    const rec = await call('POST', '/auth/register', { name: 'Rec', email: 'rec@x.com', password: 'secret1', role: 'recruiter' });
    assert.equal(rec.status, 201);
    const stu = await call('POST', '/auth/register', { name: 'App', email: 'app@x.com', password: 'secret1', role: 'applicant' });
    assert.equal(stu.status, 201);
    assert.equal((await call('POST', '/auth/register', { name: 'A', email: 'app@x.com', password: 'secret1', role: 'applicant' })).status, 409);
    assert.equal((await call('POST', '/auth/login', { email: 'app@x.com', password: 'wrong' })).status, 401);

    // ----- profile + resume upload with auto-fill -----
    assert.equal((await call('GET', '/profile', null, rec.data.token)).status, 403);
    assert.equal((await call('PUT', '/profile', { phone: '123' }, stu.data.token)).status, 400); // invalid phone
    assert.equal((await call('PUT', '/profile', { graduation_year: '27' }, stu.data.token)).status, 400); // invalid year
    await call('PUT', '/profile', { location: 'Imphal' }, stu.data.token); // pre-existing value must not be overwritten

    const pdf = fs.readFileSync(path.join(__dirname, 'samples', 'sample-resume.pdf'));
    assert.equal((await uploadResume(stu.data.token, Buffer.from('not a pdf'))).status, 400);
    const up = await uploadResume(stu.data.token, pdf);
    assert.equal(up.status, 200);
    assert.equal(up.data.profile.phone, '9876543210');
    assert.equal(up.data.profile.graduation_year, '2027');
    assert.ok(up.data.profile.skills.includes('Python'));
    assert.ok(up.data.profile.github.startsWith('https://github.com/'));
    assert.ok(up.data.filled.includes('phone'));
    assert.equal(up.data.profile.resume_name, 'resume.pdf');
    assert.equal((await download('/profile/resume', stu.data.token)).status, 200);

    // optional profile photo
    const tinyJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
    assert.equal((await call('POST', '/profile/photo', { photo: 'data:text/html;base64,PHNjcmlwdD4=' }, stu.data.token)).status, 400);
    assert.equal((await call('POST', '/profile/photo', { photo: tinyJpeg }, rec.data.token)).status, 403);
    assert.equal((await call('POST', '/profile/photo', { photo: tinyJpeg }, stu.data.token)).status, 200);
    assert.equal((await call('GET', '/profile', null, stu.data.token)).data.profile.photo, tinyJpeg);
    assert.equal((await call('DELETE', '/profile/photo', null, stu.data.token)).status, 200);
    assert.equal((await call('GET', '/profile', null, stu.data.token)).data.profile.photo, '');

    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3 * 1024 * 1024)]);
    assert.equal((await uploadResume(stu.data.token, big)).status, 400); // over 2 MB

    // ----- jobs with recruiter-defined details -----
    const job = {
      title: 'Backend Developer', company: 'Acme', location: 'Bengaluru', description: 'Node.js and SQL',
      fields: ['phone', 'graduation_year', 'skills', 'not_a_real_field'],
      questions: [{ label: 'Why Acme?', type: 'textarea', required: true }, { label: 'Notice period', required: false }],
    };
    assert.equal((await call('POST', '/jobs', job, stu.data.token)).status, 403);
    assert.equal((await call('POST', '/jobs', job)).status, 401);
    const posted = await call('POST', '/jobs', job, rec.data.token);
    assert.equal(posted.status, 201);
    assert.deepEqual(posted.data.job.config.fields, ['phone', 'graduation_year', 'skills']);
    assert.equal(posted.data.job.config.questions.length, 2);
    assert.equal(posted.data.job.config.require_resume, true);
    const id = posted.data.job.id;
    const qid = posted.data.job.config.questions[0].id;

    assert.equal((await call('GET', '/jobs?q=backend&location=beng')).data.total, 1);
    assert.equal((await call('GET', '/jobs?q=nothing-matches')).data.total, 0);

    // ----- applying: validation, required details, snapshot -----
    const apply = (answers, extra = {}) => call('POST', `/jobs/${id}/apply`, { answers, ...extra }, stu.data.token);
    assert.equal((await apply({ phone: '9876543210', graduation_year: '2027', skills: 'Node' })).status, 400); // required question missing
    assert.equal((await apply({ phone: '12', graduation_year: '2027', skills: 'Node', [qid]: 'x' })).status, 400); // bad phone
    assert.equal((await apply({ phone: '', graduation_year: '2027', skills: 'Node', [qid]: 'x' })).status, 400); // empty required detail
    assert.equal((await call('POST', `/jobs/${id}/apply`, { answers: {} }, rec.data.token)).status, 403);

    const good = { phone: '+91 91234 56789', graduation_year: '2026', skills: 'Node, SQL', [qid]: 'I like the product' };
    assert.equal((await apply(good, { cover_letter: 'Hire me', save_to_profile: true })).status, 201);
    assert.equal((await apply(good)).status, 409); // cannot apply twice
    const prof = await call('GET', '/profile', null, stu.data.token);
    assert.equal(prof.data.profile.graduation_year, '2026'); // edited value saved back to profile

    const mine = await call('GET', '/applications/mine', null, stu.data.token);
    assert.equal(mine.data.applications.length, 1);
    const appId = mine.data.applications[0].id;
    assert.equal(mine.data.applications[0].answers.find((a) => a.key === 'phone').value, '+91 91234 56789');
    assert.equal((await call('GET', `/jobs/${id}`, null, stu.data.token)).data.my_application.status, 'pending');

    // ----- recruiter view + resume access control -----
    const list = await call('GET', `/jobs/${id}/applications`, null, rec.data.token);
    assert.equal(list.data.applications.length, 1);
    assert.equal(list.data.applications[0].answers.length, 5);
    assert.equal((await download(`/applications/${appId}/resume`, rec.data.token)).status, 200);
    const rec2 = await call('POST', '/auth/register', { name: 'R2', email: 'r2@x.com', password: 'secret1', role: 'recruiter' });
    const stu2 = await call('POST', '/auth/register', { name: 'S2', email: 's2@x.com', password: 'secret1', role: 'applicant' });
    assert.equal((await download(`/applications/${appId}/resume`, rec2.data.token)).status, 403);
    assert.equal((await download(`/applications/${appId}/resume`, stu2.data.token)).status, 403);
    assert.equal((await call('GET', `/jobs/${id}/applications`, null, rec2.data.token)).status, 403);

    assert.equal((await call('PATCH', `/applications/${appId}`, { status: 'shortlisted' }, rec.data.token)).status, 200);
    assert.equal((await call('PATCH', `/applications/${appId}`, { status: 'rejected' }, rec2.data.token)).status, 403);

    // ----- withdraw and re-apply -----
    assert.equal((await call('POST', `/applications/${appId}/withdraw`, null, stu2.data.token)).status, 404); // not theirs
    assert.equal((await call('POST', `/applications/${appId}/withdraw`, null, stu.data.token)).status, 200);
    assert.equal((await call('POST', `/applications/${appId}/withdraw`, null, stu.data.token)).status, 409);
    assert.equal((await call('GET', `/jobs/${id}/applications`, null, rec.data.token)).data.applications.length, 0); // hidden from recruiter
    assert.equal((await call('GET', '/jobs/mine', null, rec.data.token)).data.jobs[0].applicants, 0);
    assert.equal((await download(`/applications/${appId}/resume`, rec.data.token)).status, 403);
    assert.equal((await call('PATCH', `/applications/${appId}`, { status: 'pending' }, rec.data.token)).status, 409);

    assert.equal((await apply({ ...good, graduation_year: '2027' })).status, 201); // apply again after fixing a mistake
    const again = await call('GET', `/jobs/${id}/applications`, null, rec.data.token);
    assert.equal(again.data.applications.length, 1);
    assert.equal(again.data.applications[0].status, 'pending');
    assert.equal(again.data.applications[0].answers.find((a) => a.key === 'graduation_year').value, '2027');

    // ----- resume required, and old resume stays available to recruiter after the applicant replaces it -----
    assert.equal((await call('POST', `/jobs/${id}/apply`, { answers: good }, stu2.data.token)).status, 400); // stu2 has no resume
    assert.equal((await uploadResume(stu.data.token, pdf, 'new-resume.pdf')).status, 200);
    assert.equal((await download(`/applications/${appId}/resume`, rec.data.token)).status, 200);

    // ----- job deletion -----
    assert.equal((await call('DELETE', `/jobs/${id}`, null, rec2.data.token)).status, 403);
    assert.equal((await call('DELETE', `/jobs/${id}`, null, rec.data.token)).status, 200);
    assert.equal((await call('GET', `/jobs/${id}`)).status, 404);

    console.log('All tests passed');
    server.close();
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  } catch (e) {
    console.error('TEST FAILED:', e.stack.split('\n').slice(0, 4).join('\n'));
    server.close();
    process.exit(1);
  }
});
