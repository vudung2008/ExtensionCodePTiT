'use strict';

const { normalizeExampleText } = require('./exampleTests');

/**
 * Comment syntax registry keyed by normalized language/extension tokens.
 * To add support for a new language, add an entry to COMMENT_STYLES or
 * extend EXTENSION_TO_STYLE / LANGUAGE_TO_STYLE below.
 */
const COMMENT_STYLES = Object.freeze({
  cBlock: {
    mode: 'block',
    start: '/*',
    linePrefix: ' * ',
    emptyLinePrefix: ' *',
    end: ' */',
    escapeContent: (text) => text.replace(/\*\//g, '* /'),
  },
  hash: {
    mode: 'line',
    prefix: '# ',
    emptyLine: '#',
  },
  doubleDash: {
    mode: 'line',
    prefix: '-- ',
    emptyLine: '--',
  },
  pascal: {
    mode: 'block',
    start: '(*',
    linePrefix: ' * ',
    emptyLinePrefix: ' *',
    end: ' *)',
    escapeContent: (text) => text.replace(/\*\)/g, '* )'),
  },
  slash: {
    mode: 'line',
    prefix: '// ',
    emptyLine: '//',
  },
});

const EXTENSION_TO_STYLE = Object.freeze({
  '.c': COMMENT_STYLES.cBlock,
  '.h': COMMENT_STYLES.cBlock,
  '.cpp': COMMENT_STYLES.cBlock,
  '.cc': COMMENT_STYLES.cBlock,
  '.cxx': COMMENT_STYLES.cBlock,
  '.hpp': COMMENT_STYLES.cBlock,
  '.java': COMMENT_STYLES.cBlock,
  '.js': COMMENT_STYLES.cBlock,
  '.mjs': COMMENT_STYLES.cBlock,
  '.ts': COMMENT_STYLES.cBlock,
  '.cs': COMMENT_STYLES.cBlock,
  '.go': COMMENT_STYLES.cBlock,
  '.rs': COMMENT_STYLES.cBlock,
  '.kt': COMMENT_STYLES.cBlock,
  '.py': COMMENT_STYLES.hash,
  '.rb': COMMENT_STYLES.hash,
  '.sh': COMMENT_STYLES.hash,
  '.pl': COMMENT_STYLES.hash,
  '.r': COMMENT_STYLES.hash,
  '.sql': COMMENT_STYLES.doubleDash,
  '.hs': COMMENT_STYLES.doubleDash,
  '.lua': COMMENT_STYLES.doubleDash,
  '.pas': COMMENT_STYLES.pascal,
});

const LANGUAGE_MATCH_RULES = [
  { pattern: /\bpython\b|\bpypy\b/i, style: COMMENT_STYLES.hash },
  { pattern: /\b(c\+\+|cpp|clang\+\+|g\+\+|java(script)?|typescript|c#|csharp|go|rust|kotlin|\bc\b)\b/i, style: COMMENT_STYLES.cBlock },
  { pattern: /\b(sql|haskell|lua)\b/i, style: COMMENT_STYLES.doubleDash },
  { pattern: /\b(pascal|delphi)\b/i, style: COMMENT_STYLES.pascal },
  { pattern: /\b(ruby|bash|shell|perl)\b/i, style: COMMENT_STYLES.hash },
];

/**
 * Resolves the appropriate comment syntax definition for a language or extension.
 *
 * @param {string} extension - File extension (e.g. ".c", ".py")
 * @param {string} [language] - Language name from UI (e.g. "C++", "Python 3")
 * @returns {object}
 */
function resolveCommentStyle(extension, language = '') {
  const normalizedExt = String(extension || '').trim().toLowerCase();
  const extWithDot = normalizedExt && !normalizedExt.startsWith('.')
    ? `.${normalizedExt}`
    : normalizedExt;

  if (extWithDot && EXTENSION_TO_STYLE[extWithDot]) {
    return EXTENSION_TO_STYLE[extWithDot];
  }

  const normalizedLang = String(language || '').trim();
  for (const rule of LANGUAGE_MATCH_RULES) {
    if (rule.pattern.test(normalizedLang)) {
      return rule.style;
    }
  }

  return COMMENT_STYLES.slash;
}

/**
 * Normalizes line endings and trims outer blank lines for clean header lines.
 *
 * @param {string} text
 * @returns {string[]}
 */
function splitNormalizedLines(text) {
  return normalizeExampleText(text).split('\n');
}

/**
 * Builds the plain-text problem header body before wrapping it in comment syntax.
 *
 * @param {object} problem
 * @returns {string[]}
 */
function buildHeaderLines(problem) {
  const lines = [];
  const titleParts = [problem.problemCode, problem.problemName].filter(Boolean);
  const titleLine = titleParts.length > 0 ? titleParts.join(' - ') : 'DLab Problem';

  lines.push(`Problem: ${titleLine}`);
  if (problem.url) lines.push(`URL: ${problem.url}`);
  if (problem.limitsText) lines.push(`Limits: ${problem.limitsText}`);
  if (problem.language) lines.push(`Language: ${problem.language}`);

  const statementSource = buildStatementText(problem);
  if (statementSource) {
    lines.push('');
    lines.push('--- Description ---');
    lines.push(...splitNormalizedLines(statementSource));
  }

  const tests = Array.isArray(problem.tests) ? problem.tests : [];
  if (tests.length > 0) {
    lines.push('');
    lines.push(`--- Examples (${tests.length}) ---`);
    tests.forEach((testCase, index) => {
      if (index > 0) lines.push('');
      lines.push(`[Test ${index + 1}]`);
      lines.push('Input:');
      lines.push(...splitNormalizedLines(testCase.input || '(empty)'));
      lines.push('Output:');
      lines.push(...splitNormalizedLines(testCase.output || '(empty)'));
    });
  }

  return lines;
}

/**
 * Combines description/input/output fields or falls back to unified statementText.
 *
 * @param {object} problem
 * @returns {string}
 */
function buildStatementText(problem) {
  if (problem.statementText && String(problem.statementText).trim()) {
    return String(problem.statementText).trim();
  }

  const parts = [];
  if (problem.description) parts.push(String(problem.description).trim());
  if (problem.inputFormat) parts.push(`Input:\n${String(problem.inputFormat).trim()}`);
  if (problem.outputFormat) parts.push(`Output:\n${String(problem.outputFormat).trim()}`);
  return parts.join('\n\n');
}

/**
 * Wraps raw text lines into a valid comment block for the target language.
 *
 * @param {object} problem - Crawled problem metadata and examples
 * @param {string} extension - Target file extension (e.g. ".cpp")
 * @returns {string}
 */
function formatProblemHeaderComment(problem, extension) {
  const style = resolveCommentStyle(extension, problem.language);
  const rawLines = buildHeaderLines(problem);

  if (style.mode === 'block') {
    const escapedLines = rawLines.map((line) =>
      style.escapeContent ? style.escapeContent(line) : line
    );
    const body = escapedLines.map((line) =>
      line.length === 0 ? style.emptyLinePrefix : `${style.linePrefix}${line}`
    );
    return [style.start, ...body, style.end, ''].join('\n');
  }

  const lineCommented = rawLines.map((line) =>
    line.length === 0 ? style.emptyLine : `${style.prefix}${line}`
  );
  return [...lineCommented, ''].join('\n');
}

module.exports = {
  COMMENT_STYLES,
  resolveCommentStyle,
  formatProblemHeaderComment,
};
