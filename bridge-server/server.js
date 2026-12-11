'use strict';

const http = require('http');
const { URL } = require('url');
const { debuglog } = require('node:util');
const { SERVER_CONFIG, parsePositiveInt } = require('./config');
const { formatProblemHeaderComment } = require('./lib/commentFormatter');
const { normalizeExampleTests } = require('./lib/exampleTests');
const {
  resolveWorkspaceDir,
  ensureProblemFile,
  readLatestProblemFile,
} = require('./lib/fileService');
const { sendProblemToCph } = require('./lib/cphService');
const debugTests = debuglog('dlab-tests');

/**
 * Sets permissive CORS + Chrome Private Network Access headers so requests from
 * both the extension service worker and browser contexts succeed reliably.
 *
 * @param {http.ServerResponse} res
 */
function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Access-Control-Request-Private-Network'
  );
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

/**
 * Sends a structured JSON HTTP response.
 *
 * @param {http.ServerResponse} res
 * @param {number} statusCode
 * @param {object} payload
 */
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

/**
 * Reads and parses a JSON request body within maxBodyBytes limit.
 *
 * @param {http.IncomingMessage} req
 * @returns {Promise<object>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > SERVER_CONFIG.maxBodyBytes) {
        const err = new Error('Payload vượt quá giới hạn 2 MB.');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('JSON body không hợp lệ.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => reject(err));
  });
}

/**
 * Resolves the target file extension from explicit extension, extensionMap, or language.
 *
 * @param {object} params
 * @param {string} [params.extension]
 * @param {string} [params.language]
 * @param {Record<string, string>} [params.extensionMap]
 * @returns {string}
 */
function resolveTargetExtension({ extension, language, extensionMap }) {
  if (extension && String(extension).trim()) {
    return String(extension).trim();
  }

  const map = extensionMap || SERVER_CONFIG.defaultExtensionMap;
  const rawLang = String(language || '').trim();
  const normalizedLang = rawLang.toLowerCase();
  if (normalizedLang) {
    // Check exact match first, then boundary-safe longest-key token match (so C++ wins over C).
    const entries = Object.entries(map).sort(
      ([a], [b]) => b.length - a.length
    );
    for (const [key, ext] of entries) {
      if (key.toLowerCase() === normalizedLang) return ext;
    }
    for (const [key, ext] of entries) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tokenRe = new RegExp(`(?:^|[\\s(/,\\-_:])${escaped}(?:$|[\\s)/,\\-_.:0-9])`, 'i');
      if (tokenRe.test(rawLang)) return ext;
    }
    if (/(?:^|[\s(/,\-_:])(?:cpp|g\+\+|clang\+\+)(?:$|[\s)/,\-_.:0-9])/i.test(rawLang)) {
      const cppEntry = entries.find(([key]) => key.toLowerCase() === 'c++');
      if (cppEntry) return cppEntry[1];
    }
  }

  return '.cpp';
}

/**
 * Handles POST /api/parse: creates source file if missing (without overwriting),
 * inserts language-appropriate problem comment, and pushes test cases to CPH.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
async function handleParse(req, res) {
  const body = await readJsonBody(req);
  const rawProblem = body.problem || body;
  const settings = body.settings || {};

  if (!rawProblem || !rawProblem.problemCode) {
    sendJson(res, 400, {
      ok: false,
      error: 'Thiếu trường problemCode trong dữ liệu gửi lên.',
    });
    return;
  }

  const problem = { ...rawProblem, tests: normalizeExampleTests(rawProblem.tests) };
  if (debugTests.enabled) {
    problem.tests.forEach(({ input, output }, index) => {
      debugTests('%s test=%d input=%j output=%j', problem.problemCode, index + 1, input, output);
    });
  }

  const extension = resolveTargetExtension({
    extension: body.extension || problem.extension,
    language: problem.language,
    extensionMap: settings.extensionMap,
  });

  const autoInsertComment = settings.autoInsertComment !== false;
  const autoSendToCph = settings.autoSendToCph !== false;
  const cphPort = parsePositiveInt(settings.cphPort, SERVER_CONFIG.defaultCphPort);

  const headerComment = autoInsertComment
    ? formatProblemHeaderComment(problem, extension)
    : '';

  const fileResult = await ensureProblemFile({
    workspaceDir: settings.workspaceDir,
    problemCode: problem.problemCode,
    extension,
    headerComment,
    autoInsertComment,
  });

  let cphResult = {
    sent: false,
    method: 'skipped',
    testCount: problem.tests.length,
  };

  if (autoSendToCph) {
    cphResult = await sendProblemToCph({
      problem,
      cphPort,
      filePath: fileResult.filePath,
      writeProbFallback: true,
    });
  }

  console.log(
    `[DLab Bridge] PARSE ${fileResult.fileName} | created=${fileResult.created} | tests=${cphResult.testCount} | cph=${cphResult.method}`
  );

  sendJson(res, 200, {
    ok: true,
    file: fileResult,
    cph: cphResult,
  });
}

/**
 * Handles GET or POST /api/problem-file: reads latest source file for Quick Submit.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {URL} requestUrl
 */
async function handleReadProblemFile(req, res, requestUrl) {
  const params =
    req.method === 'POST'
      ? await readJsonBody(req)
      : Object.fromEntries(requestUrl.searchParams.entries());

  const problemCode = params.problemCode;
  if (!problemCode) {
    sendJson(res, 400, {
      ok: false,
      error: 'Thiếu problemCode để đọc file nộp bài.',
    });
    return;
  }

  const settings = params.settings || {};
  const extension = resolveTargetExtension({
    extension: params.extension,
    language: params.language,
    extensionMap: settings.extensionMap,
  });

  const fileData = await readLatestProblemFile({
    workspaceDir: params.workspaceDir ?? settings.workspaceDir,
    problemCode,
    extension,
    extensionMap: settings.extensionMap,
  });

  sendJson(res, 200, {
    ok: true,
    ...fileData,
  });
}

/**
 * Creates the HTTP server instance (exported separately for automated testing).
 *
 * @returns {http.Server}
 */
function createBridgeServer() {
  return http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      const requestUrl = new URL(
        req.url || '/',
        `http://${req.headers.host || 'localhost'}`
      );
      const pathname = requestUrl.pathname;

      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'dlab-bridge-server',
          version: '1.0.0',
          defaultWorkspaceDir: resolveWorkspaceDir(''),
          defaultCphPort: SERVER_CONFIG.defaultCphPort,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/parse') {
        await handleParse(req, res);
        return;
      }

      if (
        (req.method === 'POST' || req.method === 'GET') &&
        pathname === '/api/problem-file'
      ) {
        await handleReadProblemFile(req, res, requestUrl);
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: `Không tìm thấy endpoint ${req.method} ${pathname}`,
      });
    } catch (err) {
      const statusCode = err?.statusCode || 500;
      sendJson(res, statusCode, {
        ok: false,
        error: err?.message || 'Lỗi không xác định trên Local Bridge Server.',
      });
    }
  });
}

if (require.main === module) {
  const server = createBridgeServer();
  server.listen(SERVER_CONFIG.port, SERVER_CONFIG.host, () => {
    console.log(
      `[DLab Bridge] Listening on http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}`
    );
    console.log(
      `[DLab Bridge] Default workspace: ${resolveWorkspaceDir('')}`
    );
  });
}

module.exports = {
  createBridgeServer,
  resolveTargetExtension,
};
