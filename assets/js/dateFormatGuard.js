/**
 * dateFormatGuard.js — Universal dd.MM.yyyy Date Format Validator & Warning Dialog
 *
 * Strictly checks ONLY the "Requested Date" and "First Anticipated Date" columns
 * across uploaded files (.xlsx, .xls, HTML-.xls, .csv, .tsv) and pasted tabular data.
 *
 * Handles Samsung GSPN HTML-saved .xls exports natively without letting SheetJS
 * convert dd.MM.yyyy text into US-swapped Excel serial numbers.
 *
 * Non-blocking: Displays a dismissible warning dialog when mismatched formats are
 * found, allowing the user to dismiss and continue working normally.
 */
(function (root, factory) {
  const api = factory();
  if (typeof root !== 'undefined') root.DateFormatGuard = api;
  if (typeof globalThis !== 'undefined') globalThis.DateFormatGuard = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  // Strict dd.MM.yyyy with optional time component (HH:mm, HH:mm:ss, (HH:mm:ss), AM/PM)
  const VALID_DD_MM_YYYY_RX = /^(0[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])\.\d{4}(?:\s+(?:\(?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?\)?))?$/i;

  // Empty / GSPN zero placeholders that should never trigger false warnings
  const PLACEHOLDER_RX = /^(?:|-|--|—|n\/?a|null|undefined|00[.\-\/]00[.\-\/]0000(?:\s+\(?00:00(?::00)?\)?)?|0000[.\-\/]00[.\-\/]00(?:\s+00:00(?::00)?)?)$/i;

  // ONLY check these two columns: "Requested Date" and "First Anticipated Date"
  const TARGET_COLUMNS = [
    {
      canonical: 'Requested Date',
      aliases: [
        'requested date',
        'request date',
        'req date',
        'req. date',
        'requested date/time',
        'requested datetime',
        'requested_date',
        'requesteddate',
        'requested on'
      ]
    },
    {
      canonical: 'First Anticipated Date',
      aliases: [
        'first anticipated date',
        '1st anticipated date',
        'first anticipated',
        '1st anticipated',
        'first anticipated date/time',
        'first anticipated datetime',
        'first_anticipated_date',
        'firstanticipateddate'
      ]
    }
  ];

  const state = {
    dismissedForSession: false,
    activeIssues: [],
    modalEl: null,
    styleInjected: false,
    hooksInstalled: false,
    xlsxWrapped: false,
    recentSignatures: new Map(),
    lastSourceName: ''
  };

  function normalizeHeader(h) {
    return String(h == null ? '' : h)
      .replace(/^\uFEFF/, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function matchTargetColumn(header) {
    const norm = normalizeHeader(header);
    if (!norm) return null;
    for (let i = 0; i < TARGET_COLUMNS.length; i++) {
      const def = TARGET_COLUMNS[i];
      if (def.aliases.indexOf(norm) !== -1) return def.canonical;
    }
    if (norm.indexOf('requested') !== -1 && norm.indexOf('date') !== -1) {
      return 'Requested Date';
    }
    if (norm.indexOf('anticipated') !== -1 && norm.indexOf('date') !== -1) {
      return 'First Anticipated Date';
    }
    return null;
  }

  function isPlaceholder(val) {
    if (val === null || val === undefined) return true;
    const str = String(val).replace(/\u00A0/g, ' ').trim();
    return !str || PLACEHOLDER_RX.test(str);
  }

  function isValidDdMmYyyy(rawVal) {
    if (rawVal === null || rawVal === undefined) return true;
    const str = String(rawVal).replace(/\u00A0/g, ' ').trim();
    if (!str || PLACEHOLDER_RX.test(str)) return true;

    if (!VALID_DD_MM_YYYY_RX.test(str)) return false;

    const dd = parseInt(str.slice(0, 2), 10);
    const mm = parseInt(str.slice(3, 5), 10);
    const yyyy = parseInt(str.slice(6, 10), 10);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yyyy < 1990 || yyyy > 2100) return false;
    const dt = new Date(yyyy, mm - 1, dd);
    return dt.getFullYear() === yyyy && dt.getMonth() === mm - 1 && dt.getDate() === dd;
  }

  function isExcelDotFormat(numFmt) {
    if (!numFmt || typeof numFmt !== 'string') return false;
    // Strip locale prefixes like [$-409], quotes, and Excel literal escape backslashes (\.)
    const clean = numFmt
      .toLowerCase()
      .replace(/\[[^\]]*\]/g, '')
      .replace(/"([^"]*)"/g, '$1')
      .replace(/\\/g, '')
      .trim();
    return /(?:^|[^a-z])dd\.mm\.yyyy(?:$|[^a-z])/.test(clean);
  }

  function isLikelyExcelDateSerial(num) {
    return typeof num === 'number' && Number.isFinite(num) && num >= 25000 && num <= 80000;
  }

  function formatSampleDisplay(val) {
    const s = String(val == null ? '' : val).replace(/\s+/g, ' ').trim();
    return s.length > 36 ? s.slice(0, 33) + '...' : s;
  }

  /**
   * Detect if binary input passed to XLSX.read is actually an HTML table saved with .xls extension
   * (common in Samsung GSPN exports like ServiceOrderListbyStatus_*.xls).
   */
  function extractHtmlTextFromBuffer(data) {
    if (!data) return null;
    try {
      let bytes = null;
      if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } else if (typeof data === 'string') {
        if (/<html|<table|<tr/i.test(data.slice(0, 2048))) return data;
        return null;
      }
      if (!bytes || bytes.length < 16) return null;

      // Binary ZIP (.xlsx -> PK\x03\x04) or OLE2 BIFF (.xls -> D0 CF 11 E0) are NOT HTML
      if ((bytes[0] === 0x50 && bytes[1] === 0x4B) ||
          (bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0)) {
        return null;
      }

      const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
      if (!decoder) return null;
      const head = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
      if (/<html|<table|<tr|<!doctype\s+html/i.test(head)) {
        return decoder.decode(bytes);
      }
    } catch (_) {}
    return null;
  }

  /**
   * Parse HTML table or delimited TSV/CSV text into a 2D array grid.
   */
  function parseTextToGrid(rawText) {
    if (!rawText || !String(rawText).trim()) return [];
    const text = String(rawText).replace(/^\uFEFF/, '');

    if (/<table[\s>]/i.test(text) && /<tr[\s>]/i.test(text)) {
      if (typeof DOMParser !== 'undefined') {
        try {
          const doc = new DOMParser().parseFromString(text, 'text/html');
          const trs = doc.querySelectorAll('table tr');
          if (trs.length > 0) {
            const rows = [];
            trs.forEach(tr => {
              const r = [];
              tr.querySelectorAll('th, td').forEach(cell => {
                r.push((cell.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim());
              });
              if (r.some(Boolean)) rows.push(r);
            });
            if (rows.length > 0) return rows;
          }
        } catch (_) {}
      } else {
        // Fallback HTML table parser for non-DOM environments (e.g. Node tests)
        const trMatches = text.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        const rows = [];
        for (let i = 0; i < trMatches.length; i++) {
          const cellMatches = trMatches[i].match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) || [];
          const r = cellMatches.map(c =>
            c.replace(/<[^>]+>/g, '')
              .replace(/&nbsp;/gi, ' ')
              .replace(/&amp;/gi, '&')
              .replace(/&lt;/gi, '<')
              .replace(/&gt;/gi, '>')
              .replace(/\s+/g, ' ')
              .trim()
          );
          if (r.some(Boolean)) rows.push(r);
        }
        if (rows.length > 0) return rows;
      }
    }

    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim() !== '');
    if (lines.length === 0) return [];
    const first = lines[0];
    const sep = (first.match(/\t/g) || []).length >= 1 ? '\t' : ((first.match(/,/g) || []).length >= 2 ? ',' : '\t');

    return lines.map(line => {
      if (sep === '\t') return line.split('\t').map(v => v.trim());
      const out = [];
      let cur = '';
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === sep && !inQ) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    });
  }

  /**
   * Validate a SheetJS workbook object, checking ONLY "Requested Date" & "First Anticipated Date".
   */
  function validateWorkbook(workbook, sourceName, options) {
    if (!workbook || !workbook.SheetNames || !workbook.SheetNames.length) {
      return { hasIssues: false, issues: [] };
    }
    const opts = options || {};
    const label = sourceName || state.lastSourceName || 'Uploaded Excel File';

    if (workbook.__dfgChecked && !opts.force) {
      return workbook.__dfgResult || { hasIssues: false, issues: [] };
    }

    // If this workbook came from an HTML-table .xls file captured by our XLSX.read wrapper,
    // validate the original uncorrupted HTML cell text instead of SheetJS's auto-converted serials!
    if (workbook.__dfgRawHtmlText) {
      const grid = parseTextToGrid(workbook.__dfgRawHtmlText);
      const htmlRes = validateGrid(grid, label, { silent: Boolean(opts.silent) });
      try {
        Object.defineProperty(workbook, '__dfgChecked', { value: true, configurable: true, enumerable: false });
        Object.defineProperty(workbook, '__dfgResult', { value: htmlRes, configurable: true, enumerable: false });
      } catch (_) {}
      return htmlRes;
    }

    const issues = [];
    const sheetName = workbook.SheetNames[0];
    const ws = workbook.Sheets[sheetName];
    if (!ws || !ws['!ref'] || typeof XLSX === 'undefined' || !XLSX.utils) {
      return { hasIssues: false, issues: [] };
    }

    const range = XLSX.utils.decode_range(ws['!ref']);
    const maxHeaderRow = Math.min(range.e.r, range.s.r + 15);

    let headerRowIdx = -1;
    let targetCols = [];

    for (let r = range.s.r; r <= maxHeaderRow; r++) {
      const found = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell) continue;
        const headerText = cell.w != null ? String(cell.w) : (cell.v != null ? String(cell.v) : '');
        const canonical = matchTargetColumn(headerText);
        if (canonical) {
          found.push({ colIdx: c, canonical });
        }
      }
      if (found.length > 0) {
        headerRowIdx = r;
        targetCols = found;
        break;
      }
    }

    if (headerRowIdx !== -1 && targetCols.length > 0) {
      for (let t = 0; t < targetCols.length; t++) {
        const colInfo = targetCols[t];
        let invalidCount = 0;
        let totalChecked = 0;
        const samples = [];
        const seenSamples = new Set();

        for (let r = headerRowIdx + 1; r <= range.e.r; r++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c: colInfo.colIdx })];
          if (!cell) continue;

          const rawV = cell.v;
          let formattedW = cell.w != null ? String(cell.w).trim() : '';

          // If SheetJS didn't populate cell.w but preserved cell.z, format with SSF
          if (!formattedW && cell.t === 'n' && cell.z && typeof XLSX !== 'undefined' && XLSX.SSF && typeof XLSX.SSF.format === 'function') {
            try {
              formattedW = String(XLSX.SSF.format(cell.z, rawV)).trim();
            } catch (_) {}
          }

          if ((rawV === null || rawV === undefined || String(rawV).trim() === '') && !formattedW) {
            continue;
          }
          if (isPlaceholder(formattedW || rawV)) continue;

          totalChecked++;
          let valid = false;
          let displaySample = '';

          if (cell.t === 's') {
            const textVal = String(rawV).trim();
            valid = isValidDdMmYyyy(textVal);
            displaySample = textVal;
          } else if (cell.t === 'n') {
            if (formattedW && isValidDdMmYyyy(formattedW)) {
              valid = true;
            } else if (isExcelDotFormat(cell.z)) {
              valid = true;
            } else {
              valid = false;
              displaySample = formattedW || (isLikelyExcelDateSerial(rawV) ? `Unformatted date (${rawV})` : String(rawV));
            }
          } else if (cell.t === 'd') {
            if (formattedW && isValidDdMmYyyy(formattedW)) {
              valid = true;
            } else if (isExcelDotFormat(cell.z)) {
              valid = true;
            } else {
              valid = false;
              displaySample = formattedW || (rawV instanceof Date ? rawV.toISOString().slice(0, 10) : String(rawV));
            }
          } else {
            const textVal = formattedW || String(rawV).trim();
            valid = isValidDdMmYyyy(textVal);
            displaySample = textVal;
          }

          if (!valid) {
            invalidCount++;
            const cleanSample = formatSampleDisplay(displaySample);
            if (cleanSample && !seenSamples.has(cleanSample) && samples.length < 5) {
              seenSamples.add(cleanSample);
              samples.push(cleanSample);
            }
          }
        }

        if (invalidCount > 0) {
          issues.push({
            source: label,
            column: colInfo.canonical,
            invalidCount,
            totalChecked,
            samples
          });
        }
      }
    }

    const result = { hasIssues: issues.length > 0, issues };
    try {
      Object.defineProperty(workbook, '__dfgChecked', { value: true, configurable: true, enumerable: false });
      Object.defineProperty(workbook, '__dfgResult', { value: result, configurable: true, enumerable: false });
    } catch (_) {}

    if (result.hasIssues && !opts.silent) {
      reportIssues(issues);
    }
    return result;
  }

  /**
   * Validate a 2D array grid, checking ONLY "Requested Date" and "First Anticipated Date".
   */
  function validateGrid(grid, sourceName, options) {
    if (!Array.isArray(grid) || grid.length === 0) {
      return { hasIssues: false, issues: [] };
    }
    const opts = options || {};
    const label = sourceName || 'Uploaded / Pasted Data';

    const maxScan = Math.min(grid.length, 15);
    let headerRowIdx = -1;
    let targetCols = [];

    for (let r = 0; r < maxScan; r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const found = [];
      for (let c = 0; c < row.length; c++) {
        const cellText = String(row[c] == null ? '' : row[c]).trim();
        const canonical = matchTargetColumn(cellText);
        if (canonical) {
          found.push({ colIdx: c, canonical });
        }
      }
      if (found.length > 0) {
        headerRowIdx = r;
        targetCols = found;
        break;
      }
    }

    const issues = [];
    if (headerRowIdx !== -1 && targetCols.length > 0) {
      for (let t = 0; t < targetCols.length; t++) {
        const colInfo = targetCols[t];
        let invalidCount = 0;
        let totalChecked = 0;
        const samples = [];
        const seen = new Set();

        for (let r = headerRowIdx + 1; r < grid.length; r++) {
          const row = grid[r];
          if (!Array.isArray(row)) continue;
          const val = row[colInfo.colIdx];
          if (isPlaceholder(val)) continue;

          totalChecked++;
          const strVal = typeof val === 'number' && isLikelyExcelDateSerial(val)
            ? `Unformatted date (${val})`
            : String(val).trim();

          const valid = typeof val === 'number'
            ? false
            : isValidDdMmYyyy(strVal);

          if (!valid) {
            invalidCount++;
            const cleanSample = formatSampleDisplay(strVal);
            if (cleanSample && !seen.has(cleanSample) && samples.length < 5) {
              seen.add(cleanSample);
              samples.push(cleanSample);
            }
          }
        }

        if (invalidCount > 0) {
          issues.push({
            source: label,
            column: colInfo.canonical,
            invalidCount,
            totalChecked,
            samples
          });
        }
      }
    }

    const result = { hasIssues: issues.length > 0, issues };
    if (result.hasIssues && !opts.silent) {
      reportIssues(issues);
    }
    return result;
  }

  /**
   * Validate pasted tabular text — strictly checks ONLY "Requested Date" and "First Anticipated Date".
   */
  function validateText(rawText, sourceName, options) {
    if (!rawText || !String(rawText).trim()) {
      return { hasIssues: false, issues: [] };
    }
    const opts = options || {};
    const label = sourceName || 'Pasted Data';
    const grid = parseTextToGrid(rawText);
    return validateGrid(grid, label, { silent: Boolean(opts.silent) });
  }

  function makeIssueSignature(issue) {
    return [issue.column, issue.invalidCount, (issue.samples || []).join('|')].join('::');
  }

  function reportIssues(newIssues) {
    if (!Array.isArray(newIssues) || newIssues.length === 0) return;
    if (state.dismissedForSession) return;

    const now = Date.now();
    state.recentSignatures.forEach((ts, key) => {
      if (now - ts > 1200) state.recentSignatures.delete(key);
    });

    const filtered = [];
    for (let i = 0; i < newIssues.length; i++) {
      const iss = newIssues[i];
      const sig = makeIssueSignature(iss);
      if (state.recentSignatures.has(sig)) continue;
      state.recentSignatures.set(sig, now);
      filtered.push(iss);
    }

    if (filtered.length === 0) return;

    const isVisible = state.modalEl && state.modalEl.style.display === 'flex';
    if (isVisible) {
      state.activeIssues = state.activeIssues.concat(filtered);
    } else {
      state.activeIssues = filtered.slice();
    }

    renderModal();
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function injectStyles() {
    if (state.styleInjected || typeof document === 'undefined') return;
    state.styleInjected = true;
    const style = document.createElement('style');
    style.id = 'dfg-warning-styles';
    style.textContent = `
      #dfgModalOverlay {
        position: fixed;
        inset: 0;
        z-index: 2147483000;
        background: rgba(15, 23, 42, 0.62);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        box-sizing: border-box;
      }
      #dfgModalOverlay * { box-sizing: border-box; }
      .dfg-card {
        width: 100%;
        max-width: 560px;
        max-height: 90vh;
        background: #ffffff;
        border: 1px solid #fed7aa;
        border-radius: 16px;
        box-shadow: 0 24px 60px -12px rgba(15, 23, 42, 0.35), 0 0 0 1px rgba(245, 158, 11, 0.15);
        overflow: hidden;
        display: flex;
        flex-direction: column;
        animation: dfgPopIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      }
      @keyframes dfgPopIn {
        from { opacity: 0; transform: translateY(10px) scale(0.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .dfg-header {
        flex-shrink: 0;
        background: linear-gradient(135deg, #b45309 0%, #d97706 55%, #ea580c 100%);
        color: #ffffff;
        padding: 16px 20px;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }
      .dfg-header-left {
        display: flex;
        align-items: flex-start;
        gap: 12px;
      }
      .dfg-icon-box {
        width: 40px;
        height: 40px;
        border-radius: 11px;
        background: rgba(255, 255, 255, 0.18);
        border: 1px solid rgba(255, 255, 255, 0.28);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .dfg-title {
        margin: 0;
        font-size: 16px;
        font-weight: 800;
        line-height: 1.25;
        color: #ffffff;
        letter-spacing: -0.01em;
      }
      .dfg-subtitle {
        margin: 3px 0 0;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.92);
        font-weight: 500;
      }
      .dfg-close-btn {
        background: rgba(255, 255, 255, 0.15);
        border: 1px solid rgba(255, 255, 255, 0.25);
        color: #ffffff;
        width: 30px;
        height: 30px;
        border-radius: 8px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
        line-height: 1;
        flex-shrink: 0;
        transition: background 0.15s ease;
      }
      .dfg-close-btn:hover { background: rgba(255, 255, 255, 0.28); }
      .dfg-body {
        flex: 1 1 auto;
        min-height: 0;
        padding: 18px 20px;
        overflow-y: auto;
        color: #1e293b;
        font-size: 13px;
        line-height: 1.55;
      }
      .dfg-alert-banner {
        background: #fffbeb;
        border: 1px solid #fde68a;
        border-left: 4px solid #d97706;
        border-radius: 10px;
        padding: 12px 14px;
        margin-bottom: 14px;
        color: #78350f;
        font-size: 12.5px;
      }
      .dfg-code {
        display: inline-block;
        font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        font-weight: 700;
        background: #fef3c7;
        color: #92400e;
        border: 1px solid #fcd34d;
        padding: 1px 6px;
        border-radius: 5px;
      }
      .dfg-issue-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-bottom: 14px;
      }
      .dfg-issue-item {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        padding: 11px 13px;
      }
      .dfg-issue-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 6px;
      }
      .dfg-issue-col {
        font-weight: 800;
        font-size: 12.5px;
        color: #0f172a;
      }
      .dfg-issue-src {
        font-size: 11px;
        color: #64748b;
        font-weight: 500;
      }
      .dfg-issue-badge {
        font-size: 11px;
        font-weight: 700;
        padding: 2px 8px;
        border-radius: 999px;
        background: #fee2e2;
        color: #b91c1c;
        border: 1px solid #fecaca;
      }
      .dfg-samples {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
      }
      .dfg-samples-label {
        font-size: 11px;
        color: #64748b;
        font-weight: 600;
      }
      .dfg-sample-chip {
        font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        font-weight: 600;
        background: #fff1f2;
        color: #9f1239;
        border: 1px solid #fecdd3;
        padding: 2px 7px;
        border-radius: 6px;
      }
      .dfg-tip {
        background: #f0f9ff;
        border: 1px solid #bae6fd;
        border-radius: 10px;
        padding: 10px 13px;
        font-size: 12px;
        color: #0c4a6e;
      }
      .dfg-footer {
        flex-shrink: 0;
        padding: 13px 20px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .dfg-checkbox-label {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        color: #475569;
        cursor: pointer;
        user-select: none;
        font-weight: 500;
      }
      .dfg-checkbox-label input {
        width: 15px;
        height: 15px;
        accent-color: #d97706;
        cursor: pointer;
      }
      .dfg-dismiss-btn {
        background: #0f2e59;
        color: #ffffff;
        border: none;
        border-radius: 9px;
        padding: 9px 18px;
        font-size: 12.5px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 2px 6px rgba(15, 46, 89, 0.25);
        transition: background 0.15s ease, transform 0.1s ease;
      }
      .dfg-dismiss-btn:hover { background: #1e3a8a; }
      .dfg-dismiss-btn:active { transform: scale(0.98); }
    `;
    document.head.appendChild(style);
  }

  function ensureModal() {
    if (typeof document === 'undefined' || !document.body) return null;
    injectStyles();
    if (state.modalEl && document.body.contains(state.modalEl)) return state.modalEl;

    const overlay = document.createElement('div');
    overlay.id = 'dfgModalOverlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'dfgModalTitle');
    overlay.innerHTML = `
      <div class="dfg-card">
        <div class="dfg-header">
          <div class="dfg-header-left">
            <div class="dfg-icon-box" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                <line x1="12" y1="9" x2="12" y2="13"></line>
                <line x1="12" y1="17" x2="12.01" y2="17"></line>
              </svg>
            </div>
            <div>
              <h3 id="dfgModalTitle" class="dfg-title">Date Format Warning</h3>
              <p class="dfg-subtitle">Expected Date Format: dd.MM.yyyy (e.g. 06.12.2026)</p>
            </div>
          </div>
          <button type="button" id="dfgBtnCloseX" class="dfg-close-btn" title="Dismiss warning" aria-label="Dismiss warning">&times;</button>
        </div>

        <div class="dfg-body">
          <div class="dfg-alert-banner">
            <strong>Please upload formatted Date &amp; Time (<span class="dfg-code">dd.MM.yyyy</span>).</strong><br>
            Detected non-<span class="dfg-code">dd.MM.yyyy</span> date values in <span class="dfg-code">Requested Date</span> / <span class="dfg-code">First Anticipated Date</span>. Uploading unformatted Date &amp; Time may cause a <strong>wrong report</strong>.
          </div>

          <div id="dfgIssueList" class="dfg-issue-list"></div>

          <div class="dfg-tip">
            <strong>How to fix in Excel:</strong> Select the <strong>Requested Date</strong> and <strong>First Anticipated Date</strong> columns &rarr; <em>Format Cells &rarr; Custom &rarr; <strong>dd.mm.yyyy</strong></em>. You can also dismiss this warning and continue working normally.
          </div>
        </div>

        <div class="dfg-footer">
          <label class="dfg-checkbox-label">
            <input type="checkbox" id="dfgDontShowAgain" />
            <span>Don't show again this session</span>
          </label>
          <button type="button" id="dfgBtnDismiss" class="dfg-dismiss-btn">Dismiss &amp; Continue Working</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    state.modalEl = overlay;

    const doDismiss = () => {
      const cb = document.getElementById('dfgDontShowAgain');
      if (cb && cb.checked) {
        state.dismissedForSession = true;
      }
      dismiss();
    };

    overlay.addEventListener('click', e => {
      if (e.target === overlay) doDismiss();
    });
    const btnX = document.getElementById('dfgBtnCloseX');
    const btnDismiss = document.getElementById('dfgBtnDismiss');
    if (btnX) btnX.addEventListener('click', doDismiss);
    if (btnDismiss) btnDismiss.addEventListener('click', doDismiss);

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.modalEl && state.modalEl.style.display === 'flex') {
        doDismiss();
      }
    });

    return overlay;
  }

  function renderModal() {
    const overlay = ensureModal();
    if (!overlay) return;
    const listEl = document.getElementById('dfgIssueList');
    if (!listEl) return;

    listEl.innerHTML = state.activeIssues.map(issue => {
      const chips = (issue.samples || []).map(s => `<span class="dfg-sample-chip">${escapeHtml(s)}</span>`).join('');
      const countText = issue.invalidCount === 1
        ? '1 mismatched value'
        : `${issue.invalidCount.toLocaleString()} mismatched values`;
      return `
        <div class="dfg-issue-item">
          <div class="dfg-issue-top">
            <div>
              <div class="dfg-issue-col">${escapeHtml(issue.column)}</div>
              <div class="dfg-issue-src">Source: ${escapeHtml(issue.source || 'Uploaded Data')}</div>
            </div>
            <span class="dfg-issue-badge">${countText}</span>
          </div>
          ${chips ? `<div class="dfg-samples"><span class="dfg-samples-label">Found:</span>${chips}</div>` : ''}
        </div>
      `;
    }).join('');

    overlay.style.display = 'flex';
  }

  function dismiss() {
    if (state.modalEl) {
      state.modalEl.style.display = 'none';
    }
    state.activeIssues = [];
  }

  function resetSessionSuppression() {
    state.dismissedForSession = false;
    const cb = document.getElementById('dfgDontShowAgain');
    if (cb) cb.checked = false;
  }

  /**
   * Wrap SheetJS XLSX.read transparently:
   *  - Ensures cellNF: true & cellText: true for binary Excel files so dd.mm.yyyy formats are preserved
   *  - Detects HTML-saved .xls files (like Samsung GSPN exports) and attaches the raw HTML text so
   *    dd.MM.yyyy strings are validated directly instead of SheetJS's auto-converted serials!
   */
  function wrapXlsxRead() {
    if (state.xlsxWrapped || typeof window === 'undefined' || !window.XLSX || typeof window.XLSX.read !== 'function') {
      return;
    }
    const origRead = window.XLSX.read;
    if (origRead.__dfgWrapped) {
      state.xlsxWrapped = true;
      return;
    }
    const wrapped = function (data, opts) {
      const htmlText = extractHtmlTextFromBuffer(data);
      const enhancedOpts = Object.assign({}, opts || {});

      if (htmlText) {
        // Keep raw: true when SheetJS reads an HTML table so it doesn't swap DD/MM dates into US serials!
        if (enhancedOpts.raw === undefined) enhancedOpts.raw = true;
      } else {
        // Preserve Excel cell number format (cell.z) and formatted text (cell.w) for binary workbooks
        if (enhancedOpts.cellNF === undefined) enhancedOpts.cellNF = true;
        if (enhancedOpts.cellText === undefined) enhancedOpts.cellText = true;
      }

      const wb = origRead.call(this, data, enhancedOpts);
      try {
        if (wb && htmlText) {
          Object.defineProperty(wb, '__dfgRawHtmlText', { value: htmlText, configurable: true, enumerable: false });
        }
        if (wb && wb.SheetNames && wb.SheetNames.length > 0) {
          setTimeout(() => {
            if (!wb.__dfgChecked) {
              validateWorkbook(wb, state.lastSourceName || 'Uploaded Excel File');
            }
          }, 30);
        }
      } catch (err) {
        console.warn('[DateFormatGuard] Excel validation skipped:', err);
      }
      return wb;
    };
    wrapped.__dfgWrapped = true;
    try {
      window.XLSX.read = wrapped;
      state.xlsxWrapped = true;
    } catch (_) {}
  }

  function installUniversalHooks() {
    if (state.hooksInstalled || typeof document === 'undefined') return;
    state.hooksInstalled = true;

    document.addEventListener('change', e => {
      const target = e.target;
      if (target && target.tagName === 'INPUT' && target.type === 'file' && target.files && target.files.length > 0) {
        state.lastSourceName = target.files.length === 1
          ? target.files[0].name
          : `${target.files[0].name} (+${target.files.length - 1} more)`;
      }
    }, true);

    document.addEventListener('drop', e => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const files = e.dataTransfer.files;
        state.lastSourceName = files.length === 1
          ? files[0].name
          : `${files[0].name} (+${files.length - 1} more)`;
      }
    }, true);

    // Universal Paste Listener — checks ONLY "Requested Date" and "First Anticipated Date" columns
    document.addEventListener('paste', e => {
      try {
        if (!e.clipboardData) return;
        const plain = e.clipboardData.getData('text/plain') || '';
        const html = e.clipboardData.getData('text/html') || '';
        const payload = (plain && plain.trim()) ? plain : html;
        if (!payload || payload.trim().length < 6) return;

        const active = e.target;
        if (active && active.tagName === 'INPUT' && (active.type === 'password' || active.type === 'email')) {
          return;
        }

        setTimeout(() => {
          validateText(payload, 'Pasted Data');
        }, 40);
      } catch (err) {
        console.warn('[DateFormatGuard] Paste check skipped:', err);
      }
    }, true);

    wrapXlsxRead();
    document.addEventListener('DOMContentLoaded', wrapXlsxRead);
    if (typeof window !== 'undefined') {
      window.addEventListener('load', wrapXlsxRead);
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    installUniversalHooks();
  }

  return {
    isValidDdMmYyyy,
    isExcelDotFormat,
    extractHtmlTextFromBuffer,
    validateWorkbook,
    validateGrid,
    validateText,
    showWarning: reportIssues,
    dismiss,
    resetSessionSuppression,
    installUniversalHooks
  };
});
