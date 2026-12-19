// Standard profile fields. Recruiters pick which of these to ask for on a job;
// the same keys are stored on the applicant's profile so they can be auto-filled.
const FIELDS = [
  { key: 'phone', label: 'Phone number', type: 'tel' },
  { key: 'location', label: 'Current city', type: 'text' },
  { key: 'college', label: 'College / University', type: 'text' },
  { key: 'degree', label: 'Degree & branch', type: 'text' },
  { key: 'graduation_year', label: 'Graduation year', type: 'year' },
  { key: 'cgpa', label: 'CGPA / Percentage', type: 'text' },
  { key: 'skills', label: 'Key skills', type: 'textarea' },
  { key: 'experience_summary', label: 'Experience summary', type: 'textarea' },
  { key: 'linkedin', label: 'LinkedIn URL', type: 'url' },
  { key: 'github', label: 'GitHub URL', type: 'url' },
  { key: 'portfolio', label: 'Portfolio / website', type: 'url' },
];

const FIELD_KEYS = FIELDS.map((f) => f.key);
const DEFAULT_ASKED = ['phone', 'college', 'graduation_year', 'skills'];

// Validates + normalises one value. Returns { value } or { error }.
function cleanValue(field, raw) {
  let v = raw == null ? '' : String(raw).trim();
  if (!v) return { value: '' };

  switch (field.type) {
    case 'tel': {
      const digits = v.replace(/\D/g, '');
      if (!/^[+\d\s\-()]+$/.test(v) || digits.length < 10 || digits.length > 13) {
        return { error: 'Enter a valid phone number' };
      }
      return { value: v.slice(0, 20) };
    }
    case 'year': {
      if (!/^\d{4}$/.test(v) || +v < 1970 || +v > 2100) return { error: 'Enter a valid 4-digit year' };
      return { value: v };
    }
    case 'url': {
      if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
      try {
        const u = new URL(v);
        if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) throw new Error('bad');
      } catch {
        return { error: 'Enter a valid link' };
      }
      return { value: v.slice(0, 300) };
    }
    case 'textarea':
      return { value: v.slice(0, 1000) };
    default:
      return { value: v.slice(0, field.key === 'cgpa' ? 20 : 200) };
  }
}

module.exports = { FIELDS, FIELD_KEYS, DEFAULT_ASKED, cleanValue };
