// Demo data. On an empty database (for example after a free-hosting reset) the app creates two demo
// accounts and a few clearly-labelled sample jobs, so the live site never looks empty.
// Turn it off with the environment variable SEED_DEMO=false.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const DEMO = {
  recruiter: { name: 'Demo Recruiter', email: 'demo.recruiter@example.com', password: 'demo1234' },
  applicant: { name: 'Demo Student', email: 'demo.student@example.com', password: 'demo1234' },
};

const DEMO_PROFILE = {
  phone: '9876543210',
  location: 'Bengaluru',
  college: 'Example Institute of Technology',
  degree: 'B.Tech in Computer Science and Engineering',
  graduation_year: '2027',
  cgpa: '8.4/10',
  skills: 'Java, Python, JavaScript, React, Node.js, SQL, Git',
  github: 'https://github.com/samplestudent',
  linkedin: 'https://www.linkedin.com/in/sample-student',
  portfolio: 'https://sample-student.example.com',
};

const NOTE = '\n\n(Demo listing: a sample job added for portfolio demonstration, not a real vacancy.)';

// Listed in the order they should appear on the site (first = top).
const JOBS = [
  {
    title: 'Full Stack Developer', company: 'BrightStack Technologies', location: 'Bengaluru', job_type: 'Full-time', salary: '₹6-9 LPA',
    description: 'Build features end to end with React, Node.js and SQL. Work with a small team, write clean APIs, and ship weekly.\n\nRequirements: JavaScript, REST APIs, a SQL database, Git.' + NOTE,
    config: { fields: ['phone', 'college', 'graduation_year', 'skills', 'github'], questions: [{ label: 'Describe a project you built that you are proud of.', type: 'textarea', required: true }], require_resume: true },
  },
  {
    title: 'Backend Developer Intern (Node.js)', company: 'Nimbus Labs', location: 'Remote', job_type: 'Internship', salary: '₹15,000/month',
    description: 'Work with senior engineers on REST APIs, authentication and database design using Node.js and Express.\n\nGood to have: SQL basics, Git, curiosity about system design.' + NOTE,
    config: { fields: ['phone', 'college', 'graduation_year', 'skills'], questions: [{ label: 'Why do you want this internship?', type: 'text', required: true }], require_resume: true },
  },
  {
    title: 'Frontend Developer (React)', company: 'PixelCraft Studio', location: 'Hyderabad', job_type: 'Full-time', salary: '₹5-8 LPA',
    description: 'Create responsive, accessible interfaces in React. You will turn designs into polished components and work closely with designers.\n\nRequirements: React, HTML, CSS, JavaScript.' + NOTE,
    config: { fields: ['phone', 'graduation_year', 'skills', 'portfolio'], questions: [], require_resume: true },
  },
  {
    title: 'Python Developer', company: 'DataBridge Solutions', location: 'Pune', job_type: 'Full-time', salary: '₹5-7 LPA',
    description: 'Develop Python services and data pipelines, write tests, and help improve performance of existing systems.\n\nRequirements: Python, SQL, basic understanding of APIs.' + NOTE,
    config: { fields: ['phone', 'college', 'degree', 'graduation_year', 'cgpa', 'skills'], questions: [], require_resume: true },
  },
  {
    title: 'Data Analyst Intern', company: 'InsightWorks Analytics', location: 'Remote', job_type: 'Internship', salary: '₹10,000/month',
    description: 'Clean data, build dashboards and present insights to the team. Training is provided.\n\nRequirements: Excel or Python basics, SQL, good communication.' + NOTE,
    config: { fields: ['phone', 'college', 'graduation_year', 'skills'], questions: [], require_resume: false },
  },
  {
    title: 'AI / ML Engineer Intern', company: 'NeuralNest', location: 'Remote', job_type: 'Internship', salary: '₹20,000/month',
    description: 'Prototype ML models and LLM-powered features, evaluate them, and help bring them to production.\n\nRequirements: Python, machine learning basics, interest in applied AI.' + NOTE,
    config: { fields: ['phone', 'college', 'graduation_year', 'skills', 'github'], questions: [{ label: 'Link to any AI/ML project you have worked on', type: 'text', required: false }], require_resume: true },
  },
];

function seedDemoIfEmpty({ db, uploadDir }) {
  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) return false;

  db.transaction(() => {
    const addUser = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)');
    const rec = addUser.run(DEMO.recruiter.name, DEMO.recruiter.email, bcrypt.hashSync(DEMO.recruiter.password, 10), 'recruiter').lastInsertRowid;
    const stu = addUser.run(DEMO.applicant.name, DEMO.applicant.email, bcrypt.hashSync(DEMO.applicant.password, 10), 'applicant').lastInsertRowid;

    // Give the demo student a resume so they can apply straight away
    let resumeFile = null;
    const sample = path.join(__dirname, '..', 'samples', 'sample-resume.pdf');
    if (fs.existsSync(sample)) {
      fs.mkdirSync(uploadDir, { recursive: true });
      resumeFile = crypto.randomBytes(16).toString('hex') + '.pdf';
      fs.copyFileSync(sample, path.join(uploadDir, resumeFile));
    }
    const keys = Object.keys(DEMO_PROFILE);
    db.prepare(
      `INSERT INTO profiles (user_id, ${keys.join(', ')}, resume_file, resume_name, resume_uploaded_at)
       VALUES (@user_id, ${keys.map((k) => '@' + k).join(', ')}, @resume_file, @resume_name, @uploaded)`
    ).run({ user_id: stu, ...DEMO_PROFILE, resume_file: resumeFile, resume_name: resumeFile ? 'sample-resume.pdf' : null, uploaded: resumeFile ? new Date().toISOString() : null });

    // Insert in reverse so the first job in JOBS is the newest (listed first)
    const addJob = db.prepare(
      'INSERT INTO jobs (recruiter_id, title, company, location, job_type, salary, description, config) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const ids = [...JOBS].reverse().map((j) =>
      addJob.run(rec, j.title, j.company, j.location, j.job_type, j.salary, j.description,
        JSON.stringify({ ...j.config, questions: j.config.questions.map((q, i) => ({ id: `q${i + 1}`, ...q })) })).lastInsertRowid
    );
    const firstJobId = ids[ids.length - 1];

    // One sample application so the recruiter dashboard has something to show
    const answers = [
      ...JOBS[0].config.fields.map((k) => ({ key: k, label: k, value: DEMO_PROFILE[k] })),
      { key: 'q1', label: JOBS[0].config.questions[0].label, value: 'A job portal with resume upload, auto-filled applications and recruiter dashboards.' },
    ];
    const FIELD_LABELS = { phone: 'Phone number', college: 'College / University', graduation_year: 'Graduation year', skills: 'Key skills', github: 'GitHub URL' };
    answers.forEach((a) => { if (FIELD_LABELS[a.key]) a.label = FIELD_LABELS[a.key]; });
    db.prepare(
      'INSERT INTO applications (job_id, applicant_id, cover_letter, answers, resume_file, resume_name) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(firstJobId, stu, 'Hello! I would love to work with your team.', JSON.stringify(answers), resumeFile, resumeFile ? 'sample-resume.pdf' : null);
  })();
  return true;
}

module.exports = { seedDemoIfEmpty, DEMO };
