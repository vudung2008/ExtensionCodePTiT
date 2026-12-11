'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const http = require('http');
const path = require('path');
const { SERVER_CONFIG } = require('../config');
const { normalizeExampleTests } = require('./exampleTests');

/**
 * Builds a valid Java class identifier from problemCode.
 *
 * @param {string} problemCode
 * @returns {string}
 */
function toJavaTaskClass(problemCode) {
  const cleaned = String(problemCode || 'Solution').replace(/[^A-Za-z0-9_]/g, '');
  if (!cleaned) return 'Solution';
  return /^[0-9]/.test(cleaned) ? `P${cleaned}` : cleaned;
}

/**
 * Builds the standard Competitive Companion HTTP JSON payload.
 *
 * @param {object} problem
 * @returns {object}
 */
function buildCompetitiveCompanionPayload(problem) {
  const titleParts = [problem.problemCode, problem.problemName].filter(Boolean);
  const name = titleParts.length > 0 ? titleParts.join(' - ') : 'DLab Problem';
  const tests = normalizeExampleTests(problem.tests);

  return {
    name,
    group: 'DLab - PTIT',
    url: problem.url || 'https://code.ptit.edu.vn/',
    interactive: false,
    memoryLimit: Number.isFinite(Number(problem.memoryLimitMb))
      ? Math.max(1, Math.round(Number(problem.memoryLimitMb)))
      : 64,
    timeLimit: Number.isFinite(Number(problem.timeLimitMs))
      ? Math.max(100, Math.round(Number(problem.timeLimitMs)))
      : 1000,
    tests,
    testType: 'single',
    input: { type: 'stdin' },
    output: { type: 'stdout' },
    languages: {
      java: {
        mainClass: 'Main',
        taskClass: toJavaTaskClass(problem.problemCode),
      },
    },
    batch: {
      id: crypto.randomUUID(),
      size: 1,
    },
  };
}

/**
 * Sends a single HTTP POST request to a host:port endpoint.
 *
 * @param {string} host
 * @param {number} port
 * @param {string} bodyText
 * @param {number} timeoutMs
 * @returns {Promise<{statusCode: number}>}
 */
function postJsonOnce(host, port, bodyText, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: host,
        port,
        path: '/',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume(); // Drain response stream cleanly
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ statusCode: res.statusCode });
        } else {
          reject(new Error(`CPH trả về HTTP ${res.statusCode}`));
        }
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Kết nối tới CPH (${host}:${port}) bị quá thời gian.`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.write(bodyText);
    req.end();
  });
}

/**
 * Writes a `.cph/.<filename>_<md5(srcPath)>.prob` compatibility file beside the workspace
 * so CPH can still inspect tests even if its HTTP listener wasn't active during Parse.
 *
 * @param {object} problem
 * @param {string} filePath
 * @param {Array<{input: string, output: string}>} normalizedTests
 * @returns {Promise<string>}
 */
async function writeCphProbFallback(problem, filePath, normalizedTests) {
  // VS Code on Windows frequently normalizes drive letters to lowercase in fileName.
  const normalizedSrcPath =
    process.platform === 'win32'
      ? filePath.replace(/^([A-Z]):/, (_, drive) => `${drive.toLowerCase()}:`)
      : filePath;

  const hash = crypto.createHash('md5').update(normalizedSrcPath).digest('hex');
  const srcFileName = path.basename(filePath);
  const cphDir = path.join(path.dirname(filePath), '.cph');
  const probFilePath = path.join(cphDir, `.${srcFileName}_${hash}.prob`);

  const titleParts = [problem.problemCode, problem.problemName].filter(Boolean);
  const probData = {
    name: titleParts.join(' - ') || srcFileName,
    group: 'DLab - PTIT',
    url: problem.url || 'https://code.ptit.edu.vn/',
    interactive: false,
    memoryLimit: Number.isFinite(Number(problem.memoryLimitMb))
      ? Math.max(1, Math.round(Number(problem.memoryLimitMb)))
      : 64,
    timeLimit: Number.isFinite(Number(problem.timeLimitMs))
      ? Math.max(100, Math.round(Number(problem.timeLimitMs)))
      : 1000,
    tests: normalizedTests.map((t, idx) => ({
      id: Date.now() + idx,
      input: t.input,
      output: t.output,
    })),
    testType: 'single',
    input: { type: 'stdin' },
    output: { type: 'stdout' },
    languages: {
      java: {
        mainClass: 'Main',
        taskClass: toJavaTaskClass(problem.problemCode),
      },
    },
    srcPath: normalizedSrcPath,
    local: true,
  };

  await fs.mkdir(cphDir, { recursive: true });
  await fs.writeFile(probFilePath, JSON.stringify(probData), 'utf8');
  return probFilePath;
}

/**
 * Pushes problem tests to VS Code CPH over Competitive Companion HTTP protocol.
 * Tries IPv4 127.0.0.1 first, then IPv6 ::1 (handles Windows localhost dual-stack quirks),
 * and optionally writes a `.cph/*.prob` fallback file when CPH is not listening.
 *
 * @param {object} options
 * @param {object} options.problem
 * @param {number} [options.cphPort]
 * @param {string} [options.filePath]
 * @param {boolean} [options.writeProbFallback=true]
 * @returns {Promise<{sent: boolean, method: string, testCount: number, probFilePath?: string, warning?: string}>}
 */
async function sendProblemToCph({
  problem,
  cphPort = SERVER_CONFIG.defaultCphPort,
  filePath = '',
  writeProbFallback = true,
}) {
  const payload = buildCompetitiveCompanionPayload(problem);
  const bodyText = JSON.stringify(payload);
  const targetPort = Number(cphPort) || SERVER_CONFIG.defaultCphPort;
  const hosts = ['127.0.0.1', '::1'];

  // Always create/update `.cph/.<fileName>_<md5>.prob` for the workspace file so
  // VS Code CPH attaches test cases directly to `<problemCode>.<ext>` regardless of
  // whether CPH's HTTP listener creates an alternate-named file.
  let probFilePath = '';
  if (writeProbFallback && filePath && payload.tests.length > 0) {
    try {
      probFilePath = await writeCphProbFallback(problem, filePath, payload.tests);
    } catch {
      // Non-fatal; continue attempting Competitive Companion HTTP POST
    }
  }

  let lastError = null;
  for (const host of hosts) {
    try {
      await postJsonOnce(host, targetPort, bodyText, SERVER_CONFIG.cphRequestTimeoutMs);
      return {
        sent: true,
        method: probFilePath ? 'competitive-companion+prob' : 'competitive-companion',
        host,
        port: targetPort,
        testCount: payload.tests.length,
        probFilePath: probFilePath || undefined,
      };
    } catch (err) {
      lastError = err;
      // A timeout, reset or HTTP error can follow a successful import.
      // Only a failed TCP connection makes it safe to send the POST to another listener.
      if (err.syscall !== 'connect' ||
          !['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err.code)) break;
    }
  }

  return {
    sent: false,
    method: probFilePath ? 'prob-fallback' : 'none',
    port: targetPort,
    testCount: payload.tests.length,
    probFilePath: probFilePath || undefined,
    warning:
      payload.tests.length === 0
        ? 'Không tìm thấy test ví dụ nào từ trang bài tập để gửi sang CPH.'
        : `Không kết nối được CPH HTTP (${targetPort}: ${lastError?.message || 'connection refused'}).` +
          (probFilePath
            ? ' Đã lưu test vào .cph/*.prob cho file trong workspace.'
            : ' Hãy mở VS Code và bật CPH.'),
  };
}

module.exports = {
  normalizeTestsForCph: normalizeExampleTests,
  buildCompetitiveCompanionPayload,
  writeCphProbFallback,
  sendProblemToCph,
};
