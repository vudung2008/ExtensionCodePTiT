'use strict';

importScripts('config/defaults.js');

const { getBridgeBaseUrl, DLAB_CONFIG } = globalThis.DLabDefaults;
const BRIDGE_TIMEOUT_MS = 5000;
// The worker is shared by old and new content scripts across a tab reload.
const busyUntil = new Map();

/**
 * Performs a JSON HTTP request to the local companion bridge server.
 * Running bridge requests inside the MV3 service worker avoids page-origin
 * CORS, CSP connect-src, and Chrome Private Network Access restrictions.
 *
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<{ok: boolean, status?: number, data?: object, error?: string}>}
 */
async function requestBridge(url, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        status: response.status,
        data,
        error: data?.error || `Bridge Server trả về lỗi HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      status: response.status,
      data,
    };
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return {
      ok: false,
      error: isAbort
        ? 'Kết nối tới Local Bridge Server bị quá thời gian.'
        : 'Không thể kết nối Local Bridge Server. Hãy kiểm tra server Node.js đã chạy chưa (npm start trong bridge-server).',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function handleToolbarAction(message, sender) {
  const parse = message.type === 'DLAB_BRIDGE_PARSE';
  const eventSource = message.eventSource;
  const tabId = sender.tab?.id;
  const problemCode = parse ? message.payload?.problem?.problemCode : message.payload?.problemCode;
  const now = Date.now();
  const context = { eventSource, tabId, problemCode, timestamp: new Date(now).toISOString() };
  if (!Number.isInteger(tabId) || !problemCode ||
      eventSource !== (parse ? 'parse-button' : 'quick-submit-button')) {
    console.warn('[DLab Companion] Ignored action', context);
    return { ok: false, error: 'Hãy thực hiện thao tác từ nút trên trang bài tập.' };
  }

  for (const [key, until] of busyUntil) {
    if (until <= now) busyUntil.delete(key);
  }
  const key = JSON.stringify([tabId, problemCode, eventSource]);
  if (busyUntil.has(key)) {
    console.debug('[DLab Companion] Duplicate action', context);
    return { ok: false, error: 'Thao tác vừa được thực hiện. Vui lòng đợi một lát.' };
  }

  busyUntil.set(key, Infinity);
  try {
    console.debug('[DLab Companion] Bridge request', context);
    const endpoint = parse ? '/api/parse' : '/api/problem-file';
    return await requestBridge(getBridgeBaseUrl(message.bridgePort) + endpoint, {
      method: 'POST',
      body: JSON.stringify(message.payload),
    });
  } finally {
    busyUntil.set(key, Date.now() + DLAB_CONFIG.actionCooldownMs);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'DLAB_TAB_CONTEXT') {
    sendResponse({ tabId: sender.tab?.id });
    return;
  }

  if (message.type === 'DLAB_BRIDGE_HEALTH') {
    (async () => {
      const baseUrl = getBridgeBaseUrl(message.bridgePort);
      const result = await requestBridge(`${baseUrl}/health`, { method: 'GET' });
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'DLAB_BRIDGE_PARSE' || message.type === 'DLAB_BRIDGE_READ_FILE') {
    handleToolbarAction(message, sender).then(sendResponse, (err) =>
      sendResponse({ ok: false, error: err.message })
    );
    return true;
  }
});

/**
 * Notifies DLab content scripts when SPA navigation updates the tab URL
 * (since isolated-world content scripts cannot intercept main-world pushState directly).
 */
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'loading') return;
  try {
    const parsed = new URL(changeInfo.url || tab?.url);
    if (parsed.origin !== 'https://code.ptit.edu.vn') return;
    const route = parsed.pathname.match(DLAB_CONFIG.routePattern);
    console.debug('[DLab Companion] Navigation', {
      eventSource: changeInfo.url ? 'tab-url' : 'tab-loading',
      tabId, problemCode: route?.[1] || '', timestamp: new Date().toISOString(),
    });
    if (!changeInfo.url) return;
    await chrome.tabs.sendMessage(tabId, {
      type: 'DLAB_ROUTE_CHANGED',
      url: changeInfo.url,
      isSubmitPage: Boolean(route),
    });
  } catch {
    // Content script may not be mounted yet on initial navigation; ignore cleanly
  }
});
