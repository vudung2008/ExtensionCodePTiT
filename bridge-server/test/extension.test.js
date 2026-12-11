'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  DEFAULT_SETTINGS,
  resolveLanguageMapping,
  validateSettings,
} = require('../../extension/config/defaults');

const crawler = require('../../extension/crawler/dlabCrawler');

/**
 * Minimal in-memory DOM implementation to verify crawler traversal, HTML-to-text formatting,
 * multi-testcase extraction, Ant Design select detection, and submission controls in pure Node.js.
 */
function createMiniDom(html, title = '') {
  class MiniNode {
    constructor(nodeType, nodeValue = '') {
      this.nodeType = nodeType;
      this.nodeValue = nodeValue;
      this.parentElement = null;
      this.childNodes = [];
    }
    get textContent() {
      if (this.nodeType === 3) return this.nodeValue;
      return this.childNodes.map((c) => c.textContent).join('');
    }
  }

  class MiniElement extends MiniNode {
    constructor(tagName, attrs = {}) {
      super(1);
      this.tagName = tagName.toUpperCase();
      this.attrs = {};
      this.children = [];
      this.options = [];
      this.selectedIndex = 0;
      this.value = '';
      this.disabled = false;
      for (const [k, v] of Object.entries(attrs)) {
        this.setAttribute(k, v);
      }
      this.classList = {
        contains: (cls) =>
          String(this.attrs.class || '')
            .split(/\s+/)
            .filter(Boolean)
            .includes(cls),
      };
    }

    get id() {
      return this.attrs.id || '';
    }
    get name() {
      return this.attrs.name || '';
    }
    get className() {
      return this.attrs.class || '';
    }

    setAttribute(k, v) {
      this.attrs[k.toLowerCase()] = String(v);
      if (k.toLowerCase() === 'value') this.value = String(v);
      if (k.toLowerCase() === 'disabled') this.disabled = true;
    }

    getAttribute(k) {
      const key = k.toLowerCase();
      return Object.prototype.hasOwnProperty.call(this.attrs, key)
        ? this.attrs[key]
        : null;
    }

    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k.toLowerCase());
    }

    appendChild(child) {
      child.parentElement = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) {
        this.children.push(child);
        if (this.tagName === 'SELECT' && child.tagName === 'OPTION') {
          this.options.push(child);
          if (child.hasAttribute('selected')) {
            this.selectedIndex = this.options.length - 1;
            this.value = child.value || child.textContent;
          }
        }
      }
      return child;
    }

    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }

    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }

    contains(other) {
      if (!other) return false;
      if (this === other) return true;
      return this.children.some((c) => c.contains(other));
    }

    cloneNode(deep = false) {
      const clone = new MiniElement(this.tagName, { ...this.attrs });
      clone.value = this.value;
      clone.selectedIndex = this.selectedIndex;
      if (deep) {
        for (const child of this.childNodes) {
          if (child.nodeType === 3) {
            clone.appendChild(new MiniNode(3, child.nodeValue));
          } else {
            clone.appendChild(child.cloneNode(true));
          }
        }
      }
      return clone;
    }

    remove() {
      if (!this.parentElement) return;
      this.parentElement.childNodes = this.parentElement.childNodes.filter(
        (n) => n !== this
      );
      this.parentElement.children = this.parentElement.children.filter(
        (n) => n !== this
      );
      this.parentElement = null;
    }

    matches(selectorList) {
      return selectorList
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .some((sel) => matchSingleSelector(this, sel));
    }

    closest(selectorList) {
      let cur = this;
      while (cur) {
        if (cur.matches && cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(selectorList) {
      const out = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (child.matches(selectorList)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }

    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    }
  }

  function matchSingleSelector(el, sel) {
    if (sel === '*') return true;
    // Handle descendant combinators like `.katex-mathml annotation`
    const parts = sel.trim().split(/\s+/);
    if (parts.length > 1) {
      const leaf = parts[parts.length - 1];
      if (!matchSimpleCompound(el, leaf)) return false;
      let ancestor = el.parentElement;
      let pIdx = parts.length - 2;
      while (ancestor && pIdx >= 0) {
        if (matchSimpleCompound(ancestor, parts[pIdx])) pIdx -= 1;
        ancestor = ancestor.parentElement;
      }
      return pIdx < 0;
    }
    return matchSimpleCompound(el, sel);
  }

  function matchSimpleCompound(el, compound) {
    let rest = compound;
    const tagMatch = rest.match(/^[A-Za-z][A-Za-z0-9]*/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }

    const attrRegex = /\[([^\]=*~^$]+)(?:([*^$]?=)"([^"]*)"(?:\s*i)?)?\]/g;
    let m;
    while ((m = attrRegex.exec(rest)) !== null) {
      const attrName = m[1].toLowerCase();
      const op = m[2];
      const expected = m[3];
      const actual = el.getAttribute(attrName);
      if (actual === null) return false;
      if (op === '=' && actual !== expected) return false;
      if (op === '*=' && !actual.toLowerCase().includes(expected.toLowerCase())) {
        return false;
      }
    }
    rest = rest.replace(attrRegex, '');

    const classRegex = /\.([A-Za-z0-9_-]+)/g;
    let cm;
    while ((cm = classRegex.exec(rest)) !== null) {
      if (!el.classList.contains(cm[1])) return false;
    }
    rest = rest.replace(classRegex, '');

    return rest.length === 0 || rest === ':first-child';
  }

  function decodeEntities(str) {
    return str
      .replace(/&nbsp;/g, '\u00a0')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"');
  }

  const rootEl = new MiniElement('html');
  const bodyEl = new MiniElement('body');
  rootEl.appendChild(bodyEl);

  const stack = [bodyEl];
  const voidTags = new Set(['br', 'hr', 'input', 'img']);
  const tokenRe = /<(\/?)([A-Za-z0-9-]+)([^>]*)>|([^<]+)/g;
  let tok;
  while ((tok = tokenRe.exec(html)) !== null) {
    if (tok[4]) {
      const parent = stack[stack.length - 1];
      parent.appendChild(new MiniNode(3, decodeEntities(tok[4])));
      continue;
    }
    const isClose = tok[1] === '/';
    const tag = tok[2].toLowerCase();
    const attrStr = tok[3] || '';

    if (isClose) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName === tag.toUpperCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = {};
    const attrParse = /([A-Za-z0-9:-]+)(?:\s*=\s*"([^"]*)")?/g;
    let am;
    while ((am = attrParse.exec(attrStr)) !== null) {
      attrs[am[1]] = am[2] !== undefined ? am[2] : '';
    }
    const el = new MiniElement(tag, attrs);
    stack[stack.length - 1].appendChild(el);
    if (!voidTags.has(tag) && !attrStr.trim().endsWith('/')) {
      stack.push(el);
    }
  }

  return {
    title,
    documentElement: rootEl,
    body: bodyEl,
    createElement: (tag) => new MiniElement(tag),
    querySelector: (sel) => rootEl.querySelector(sel),
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
  };
}

test('reload and SPA updates only sync the problem UI, never a bridge action', async () => {
  let notifyMutation;
  const timers = [];
  let syncCount = 0;
  const messages = [];
  const doc = createMiniDom('<main><aside>Clock</aside><article><h1>Đề bài: C04026</h1><div class="problem-statement"><table></table></div></article><select name="compiler"><option>C</option></select></main>');
  doc.addEventListener = () => {};
  const statement = doc.querySelector('.problem-statement');
  const page = doc.querySelector('main');
  const toolbar = doc.createElement('div');
  toolbar.setAttribute('data-dlab-ext', 'toolbar');
  const context = {
    location: { href: 'https://code.ptit.edu.vn/submit/C04026', pathname: '/submit/C04026' },
    document: doc,
    window: { addEventListener: () => {} },
    MutationObserver: class {
      constructor(callback) { notifyMutation = callback; }
      observe() {}
      disconnect() {}
    },
    setTimeout: (callback) => { timers.push(callback); return timers.length; },
    clearTimeout: () => {},
    console,
    chrome: { runtime: { sendMessage: async m => { messages.push(m.type); return { tabId: 7 }; } } },
    DLabDefaults: require('../../extension/config/defaults'),
    DLabStorage: { onSettingsChanged: () => {} },
    DLabCrawler: crawler,
    DLabActions: {
      mountOrSyncToolbar: async () => {
        syncCount += 1;
        notifyMutation([{ type: 'childList', target: page, addedNodes: [toolbar], removedNodes: [] }]);
      },
      unmountToolbar: () => {},
      handleParseToVsCode: () => assert.fail('reload triggered Parse'),
    },
  };
  context.globalThis = context;
  const script = fs.readFileSync(path.join(__dirname, '../../extension/content.js'), 'utf8');
  vm.runInNewContext(script, context);
  vm.runInNewContext(script, context);
  await new Promise(setImmediate);
  for (let i = 0; i < 3; i += 1) {
    while (timers.length) timers.shift()();
    await new Promise(setImmediate);
  }
  assert.equal(syncCount, 1, 'extension UI insertion must not retrigger sync');
  for (let i = 0; i < 5; i++) {
    notifyMutation([{ type: 'childList', target: doc.querySelector('aside'), addedNodes: [doc.createElement('span')], removedNodes: [] }]);
    notifyMutation([{ type: 'childList', target: statement, addedNodes: [toolbar], removedNodes: [] }]);
    while (timers.length) timers.shift()();
    await new Promise(setImmediate);
  }
  assert.equal(syncCount, 1, 'live status and toolbar mutations must not re-crawl samples');
  assert.equal(messages.some(type => type.startsWith('DLAB_BRIDGE_')), false);

  notifyMutation([{ type: 'childList', target: statement, addedNodes: [doc.createElement('p')], removedNodes: [] }]);
  while (timers.length) timers.shift()();
  await new Promise(setImmediate);
  assert.equal(syncCount, 2, 'page updates should still refresh the toolbar');
});

test('dlabCrawler removes layout whitespace and Copy without losing multiline example data', () => {
  const doc = createMiniDom(`
    <main><h1>Đề bài: C04026 - Sắp xếp</h1><h3>Ví dụ</h3>
    <table><tr><th>Input</th><th>Output</th></tr>
      <tr><td><button>Copy</button><div>4</div>
        <div>5 3 2 7</div></td>
        <td><span>Copy</span><div>Buoc 1: 3 5 2 7</div>
        <div>Buoc 2: 2 5 3 7</div></td></tr>
      <tr><td><pre>\r\n\r\n2\r\n\r\n1 2\r\n\r\n</pre></td>
        <td><pre>\rMột dòng tiếng Việt\r</pre></td></tr>
    </table></main>`);
  const result = crawler.crawlDlabProblem(doc, 'https://code.ptit.edu.vn/submit/C04026', DEFAULT_SETTINGS.extensionMap);
  assert.deepEqual(result.tests, [
    { input: '4\n5 3 2 7', output: 'Buoc 1: 3 5 2 7\nBuoc 2: 2 5 3 7' },
    { input: '2\n\n1 2', output: 'Một dòng tiếng Việt' },
  ]);
});

test('dlabCrawler distinguishes block boundaries, explicit breaks, and literal sample data', () => {
  const examples = [
    ['<div>1 2</div> <div>3 4</div>', '1 2\n3 4'],
    ['<p><span>1</span> <b>2</b></p>\n  <p>3<br>\n  4</p>', '1 2\n3\n4'],
    ['Một<br><br>Hai', 'Một\n\nHai'],
    ['<p><span>Bước 1\n  </span><br><span>\n  Bước 2</span></p>', 'Bước 1\nBước 2'],
    ['<p><span>1</span></p>\n <p><b>\n 2</b><br><br><i>\n 3</i></p>', '1\n2\n\n3'],
    ['<p>4</p><p><span>&nbsp;</span></p><p>5 3 2 7</p>', '4\n5 3 2 7'],
    ['<p><span>1</span><br><span>\n 2\n3</span><button class="tc-copy">Sao chép</button></p>', '1\n2\n3'],
    ['<pre>A\n\n</pre><pre>\nB</pre>', 'A\n\n\nB'],
    ['<div>Một</div><div><br></div><div>Hai</div>', 'Một\n\nHai'],
    ['<label>Input:</label><div>ăn cơm</div><span role="button">Copy</span>', 'ăn cơm'],
    ['<div class="copyable"><pre>  a  \r\n\r\n  b\t</pre><button>Copy</button></div>', '  a  \n\n  b\t'],
    ['<pre> \t\r\n<span>Input</span>\r<span>Copy</span>\r\n \t</pre>', 'Input\nCopy'],
    ['<div class="whitespace-pre"><span>Copy</span>\n  dữ liệu </div>', 'Copy\n  dữ liệu '],
    ['<div class="whitespace-pre"><span class="sample-label">Output</span>\nBước 1\nBước 2\n</div>', 'Bước 1\nBước 2'],
    ['\n  dữ liệu thụt lề  \n', '  dữ liệu thụt lề  '],
    ['<div hidden><pre>ignore</pre></div><code>YES</code>', 'YES'],
    ['<span>Output</span>', 'Output'],
    ['<pre>\t\r\n \r</pre>', ''],
  ];

  for (const [html, expected] of examples) {
    const cell = createMiniDom('<td>' + html + '</td>').querySelector('td');
    assert.equal(crawler.extractExampleCellText(cell), expected, html);
  }
  const textarea = createMiniDom('<textarea></textarea>').querySelector('textarea');
  textarea.value = '\r\n\t  dữ liệu  \r\n';
  assert.equal(crawler.extractExampleCellText(textarea), '\t  dữ liệu  ');
});

test('the DLab statement supplies the examples even when another table is visible', () => {
  const doc = createMiniDom(`
    <main><table><tr><th>Input</th><th>Output</th></tr><tr><td>old</td><td>old</td></tr></table>
    <article><h1>Đề bài: C04026</h1><div class="problem-statement">
      <h3>Ví dụ</h3><pre>  4\n\n2 1</pre><pre>Bước 1\nBước 2</pre>
    </div></article></main>`);
  assert.deepEqual(crawler.extractExamples(doc, doc.querySelector('h1')).tests, [
    { input: '  4\n\n2 1', output: 'Bước 1\nBước 2' },
  ]);
});

test('resolveLanguageMapping accurately distinguishes C vs C++ and Java vs JavaScript', () => {
  const customMap = {
    ...DEFAULT_SETTINGS.extensionMap,
    JavaScript: '.js',
  };

  assert.equal(resolveLanguageMapping('C', customMap).extension, '.c');
  assert.equal(resolveLanguageMapping('C (GCC 11)', customMap).extension, '.c');
  assert.equal(resolveLanguageMapping('C++', customMap).extension, '.cpp');
  assert.equal(resolveLanguageMapping('C++ (G++ 17)', customMap).extension, '.cpp');
  assert.equal(resolveLanguageMapping('CPP20', customMap).extension, '.cpp');
  assert.equal(resolveLanguageMapping('Python 3', customMap).extension, '.py');
  assert.equal(resolveLanguageMapping('Java 17', customMap).extension, '.java');
  assert.equal(resolveLanguageMapping('JavaScript (Node 20)', customMap).extension, '.js');
});

test('validateSettings rejects invalid ports, delays, and path chars', () => {
  const valid = validateSettings({
    workspaceDir: 'D:\\PTIT\\Code',
    bridgePort: 8989,
    cphPort: 27121,
    extensionMap: { C: 'c', 'C++': '.cpp' },
    autoInsertComment: true,
    autoSendToCph: true,
    submitDelayMs: 300,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.normalized.extensionMap.C, '.c');

  const invalid = validateSettings({
    workspaceDir: 'D:\\bad*path',
    bridgePort: 80,
    cphPort: 99999,
    extensionMap: { C: '.c!' },
    submitDelayMs: -5,
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.fieldErrors.workspaceDir);
  assert.ok(invalid.fieldErrors.bridgePort);
  assert.ok(invalid.fieldErrors.cphPort);
  assert.ok(invalid.fieldErrors.extensionMap);
  assert.ok(invalid.fieldErrors.submitDelayMs);
});

test('dlabCrawler extracts identity, formatted statement, multi-testcases, Ant Design select, and upload controls', () => {
  const sampleHtml = `
    <main class="problem-page">
      <div class="problem-card">
        <div class="problem-header">
          <h1>Đề bài: C04026 — SẮP XẾP ĐỔI CHỖ TRỰC TIẾP</h1>
          <span class="limits">1s · 64.0 MB</span>
        </div>
        <div class="problem-body">
          <p>Hãy thực hiện thuật toán sắp xếp đổi chỗ trực tiếp trên mảng N phần tử với N &lt;= 10<sup>2</sup>.</p>
          <p><strong>Input:</strong><br>Dòng đầu tiên ghi số n.<br>Dòng thứ 2 ghi n số nguyên.</p>
          <p><strong>Output:</strong> Ghi ra từng bước thực hiện thuật toán.</p>
          <ul>
            <li>Bước bắt đầu từ 1</li>
            <li>Mỗi bước in trên 1 dòng</li>
          </ul>
          <h3>Ví dụ</h3>
          <table>
            <thead>
              <tr><th>Input</th><th>Output</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <button type="button" class="copy-btn">Copy</button>
                  <pre>4\n5&nbsp;3 2 7\n</pre>
                </td>
                <td>
                  <button type="button" class="copy-btn">Sao chép</button>
                  <pre>Buoc 1: 3 5 2 7\nBuoc 2: 2 5 3 7\nBuoc 3: 2 3 5 7</pre>
                </td>
              </tr>
              <tr>
                <td>
                  <button type="button">Copy</button>
                  <pre>3\n3 2 1</pre>
                </td>
                <td>
                  <button type="button">Copy</button>
                  <pre>Buoc 1: 1 3 2\nBuoc 2: 1 2 3</pre>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="submit-box">
          <label>Ngôn ngữ</label>
          <div class="ant-select">
            <div class="ant-select-selector">
              <span class="ant-select-selection-item" title="C (GCC 11)">C (GCC 11)</span>
            </div>
          </div>
          <div class="ant-upload">
            <input type="file" style="display: none" />
          </div>
          <button type="button">Nộp bài</button>
        </div>
      </div>
    </main>
  `;

  const doc = createMiniDom(sampleHtml, 'C04026 - SẮP XẾP ĐỔI CHỖ TRỰC TIẾP · DLab');
  const result = crawler.crawlDlabProblem(
    doc,
    'https://code.ptit.edu.vn/submit/C04026',
    DEFAULT_SETTINGS.extensionMap
  );

  assert.equal(crawler.isSubmitRoute('/submit/C04026'), true);
  assert.equal(crawler.isSubmitRoute('/problems'), false);
  assert.equal(result.problemCode, 'C04026');
  assert.equal(result.problemName, 'SẮP XẾP ĐỔI CHỖ TRỰC TIẾP');
  assert.equal(result.limitsText, '1s · 64.0 MB');
  assert.equal(result.timeLimitMs, 1000);
  assert.equal(result.memoryLimitMb, 64);

  assert.match(result.description, /10\^2/);
  assert.match(result.inputFormat, /Dòng đầu tiên ghi số n\.\nDòng thứ 2 ghi n số nguyên\./);
  assert.match(result.outputFormat, /- Bước bắt đầu từ 1/);

  assert.equal(result.tests.length, 2);
  assert.equal(result.tests[0].input, '4\n5 3 2 7');
  assert.equal(
    result.tests[0].output,
    'Buoc 1: 3 5 2 7\nBuoc 2: 2 5 3 7\nBuoc 3: 2 3 5 7'
  );
  assert.equal(result.tests[1].input, '3\n3 2 1');
  assert.equal(result.tests[1].output, 'Buoc 1: 1 3 2\nBuoc 2: 1 2 3');

  assert.equal(result.language, 'C (GCC 11)');
  assert.equal(result.extension, '.c');
  assert.ok(result.elements.fileInput);
  assert.ok(result.elements.submitButton);
  assert.ok(result.elements.mountPoint);
});

test('dlabCrawler handles 2-column layout, native <select>, and card-block examples', () => {
  const twoColHtml = `
    <div class="layout">
      <div class="left-panel">
        <h2>Đề bài: PY01002 - PHÉP CỘNG</h2>
        <div class="meta">2s / 128 MB</div>
        <p>Cho phép toán dạng a + b = c.</p>
        <p>Input: Một dòng duy nhất.</p>
        <p>Output: In YES hoặc NO.</p>
        <h4>Ví dụ</h4>
        <div class="samples">
          <div class="sample-item">
            <div class="label">Input</div>
            <pre>1 + 2 = 3</pre>
            <div class="label">Output</div>
            <pre>YES</pre>
          </div>
        </div>
      </div>
      <div class="right-panel">
        <label for="lang">Ngôn ngữ:</label>
        <select id="lang">
          <option value="c">C</option>
          <option value="py" selected>Python 3</option>
        </select>
        <input type="file">
        <button type="button">Nộp bài</button>
      </div>
    </div>
  `;

  const doc = createMiniDom(twoColHtml, 'PY01002 - PHÉP CỘNG · DLab');
  const result = crawler.crawlDlabProblem(
    doc,
    'https://code.ptit.edu.vn/submit/PY01002',
    DEFAULT_SETTINGS.extensionMap
  );

  assert.equal(result.problemCode, 'PY01002');
  assert.equal(result.problemName, 'PHÉP CỘNG');
  assert.equal(result.timeLimitMs, 2000);
  assert.equal(result.memoryLimitMb, 128);
  assert.equal(result.language, 'Python 3');
  assert.equal(result.extension, '.py');
  assert.equal(result.tests.length, 1);
  assert.equal(result.tests[0].input, '1 + 2 = 3');
  assert.equal(result.tests[0].output, 'YES');
  assert.match(result.description, /a \+ b = c/);
  assert.match(result.inputFormat, /Một dòng duy nhất/);
  assert.match(result.outputFormat, /In YES hoặc NO/);
});

test('dlabCrawler handles Ant Design split tables, Copy buttons inside <th>, and CSS Grid div tables', () => {
  // 1. Ant Design split .ant-table-container with measure row & Copy button inside <th>
  const antSplitHtml = `
    <div class="problem">
      <h1>Đề bài: C01001 - GẤP ĐÔI</h1>
      <p>Cho số nguyên N.</p>
      <div class="ant-divider"><span>Ví dụ minh họa</span></div>
      <div class="ant-table-container">
        <div class="ant-table-header">
          <table>
            <thead>
              <tr><th>Input <button>Copy</button></th><th>Đầu ra <button>Copy</button></th></tr>
            </thead>
          </table>
        </div>
        <div class="ant-table-body">
          <table>
            <tbody>
              <tr class="ant-table-measure-row" aria-hidden="true"><td></td><td></td></tr>
              <tr><td><code>5</code></td><td><code>10</code></td></tr>
              <tr><td><code>12</code></td><td><code>24</code></td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
  const antDoc = createMiniDom(antSplitHtml, 'C01001 - GẤP ĐÔI · DLab');
  const antRes = crawler.crawlDlabProblem(
    antDoc,
    'https://code.ptit.edu.vn/submit/C01001',
    DEFAULT_SETTINGS.extensionMap
  );
  assert.equal(antRes.tests.length, 2);
  assert.deepEqual(antRes.tests[0], { input: '5', output: '10' });
  assert.deepEqual(antRes.tests[1], { input: '12', output: '24' });

  // 2. CSS Grid div-table without <table>
  const gridHtml = `
    <div class="problem">
      <h1>Đề bài: C01002 - TỔNG</h1>
      <p>Tính tổng.</p>
      <div class="example-title">Ví dụ</div>
      <div class="grid">
        <div class="grid-row"><div>Input</div><div>Output</div></div>
        <div class="grid-row">
          <div><div class="whitespace-pre">3\n1 2 3</div><button>Copy</button></div>
          <div><div class="whitespace-pre">6</div><button>Copy</button></div>
        </div>
      </div>
    </div>
  `;
  const gridDoc = createMiniDom(gridHtml, 'C01002 - TỔNG · DLab');
  const gridRes = crawler.crawlDlabProblem(
    gridDoc,
    'https://code.ptit.edu.vn/submit/C01002',
    DEFAULT_SETTINGS.extensionMap
  );
  assert.equal(gridRes.tests.length, 1);
  assert.deepEqual(gridRes.tests[0], { input: '3\n1 2 3', output: '6' });
});
