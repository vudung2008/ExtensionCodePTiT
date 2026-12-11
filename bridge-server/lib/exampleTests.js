'use strict';

function normalizeExampleText(value) {
  const lines = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n');
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join('\n');
}

function normalizeExampleTests(tests) {
  if (!Array.isArray(tests)) return [];
  return tests
    .map((item) => ({
      input: normalizeExampleText(item?.input),
      output: normalizeExampleText(item?.output),
    }))
    .filter((item) => item.input || item.output);
}

module.exports = { normalizeExampleText, normalizeExampleTests };
