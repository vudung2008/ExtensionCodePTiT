(function initPopup() {
  'use strict';

  const { validateSettings } = globalThis.DLabDefaults;
  const { getSettings, saveSettings, resetSettings } = globalThis.DLabStorage;

  const FIELD_IDS = ['workspaceDir', 'bridgePort', 'cphPort', 'submitDelayMs'];

  const formEl = document.getElementById('settings-form');
  const mappingListEl = document.getElementById('extension-map-rows');
  const addMappingBtn = document.getElementById('add-mapping-btn');
  const resetBtn = document.getElementById('reset-btn');
  const saveBtn = document.getElementById('save-btn');
  const feedbackEl = document.getElementById('form-feedback');
  const bridgeStatusEl = document.getElementById('bridge-status');
  const bridgeStatusTextEl = document.getElementById('bridge-status-text');
  const checkBridgeBtn = document.getElementById('check-bridge-btn');

  /**
   * Appends a single editable Language -> Extension row to the mapping list.
   *
   * @param {string} [lang='']
   * @param {string} [ext='']
   */
  function addMappingRow(lang = '', ext = '') {
    const row = document.createElement('div');
    row.className = 'mapping-row';

    const langInput = document.createElement('input');
    langInput.type = 'text';
    langInput.className = 'map-lang-input';
    langInput.value = lang;
    langInput.placeholder = 'VD: Python';
    langInput.setAttribute('aria-label', 'Tên ngôn ngữ');
    langInput.setAttribute('autocorrect', 'off');
    langInput.setAttribute('autocapitalize', 'none');
    langInput.spellcheck = false;

    const extInput = document.createElement('input');
    extInput.type = 'text';
    extInput.className = 'map-ext-input';
    extInput.value = ext;
    extInput.placeholder = 'VD: .py';
    extInput.setAttribute('aria-label', 'Đuôi file');
    extInput.setAttribute('autocorrect', 'off');
    extInput.setAttribute('autocapitalize', 'none');
    extInput.spellcheck = false;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mapping-remove-btn';
    removeBtn.setAttribute('aria-label', `Xóa mapping ${lang || 'ngôn ngữ'}`);
    removeBtn.textContent = '×';

    removeBtn.addEventListener('click', () => {
      row.remove();
      clearFieldError('extensionMap');
    });

    langInput.addEventListener('input', () => clearFieldError('extensionMap'));
    extInput.addEventListener('input', () => clearFieldError('extensionMap'));

    row.append(langInput, extInput, removeBtn);
    mappingListEl.appendChild(row);
  }

  /**
   * Collects the current form inputs into a settings object for validation/saving.
   *
   * @returns {object}
   */
  function collectFormValues() {
    const extensionMap = {};
    let incompleteRowError = '';
    const rows = Array.from(mappingListEl.querySelectorAll('.mapping-row'));

    for (const row of rows) {
      const lang = row.querySelector('.map-lang-input')?.value.trim() || '';
      const ext = row.querySelector('.map-ext-input')?.value.trim() || '';
      if (!lang && !ext) continue;
      if (!lang && ext) {
        incompleteRowError = `Vui lòng nhập tên ngôn ngữ cho đuôi "${ext}".`;
        continue;
      }
      extensionMap[lang] = ext;
    }

    return {
      workspaceDir: document.getElementById('workspaceDir').value,
      bridgePort: document.getElementById('bridgePort').value,
      cphPort: document.getElementById('cphPort').value,
      extensionMap,
      incompleteRowError,
      autoInsertComment: document.getElementById('autoInsertComment').checked,
      autoSendToCph: document.getElementById('autoSendToCph').checked,
      submitDelayMs: document.getElementById('submitDelayMs').value,
    };
  }

  /**
   * Populates all form inputs and language rows from a settings object.
   *
   * @param {object} settings
   */
  function renderSettings(settings) {
    document.getElementById('workspaceDir').value = settings.workspaceDir || '';
    document.getElementById('bridgePort').value = String(settings.bridgePort);
    document.getElementById('cphPort').value = String(settings.cphPort);
    document.getElementById('autoInsertComment').checked = Boolean(
      settings.autoInsertComment
    );
    document.getElementById('autoSendToCph').checked = Boolean(
      settings.autoSendToCph
    );
    document.getElementById('submitDelayMs').value = String(settings.submitDelayMs);

    mappingListEl.textContent = '';
    const entries = Object.entries(settings.extensionMap || {});
    if (entries.length === 0) {
      addMappingRow('', '');
    } else {
      for (const [lang, ext] of entries) {
        addMappingRow(lang, ext);
      }
    }
  }

  /**
   * Sets or clears inline validation state for a specific field.
   *
   * @param {string} fieldName
   * @param {string} [errorMessage]
   */
  function setFieldError(fieldName, errorMessage) {
    const errorEl = document.getElementById(`${fieldName}-error`);
    const inputEl = document.getElementById(fieldName);

    if (errorEl) {
      errorEl.textContent = errorMessage || '';
    }
    if (inputEl) {
      if (errorMessage) {
        inputEl.setAttribute('aria-invalid', 'true');
      } else {
        inputEl.removeAttribute('aria-invalid');
      }
    }
  }

  function clearFieldError(fieldName) {
    setFieldError(fieldName, '');
  }

  function clearAllErrors() {
    for (const id of [...FIELD_IDS, 'extensionMap']) {
      clearFieldError(id);
    }
  }

  /**
   * Displays a status message in the form feedback live region.
   *
   * @param {'success'|'error'|''} type
   * @param {string} message
   */
  function showFeedback(type, message) {
    feedbackEl.className = 'form-feedback';
    if (type) {
      feedbackEl.classList.add(`is-${type}`);
    }
    feedbackEl.textContent = message;
  }

  /**
   * Pings the Local Bridge Server via the extension service worker.
   *
   * @param {number|string} port
   */
  async function checkBridgeHealth(port) {
    bridgeStatusEl.className = 'bridge-status';
    bridgeStatusTextEl.textContent = `Đang kiểm tra cổng ${port}...`;

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'DLAB_BRIDGE_HEALTH',
        bridgePort: port,
      });

      if (response?.ok) {
        bridgeStatusEl.classList.add('is-online');
        const defaultDir = response.data?.defaultWorkspaceDir || '';
        bridgeStatusTextEl.textContent = `✓ Bridge Server đang chạy (${port})`;
        if (defaultDir && !document.getElementById('workspaceDir').value.trim()) {
          document.getElementById('workspaceDir').placeholder = `Mặc định: ${defaultDir}`;
        }
      } else {
        bridgeStatusEl.classList.add('is-offline');
        bridgeStatusTextEl.textContent = `⚠ Bridge chưa chạy trên cổng ${port}`;
      }
    } catch {
      bridgeStatusEl.classList.add('is-offline');
      bridgeStatusTextEl.textContent = `⚠ Không thể kiểm tra cổng ${port}`;
    }
  }

  // Blur validation on fields (only after user interaction, cleared on input)
  for (const fieldId of FIELD_IDS) {
    const input = document.getElementById(fieldId);
    input.addEventListener('input', () => {
      clearFieldError(fieldId);
      showFeedback('', '');
    });
    input.addEventListener('blur', () => {
      const validation = validateSettings(collectFormValues());
      if (validation.fieldErrors[fieldId]) {
        setFieldError(fieldId, validation.fieldErrors[fieldId]);
      }
    });
  }

  addMappingBtn.addEventListener('click', () => {
    addMappingRow('', '');
    const lastInput = mappingListEl.querySelector('.mapping-row:last-child .map-lang-input');
    lastInput?.focus();
  });

  checkBridgeBtn.addEventListener('click', () => {
    checkBridgeHealth(document.getElementById('bridgePort').value);
  });

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAllErrors();
    showFeedback('', '');

    const rawValues = collectFormValues();
    if (rawValues.incompleteRowError) {
      setFieldError('extensionMap', rawValues.incompleteRowError);
      showFeedback('error', `✕ ${rawValues.incompleteRowError}`);
      mappingListEl.querySelector('.map-lang-input')?.focus();
      return;
    }

    const validation = validateSettings(rawValues);

    if (!validation.valid) {
      let firstInvalidId = null;
      for (const [key, msg] of Object.entries(validation.fieldErrors)) {
        setFieldError(key, msg);
        if (!firstInvalidId) firstInvalidId = key;
      }

      showFeedback('error', `✕ ${validation.errors[0]}`);
      const focusTarget =
        document.getElementById(firstInvalidId) ||
        mappingListEl.querySelector('input');
      focusTarget?.focus();
      return;
    }

    saveBtn.disabled = true;
    try {
      const result = await saveSettings(validation.normalized);
      if (!result.ok) {
        showFeedback('error', `✕ ${result.errors?.[0] || 'Lưu thất bại.'}`);
        return;
      }
      renderSettings(result.settings);
      showFeedback('success', '✓ Đã lưu cài đặt và đồng bộ.');
      await checkBridgeHealth(result.settings.bridgePort);
    } finally {
      saveBtn.disabled = false;
    }
  });

  resetBtn.addEventListener('click', async () => {
    clearAllErrors();
    const defaults = await resetSettings();
    renderSettings(defaults);
    showFeedback('success', '✓ Đã khôi phục cài đặt mặc định.');
    await checkBridgeHealth(defaults.bridgePort);
  });

  document.addEventListener('DOMContentLoaded', async () => {
    const settings = await getSettings();
    renderSettings(settings);
    await checkBridgeHealth(settings.bridgePort);
  });
})();
