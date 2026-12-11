(function initSubmitActions(root) {
  'use strict';

  const TOOLBAR_ATTR = 'toolbar';
  const TOAST_REGION_ATTR = 'toast-region';
  // The SPA may replace either button while the corresponding request is pending.
  const busyUntil = new Map();
  let pageVisit = 0;
  root.addEventListener?.('pagehide', () => { pageVisit++; });

  function getDefaults() {
    if (root.DLabDefaults) return root.DLabDefaults;
    if (typeof require === 'function') return require('../config/defaults');
    throw new Error('DLabDefaults must be loaded before submitActions.js');
  }

  function getStorage() {
    if (root.DLabStorage) return root.DLabStorage;
    if (typeof require === 'function') return require('../services/storage');
    throw new Error('DLabStorage must be loaded before submitActions.js');
  }

  function getCrawler() {
    if (root.DLabCrawler) return root.DLabCrawler;
    if (typeof require === 'function') return require('../crawler/dlabCrawler');
    throw new Error('DLabCrawler must be loaded before submitActions.js');
  }

  /**
   * Sends a message to the extension service worker with safe error wrapping.
   *
   * @param {object} message
   * @returns {Promise<object>}
   */
  async function sendBridgeMessage(message) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      throw new Error('Không tìm thấy chrome.runtime API.');
    }
    const response = await chrome.runtime.sendMessage(message);
    if (!response) {
      throw new Error('Service worker không phản hồi.');
    }
    return response;
  }

  /**
   * Ensures a single persistent ARIA toast region exists in document.body.
   *
   * @param {Document} doc
   * @returns {HTMLElement}
   */
  function ensureToastRegion(doc) {
    let region = doc.querySelector(`[data-dlab-ext="${TOAST_REGION_ATTR}"]`);
    if (region) return region;

    region = doc.createElement('div');
    region.className = 'dlab-ext-toast-region';
    region.setAttribute('data-dlab-ext', TOAST_REGION_ATTR);
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', 'Thông báo DLab VS Code Companion');

    const announcer = doc.createElement('div');
    announcer.className = 'dlab-ext-sr-only';
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
    announcer.setAttribute('data-dlab-ext', 'toast-announcer');
    region.appendChild(announcer);

    doc.body.appendChild(region);
    return region;
  }

  /**
   * Displays an accessible toast notification (`success`, `warning`, or `error`).
   * Auto-hide pauses while hovered or keyboard-focused.
   *
   * @param {Document} doc
   * @param {object} options
   * @param {'success'|'warning'|'error'|'info'} [options.variant='info']
   * @param {string} options.title
   * @param {string} [options.message]
   * @param {number} [options.durationMs]
   */
  function showToast(doc, { variant = 'info', title, message = '', durationMs }) {
    const { DLAB_CONFIG } = getDefaults();
    const region = ensureToastRegion(doc);
    const delay =
      typeof durationMs === 'number' ? durationMs : DLAB_CONFIG.toastAutoHideMs;

    const iconMap = {
      success: '✓',
      warning: '⚠',
      error: '✕',
      info: 'ℹ',
    };

    const toast = doc.createElement('div');
    toast.className = `dlab-ext-toast dlab-ext-toast--${variant}`;
    toast.setAttribute('data-dlab-ext', 'toast');
    toast.setAttribute('role', variant === 'error' ? 'alert' : 'status');

    // Promote into browser Top Layer when Popover API is available so page modals never obscure it.
    if (typeof toast.showPopover === 'function') {
      toast.setAttribute('popover', 'manual');
    }

    const iconEl = doc.createElement('span');
    iconEl.className = 'dlab-ext-toast-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    iconEl.textContent = iconMap[variant] || iconMap.info;

    const bodyEl = doc.createElement('div');
    bodyEl.className = 'dlab-ext-toast-body';

    const titleEl = doc.createElement('div');
    titleEl.className = 'dlab-ext-toast-title';
    titleEl.textContent = title;
    bodyEl.appendChild(titleEl);

    if (message) {
      const msgEl = doc.createElement('div');
      msgEl.className = 'dlab-ext-toast-message';
      msgEl.textContent = message;
      bodyEl.appendChild(msgEl);
    }

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dlab-ext-toast-close';
    closeBtn.setAttribute('aria-label', 'Đóng thông báo');
    closeBtn.textContent = '×';

    toast.append(iconEl, bodyEl, closeBtn);
    region.appendChild(toast);

    if (typeof toast.showPopover === 'function') {
      try {
        toast.showPopover();
      } catch {
        // Fallback to standard fixed stacking inside region
      }
    }

    // Reposition stacked top-layer popovers gracefully without overlapping
    layoutPopoverToasts(region);

    const announcer = region.querySelector('[data-dlab-ext="toast-announcer"]');
    if (announcer) {
      announcer.textContent = message ? `${title}: ${message}` : title;
    }

    let timerId = null;
    const dismiss = () => {
      if (timerId) clearTimeout(timerId);
      if (typeof toast.hidePopover === 'function') {
        try {
          toast.hidePopover();
        } catch {
          // Ignore if already hidden
        }
      }
      toast.remove();
      layoutPopoverToasts(region);
    };

    const scheduleDismiss = () => {
      if (delay <= 0) return;
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(() => {
        if (!toast.matches(':focus-within')) {
          dismiss();
        }
      }, delay);
    };

    closeBtn.addEventListener('click', dismiss);
    toast.addEventListener('mouseenter', () => {
      if (timerId) clearTimeout(timerId);
    });
    toast.addEventListener('mouseleave', scheduleDismiss);
    toast.addEventListener('focusin', () => {
      if (timerId) clearTimeout(timerId);
    });
    toast.addEventListener('focusout', scheduleDismiss);

    scheduleDismiss();
  }

  /**
   * Computes vertical offsets for active toasts when promoted to the Top Layer.
   *
   * @param {HTMLElement} region
   */
  function layoutPopoverToasts(region) {
    const toasts = Array.from(region.querySelectorAll('[data-dlab-ext="toast"]'));
    let bottomOffset = 20;
    for (let i = toasts.length - 1; i >= 0; i -= 1) {
      const el = toasts[i];
      el.style.setProperty('--dlab-toast-bottom', `${bottomOffset}px`);
      bottomOffset += (el.offsetHeight || 64) + 10;
    }
  }

  /**
   * Attaches a source file to `<input type="file">` via DataTransfer and fires
   * `input` and `change` events so React / Ant Design upload handlers detect it.
   *
   * @param {HTMLInputElement} fileInput
   * @param {object} fileData
   * @param {string} fileData.fileName
   * @param {string} fileData.content
   * @param {string} [fileData.mimeType]
   */
  function attachFileToInput(fileInput, { fileName, content, mimeType = 'text/plain' }) {
    if (!fileInput) {
      throw new Error('Không tìm thấy ô tải file (<input type="file">) trên trang.');
    }
    if (typeof DataTransfer === 'undefined' || typeof File === 'undefined') {
      throw new Error('Trình duyệt không hỗ trợ DataTransfer / File API.');
    }

    const file = new File([content], fileName, {
      type: mimeType,
      lastModified: Date.now(),
    });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;

    fileInput.dispatchEvent(new Event('input', { bubbles: true }));
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * Delays briefly so SPA frameworks finish handling file state, then ensures the
   * submit button is enabled before triggering click.
   *
   * @param {HTMLElement|(() => HTMLElement|null)} buttonOrGetter
   * @param {number} delayMs
   * @param {() => boolean} stillOnProblem
   * @returns {Promise<boolean>}
   */
  async function waitAndClickSubmit(buttonOrGetter, delayMs, stillOnProblem = () => true) {
    const { DLAB_CONFIG } = getDefaults();
    const initialWait = Math.max(0, Number(delayMs) || 0);
    if (initialWait > 0) {
      await new Promise((resolve) => setTimeout(resolve, initialWait));
    }

    const deadline = Date.now() + DLAB_CONFIG.submitButtonWaitMs;
    while (stillOnProblem()) {
      const button = typeof buttonOrGetter === 'function' ? buttonOrGetter() : buttonOrGetter;
      if (button?.isConnected && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
        button.click();
        return true;
      }
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return false;
  }

  /**
   * Executes the "Parse to VS Code" workflow:
   * crawls problem + tests, posts to Local Bridge Server, and reports status.
   *
   * @param {Document} doc
   * @param {string} url
   */
  async function handleParseToVsCode(doc, url) {
    const storage = getStorage();
    const crawler = getCrawler();
    const visit = pageVisit;
    const settings = await storage.getSettings();
    if (doc.location.href !== url || visit !== pageVisit) return;
    const problemData = crawler.crawlDlabProblem(doc, url, settings.extensionMap);

    if (!problemData.problemCode) {
      showToast(doc, {
        variant: 'error',
        title: 'Không nhận diện được mã bài',
        message: 'Hãy đợi trang tải xong đề bài rồi thử lại.',
      });
      return;
    }

    const { elements, ...serializableProblem } = problemData;
    console.debug('[DLab Companion] [parse-button] examples', problemData.problemCode,
      JSON.stringify(serializableProblem.tests));
    const result = await sendBridgeMessage({
      type: 'DLAB_BRIDGE_PARSE',
      eventSource: 'parse-button',
      bridgePort: settings.bridgePort,
      payload: {
        problem: serializableProblem,
        settings: {
          workspaceDir: settings.workspaceDir,
          cphPort: settings.cphPort,
          extensionMap: settings.extensionMap,
          autoInsertComment: settings.autoInsertComment,
          autoSendToCph: settings.autoSendToCph,
        },
      },
    });

    if (doc.location.href !== url || visit !== pageVisit) return;
    if (!result.ok) {
      showToast(doc, {
        variant: 'error',
        title: 'Parse to VS Code thất bại',
        message: result.error,
      });
      return;
    }

    const { file, cph } = result.data || {};
    const fileLabel = file?.existed
      ? `Giữ nguyên file hiện có ${file.fileName}`
      : `Đã tạo ${file?.fileName || problemData.problemCode}`;

    if (problemData.tests.length === 0) {
      console.warn('[DLab Companion] 0 test cases crawled on:', url, {
        hasTable: Boolean(doc.querySelector('table')),
        preCount: doc.querySelectorAll('pre').length,
      });
      showToast(doc, {
        variant: 'warning',
        title: `${fileLabel} (0 test ví dụ)`,
        message: 'Không tìm thấy bảng/khối Input-Output trên trang này. Mở Console (F12) nếu cần kiểm tra DOM.',
      });
      return;
    }

    if (settings.autoSendToCph && cph && !cph.sent) {
      showToast(doc, {
        variant: cph.probFilePath ? 'success' : 'warning',
        title: `${fileLabel} (${problemData.tests.length} test)`,
        message: cph.probFilePath
          ? `Đã lưu ${cph.testCount} test vào .cph/*.prob (CPH cổng ${settings.cphPort} chưa mở).`
          : cph.warning || 'Chưa gửi được test case sang CPH.',
      });
      return;
    }

    const cphSummary =
      settings.autoSendToCph && cph?.sent
        ? ` · Đã nạp ${cph.testCount} test vào CPH`
        : '';

    showToast(doc, {
      variant: 'success',
      title: fileLabel,
      message: `${file?.filePath || ''}${cphSummary}`,
    });
  }

  /**
   * Executes the "Quick Submit" workflow:
   * reads latest file from Local Bridge Server, attaches via DataTransfer, and clicks `Nộp bài`.
   *
   * @param {Document} doc
   * @param {string} url
   */
  async function handleQuickSubmit(doc, url) {
    const storage = getStorage();
    const crawler = getCrawler();
    const visit = pageVisit;
    const stillOnProblem = () => doc.location.href === url && visit === pageVisit;
    const settings = await storage.getSettings();
    if (!stillOnProblem()) return;
    const { problemCode } = crawler.extractProblemIdentity(doc, url);
    if (!problemCode) {
      showToast(doc, {
        variant: 'error',
        title: 'Không nhận diện được mã bài',
        message: 'Không thể xác định tên file cần nộp.',
      });
      return;
    }

    const controls = crawler.findSubmissionControls(doc);
    if (!controls.fileInput || !controls.submitButton) {
      showToast(doc, {
        variant: 'error',
        title: 'Thiếu form nộp bài trên trang',
        message: !controls.fileInput
          ? 'Không tìm thấy ô chọn file (<input type="file">).'
          : 'Không tìm thấy nút "Nộp bài".',
      });
      return;
    }

    const { language: selectedLanguage } = crawler.extractSelectedLanguage(doc);
    const { languageKey, extension } = getDefaults().resolveLanguageMapping(selectedLanguage, settings.extensionMap);
    const language = selectedLanguage || languageKey;
    const response = await sendBridgeMessage({
      type: 'DLAB_BRIDGE_READ_FILE',
      eventSource: 'quick-submit-button',
      bridgePort: settings.bridgePort,
      payload: {
        problemCode,
        language,
        extension,
        workspaceDir: settings.workspaceDir,
        settings: {
          workspaceDir: settings.workspaceDir,
          extensionMap: settings.extensionMap,
        },
      },
    });

    if (!response.ok) {
      showToast(doc, {
        variant: 'error',
        title: 'Quick Submit thất bại',
        message: response.error,
      });
      return;
    }

    if (!stillOnProblem()) return;
    const fileData = response.data;
    // The upload control may have been replaced while the file was being read.
    const currentControls = crawler.findSubmissionControls(doc);
    if (!currentControls.submitButton) throw new Error('Không tìm thấy nút "Nộp bài".');
    attachFileToInput(currentControls.fileInput, fileData);

    const clicked = await waitAndClickSubmit(
      () => crawler.findSubmissionControls(doc).submitButton,
      settings.submitDelayMs,
      stillOnProblem
    );

    if (!stillOnProblem()) return;
    if (!clicked) {
      showToast(doc, {
        variant: 'warning',
        title: `Đã gán file ${fileData.fileName}`,
        message: 'Nút "Nộp bài" vẫn đang bị khóa, hãy kiểm tra lại form và bấm nộp thủ công.',
      });
      return;
    }

    showToast(doc, {
      variant: 'success',
      title: `Đã nộp ${fileData.fileName}`,
      message: `Ngôn ngữ: ${language} · ${fileData.size} bytes`,
    });
  }

  /**
   * Builds and inserts the DLab companion action toolbar without creating duplicates.
   *
   * @param {Document} doc
   * @param {string} url
   * @returns {HTMLElement|null}
   */
  async function mountOrSyncToolbar(doc, url, view = {}) {
    const storage = getStorage();
    const crawler = getCrawler();
    const settings = await storage.getSettings();
    if (doc.location.href !== url) return null;
    const { problemCode, headingEl } = view.identity || crawler.extractProblemIdentity(doc, url);
    const { language } = view.languageInfo || crawler.extractSelectedLanguage(doc);
    const { languageKey, extension } = getDefaults().resolveLanguageMapping(language, settings.extensionMap);
    const { tests } = view.examples || crawler.extractExamples(doc, headingEl);

    let toolbar = doc.querySelector(`[data-dlab-ext="${TOOLBAR_ATTR}"]`);
    const badgeText = `${problemCode || 'DLab'} · ${languageKey} (${extension})`;
    const testCountText = `${tests.length} test`;
    const mountPoint = crawler.findToolbarMountPoint(doc, headingEl, view.controls || crawler.findSubmissionControls(doc));
    if (!mountPoint?.parent) return null;

    if (toolbar) {
      if (mountPoint.referenceNode !== toolbar &&
          (toolbar.parentElement !== mountPoint.parent || toolbar.nextElementSibling !== mountPoint.referenceNode)) {
        mountPoint.parent.insertBefore(toolbar, mountPoint.referenceNode);
      }
      const badgeEl = toolbar.querySelector('[data-dlab-ext="meta-badge"]');
      if (badgeEl && badgeEl.textContent !== badgeText) {
        badgeEl.textContent = badgeText;
      }
      const testBadgeEl = toolbar.querySelector('[data-dlab-ext="test-badge"]');
      if (testBadgeEl && testBadgeEl.textContent !== testCountText) {
        testBadgeEl.textContent = testCountText;
      }
      return toolbar;
    }

    toolbar = doc.createElement('div');
    toolbar.className = 'dlab-ext-toolbar';
    toolbar.setAttribute('data-dlab-ext', TOOLBAR_ATTR);
    toolbar.setAttribute('role', 'region');
    toolbar.setAttribute('aria-label', 'Công cụ DLab VS Code Companion');

    const infoGroup = doc.createElement('div');
    infoGroup.className = 'dlab-ext-info';

    const brandEl = doc.createElement('span');
    brandEl.className = 'dlab-ext-brand';
    brandEl.textContent = 'VS Code Bridge';

    const metaBadge = doc.createElement('span');
    metaBadge.className = 'dlab-ext-badge';
    metaBadge.setAttribute('data-dlab-ext', 'meta-badge');
    metaBadge.textContent = badgeText;

    const testBadge = doc.createElement('span');
    testBadge.className = 'dlab-ext-badge dlab-ext-badge--muted';
    testBadge.setAttribute('data-dlab-ext', 'test-badge');
    testBadge.textContent = testCountText;

    infoGroup.append(brandEl, metaBadge, testBadge);

    const actionsGroup = doc.createElement('div');
    actionsGroup.className = 'dlab-ext-actions';

    const parseBtn = createActionButton(doc, {
      label: 'Parse to VS Code',
      variant: 'secondary',
      actionAttr: 'parse-btn',
      onClick: () => handleParseToVsCode(doc, doc.location?.href || url),
    });

    const submitBtn = createActionButton(doc, {
      label: 'Quick Submit',
      variant: 'primary',
      actionAttr: 'submit-btn',
      onClick: () => handleQuickSubmit(doc, doc.location?.href || url),
    });

    actionsGroup.append(parseBtn, submitBtn);
    toolbar.append(infoGroup, actionsGroup);

    mountPoint.parent.insertBefore(toolbar, mountPoint.referenceNode || null);
    return toolbar;
  }

  /**
   * Creates a toolbar button with loading lock (`aria-busy`) to avoid duplicate triggers.
   *
   * @param {Document} doc
   * @param {object} config
   * @returns {HTMLButtonElement}
   */
  function createActionButton(doc, { label, variant, actionAttr, onClick }) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = `dlab-ext-btn dlab-ext-btn--${variant}`;
    btn.setAttribute('data-dlab-ext', actionAttr);
    btn.textContent = label;

    btn.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted || !getCrawler().isSubmitRoute(doc.location.pathname)) return;
      const key = `${actionAttr}:${doc.location.pathname}`;
      const now = Date.now();
      for (const [action, until] of busyUntil) {
        if (until <= now) busyUntil.delete(action);
      }
      if (busyUntil.has(key)) return;
      busyUntil.set(key, Infinity);
      btn.setAttribute('aria-busy', 'true');
      btn.classList.add('is-busy');
      const originalText = btn.textContent;
      btn.textContent = 'Đang xử lý...';

      try {
        await onClick();
      } catch (err) {
        showToast(doc, {
          variant: 'error',
          title: 'Có lỗi xảy ra',
          message: err?.message || 'Thao tác thất bại.',
        });
      } finally {
        busyUntil.set(key, Date.now() + getDefaults().DLAB_CONFIG.actionCooldownMs);
        btn.removeAttribute('aria-busy');
        btn.classList.remove('is-busy');
        btn.textContent = originalText;
      }
    });

    return btn;
  }

  /**
   * Removes the injected toolbar when navigating away from `/submit/*` routes.
   *
   * @param {Document} doc
   */
  function unmountToolbar(doc) {
    doc
      .querySelectorAll(`[data-dlab-ext="${TOOLBAR_ATTR}"]`)
      .forEach((el) => el.remove());
  }

  const exported = {
    showToast,
    attachFileToInput,
    waitAndClickSubmit,
    handleParseToVsCode,
    handleQuickSubmit,
    mountOrSyncToolbar,
    unmountToolbar,
  };

  root.DLabActions = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
