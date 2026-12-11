'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { File } = require('node:buffer');
const defaults = require('../../extension/config/defaults');

const actionsScript = fs.readFileSync(path.join(__dirname, '../../extension/ui/submitActions.js'), 'utf8');

test('toolbar requires trusted input and keeps the Quick Submit lock across a remount', async () => {
  const buttons = [];
  const sent = [];
  const fileEvents = [];
  let submits = 0;
  let now = Date.now();
  let crawls = 0;
  let pagehide;
  let completeRead;
  const fileInput = { dispatchEvent(event) { fileEvents.push(event.type); } };
  const submitButton = {
    isConnected: true, disabled: false,
    getAttribute() { return null; },
    click() { submits++; },
  };
  const controls = { submitButton, fileInput };
  const doc = {
    location: new URL('https://code.ptit.edu.vn/submit/C04026'),
    body: { insertBefore() {}, appendChild() {} },
    querySelector() { return null; }, // The framework has discarded any previous toolbar.
    createElement(tag) {
      const element = {
        classList: { add() {}, remove() {} },
        setAttribute() {}, removeAttribute() {}, append() {}, appendChild() {},
        querySelector() { return null; }, querySelectorAll() { return []; },
        addEventListener(name, fn) { this[name] = fn; },
      };
      if (tag === 'button') buttons.push(element);
      return element;
    },
  };
  const settings = { ...defaults.DEFAULT_SETTINGS, submitDelayMs: 0 };
  const problem = {
    problemCode: 'C04026', language: 'C', extension: '.c', tests: [{ input: '1', output: '2' }],
    elements: controls,
  };
  const context = {
    URL, File, Event, console,
    Date: class extends Date { static now() { return now; } },
    addEventListener(event, callback) { if (event === 'pagehide') pagehide = callback; },
    setTimeout() {}, // Toast auto-hide is outside this test.
    DataTransfer: class {
      files = [];
      items = { add: file => this.files.push(file) };
    },
    DLabDefaults: defaults,
    DLabStorage: { getSettings: async () => settings },
    DLabCrawler: {
      isSubmitRoute: pathname => pathname.startsWith('/submit/'),
      extractProblemIdentity: () => problem,
      extractExamples: () => problem,
      extractSelectedLanguage: () => problem,
      findSubmissionControls: () => controls,
      findToolbarMountPoint: () => ({ parent: doc.body }),
      crawlDlabProblem: () => { crawls++; return problem; },
    },
    chrome: { runtime: { sendMessage(message) {
      sent.push(message);
      if (message.type === 'DLAB_BRIDGE_PARSE') return Promise.resolve({ ok: true });
      return new Promise(resolve => { completeRead = resolve; });
    } } },
  };
  vm.runInNewContext(actionsScript, context);
  const { mountOrSyncToolbar } = context.DLabActions;
  const click = (button, isTrusted) => button.click({ isTrusted, preventDefault() {}, stopPropagation() {} });
  await mountOrSyncToolbar(doc, doc.location.href);
  const [parse, submit] = buttons;
  await click(parse, false);
  await click(submit, false);
  assert.equal(sent.length, 0);

  const first = click(submit, true);
  await new Promise(setImmediate);
  await mountOrSyncToolbar(doc, doc.location.href);
  await click(buttons[3], true);
  assert.deepEqual(sent.map(m => m.eventSource), ['quick-submit-button']);
  completeRead({ ok: true, data: { content: 'int main() {}', fileName: 'C04026.c', size: 13 } });
  await first;
  assert.deepEqual(fileEvents, ['input', 'change']);
  assert.equal(fileInput.files[0].name, 'C04026.c');
  assert.equal(await fileInput.files[0].text(), 'int main() {}');
  assert.equal(submits, 1);
  await click(buttons[3], true);
  assert.equal(sent.length, 1, 'cooldown persists on the replacement button');
  assert.equal(crawls, 0, 'Quick Submit only needs file identity and controls');

  await click(parse, true);
  assert.equal(sent[1].eventSource, 'parse-button');
  assert.deepEqual(sent[1].payload.problem.tests, problem.tests);
  assert.equal(crawls, 1);

  now += defaults.DLAB_CONFIG.actionCooldownMs + 1;
  const pendingRead = click(submit, true);
  await new Promise(setImmediate);
  assert.equal(sent.length, 3);
  doc.location.pathname = '/submit/OTHER';
  completeRead({ ok: true, data: { content: 'old', fileName: 'C04026.c' } });
  await pendingRead;
  assert.equal(submits, 1);
  assert.deepEqual(fileEvents, ['input', 'change']);

  doc.location.pathname = '/submit/C04026';
  now += defaults.DLAB_CONFIG.actionCooldownMs;
  const oldVisit = click(submit, true);
  await new Promise(setImmediate);
  pagehide(); // A restored document can have the same URL as the original click.
  completeRead({ ok: true, data: { content: 'old', fileName: 'C04026.c' } });
  await oldVisit;
  assert.equal(sent.length, 4);
  assert.equal(submits, 1);
  assert.deepEqual(fileEvents, ['input', 'change']);
});

test('worker coalesces commands from reloaded documents in the same tab and problem', async () => {
  const requests = [];
  let listener;
  let navigation;
  let now = Date.now();
  const context = {
    DLabDefaults: defaults, URL, console, AbortController, setTimeout, clearTimeout,
    importScripts() {},
    Date: class extends Date { static now() { return now; } },
    chrome: {
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      tabs: { onUpdated: { addListener(fn) { navigation = fn; } } },
    },
    fetch: () => new Promise(resolve => requests.push(() =>
      resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }))),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../extension/background.js'), 'utf8'), context);
  const action = { type: 'DLAB_BRIDGE_PARSE', eventSource: 'parse-button',
    payload: { problem: { problemCode: 'C04026' } } };
  const send = (id, documentId, message = action) =>
    new Promise(resolve => listener(message, { tab: { id }, documentId }, resolve));
  await navigation(7, { status: 'loading' }, { url: 'https://code.ptit.edu.vn/submit/C04026' });
  assert.equal((await send(7, 'new', { ...action, eventSource: 'content-load' })).ok, false);
  assert.equal((await send(7, 'new', { type: 'DLAB_TAB_CONTEXT' })).tabId, 7);
  assert.equal(requests.length, 0);

  const first = send(7, 'old');
  now += 10000; // A still-pending operation outlives the cooldown.
  assert.equal((await send(7, 'new')).ok, false);
  const otherTab = send(8, 'other-tab');
  assert.equal(requests.length, 2);
  requests.forEach(finish => finish());
  await Promise.all([first, otherTab]);
  assert.equal((await send(7, 'new')).ok, false);
  now += defaults.DLAB_CONFIG.actionCooldownMs;
  const retry = send(7, 'new');
  assert.equal(requests.length, 3);
  requests[2]();
  assert.equal((await retry).ok, true);
});
