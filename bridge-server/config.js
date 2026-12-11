'use strict';

const os = require('os');
const path = require('path');

/**
 * Centralized server configuration.
 * Values can be overridden via environment variables or per-request payloads
 * sent from the Chrome Extension settings.
 */
const SERVER_CONFIG = Object.freeze({
  host: process.env.DLAB_BRIDGE_HOST || '127.0.0.1',
  port: parsePositiveInt(process.env.DLAB_BRIDGE_PORT, 8989),
  defaultCphPort: parsePositiveInt(process.env.DLAB_CPH_PORT, 27121),
  defaultWorkspaceDir:
    process.env.DLAB_WORKSPACE_DIR || path.join(os.homedir(), 'DLabWorkspace'),
  maxBodyBytes: 2 * 1024 * 1024, // 2 MB cap prevents accidental oversized payloads
  cphRequestTimeoutMs: 2500,
  defaultExtensionMap: Object.freeze({
    C: '.c',
    'C++': '.cpp',
    Python: '.py',
    Java: '.java',
  }),
});

/**
 * Parses a positive integer port/limit with a safe fallback.
 *
 * @param {string|number|undefined} rawValue
 * @param {number} fallback
 * @returns {number}
 */
function parsePositiveInt(rawValue, fallback) {
  const parsed = Number.parseInt(String(rawValue ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

module.exports = {
  SERVER_CONFIG,
  parsePositiveInt,
};
