(function initDefaults(root) {
  'use strict';

  /**
   * Default user-configurable extension settings.
   * Add new persisted settings here first so storage, popup, and actions stay in sync.
   */
  const DEFAULT_SETTINGS = Object.freeze({
    workspaceDir: '',
    bridgePort: 8989,
    cphPort: 27121,
    extensionMap: Object.freeze({
      C: '.c',
      'C++': '.cpp',
      Python: '.py',
      Java: '.java',
    }),
    autoInsertComment: true,
    autoSendToCph: true,
    submitDelayMs: 250,
  });

  /**
   * Centralized DLab route, crawler, and UI behavior constants.
   */
  const DLAB_CONFIG = Object.freeze({
    routePattern: /^\/submit\/([^/?#]+)/i,
    observerDebounceMs: 200,
    actionCooldownMs: 2500,
    toastAutoHideMs: 5000,
    submitButtonWaitMs: 2000,
    titleSuffixPattern: /\s*[·|•\-–—]\s*DLab\s*$/i,
    headingPrefixPattern: /^\s*Đề\s*bài\s*[:：]\s*/i,
    limitsPattern:
      /(\d+(?:\.\d+)?\s*(?:ms|s)\s*[·|•/,–—-]\s*\d+(?:\.\d+)?\s*(?:KB|MB|GB|B))/i,
    selectors: Object.freeze({
      headingCandidates: [
        'h1',
        'h2',
        'h3',
        '[role="heading"]',
        '[class*="title"]',
        '[class*="header"]',
      ],
      copyNoise: [
        'button',
        '[role="button"]',
        'svg',
        '[class*="copy" i]',
        '[aria-label*="copy" i]',
        '[aria-label*="sao chép" i]',
        '[data-dlab-ext]',
      ],
      fileInput: 'input[type="file"]',
      nativeSelect: 'select',
      customSelectValues: [
        '.ant-select-selection-item',
        '.ant-select-selector',
        '[role="combobox"]',
        '[aria-haspopup="listbox"]',
      ],
    }),
    keywords: Object.freeze({
      exampleSection: /^(?:ví\s*dụ(?!\s+như(?:\s|$))|examples?|test\s*(?:ví\s*dụ|mẫu)|samples?(?:\s*tests?)?)(?=$|[\s:：(#\d])/i,
      inputHeader:
        /^(?:sample\s*)?(?:input|đầu\s*vào|dữ\s*liệu\s*vào|dữ\s*liệu\s*nhập)(?:\s*(?:#|số)?\s*\d+)?(?:\s*\([^)]*\))?\s*[:：]?$/i,
      outputHeader:
        /^(?:sample\s*)?(?:output|đầu\s*ra|kết\s*quả|dữ\s*liệu\s*ra|dữ\s*liệu\s*xuất)(?:\s*(?:#|số)?\s*\d+)?(?:\s*\([^)]*\))?\s*[:：]?$/i,
      submitButton: /^(?:nộp\s*bài|submit)(?:\s|$)/i,
      languageLabel: /(?:ngôn\s*ngữ|language|trình\s*biên\s*dịch|compiler)/i,
    }),
  });

  /**
   * Returns a deep-cloned copy of DEFAULT_SETTINGS.
   *
   * @returns {object}
   */
  function cloneDefaults() {
    return {
      ...DEFAULT_SETTINGS,
      extensionMap: { ...DEFAULT_SETTINGS.extensionMap },
    };
  }

  /**
   * Normalizes a file extension so it starts with a single leading dot.
   *
   * @param {string} ext
   * @returns {string}
   */
  function normalizeExtension(ext) {
    const cleaned = String(ext || '').trim();
    if (!cleaned) return '';
    return cleaned.startsWith('.') ? cleaned.toLowerCase() : `.${cleaned.toLowerCase()}`;
  }

  /**
   * Builds a boundary-safe matcher for language keys like "C", "C++", "C#", "Java".
   * Standard `\b` fails on symbols like `+` and `#`, so explicit delimiter guards are used.
   *
   * @param {string} key
   * @returns {RegExp}
   */
  function buildLanguageTokenRegex(key) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[\\s(/,\\-_:])${escaped}(?:$|[\\s)/,\\-_.:0-9])`, 'i');
  }

  /**
   * Resolves a detected UI language label (e.g. "C++ (G++ 17)") against extensionMap.
   *
   * @param {string} languageText
   * @param {Record<string, string>} [extensionMap]
   * @returns {{languageKey: string, extension: string, matched: boolean}}
   */
  function resolveLanguageMapping(languageText, extensionMap) {
    const map =
      extensionMap && Object.keys(extensionMap).length > 0
        ? extensionMap
        : DEFAULT_SETTINGS.extensionMap;

    const raw = String(languageText || '').trim();
    const rawLower = raw.toLowerCase();

    if (rawLower) {
      for (const [key, ext] of Object.entries(map)) {
        if (key.toLowerCase() === rawLower) {
          return {
            languageKey: key,
            extension: normalizeExtension(ext) || '.cpp',
            matched: true,
          };
        }
      }

      // Check longest keys first so "C++" matches before "C" and "JavaScript" before "Java".
      const sortedEntries = Object.entries(map).sort(
        ([a], [b]) => b.length - a.length
      );

      for (const [key, ext] of sortedEntries) {
        if (buildLanguageTokenRegex(key).test(raw)) {
          return {
            languageKey: key,
            extension: normalizeExtension(ext) || '.cpp',
            matched: true,
          };
        }
      }

      // Alias fallback: "CPP", "CPP20", "G++", "Clang++" -> "C++"
      if (
        buildLanguageTokenRegex('cpp').test(raw) ||
        buildLanguageTokenRegex('g++').test(raw) ||
        buildLanguageTokenRegex('clang++').test(raw)
      ) {
        const cppEntry = sortedEntries.find(
          ([key]) => key.toLowerCase() === 'c++'
        );
        if (cppEntry) {
          return {
            languageKey: cppEntry[0],
            extension: normalizeExtension(cppEntry[1]) || '.cpp',
            matched: true,
          };
        }
      }
    }

    const fallbackEntry = Object.entries(map)[0];
    return {
      languageKey: fallbackEntry ? fallbackEntry[0] : 'C++',
      extension: fallbackEntry ? normalizeExtension(fallbackEntry[1]) : '.cpp',
      matched: false,
    };
  }

  /**
   * Builds the Local Bridge Server base URL for a given port.
   *
   * @param {number} [port]
   * @returns {string}
   */
  function getBridgeBaseUrl(port) {
    const parsed = Number.parseInt(String(port ?? DEFAULT_SETTINGS.bridgePort), 10);
    const validPort = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_SETTINGS.bridgePort;
    return `http://127.0.0.1:${validPort}`;
  }

  /**
   * Validates and normalizes user settings before persisting them.
   *
   * @param {object} rawSettings
   * @returns {{valid: boolean, errors: string[], fieldErrors: Record<string, string>, normalized: object}}
   */
  function validateSettings(rawSettings) {
    const errors = [];
    const fieldErrors = {};
    const input = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};

    const workspaceDir = String(input.workspaceDir ?? '').trim();
    // Disallow control characters and illegal filename chars while allowing Windows drive colons.
    const pathWithoutDrive = workspaceDir.replace(/^[A-Za-z]:[\\/]/, '');
    if (workspaceDir && /[\x00<>:"|?*]/.test(pathWithoutDrive)) {
      const msg = 'Đường dẫn thư mục chứa ký tự không hợp lệ (< > : " | ? *).';
      errors.push(msg);
      fieldErrors.workspaceDir = msg;
    }

    const bridgePort = Number.parseInt(String(input.bridgePort ?? ''), 10);
    if (!Number.isInteger(bridgePort) || bridgePort < 1024 || bridgePort > 65535) {
      const msg = 'Cổng Local Bridge Server phải là số nguyên từ 1024 đến 65535.';
      errors.push(msg);
      fieldErrors.bridgePort = msg;
    }

    const cphPort = Number.parseInt(String(input.cphPort ?? ''), 10);
    if (!Number.isInteger(cphPort) || cphPort < 1024 || cphPort > 65535) {
      const msg = 'Cổng CPH phải là số nguyên từ 1024 đến 65535.';
      errors.push(msg);
      fieldErrors.cphPort = msg;
    }

    const submitDelayMs = Number.parseInt(String(input.submitDelayMs ?? ''), 10);
    if (!Number.isInteger(submitDelayMs) || submitDelayMs < 0 || submitDelayMs > 10000) {
      const msg = 'Độ trễ trước khi click Nộp bài phải từ 0 đến 10000 ms.';
      errors.push(msg);
      fieldErrors.submitDelayMs = msg;
    }

    const normalizedMap = {};
    const rawMap = input.extensionMap;
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
      const msg = 'Bảng mapping ngôn ngữ không hợp lệ.';
      errors.push(msg);
      fieldErrors.extensionMap = msg;
    } else {
      for (const [langKey, rawExt] of Object.entries(rawMap)) {
        const cleanLang = String(langKey || '').trim();
        const cleanExt = normalizeExtension(rawExt);
        if (!cleanLang) continue;
        if (!/^\.[a-z0-9]{1,12}$/i.test(cleanExt)) {
          const msg = `Đuôi file của "${cleanLang}" phải bắt đầu bằng dấu chấm và chỉ gồm chữ/số (VD: .cpp).`;
          errors.push(msg);
          fieldErrors.extensionMap = msg;
          break;
        }
        normalizedMap[cleanLang] = cleanExt;
      }

      if (!fieldErrors.extensionMap && Object.keys(normalizedMap).length === 0) {
        const msg = 'Cần ít nhất 1 mapping ngôn ngữ -> đuôi file.';
        errors.push(msg);
        fieldErrors.extensionMap = msg;
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      fieldErrors,
      normalized: {
        workspaceDir,
        bridgePort: Number.isInteger(bridgePort) ? bridgePort : DEFAULT_SETTINGS.bridgePort,
        cphPort: Number.isInteger(cphPort) ? cphPort : DEFAULT_SETTINGS.cphPort,
        extensionMap:
          Object.keys(normalizedMap).length > 0
            ? normalizedMap
            : { ...DEFAULT_SETTINGS.extensionMap },
        autoInsertComment: Boolean(input.autoInsertComment),
        autoSendToCph: Boolean(input.autoSendToCph),
        submitDelayMs: Number.isInteger(submitDelayMs)
          ? submitDelayMs
          : DEFAULT_SETTINGS.submitDelayMs,
      },
    };
  }

  const exported = {
    DEFAULT_SETTINGS,
    DLAB_CONFIG,
    cloneDefaults,
    normalizeExtension,
    resolveLanguageMapping,
    getBridgeBaseUrl,
    validateSettings,
  };

  root.DLabDefaults = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
