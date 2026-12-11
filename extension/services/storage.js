(function initStorageService(root) {
  'use strict';

  const STORAGE_KEY = 'dlabCompanionSettings';

  /**
   * Resolves DLabDefaults cleanly in browser or CommonJS test environments.
   *
   * @returns {object}
   */
  function getDefaultsModule() {
    if (root.DLabDefaults) return root.DLabDefaults;
    if (typeof require === 'function') return require('../config/defaults');
    throw new Error('DLabDefaults must be loaded before storage.js');
  }

  /**
   * Merges persisted settings with defaults while preserving user-edited extensionMap keys.
   *
   * @param {object} stored
   * @returns {object}
   */
  function mergeWithDefaults(stored) {
    const { cloneDefaults } = getDefaultsModule();
    const defaults = cloneDefaults();
    if (!stored || typeof stored !== 'object') {
      return defaults;
    }

    const hasCustomMap =
      stored.extensionMap &&
      typeof stored.extensionMap === 'object' &&
      !Array.isArray(stored.extensionMap) &&
      Object.keys(stored.extensionMap).length > 0;

    return {
      ...defaults,
      ...stored,
      extensionMap: hasCustomMap ? { ...stored.extensionMap } : defaults.extensionMap,
    };
  }

  /**
   * Reads settings from chrome.storage.sync with automatic fallback to chrome.storage.local.
   *
   * @returns {Promise<object>}
   */
  async function getSettings() {
    const { cloneDefaults } = getDefaultsModule();

    if (typeof chrome === 'undefined' || !chrome.storage) {
      return cloneDefaults();
    }

    try {
      if (chrome.storage.sync) {
        const syncResult = await chrome.storage.sync.get(STORAGE_KEY);
        if (syncResult && syncResult[STORAGE_KEY]) {
          return mergeWithDefaults(syncResult[STORAGE_KEY]);
        }
      }
    } catch {
      // Fall back to chrome.storage.local when sync is unavailable
    }

    try {
      if (chrome.storage.local) {
        const localResult = await chrome.storage.local.get(STORAGE_KEY);
        if (localResult && localResult[STORAGE_KEY]) {
          return mergeWithDefaults(localResult[STORAGE_KEY]);
        }
      }
    } catch {
      // Return defaults if storage read fails
    }

    return cloneDefaults();
  }

  /**
   * Validates and saves settings to chrome.storage.sync and chrome.storage.local.
   * Mirroring to local ensures reliability even if browser sync is disabled.
   *
   * @param {object} nextSettings
   * @returns {Promise<{ok: boolean, settings?: object, errors?: string[], fieldErrors?: Record<string, string>, storageArea?: string}>}
   */
  async function saveSettings(nextSettings) {
    const { validateSettings } = getDefaultsModule();
    const validation = validateSettings(nextSettings);

    if (!validation.valid) {
      return {
        ok: false,
        errors: validation.errors,
        fieldErrors: validation.fieldErrors,
      };
    }

    const payload = { [STORAGE_KEY]: validation.normalized };
    let storageArea = 'memory';

    if (typeof chrome !== 'undefined' && chrome.storage) {
      if (chrome.storage.local) {
        await chrome.storage.local.set(payload);
        storageArea = 'local';
      }
      if (chrome.storage.sync) {
        try {
          await chrome.storage.sync.set(payload);
          storageArea = 'sync';
        } catch {
          // Local copy already persisted
        }
      }
    }

    return {
      ok: true,
      settings: validation.normalized,
      storageArea,
    };
  }

  /**
   * Restores all settings back to factory defaults.
   *
   * @returns {Promise<object>}
   */
  async function resetSettings() {
    const { cloneDefaults } = getDefaultsModule();
    const defaults = cloneDefaults();
    await saveSettings(defaults);
    return defaults;
  }

  /**
   * Subscribes to live settings updates across popup and content scripts.
   *
   * @param {(newSettings: object) => void} callback
   * @returns {() => void} unsubscribe handler
   */
  function onSettingsChanged(callback) {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
      return () => {};
    }

    const listener = (changes, areaName) => {
      if (areaName !== 'sync' && areaName !== 'local') return;
      if (!changes[STORAGE_KEY]) return;
      callback(mergeWithDefaults(changes[STORAGE_KEY].newValue));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  const exported = {
    STORAGE_KEY,
    mergeWithDefaults,
    getSettings,
    saveSettings,
    resetSettings,
    onSettingsChanged,
  };

  root.DLabStorage = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
