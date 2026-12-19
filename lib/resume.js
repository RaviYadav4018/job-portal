// Best-effort resume parsing: reads the text of a PDF and guesses profile fields with
// regular expressions. It is a convenience (the applicant always reviews the result),
// not a perfect parser.
const path = require('path');
const { spawn } = require('child_process');

const SKILLS = [
  'Java', 'Python', 'C++', 'JavaScript', 'TypeScript', 'Kotlin', 'Swift', 'Go', 'Rust', 'PHP',
  ['React', 'react(?:\\.?js)?'], ['Node.js', 'node\\.?js'], ['Express', 'express(?:\\.?js)?'], ['Next.js', 'next\\.?js'],
  'Redux', 'HTML', 'CSS', 'Tailwind CSS', 'Bootstrap', 'MongoDB', 'SQL', 'MySQL', 'PostgreSQL', 'SQLite', 'Firebase',
  'Django', 'Flask', 'FastAPI', 'Spring Boot', 'Git', 'GitHub', 'Docker', 'AWS', 'Linux', 'REST APIs',
  'Machine Learning', 'Deep Learning', 'TensorFlow', 'PyTorch', 'Scikit-learn', 'Pandas', 'NumPy', 'OpenCV', 'NLP',
  'Streamlit', 'Power BI', 'Tableau', 'Excel', 'Flutter', 'Verilog', 'Data Structures', 'Algorithms',
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DEGREE_RE = /(?<![A-Za-z])(?:B\.?\s?Tech|B\.?E\.?|BCA|B\.?\s?Sc|M\.?\s?Tech|MCA|MBA|Bachelor|Master)(?![a-z])[^\n]{0,80}/;
const COLLEGE_RE = /(Institute|University|College|IIIT|IIT|NIT|School of)/;
const DATE_CUT = /\s{2,}|\||\s[-–]\s|\(|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+20\d{2}|20\d{2}/;

function extractFromText(text) {
  const found = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // phone (Indian mobile numbers, with or without +91)
  const phone = text.match(/(?<!\d)(?:\+?91[\s-]?)?[6-9](?:[\s-]?\d){9}(?!\d)/);
  if (phone) found.phone = phone[0].replace(/\D/g, '').slice(-10);

  const linkedin = text.match(/linkedin\.com\/in\/([A-Za-z0-9_%-]+)/i);
  if (linkedin) found.linkedin = `https://www.linkedin.com/in/${linkedin[1]}`;

  const github = text.match(/github\.com\/([A-Za-z0-9-]+)/i);
  if (github) found.github = `https://github.com/${github[1]}`;

  // degree + graduation year (latest year near the first degree line)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(DEGREE_RE);
    if (!m) continue;
    let degree = m[0];
    const idx = degree.search(COLLEGE_RE);
    if (idx > 0) degree = degree.slice(0, idx);
    degree = degree.split(DATE_CUT)[0].replace(/[\s,|\-–@:]+$/, '').trim();
    if (degree) found.degree = degree.slice(0, 100);

    const years = lines.slice(i, i + 3).join(' ').match(/\b20\d{2}\b/g);
    if (years) found.graduation_year = String(Math.max(...years.map(Number)));
    break;
  }

  const collegeLine = lines.find((l) => COLLEGE_RE.test(l) && !/class|school\b(?! of)/i.test(l));
  if (collegeLine) {
    const m = collegeLine.match(/[^,|]*(?:Institute|University|College|IIIT|IIT|NIT|School of)[^,|(]*/);
    const college = (m ? m[0] : collegeLine).split(DATE_CUT)[0].replace(/^[\s,|\-–]+|[\s,|\-–]+$/g, '');
    if (college) found.college = college.slice(0, 100);
  }

  const cgpa = text.match(/(?:CGPA|GPA)\s*[:\-–]?\s*(\d{1,2}(?:\.\d{1,2})?)(?:\s*\/\s*(10|4))?/i);
  if (cgpa) found.cgpa = cgpa[2] ? `${cgpa[1]}/${cgpa[2]}` : cgpa[1];

  const skills = [];
  for (const s of SKILLS) {
    const [name, src] = Array.isArray(s) ? s : [s, escapeRe(s)];
    if (new RegExp(`(?<![A-Za-z0-9+#.])${src}(?![A-Za-z0-9+#])`, 'i').test(text)) skills.push(name);
  }
  if (/(?:^|[\s,;:|•·])C(?=\s*(?:,|;|\||•|·|\/))/m.test(text)) skills.unshift('C');
  if (skills.length) found.skills = skills.slice(0, 15).join(', ');

  return found;
}

// PDF text extraction runs in a separate Node process (lib/resume-worker.js). If a strange PDF makes the
// parser slow or stuck, that process is killed after `timeoutMs`, so the web server itself never freezes.
function extractFromResume(buffer, { timeoutMs = 6000, workerFile = path.join(__dirname, 'resume-worker.js') } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerFile], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    let done = false;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Resume parsing timed out')), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => finish(reject, e));
    child.on('close', () => {
      try {
        const m = JSON.parse(out);
        m.error ? finish(reject, new Error(m.error)) : finish(resolve, m.found);
      } catch {
        finish(reject, new Error('Resume parser failed'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buffer);
  });
}

module.exports = { extractFromResume, extractFromText };
