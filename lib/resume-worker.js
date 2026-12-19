// Runs as its own process: reads a PDF from stdin, prints {found} or {error} as JSON on stdout.
const { extractFromText } = require('./resume');

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  let result;
  try {
    const pdfParse = require('pdf-parse/lib/pdf-parse.js'); // direct path avoids pdf-parse's debug-mode quirk
    const data = await pdfParse(Buffer.concat(chunks));
    result = { found: extractFromText(data.text || '') };
  } catch (e) {
    result = { error: String((e && e.message) || e) };
  }
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
});
