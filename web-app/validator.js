((globalScope) => {
  'use strict';

  /**
   * Validates GS1 check digit for EAN-8 and EAN-13 codes.
   * @param {string} code
   * @returns {boolean}
   */
  function isValidEan(code) {
    if (typeof code !== 'string' || !/^\d{8}$|^\d{13}$/.test(code)) {
      return false;
    }
    let sum = 0;
    const len = code.length;
    for (let i = len - 2, pos = 0; i >= 0; i--, pos++) {
      const digit = code.charCodeAt(i) - 48;
      sum += pos % 2 === 0 ? digit * 3 : digit;
    }
    const expected = (10 - (sum % 10)) % 10;
    return expected === code.charCodeAt(len - 1) - 48;
  }

  /**
   * Normalizes and validates a scanned barcode value according to its format.
   * Returns trimmed string or null if invalid/unsupported.
   * @param {string} rawValue
   * @param {string} format
   * @returns {string|null}
   */
  function validateBarcode(rawValue, format) {
    if (typeof rawValue !== 'string') {
      return null;
    }
    const value = rawValue.trim();
    if (!value) {
      return null;
    }

    const fmt = String(format || '').toLowerCase();
    if (fmt === 'ean_13') {
      return value.length === 13 && isValidEan(value) ? value : null;
    }
    if (fmt === 'ean_8') {
      return value.length === 8 && isValidEan(value) ? value : null;
    }
    if (fmt === 'code_128' || fmt === 'qr_code') {
      return value;
    }
    return null;
  }

  /**
   * Maps internal format identifier to a human-readable German label.
   * @param {string} format
   * @returns {string}
   */
  function formatLabel(format) {
    switch (String(format || '').toLowerCase()) {
      case 'ean_13':
        return 'EAN-13';
      case 'ean_8':
        return 'EAN-8';
      case 'code_128':
        return 'Code 128';
      case 'qr_code':
        return 'QR-Code';
      default:
        return 'Barcode';
    }
  }

  function escapeCsvField(value) {
    const str = String(value == null ? '' : value);
    // Neutralize leading spreadsheet formula characters if not purely numeric
    const safe = /^[=+\-@\t\r]/.test(str) && !/^-\d+(\.\d+)?$/.test(str) ? "'" + str : str;
    if (/[;"\r\n]/.test(safe)) {
      return '"' + safe.replace(/"/g, '""') + '"';
    }
    return safe;
  }

  /**
   * Formats scanned items as German Excel-friendly UTF-8 BOM CSV with semicolon delimiter.
   * @param {Array<{code: string, format: string, ts: number, count?: number}>} items
   * @returns {string}
   */
  function buildExcelCsv(items) {
    const rows = ['Datum;Uhrzeit;Code;Format;Menge'];
    for (const item of items || []) {
      const d = new Date(item.ts || Date.now());
      const dateStr = d.toLocaleDateString('de-DE');
      const timeStr = d.toLocaleTimeString('de-DE');
      const count = item.count != null ? item.count : 1;
      rows.push(
        [
          escapeCsvField(dateStr),
          escapeCsvField(timeStr),
          escapeCsvField(item.code),
          escapeCsvField(formatLabel(item.format)),
          escapeCsvField(count)
        ].join(';')
      );
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  const api = {
    isValidEan,
    validateBarcode,
    formatLabel,
    buildExcelCsv
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.ScannerValidator = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
