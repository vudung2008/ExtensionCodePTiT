'use strict';

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { SERVER_CONFIG } = require('../config');

const MIME_TYPE_BY_EXTENSION = Object.freeze({
  '.c': 'text/x-csrc',
  '.cpp': 'text/x-c++src',
  '.cc': 'text/x-c++src',
  '.cxx': 'text/x-c++src',
  '.py': 'text/x-python',
  '.java': 'text/x-java-source',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.cs': 'text/x-csharp',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.pas': 'text/x-pascal',
  '.sql': 'text/x-sql',
});

/**
 * Expands leading "~/" or "~\" and resolves to an absolute path.
 * Falls back to SERVER_CONFIG.defaultWorkspaceDir when blank.
 *
 * @param {string} [requestedDir]
 * @returns {string}
 */
function resolveWorkspaceDir(requestedDir) {
  const raw = String(requestedDir || '').trim();
  if (!raw) {
    return path.resolve(SERVER_CONFIG.defaultWorkspaceDir);
  }

  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.resolve(path.join(os.homedir(), raw.slice(1)));
  }

  return path.resolve(raw);
}

/**
 * Sanitizes problemCode to prevent directory traversal or invalid filename characters.
 *
 * @param {string} problemCode
 * @returns {string}
 */
function sanitizeProblemCode(problemCode) {
  const cleaned = String(problemCode || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
  if (!cleaned) {
    throw new Error('Mã bài (problemCode) không hợp lệ hoặc bị trống.');
  }
  return cleaned;
}

/**
 * Normalizes a file extension so it always starts with a single dot.
 *
 * @param {string} extension
 * @returns {string}
 */
function normalizeExtension(extension) {
  const raw = String(extension || '').trim();
  if (!raw) return '.cpp';
  const sanitized = raw.replace(/[^A-Za-z0-9.]/g, '');
  const withDot = sanitized.startsWith('.') ? sanitized : `.${sanitized}`;
  if (withDot === '.' || withDot.length < 2) {
    throw new Error(`Đuôi file không hợp lệ: "${extension}"`);
  }
  return withDot.toLowerCase();
}

/**
 * Verifies a resolved file path remains strictly inside the workspace directory.
 *
 * @param {string} workspaceDir
 * @param {string} fileName
 * @returns {string}
 */
function resolveSafeFilePath(workspaceDir, fileName) {
  const targetPath = path.resolve(workspaceDir, fileName);
  const relative = path.relative(workspaceDir, targetPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Đường dẫn file vượt ra ngoài thư mục workspace.');
  }
  return targetPath;
}

/**
 * Creates `<problemCode>.<ext>` atomically if it does not exist yet.
 * Never overwrites an existing file to protect user code in progress.
 *
 * @param {object} options
 * @param {string} [options.workspaceDir]
 * @param {string} options.problemCode
 * @param {string} options.extension
 * @param {string} [options.headerComment]
 * @param {boolean} [options.autoInsertComment=true]
 * @returns {Promise<{created: boolean, existed: boolean, workspaceDir: string, fileName: string, filePath: string}>}
 */
async function ensureProblemFile(options) {
  const workspaceDir = resolveWorkspaceDir(options.workspaceDir);
  const safeCode = sanitizeProblemCode(options.problemCode);
  const safeExt = normalizeExtension(options.extension);
  const fileName = `${safeCode}${safeExt}`;
  const filePath = resolveSafeFilePath(workspaceDir, fileName);

  await fs.mkdir(workspaceDir, { recursive: true });

  const initialContent =
    options.autoInsertComment !== false && options.headerComment
      ? `${options.headerComment}\n`
      : '';

  try {
    // Use O_EXCL ('wx') so checking existence and creating are atomic.
    const handle = await fs.open(filePath, 'wx');
    try {
      if (initialContent) {
        await handle.writeFile(initialContent, 'utf8');
      }
    } finally {
      await handle.close();
    }

    return {
      created: true,
      existed: false,
      workspaceDir,
      fileName,
      filePath,
    };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return {
        created: false,
        existed: true,
        workspaceDir,
        fileName,
        filePath,
      };
    }
    throw err;
  }
}

/**
 * Reads the latest problem source file matching `<problemCode><extension>` for Quick Submit.
 * If the exact extension does not exist, checks alternate configured extensions so the
 * user receives an actionable diagnostic message instead of submitting the wrong language.
 *
 * @param {object} options
 * @param {string} [options.workspaceDir]
 * @param {string} options.problemCode
 * @param {string} options.extension
 * @param {Record<string, string>} [options.extensionMap]
 * @returns {Promise<{fileName: string, filePath: string, workspaceDir: string, content: string, mimeType: string, size: number, mtimeMs: number}>}
 */
async function readLatestProblemFile(options) {
  const workspaceDir = resolveWorkspaceDir(options.workspaceDir);
  const safeCode = sanitizeProblemCode(options.problemCode);
  const safeExt = normalizeExtension(options.extension);
  const fileName = `${safeCode}${safeExt}`;
  const filePath = resolveSafeFilePath(workspaceDir, fileName);

  try {
    const [stat, content] = await Promise.all([
      fs.stat(filePath),
      fs.readFile(filePath, 'utf8'),
    ]);

    if (!content.trim()) {
      const emptyErr = new Error(
        `File "${fileName}" đang rỗng. Hãy viết code trước khi bấm Quick Submit.`
      );
      emptyErr.statusCode = 400;
      throw emptyErr;
    }

    return {
      fileName,
      filePath,
      workspaceDir,
      content,
      mimeType: MIME_TYPE_BY_EXTENSION[safeExt] || 'text/plain',
      size: Buffer.byteLength(content, 'utf8'),
      mtimeMs: stat.mtimeMs,
    };
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }

    const candidates = await findAlternativeProblemFiles(
      workspaceDir,
      safeCode,
      safeExt,
      options.extensionMap
    );

    const hint =
      candidates.length > 0
        ? ` Tìm thấy file khác: ${candidates.join(', ')}. Hãy chọn đúng ngôn ngữ trên DLab hoặc chạy "Parse to VS Code".`
        : ' Hãy bấm "Parse to VS Code" trước để tạo file.';

    const notFoundErr = new Error(
      `Không tìm thấy file "${fileName}" trong "${workspaceDir}".${hint}`
    );
    notFoundErr.statusCode = 404;
    throw notFoundErr;
  }
}

/**
 * Looks for existing files for the same problemCode with other extensions.
 *
 * @param {string} workspaceDir
 * @param {string} safeCode
 * @param {string} expectedExt
 * @param {Record<string, string>} [extensionMap]
 * @returns {Promise<string[]>}
 */
async function findAlternativeProblemFiles(
  workspaceDir,
  safeCode,
  expectedExt,
  extensionMap
) {
  const knownExts = new Set(
    Object.values(extensionMap || SERVER_CONFIG.defaultExtensionMap)
      .map((ext) => normalizeExtension(ext))
      .filter((ext) => ext !== expectedExt)
  );

  const found = [];
  for (const ext of knownExts) {
    const candidateName = `${safeCode}${ext}`;
    const candidatePath = resolveSafeFilePath(workspaceDir, candidateName);
    try {
      await fs.access(candidatePath);
      found.push(candidateName);
    } catch {
      // Ignore missing candidates
    }
  }
  return found;
}

module.exports = {
  resolveWorkspaceDir,
  sanitizeProblemCode,
  normalizeExtension,
  ensureProblemFile,
  readLatestProblemFile,
};
