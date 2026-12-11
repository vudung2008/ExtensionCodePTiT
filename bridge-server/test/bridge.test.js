'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const http = require('http');
const os = require('os');
const path = require('path');

const { formatProblemHeaderComment } = require('../lib/commentFormatter');
const { ensureProblemFile, readLatestProblemFile } = require('../lib/fileService');
const { normalizeExampleText, normalizeExampleTests } = require('../lib/exampleTests');
const { sendProblemToCph } = require('../lib/cphService');
const crawler = require('../../extension/crawler/dlabCrawler');
const { createBridgeServer } = require('../server');

async function makeTempWorkspace() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dlab-bridge-test-'));
}

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(server.address());
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('crawler and bridge use the same idempotent newline normalization', () => {
  const cases = [
    [undefined, ''],
    [0, '0'],
    [' \t\r\n\u00a0\n', ''],
    ['  dữ liệu  ', '  dữ liệu  '],
    ['\u2009\r\n  chữ\r\n\u2003', '  chữ'],
    [' \r\n\tX\r\n\r\nA\u00a0B  \n\t ', '\tX\n\nA B  '],
    ['\rBuoc 1: một\rBuoc 2: hai\r', 'Buoc 1: một\nBuoc 2: hai'],
    ['input\\n', 'input\\n'],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(crawler.normalizeExampleText(raw), expected);
    assert.equal(normalizeExampleText(raw), expected);
    assert.equal(normalizeExampleText(expected), expected);
  }
  assert.deepEqual(normalizeExampleTests([null, { input: '\n', output: '1\r' }]),
    [{ input: '', output: '1' }]);
});

test('commentFormatter formats C/C++ block comments and escapes closing */', () => {
  const comment = formatProblemHeaderComment(
    {
      problemCode: 'C04026',
      problemName: 'SẮP XẾP ĐỔI CHỖ TRỰC TIẾP',
      url: 'https://code.ptit.edu.vn/submit/C04026',
      limitsText: '1s · 64.0 MB',
      language: 'C',
      statementText: 'Chú ý chuỗi /* test */ trong mô tả.\n\nInput:\n4\n\nOutput:\nBuoc 1: ...',
      tests: [
        { input: '4\n5 3 2 7', output: 'Buoc 1: 3 5 2 7' },
        { input: '3\n3 2 1', output: 'Buoc 1: 1 3 2\nBuoc 2: 1 2 3' },
      ],
    },
    '.c'
  );

  assert.ok(comment.startsWith('/*\n'));
  assert.ok(comment.trimEnd().endsWith('*/'));
  // Ensure inner `*/` was escaped so it won't prematurely close the C block comment
  assert.ok(!comment.slice(2, -3).includes('*/'));
  assert.match(comment, /Problem: C04026 - SẮP XẾP ĐỔI CHỖ TRỰC TIẾP/);
  assert.match(comment, /\[Test 1\]/);
  assert.match(comment, /\[Test 2\]/);
});

test('commentFormatter formats Python hash comments cleanly', () => {
  const comment = formatProblemHeaderComment(
    {
      problemCode: 'PY01001',
      problemName: 'KIỂM TRA CHẴN LẺ',
      url: 'https://code.ptit.edu.vn/submit/PY01001',
      language: 'Python 3',
      statementText: 'Nhập số nguyên N.',
      tests: [{ input: '2', output: 'CHAN' }],
    },
    '.py'
  );

  const lines = comment.trimEnd().split('\n');
  assert.ok(lines.every((line) => line.startsWith('#')));
  assert.match(comment, /# Problem: PY01001 - KIỂM TRA CHẴN LẺ/);
});

test('fileService creates new file once and never overwrites existing code', async () => {
  const workspaceDir = await makeTempWorkspace();
  try {
    const first = await ensureProblemFile({
      workspaceDir,
      problemCode: 'C04026',
      extension: '.c',
      headerComment: '/* Header */',
      autoInsertComment: true,
    });
    assert.equal(first.created, true);
    assert.equal(first.existed, false);

    // Simulate user writing their solution
    const userCode = '#include <stdio.h>\nint main() { return 0; }\n';
    await fs.writeFile(first.filePath, userCode, 'utf8');

    // Re-running Parse must NOT overwrite userCode
    const second = await ensureProblemFile({
      workspaceDir,
      problemCode: 'C04026',
      extension: '.c',
      headerComment: '/* Different Header */',
      autoInsertComment: true,
    });
    assert.equal(second.created, false);
    assert.equal(second.existed, true);

    const diskContent = await fs.readFile(first.filePath, 'utf8');
    assert.equal(diskContent, userCode);

    const readResult = await readLatestProblemFile({
      workspaceDir,
      problemCode: 'C04026',
      extension: '.c',
    });
    assert.equal(readResult.fileName, 'C04026.c');
    assert.equal(readResult.content, userCode);
  } finally {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  }
});

test('fileService reports helpful mismatch diagnostic when another extension exists', async () => {
  const workspaceDir = await makeTempWorkspace();
  try {
    await ensureProblemFile({
      workspaceDir,
      problemCode: 'CPP0101',
      extension: '.cpp',
      headerComment: '// cpp file',
      autoInsertComment: true,
    });

    await assert.rejects(
      () =>
        readLatestProblemFile({
          workspaceDir,
          problemCode: 'CPP0101',
          extension: '.c',
          extensionMap: { C: '.c', 'C++': '.cpp' },
        }),
      (err) => {
        assert.equal(err.statusCode, 404);
        assert.match(err.message, /CPP0101\.cpp/);
        return true;
      }
    );
  } finally {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  }
});

test('Bridge HTTP server end-to-end: health, parse -> file + CPH, and problem-file read', async () => {
  const workspaceDir = await makeTempWorkspace();
  const cphPayloads = [];
  const mockCphServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      cphPayloads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200);
      res.end('OK');
    });
  });

  const bridgeServer = createBridgeServer();

  try {
    const cphAddr = await listenServer(mockCphServer);
    const bridgeAddr = await listenServer(bridgeServer);
    const baseUrl = `http://127.0.0.1:${bridgeAddr.port}`;

    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthData = await healthRes.json();
    assert.equal(healthData.ok, true);

    // 2. Parse to VS Code + CPH
    const parseRes = await fetch(`${baseUrl}/api/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        problem: {
          problemCode: 'C04026',
          problemName: 'SẮP XẾP ĐỔI CHỖ TRỰC TIẾP',
          url: 'https://code.ptit.edu.vn/submit/C04026',
          limitsText: '1s · 64.0 MB',
          timeLimitMs: 1000,
          memoryLimitMb: 64,
          language: 'C (GCC 11)',
          statementText: 'Sắp xếp dãy số.\n\nInput:\nN và dãy số\n\nOutput:\nCác bước',
          tests: [
            { input: '\u2009\r\n4\r\n5 3 2 7\r\n\r\n', output: '\nBuoc 1: 3 5 2 7\rBuoc 2: 2 5 3 7\r\u2003' },
            { input: '\n  2\n\n2 1\t\n', output: '\nBước 1: 1 2\n' },
          ],
        },
        settings: {
          workspaceDir,
          cphPort: cphAddr.port,
          extensionMap: { C: '.c', 'C++': '.cpp' },
          autoInsertComment: true,
          autoSendToCph: true,
        },
      }),
    });

    assert.equal(parseRes.status, 200);
    const parseData = await parseRes.json();
    assert.equal(parseData.ok, true);
    assert.equal(parseData.file.created, true);
    assert.equal(parseData.file.fileName, 'C04026.c');
    assert.equal(parseData.cph.sent, true);
    assert.equal(parseData.cph.method, 'competitive-companion+prob');
    assert.equal(parseData.cph.testCount, 2);
    assert.ok(parseData.cph.probFilePath);

    const writtenProb = JSON.parse(await fs.readFile(parseData.cph.probFilePath, 'utf8'));
    const expectedTests = [
      { input: '4\n5 3 2 7', output: 'Buoc 1: 3 5 2 7\nBuoc 2: 2 5 3 7' },
      { input: '  2\n\n2 1\t', output: 'Bước 1: 1 2' },
    ];
    assert.deepEqual(writtenProb.tests.map(({ input, output }) => ({ input, output })), expectedTests);
    const source = await fs.readFile(path.join(workspaceDir, 'C04026.c'), 'utf8');
    const commentText = source.replace(/^ \* ?/gm, '');
    expectedTests.forEach(({ input, output }, index) => {
      assert.ok(commentText.includes(`[Test ${index + 1}]\nInput:\n${input}\nOutput:\n${output}\n`));
    });

    assert.equal(cphPayloads.length, 1);
    assert.equal(cphPayloads[0].name, 'C04026 - SẮP XẾP ĐỔI CHỖ TRỰC TIẾP');
    assert.equal(cphPayloads[0].timeLimit, 1000);
    assert.equal(cphPayloads[0].memoryLimit, 64);
    assert.deepEqual(cphPayloads[0].tests, expectedTests);

    // 3. Quick Submit read endpoint
    const readRes = await fetch(`${baseUrl}/api/problem-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        problemCode: 'C04026',
        language: 'C (GCC 11)',
        settings: {
          workspaceDir,
          extensionMap: { C: '.c', 'C++': '.cpp' },
        },
      }),
    });

    assert.equal(readRes.status, 200);
    const readData = await readRes.json();
    assert.equal(readData.ok, true);
    assert.equal(readData.fileName, 'C04026.c');
    assert.match(readData.content, /SẮP XẾP ĐỔI CHỖ TRỰC TIẾP/);
  } finally {
    await closeServer(bridgeServer);
    await closeServer(mockCphServer);
    await fs.rm(workspaceDir, { recursive: true, force: true });
  }
});

test('Bridge HTTP server writes .cph/*.prob fallback when CPH port is unreachable', async () => {
  const workspaceDir = await makeTempWorkspace();
  const bridgeServer = createBridgeServer();

  try {
    const bridgeAddr = await listenServer(bridgeServer);
    const baseUrl = `http://127.0.0.1:${bridgeAddr.port}`;

    // Reserve and close a port so we know nothing is listening on it
    const probeServer = http.createServer();
    const deadAddr = await listenServer(probeServer);
    await closeServer(probeServer);

    const res = await fetch(`${baseUrl}/api/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        problem: {
          problemCode: 'J01001',
          problemName: 'HÌNH CHỮ NHẬT',
          url: 'https://code.ptit.edu.vn/submit/J01001',
          language: 'Java',
          tests: [{ input: '10 2', output: '24 20' }],
        },
        settings: {
          workspaceDir,
          cphPort: deadAddr.port,
          extensionMap: { Java: '.java' },
          autoInsertComment: true,
          autoSendToCph: true,
        },
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.file.fileName, 'J01001.java');
    assert.equal(data.cph.sent, false);
    assert.equal(data.cph.method, 'prob-fallback');
    assert.ok(data.cph.probFilePath);

    const probRaw = await fs.readFile(data.cph.probFilePath, 'utf8');
    const probJson = JSON.parse(probRaw);
    assert.equal(probJson.tests.length, 1);
    assert.equal(probJson.tests[0].input, '10 2');
    assert.equal(probJson.tests[0].output, '24 20');
  } finally {
    await closeServer(bridgeServer);
    await fs.rm(workspaceDir, { recursive: true, force: true });
  }
});

test('CPH failure after receiving POST retains HTTP diagnostic without retrying IPv6', async () => {
  const mockCph = http.createServer((req, res) => {
    req.resume();
    res.writeHead(503);
    res.end();
  });
  try {
    const { port } = await listenServer(mockCph);
    const result = await sendProblemToCph({
      problem: { problemCode: 'C0101', tests: [{ input: '1', output: '2' }] },
      cphPort: port,
    });
    assert.equal(result.sent, false);
    assert.match(result.warning, /CPH trả về HTTP 503/);
  } finally {
    await closeServer(mockCph);
  }
});
