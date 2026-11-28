/**
 * openPending.js — Multi-Service Center Open Pending Analyzer & Merger
 *
 * Features:
 * - Dynamic multi-service center upload deck ("Add Service Center" + Branch dropdown)
 * - Drag-and-drop multiple Excel (.xlsx/.xls), CSV, TSV files or paste data per service center
 * - Branch-wise x Service-Type Average Aging matrix (IH, PS, II, DM, CC, CI, SR, Total)
 *   using the exact same Aging formula & color heatmap scale as /reports.html
 * - Product-wise x Service-Type Average Aging breakdown (REF, WM, DTV, AC, IT, Other)
 *   filterable across All Service Centers or any individual uploaded Service Center
 * - Header-to-header unified single-file merge across all Service Centers with Branch & ASC Code
 * - Copy formatted report for email/Excel + Download multi-sheet merged Excel workbook (.xlsx)
 */

(function () {
  'use strict';

  // ═════════════════════════════════════════════════════════════════════════
  // 1. CONSTANTS & MASTER BRANCH DIRECTORY
  // ═════════════════════════════════════════════════════════════════════════
  const STORAGE_KEY = 'gspn_open_pending_multisvc_v2';

  const SERVICE_TYPE_COLS = ['IH', 'PS', 'II', 'DM', 'CC', 'CI', 'SR'];
  const SVC_COUNT_GROUPS = ['IH/PS', 'IIDM', 'CC/CI', 'RH/SR'];
  const PRODUCT_COLS = ['REF', 'WM', 'DTV', 'AC', 'IT', 'Other'];
  const PRODUCT_SUMMARY_ROWS = ['IH/PS', 'IIDM', 'CC/CI', 'RH/SR', 'Total'];

  const DEFAULT_BRANCH_CATALOG = [
    { shortCode: 'GGN', name: 'Gurgaon', code: '9225951', zone: 'India-1' },
    { shortCode: 'LKO', name: 'Lucknow', code: '8200354', zone: 'India-1' },
    { shortCode: 'AMD', name: 'Ahmedabad', code: '4917449', zone: 'India-1' },
    { shortCode: 'GZB', name: 'Ghaziabad', code: '4915414', zone: 'India-1' },
    { shortCode: 'SUR', name: 'Surat', code: '4936933', zone: 'India-2' },
    { shortCode: 'GND', name: 'Gandhinagar', code: '6451772', zone: 'India-2' },
    { shortCode: 'COK', name: 'Cochin', code: '6458704', zone: 'India-2' },
    { shortCode: 'LKO-HHP', name: 'Lucknow-HHP', code: '3871175', zone: 'India-1' },
    { shortCode: 'MRD-HHP', name: 'Moradabad-HHP', code: '4776004', zone: 'India-1' }
  ];

  function getBranchCatalog() {
    if (typeof window !== 'undefined' && Array.isArray(window.GSPN_BRANCHES) && window.GSPN_BRANCHES.length > 0) {
      const codeMap = {
        'Gurgaon': 'GGN',
        'Lucknow': 'LKO',
        'Ahmedabad': 'AMD',
        'Ghaziabad': 'GZB',
        'Surat': 'SUR',
        'Gandhinagar': 'GND',
        'Cochin': 'COK',
        'Lucknow-HHP': 'LKO-HHP',
        'Moradabad-HHP': 'MRD-HHP'
      };
      // Keep GGN, LKO, AMD, GZB, SUR ordering first when possible
      const mapped = window.GSPN_BRANCHES.map(b => ({
        shortCode: codeMap[b.name] || b.name.toUpperCase().slice(0, 7),
        name: b.name,
        code: b.code || b.mscCode || '',
        zone: b.zone || ''
      }));
      const preferredOrder = ['GGN', 'LKO', 'AMD', 'GZB', 'SUR', 'GND', 'COK', 'LKO-HHP', 'MRD-HHP'];
      mapped.sort((a, b) => {
        const ia = preferredOrder.indexOf(a.shortCode);
        const ib = preferredOrder.indexOf(b.shortCode);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
      return mapped;
    }
    return DEFAULT_BRANCH_CATALOG.slice();
  }

  const BRANCH_CATALOG = getBranchCatalog();

  function getBranchMeta(branchKey, customLabel) {
    if (branchKey === 'CUSTOM') {
      const label = String(customLabel || '').trim() || 'Custom Branch';
      return { shortCode: label, name: label, code: '' };
    }
    const found = BRANCH_CATALOG.find(b => b.shortCode === branchKey || b.name === branchKey || b.code === branchKey);
    if (found) return found;
    return { shortCode: branchKey || 'SVC', name: branchKey || 'SVC', code: '' };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 2. STATE
  // ═════════════════════════════════════════════════════════════════════════
  const state = {
    cutoffDateIso: getTodayIso(),
    nextCardId: 1,
    nextFileId: 1,
    cards: [],                 // [{ id, branchKey, customLabel, svcCode, files: [{ id, name, headers, rawObjects, rowCount }] }]
    mergedRecords: [],         // Normalized & evaluated call objects across all service centers
    mergedRawColumns: [],      // Canonical header-to-header merged original columns
    branchMatrixMode: 'avg',   // 'avg' | 'count'
    countReportMode: 'all',    // 'all' | 'd7'
    productMatrixMode: 'avg',  // 'avg' | 'count'
    productBranchScope: 'ALL', // 'ALL' | branchShortCode
    activeTableTab: 'all',     // 'all' | 'critical' | 'highAging'
    filters: {
      search: '',
      branch: 'ALL',
      serviceCode: 'ALL',
      product: 'ALL'
    },
    dialog: {
      open: false,
      editCardId: null,
      branchKey: 'GGN',
      customLabel: '',
      svcCode: '',
      inputMode: 'drop',       // 'drop' | 'paste'
      stagedFiles: []          // [{ id, name, headers, rawObjects, rowCount }]
    },
    rawPreview: {
      title: '',
      subtitle: '',
      records: []
    },
    charts: {
      branchAvg: null,
      branchVolume: null
    }
  };

  // ═════════════════════════════════════════════════════════════════════════
  // 3. PURE DATE, CLASSIFICATION, SLA & HEATMAP HELPERS (Synced with reports.js)
  // ═════════════════════════════════════════════════════════════════════════
  function getTodayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function isoToMidnight(isoStr) {
    if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
      const now = new Date();
      return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    }
    const [y, m, d] = isoStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function parseDateAny(val) {
    if (val === null || val === undefined || val === '') return null;
    if (val instanceof Date) {
      return isNaN(val.getTime()) ? null : new Date(val.getFullYear(), val.getMonth(), val.getDate());
    }
    if (typeof val === 'number' && val > 25000 && val < 80000) {
      // Floor serial number so time-of-day decimal never shifts the calendar date
      const wholeDays = Math.floor(val);
      const utc = (wholeDays - 25569) * 86400 * 1000;
      const dt = new Date(utc);
      return isNaN(dt.getTime()) ? null : new Date(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
    }
    let s = String(val).replace(/\s*\(.*?\)\s*/g, '').trim();
    if (!s || s === '-' || s === '—' || s.startsWith('00.00') || s.startsWith('00/00') || s.startsWith('0000-00')) {
      return null;
    }
    // Numeric Excel serial passed as string (e.g. "46346" or "46346.45")
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const num = parseFloat(s);
      if (num > 25000 && num < 80000) {
        const wholeDays = Math.floor(num);
        const dt = new Date((wholeDays - 25569) * 86400 * 1000);
        if (!isNaN(dt.getTime())) {
          return new Date(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
        }
      }
    }
    if (s.includes(' ')) s = s.split(/\s+/)[0];

    let m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2,4})$/);
    if (m) {
      let part1 = parseInt(m[1], 10);
      let part2 = parseInt(m[2], 10);
      let year = parseInt(m[3], 10);
      if (year < 100) year += 2000;
      let day = part1;
      let month = part2;
      // Safeguard if a US MM/DD/YYYY string appears (e.g. 11/28/2026)
      if (month > 12 && day >= 1 && day <= 12) {
        month = part1;
        day = part2;
      }
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        return new Date(year, month - 1, day);
      }
      return null;
    }

    m = s.match(/^(\d{4})[.\/-](\d{1,2})[.\/-](\d{1,2})$/);
    if (m) {
      const year = parseInt(m[1], 10);
      const month = parseInt(m[2], 10);
      const day = parseInt(m[3], 10);
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        return new Date(year, month - 1, day);
      }
      return null;
    }

    const fallback = new Date(s);
    if (!isNaN(fallback.getTime())) {
      return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
    }
    return null;
  }

  function formatDisplayDate(val) {
    const dt = parseDateAny(val);
    if (!dt) return '';
    const dd = String(dt.getDate()).padStart(2, '0');
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const yyyy = dt.getFullYear();
    return `${dd}.${mm}.${yyyy}`;
  }

  function cleanCallId(val) {
    if (val === null || val === undefined) return '';
    let s = String(val).replace(/\s+/g, ' ').trim();
    s = s.replace(/\s*(Edit|View|Print|Detail|Open|Action)\s*$/i, '').trim();
    const m10 = s.match(/\b(\d{10})\b/);
    if (m10) return m10[1];
    return s;
  }

  function classifyProduct(modelCode, productHint) {
    const m = String(modelCode || '').toUpperCase().trim();
    if (m) {
      if (/^(RT|RR|RS|RF|RB|RL|RA|RH|R[A-Z0-9])/.test(m)) return 'REF';
      if (/^(WA|WW|WD|WF|WT|W[A-Z0-9])/.test(m)) return 'WM';
      if (/^(UA|UE|UN|QA|QE|QN|GQ|U[A-Z0-9]|Q[A-Z0-9])/.test(m)) return 'DTV';
      if (/^(AR|AJ|AC|AM|A[A-Z0-9])/.test(m)) return 'AC';
      if (/^(NP|NT|XE|LH|LC|LS|HG|BE|N[A-Z0-9])/.test(m)) return 'IT';
    }
    const hint = String(productHint || '').toUpperCase().trim();
    if (hint) {
      if (hint === 'REF' || hint.includes('REFRIG')) return 'REF';
      if (hint === 'WM' || hint.includes('WASH')) return 'WM';
      if (hint === 'DTV' || hint === 'TV' || hint === 'AV' || hint.includes('TELEV')) return 'DTV';
      if (hint === 'AC' || hint.includes('AIR COND') || hint === 'RAC') return 'AC';
      if (hint === 'IT' || hint.includes('MONITOR') || hint.includes('LAPTOP') || hint.includes('NOTEBOOK')) return 'IT';
    }
    return 'Other';
  }

  function classifyServiceType(rawServiceType) {
    const raw = String(rawServiceType || '').replace(/\s+/g, ' ').trim();
    const u = raw.toUpperCase();

    if (u === 'IH' || u === 'I/H' || u.includes('IN-HOME') || u.includes('IN HOME')) {
      return { label: raw || 'IN-HOME', code: 'IH', group: 'IH/PS' };
    }
    if (u === 'PS' || u === 'P/S' || u === 'PU' || u === 'P/U' || u.includes('PICK-UP') || u.includes('PICK UP') || u.includes('PICKUP')) {
      return { label: raw || 'PICK-UP SERVICE', code: 'PS', group: 'IH/PS' };
    }
    if (u === 'II' || u === 'I/I' || u.includes('INITIAL INSTALLATION') || u.includes('INSTALLATION')) {
      return { label: raw || 'Initial Installation', code: 'II', group: 'IIDM' };
    }
    if (u === 'DM' || u === 'D/M' || u.includes('DEMONSTRATION') || u.includes('DEMO')) {
      return { label: raw || 'Demonstration', code: 'DM', group: 'IIDM' };
    }
    if (u === 'CC' || u === 'C/C' || u.includes('CUSTOMER CARE') || u.includes('CARE')) {
      return { label: raw || 'Customer Care', code: 'CC', group: 'CC/CI' };
    }
    if (u === 'CI' || u === 'C/I' || u.includes('CARRY IN') || u.includes('CARRY-IN') || u.includes('CARRYIN')) {
      return { label: raw || 'Carry In', code: 'CI', group: 'CC/CI' };
    }
    if (u === 'SR' || u === 'S/R' || u.includes('STOCK REPAIR') || u.includes('STOCK')) {
      return { label: raw || 'Stock Repair', code: 'SR', group: 'RH/SR' };
    }
    if (u === 'RH' || u === 'R/H' || u.includes('RETURN HANDLING') || u.includes('RETURN')) {
      return { label: raw || 'Return Handling', code: 'RH', group: 'RH/SR' };
    }
    return { label: raw || 'Other', code: 'OTHER', group: 'OTHER' };
  }

  /**
   * Exact same heatmap scale as /reports.html (evaluated against 1-decimal display value):
   * - count === 0: '0' in clean green (#00b050)
   * - <= 1.5: Green (#3f7d3c)
   * - 1.5 - 2.0: Amber (#d97706)
   * - > 2.0: Red (#ff0000)
   */
  function getHeatmapStyle(avgVal, count) {
    if (!count || count === 0) {
      return { bg: '#00b050', text: '#ffffff', display: '0', tier: 'zero' };
    }
    const rounded = Math.round(avgVal * 10) / 10;
    const display = rounded.toFixed(1);
    if (rounded <= 1.5) {
      return { bg: '#3f7d3c', text: '#ffffff', display, tier: 'green' };
    }
    if (rounded <= 2.0) {
      return { bg: '#d97706', text: '#ffffff', display, tier: 'amber' };
    }
    return { bg: '#ff0000', text: '#ffffff', display, tier: 'red' };
  }

  function evaluateRecordMetrics(rec, cutoffMidnight) {
    const reqDate = parseDateAny(rec.requestedDate);
    let aging = 0;
    if (reqDate) {
      const diff = Math.floor((cutoffMidnight.getTime() - reqDate.getTime()) / 86400000);
      aging = Math.max(0, diff);
    }

    const firstAntDate = parseDateAny(rec.firstAnticipatedDate);
    const isCritical = Boolean(firstAntDate && firstAntDate.getTime() < cutoffMidnight.getTime());

    let isHighAging = false;
    if (rec.serviceCode === 'II' || rec.serviceCode === 'DM') {
      isHighAging = aging > 2;
    } else if (rec.serviceCode === 'IH' || rec.serviceCode === 'PS') {
      isHighAging = aging > 4;
    } else if (rec.serviceCode === 'SR') {
      isHighAging = aging > 7;
    } else if (rec.serviceCode === 'RH') {
      isHighAging = aging > 20;
    }

    rec.aging = aging;
    rec.isCritical = isCritical;
    rec.isHighAging = isHighAging;
    rec.typeLabel = isCritical && isHighAging
      ? 'Critical · High Aging'
      : (isCritical ? 'Critical' : (isHighAging ? 'High Aging' : 'Normal'));
    return rec;
  }

  function getAgingBucket(aging) {
    if (aging <= 2) return '0–2 Days';
    if (aging <= 7) return '3–7 Days';
    if (aging <= 10) return '8–10 Days';
    if (aging <= 14) return '11–14 Days';
    if (aging <= 30) return '15–30 Days';
    return '30+ Days';
  }

  function escapeStr(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeMergeHeader(h) {
    return String(h || '')
      .replace(/^\uFEFF/, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function mapCanonicalField(rawHeader) {
    const clean = String(rawHeader || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) return '';
    if (clean === 'trackingno' || clean === 'trackingnumber' || clean === 'tracking' || clean === 'serviceorderno' || clean === 'serviceorder' || clean === 'sono') return 'trackingNo';
    if (clean === 'cpcode' || clean === 'asccode') return 'cpCode';
    if (clean === 'cpname' || clean === 'branchname' || clean === 'svc') return 'cpName';
    if (clean === 'ascrefno' || clean === 'ascrefnumber' || clean === 'ascref' || clean === 'ascjobno' || clean === 'jobno') return 'ascRefNo';
    if (clean === 'requesteddate' || clean === 'requestdate' || clean === 'reqdate' || clean === 'created' || clean === 'createddate' || clean === 'creationdate' || clean === 'receiptdate' || clean === 'orderdate' || clean === 'calldate') return 'requestedDate';
    if (clean === 'assigneddate' || clean === 'assigned' || clean === 'ascassigned' || clean === 'assigneddt') return 'assignedDate';
    if (clean === 'servicetype' || clean === 'svctype' || clean === 'calltype' || clean === 'servicetypestatus') return 'serviceType';
    if (clean === 'modelcode' || clean === 'model' || clean === 'modelname' || clean === 'modelno' || clean === 'modelnumber') return 'modelCode';
    if (clean === 'product' || clean === 'productgroup' || clean === 'productcategory' || clean === 'category') return 'productHint';
    if (clean === 'serialno' || clean === 'serial' || clean === 'serialnumber' || clean === 'sr' || clean === 'imei') return 'serialNo';
    if (clean === 'customername' || clean === 'customer' || clean === 'custname' || clean === 'cxname') return 'customerName';
    if (clean === 'firstanticipateddate' || clean === 'anticipateddate' || clean === 'appdate' || clean === 'appointmentdate' || clean === 'promisedate') return 'firstAnticipatedDate';
    if (clean === 'status' || clean === 'callstatus' || clean === 'currentstatus') return 'status';
    if (clean === 'reason' || clean === 'pendingreason' || clean === 'statusreason') return 'reason';
    return '';
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 4. FILE & PASTE PARSERS (Excel / CSV / TSV / HTML)
  // ═════════════════════════════════════════════════════════════════════════
  function parseDelimitedTextToGrid(rawText) {
    if (!rawText || !String(rawText).trim()) return [];
    const text = String(rawText).replace(/^\uFEFF/, '');

    if (/<table[\s>]/i.test(text) && /<tr[\s>]/i.test(text) && typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        const trs = doc.querySelectorAll('table tr');
        if (trs.length > 0) {
          const htmlGrid = [];
          trs.forEach(tr => {
            const cells = [];
            tr.querySelectorAll('th, td').forEach(cell => {
              cells.push((cell.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim());
            });
            if (cells.some(v => v !== '')) htmlGrid.push(cells);
          });
          if (htmlGrid.length > 0) return htmlGrid;
        }
      } catch (e) {}
    }

    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const nonEmptyLines = normalized.split('\n').filter(l => l.trim() !== '');
    if (nonEmptyLines.length === 0) return [];

    const firstLine = nonEmptyLines[0];
    const tabCount = (firstLine.match(/\t/g) || []).length;
    const commaCount = (firstLine.match(/,/g) || []).length;
    const semiCount = (firstLine.match(/;/g) || []).length;
    let delim = '\t';
    if (tabCount > 0) delim = '\t';
    else if (commaCount >= semiCount && commaCount > 0) delim = ',';
    else if (semiCount > 0) delim = ';';

    const rows = [];
    let curRow = [];
    let curCell = '';
    let inQuotes = false;

    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i];
      if (inQuotes) {
        if (ch === '"') {
          if (normalized[i + 1] === '"') {
            curCell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          curCell += ch;
        }
      } else if (ch === '"' && curCell.length === 0) {
        inQuotes = true;
      } else if (ch === delim) {
        curRow.push(curCell.trim());
        curCell = '';
      } else if (ch === '\n') {
        curRow.push(curCell.trim());
        if (curRow.some(v => v !== '')) rows.push(curRow);
        curRow = [];
        curCell = '';
      } else {
        curCell += ch;
      }
    }
    curRow.push(curCell.trim());
    if (curRow.some(v => v !== '')) rows.push(curRow);
    return rows;
  }

  function cleanHeaderCell(val) {
    return String(val !== undefined && val !== null ? val : '')
      .replace(/^\uFEFF/, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatRawCellValue(val, field, headerName) {
    if (val === null || val === undefined || val === '') return '';
    const isDateCol = field === 'requestedDate' || field === 'assignedDate' || field === 'firstAnticipatedDate'
      || /date|created|assigned/i.test(String(headerName || '')) && !/time/i.test(String(headerName || ''));
    if (val instanceof Date) {
      return formatDisplayDate(val);
    }
    if (typeof val === 'number' && isDateCol && val > 25000 && val < 80000) {
      return formatDisplayDate(val);
    }
    return String(val).replace(/\u00A0/g, ' ').trim();
  }

  function parseGridToFilePayload(grid, fileName) {
    if (!Array.isArray(grid) || grid.length === 0) return null;

    // Locate best header row among first 10 rows
    let headerIdx = -1;
    let bestScore = -1;
    const scanLimit = Math.min(grid.length, 10);
    for (let i = 0; i < scanLimit; i++) {
      const row = grid[i];
      if (!Array.isArray(row)) continue;
      let score = 0;
      row.forEach(cell => {
        if (mapCanonicalField(cell)) score++;
      });
      if (score > bestScore && score >= 2) {
        bestScore = score;
        headerIdx = i;
      }
    }
    if (headerIdx === -1) {
      headerIdx = grid.findIndex(r => Array.isArray(r) && r.some(c => String(c || '').trim() !== ''));
    }
    if (headerIdx === -1) return null;

    const rawHeaders1 = grid[headerIdx] || [];
    const nextRow = grid[headerIdx + 1];

    // Detect GSPN 2-row Management Lite / ServiceOrderListbyStatus header format:
    // Row 1: Service Order No. / Created / Assigned / Model / Serial
    // Row 2: Customer Name / City / App Date / Service Type / Status / Reason
    const row1Fields = new Set(rawHeaders1.map(c => mapCanonicalField(c)).filter(Boolean));
    let isTwoRowGspn = false;
    if (Array.isArray(nextRow) && !row1Fields.has('serviceType')) {
      const row2Fields = nextRow.map(c => mapCanonicalField(c)).filter(Boolean);
      const hasSubHeaderSig = row2Fields.includes('serviceType')
        && (row2Fields.includes('customerName') || row2Fields.includes('firstAnticipatedDate') || row2Fields.includes('status') || row2Fields.includes('reason'));
      if (hasSubHeaderSig) {
        isTwoRowGspn = true;
      }
    }

    let maxCols = rawHeaders1.length;
    if (isTwoRowGspn && nextRow.length > maxCols) maxCols = nextRow.length;
    const dataStartRow = isTwoRowGspn ? headerIdx + 2 : headerIdx + 1;
    for (let r = dataStartRow; r < grid.length; r++) {
      if (Array.isArray(grid[r]) && grid[r].length > maxCols) maxCols = grid[r].length;
    }

    const seenCounts = {};
    const registerHeaderName = (h) => {
      const norm = normalizeMergeHeader(h);
      seenCounts[norm] = (seenCounts[norm] || 0) + 1;
      return seenCounts[norm] > 1 ? `${h} (${seenCounts[norm]})` : h;
    };

    if (isTwoRowGspn) {
      const mainCols = [];
      const subCols = [];
      const allHeaderNames = [];

      for (let c = 0; c < maxCols; c++) {
        const h1 = cleanHeaderCell(rawHeaders1[c]);
        const h2 = cleanHeaderCell(nextRow[c]);
        if (h1) {
          const unique1 = registerHeaderName(h1);
          mainCols.push({ idx: c, name: unique1, field: mapCanonicalField(h1) });
          allHeaderNames.push(unique1);
        }
        if (h2 && normalizeMergeHeader(h2) !== normalizeMergeHeader(h1)) {
          const unique2 = registerHeaderName(h2);
          subCols.push({ idx: c, name: unique2, field: mapCanonicalField(h2) });
          allHeaderNames.push(unique2);
        }
      }

      const trackingCol = mainCols.find(c => c.field === 'trackingNo');
      const rawObjects = [];

      for (let r = dataStartRow; r < grid.length; r++) {
        const row = grid[r];
        if (!Array.isArray(row)) continue;

        const rawMap = {};
        const mapped = {};
        let hasMainVal = false;

        mainCols.forEach(col => {
          const rawVal = row[col.idx];
          const str = formatRawCellValue(rawVal, col.field, col.name);
          if (str !== '') hasMainVal = true;
          rawMap[col.name] = str;
          if (col.field && !mapped[col.field] && str !== '') {
            mapped[col.field] = str;
          }
        });

        if (!hasMainVal) continue;

        const trackingNo = cleanCallId(mapped.trackingNo || '');
        const ascRefNo = cleanCallId(mapped.ascRefNo || '') || trackingNo;
        const modelCode = String(mapped.modelCode || '').toUpperCase().trim();
        if (!ascRefNo && !modelCode && !mapped.requestedDate) continue;
        if (/^(total|grand total|tracking no|asc ref|service order)/i.test(ascRefNo)) continue;

        // Pair with sub-row if next row does not start a new Service Order
        const subRow = grid[r + 1];
        if (Array.isArray(subRow)) {
          const nextTrackingCell = trackingCol ? cleanCallId(subRow[trackingCol.idx]) : '';
          const nextLooksLikeNewOrder = /^\d{8,12}$/.test(nextTrackingCell);
          if (!nextLooksLikeNewOrder) {
            let subHasAny = false;
            subCols.forEach(col => {
              const rawVal = subRow[col.idx];
              const str = formatRawCellValue(rawVal, col.field, col.name);
              if (str !== '') subHasAny = true;
              rawMap[col.name] = str;
              if (col.field && !mapped[col.field] && str !== '') {
                mapped[col.field] = str;
              }
            });
            if (subHasAny) {
              r++; // Consume paired sub-row
            }
          }
        }

        const primaryReqDate = mapped.requestedDate || mapped.assignedDate || '';
        rawObjects.push({
          trackingNo: trackingNo || ascRefNo,
          ascRefNo: ascRefNo || trackingNo,
          cpCode: mapped.cpCode || '',
          cpName: mapped.cpName || '',
          requestedDate: formatDisplayDate(primaryReqDate) || primaryReqDate,
          serviceType: mapped.serviceType || '',
          modelCode,
          productHint: mapped.productHint || '',
          serialNo: mapped.serialNo || '',
          customerName: mapped.customerName || '',
          firstAnticipatedDate: formatDisplayDate(mapped.firstAnticipatedDate) || '',
          rawMap
        });
      }

      if (rawObjects.length === 0) return null;
      return {
        id: `file_${state.nextFileId++}`,
        name: fileName || 'Uploaded File',
        headers: allHeaderNames,
        rawObjects,
        rowCount: rawObjects.length
      };
    }

    // Standard 1-row header format
    const headers = [];
    for (let c = 0; c < maxCols; c++) {
      let h = cleanHeaderCell(rawHeaders1[c]);
      if (!h) {
        let hasData = false;
        for (let r = dataStartRow; r < grid.length; r++) {
          if (grid[r] && String(grid[r][c] || '').trim() !== '') {
            hasData = true;
            break;
          }
        }
        if (!hasData) {
          headers.push('');
          continue;
        }
        h = `Column ${c + 1}`;
      }
      headers.push(registerHeaderName(h));
    }

    const activeCols = [];
    headers.forEach((h, idx) => {
      if (h !== '') activeCols.push({ idx, name: h, field: mapCanonicalField(h) });
    });
    if (activeCols.length === 0) return null;

    const rawObjects = [];
    for (let r = dataStartRow; r < grid.length; r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const rawMap = {};
      const mapped = {};
      let hasAnyValue = false;

      activeCols.forEach(col => {
        const val = row[col.idx];
        const str = formatRawCellValue(val, col.field, col.name);
        if (str !== '') hasAnyValue = true;
        rawMap[col.name] = str;
        if (col.field && !mapped[col.field] && str !== '') {
          mapped[col.field] = str;
        }
      });

      if (!hasAnyValue) continue;
      const trackingNo = cleanCallId(mapped.trackingNo || '');
      const ascRefNo = cleanCallId(mapped.ascRefNo || '') || trackingNo;
      const modelCode = String(mapped.modelCode || '').toUpperCase().trim();

      // Skip repeated header lines or summary total lines
      if (!ascRefNo && !modelCode && !mapped.requestedDate && !mapped.assignedDate) continue;
      if (/^(total|grand total|tracking no|asc ref|service order)/i.test(ascRefNo)) continue;

      const primaryReqDate = mapped.requestedDate || mapped.assignedDate || '';
      rawObjects.push({
        trackingNo: trackingNo || ascRefNo,
        ascRefNo: ascRefNo || trackingNo,
        cpCode: mapped.cpCode || '',
        cpName: mapped.cpName || '',
        requestedDate: formatDisplayDate(primaryReqDate) || primaryReqDate,
        serviceType: mapped.serviceType || '',
        modelCode,
        productHint: mapped.productHint || '',
        serialNo: mapped.serialNo || '',
        customerName: mapped.customerName || '',
        firstAnticipatedDate: formatDisplayDate(mapped.firstAnticipatedDate) || '',
        rawMap
      });
    }

    if (rawObjects.length === 0) return null;

    return {
      id: `file_${state.nextFileId++}`,
      name: fileName || 'Uploaded File',
      headers: activeCols.map(c => c.name),
      rawObjects,
      rowCount: rawObjects.length
    };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 5. MERGE ENGINE & ANALYTICS COMPUTATION
  // ═════════════════════════════════════════════════════════════════════════
  function rebuildMergedRecords() {
    const cutoffMidnight = isoToMidnight(state.cutoffDateIso);

    // 1. Build canonical header-to-header column union across ALL files in ALL service centers
    const canonicalCols = [];
    const normToCanonical = {};

    state.cards.forEach(card => {
      card.files.forEach(file => {
        (file.headers || []).forEach(h => {
          const norm = normalizeMergeHeader(h);
          if (!norm) return;
          if (!normToCanonical[norm]) {
            normToCanonical[norm] = h;
            canonicalCols.push(h);
          }
        });
      });
    });
    state.mergedRawColumns = canonicalCols;

    // 2. Flatten & deduplicate per Branch (same ASC Ref No inside the same branch keeps latest)
    const seenPerBranch = new Map();
    const records = [];

    state.cards.forEach(card => {
      const meta = getBranchMeta(card.branchKey, card.customLabel);
      const branchLabel = meta.shortCode;
      const ascCode = (card.svcCode && String(card.svcCode).trim()) || meta.code || '';

      card.files.forEach(file => {
        const fileHeaderToCanonical = {};
        (file.headers || []).forEach(h => {
          const cName = normToCanonical[normalizeMergeHeader(h)];
          if (cName) fileHeaderToCanonical[h] = cName;
        });

        (file.rawObjects || []).forEach((item, idx) => {
          const refKey = item.ascRefNo || item.trackingNo || `ROW_${card.id}_${file.id}_${idx + 1}`;
          const dedupeKey = `${branchLabel}::${refKey}`;

          const svc = classifyServiceType(item.serviceType);
          const product = classifyProduct(item.modelCode, item.productHint);

          const alignedRaw = {};
          canonicalCols.forEach(col => { alignedRaw[col] = ''; });
          Object.keys(item.rawMap || {}).forEach(k => {
            const targetCol = fileHeaderToCanonical[k];
            if (targetCol) alignedRaw[targetCol] = item.rawMap[k];
          });

          const rec = {
            id: dedupeKey,
            cardId: card.id,
            branch: branchLabel,
            branchFullName: meta.name,
            ascCode: ascCode || item.cpCode || '',
            sourceFile: file.name,
            trackingNo: item.trackingNo || refKey,
            ascRefNo: refKey,
            requestedDate: item.requestedDate || '',
            serviceType: svc.label,
            serviceCode: svc.code,
            serviceGroup: svc.group,
            modelCode: item.modelCode || '',
            product,
            serialNo: item.serialNo || '',
            customerName: item.customerName || '',
            firstAnticipatedDate: item.firstAnticipatedDate || '',
            rawAligned: alignedRaw,
            aging: 0,
            isCritical: false,
            isHighAging: false,
            typeLabel: 'Normal'
          };
          evaluateRecordMetrics(rec, cutoffMidnight);

          if (seenPerBranch.has(dedupeKey)) {
            records[seenPerBranch.get(dedupeKey)] = rec;
          } else {
            seenPerBranch.set(dedupeKey, records.length);
            records.push(rec);
          }
        });
      });
    });

    state.mergedRecords = records;
  }

  /**
   * Computes the Multi-Service Center Average Aging Matrix:
   * Rows: Ordered uploaded Service Centers + Overall Total
   * Columns: IH, PS, II, DM, CC, CI, SR, Total
   */
  function computeBranchAverageMatrix(records, orderedBranches) {
    const branchOrder = [];
    const seen = new Set();

    // Follow the order of service center cards first
    (orderedBranches || []).forEach(b => {
      if (b && !seen.has(b)) {
        seen.add(b);
        branchOrder.push(b);
      }
    });
    records.forEach(r => {
      if (r.branch && !seen.has(r.branch)) {
        seen.add(r.branch);
        branchOrder.push(r.branch);
      }
    });

    const stats = {};
    const makeEmptyBucket = () => {
      const obj = { totalSum: 0, totalCount: 0, criticalCount: 0, highAgingCount: 0, cols: {} };
      SERVICE_TYPE_COLS.forEach(c => {
        obj.cols[c] = { sum: 0, count: 0 };
      });
      return obj;
    };

    branchOrder.forEach(b => { stats[b] = makeEmptyBucket(); });
    const grand = makeEmptyBucket();

    records.forEach(r => {
      const bucket = stats[r.branch];
      if (!bucket) return;
      bucket.totalSum += r.aging;
      bucket.totalCount += 1;
      if (r.isCritical) bucket.criticalCount += 1;
      if (r.isHighAging) bucket.highAgingCount += 1;

      grand.totalSum += r.aging;
      grand.totalCount += 1;
      if (r.isCritical) grand.criticalCount += 1;
      if (r.isHighAging) grand.highAgingCount += 1;

      if (bucket.cols[r.serviceCode]) {
        bucket.cols[r.serviceCode].sum += r.aging;
        bucket.cols[r.serviceCode].count += 1;
        grand.cols[r.serviceCode].sum += r.aging;
        grand.cols[r.serviceCode].count += 1;
      }
    });

    const buildRowResult = (label, bkt, isTotalRow) => {
      const cells = {};
      SERVICE_TYPE_COLS.forEach(code => {
        const cnt = bkt.cols[code].count;
        const avg = cnt > 0 ? bkt.cols[code].sum / cnt : 0;
        cells[code] = { avg, count: cnt, style: getHeatmapStyle(avg, cnt) };
      });
      const totAvg = bkt.totalCount > 0 ? bkt.totalSum / bkt.totalCount : 0;
      const total = { avg: totAvg, count: bkt.totalCount, style: getHeatmapStyle(totAvg, bkt.totalCount) };
      return {
        branch: label,
        isTotalRow: Boolean(isTotalRow),
        cells,
        total,
        criticalCount: bkt.criticalCount,
        highAgingCount: bkt.highAgingCount
      };
    };

    const rows = branchOrder
      .filter(b => stats[b].totalCount > 0)
      .map(b => buildRowResult(b, stats[b], false));

    const overallRow = buildRowResult('Overall Total', grand, true);
    return { rows, overallRow };
  }

  /**
   * Computes the Count-Only Open Pending Report by Service Type:
   * Rows: Ordered uploaded Service Centers + Bottom Total row
   * Columns: IH/PS, IIDM, CC/CI, RH/SR, TOTAL
   * Mode: 'all' (All Open Pending Calls) | 'd7' (D+7 Calls where Aging > 7 days)
   */
  function computeServiceTypeCountMatrix(records, orderedBranches, mode) {
    const isD7 = mode === 'd7';
    const branchOrder = [];
    const seen = new Set();

    (orderedBranches || []).forEach(b => {
      if (b && !seen.has(b)) {
        seen.add(b);
        branchOrder.push(b);
      }
    });
    records.forEach(r => {
      if (r.branch && !seen.has(r.branch)) {
        seen.add(r.branch);
        branchOrder.push(r.branch);
      }
    });

    const makeEmpty = () => {
      const obj = { groups: {}, total: 0, other: 0 };
      SVC_COUNT_GROUPS.forEach(g => { obj.groups[g] = 0; });
      return obj;
    };

    const byBranch = {};
    const branchHasAnyCall = {};
    branchOrder.forEach(b => {
      byBranch[b] = makeEmpty();
      branchHasAnyCall[b] = false;
    });
    const grand = makeEmpty();

    records.forEach(r => {
      if (!byBranch[r.branch]) return;
      branchHasAnyCall[r.branch] = true;
      if (isD7 && r.aging <= 7) return;

      const bkt = byBranch[r.branch];
      bkt.total += 1;
      grand.total += 1;

      if (bkt.groups[r.serviceGroup] !== undefined) {
        bkt.groups[r.serviceGroup] += 1;
        grand.groups[r.serviceGroup] += 1;
      } else {
        bkt.other += 1;
        grand.other += 1;
      }
    });

    const rows = branchOrder
      .filter(b => branchHasAnyCall[b])
      .map(b => ({
        branch: b,
        isTotalRow: false,
        groups: byBranch[b].groups,
        total: byBranch[b].total,
        other: byBranch[b].other
      }));

    const totalRow = {
      branch: 'Total',
      isTotalRow: true,
      groups: grand.groups,
      total: grand.total,
      other: grand.other
    };

    return {
      mode: isD7 ? 'd7' : 'all',
      bannerLabel: isD7 ? 'D+7 CALLS' : 'ALL CALLS',
      rows,
      totalRow
    };
  }

  /**
   * Computes Product-Wise x Service-Type Average Aging (matching /reports.html)
   * Rows: IH/PS, IIDM, CC/CI, RH/SR, Total
   * Cols: REF, WM, DTV, AC, IT, Other, Total (true weighted averages)
   */
  function computeProductSummaryMatrix(records) {
    const allCols = [...PRODUCT_COLS, 'Total'];
    const sums = {};
    const counts = {};

    PRODUCT_SUMMARY_ROWS.forEach(rKey => {
      sums[rKey] = {};
      counts[rKey] = {};
      allCols.forEach(pCol => {
        sums[rKey][pCol] = 0;
        counts[rKey][pCol] = 0;
      });
    });

    records.forEach(rec => {
      const p = PRODUCT_COLS.includes(rec.product) ? rec.product : 'Other';
      const g = rec.serviceGroup;
      if (sums[g]) {
        sums[g][p] += rec.aging;
        counts[g][p] += 1;
        sums[g]['Total'] += rec.aging;
        counts[g]['Total'] += 1;
      }
      sums['Total'][p] += rec.aging;
      counts['Total'][p] += 1;
      sums['Total']['Total'] += rec.aging;
      counts['Total']['Total'] += 1;
    });

    const avgMatrix = {};
    PRODUCT_SUMMARY_ROWS.forEach(rKey => {
      avgMatrix[rKey] = {};
      allCols.forEach(pCol => {
        const cnt = counts[rKey][pCol];
        const avg = cnt > 0 ? sums[rKey][pCol] / cnt : 0;
        avgMatrix[rKey][pCol] = { avg, count: cnt, style: getHeatmapStyle(avg, cnt) };
      });
    });

    return { avgMatrix, counts, allCols };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 6. PERSISTENCE (LocalStorage with Graceful Overflow Handling)
  // ═════════════════════════════════════════════════════════════════════════
  function saveToStorage() {
    try {
      const payload = {
        cutoffDateIso: state.cutoffDateIso,
        cards: state.cards.map(c => ({
          id: c.id,
          branchKey: c.branchKey,
          customLabel: c.customLabel || '',
          svcCode: c.svcCode || '',
          files: c.files.map(f => ({
            id: f.id,
            name: f.name,
            headers: f.headers,
            rowCount: f.rowCount,
            rawObjects: f.rawObjects
          }))
        }))
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      // Gracefully keep large multi-branch datasets in memory if quota exceeded
    }
  }

  function hydrateFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.cards)) {
          if (parsed.cutoffDateIso) state.cutoffDateIso = parsed.cutoffDateIso;
          // Only restore branches that actually have uploaded files
          const validCards = parsed.cards
            .filter(c => Array.isArray(c.files) && c.files.length > 0)
            .map(c => ({
              id: c.id || `svc_${state.nextCardId++}`,
              branchKey: c.branchKey || 'GGN',
              customLabel: c.customLabel || '',
              svcCode: c.svcCode || getBranchMeta(c.branchKey || 'GGN', c.customLabel || '').code || '',
              files: c.files
            }));
          state.cards = validCards;
          state.nextCardId = state.cards.length + 10;
          state.nextFileId = state.cards.reduce((acc, c) => acc + c.files.length, 0) + 10;
          rebuildMergedRecords();
          renderAll();
          return;
        }
      }
    } catch (e) {}

    state.cards = [];
    rebuildMergedRecords();
    renderAll();
  }

  function clearAllSession() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    state.cards = [];
    state.mergedRecords = [];
    state.mergedRawColumns = [];
    state.cutoffDateIso = getTodayIso();
    state.productBranchScope = 'ALL';
    state.activeTableTab = 'all';
    state.filters = { search: '', branch: 'ALL', serviceCode: 'ALL', product: 'ALL' };
    renderAll();
    notify('Cleared all service centers and browser storage for this page', 'success');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 7. SERVICE CENTER OPERATIONS & ADD/EDIT DIALOG CONTROLLER
  // ═════════════════════════════════════════════════════════════════════════
  function getNextUnusedBranchKey() {
    const used = new Set(state.cards.map(c => c.branchKey));
    const next = BRANCH_CATALOG.find(b => !used.has(b.shortCode));
    return next ? next.shortCode : 'GGN';
  }

  function addServiceCenterCard(forcedBranchKey, silent, svcCodeOverride, customLabelOverride) {
    const branchKey = forcedBranchKey || getNextUnusedBranchKey();
    const meta = getBranchMeta(branchKey, customLabelOverride || '');
    const card = {
      id: `svc_${state.nextCardId++}`,
      branchKey,
      customLabel: customLabelOverride || '',
      svcCode: (svcCodeOverride !== undefined && svcCodeOverride !== null) ? String(svcCodeOverride).trim() : (meta.code || ''),
      files: []
    };
    state.cards.push(card);
    if (!silent) {
      saveToStorage();
      renderAll();
    }
    return card;
  }

  function removeServiceCenterCard(cardId) {
    const target = state.cards.find(c => c.id === cardId);
    state.cards = state.cards.filter(c => c.id !== cardId);
    rebuildMergedRecords();
    saveToStorage();
    renderAll();
    if (target) {
      const meta = getBranchMeta(target.branchKey, target.customLabel);
      notify(`Removed ${meta.shortCode} from batch`, 'info');
    }
  }

  function evaluateStagedPreviewRecords(branchKey, customLabel, svcCode, files) {
    const cutoffMidnight = isoToMidnight(state.cutoffDateIso);
    const meta = getBranchMeta(branchKey, customLabel);
    const branchLabel = meta.shortCode;
    const seen = new Map();
    const out = [];
    let totalRaw = 0;

    (files || []).forEach(file => {
      (file.rawObjects || []).forEach((item, idx) => {
        totalRaw++;
        const refKey = item.ascRefNo || item.trackingNo || `ROW_${file.id}_${idx + 1}`;
        const dedupeKey = `${branchLabel}::${refKey}`;
        const svc = classifyServiceType(item.serviceType);
        const product = classifyProduct(item.modelCode, item.productHint);
        const rec = {
          id: dedupeKey,
          branch: branchLabel,
          ascCode: svcCode || meta.code || item.cpCode || '',
          sourceFile: file.name,
          trackingNo: item.trackingNo || refKey,
          ascRefNo: refKey,
          requestedDate: item.requestedDate || '',
          serviceType: svc.label,
          serviceCode: svc.code,
          serviceGroup: svc.group,
          modelCode: item.modelCode || '',
          product,
          serialNo: item.serialNo || '',
          customerName: item.customerName || '',
          firstAnticipatedDate: item.firstAnticipatedDate || '',
          aging: 0,
          isCritical: false,
          isHighAging: false,
          typeLabel: 'Normal'
        };
        evaluateRecordMetrics(rec, cutoffMidnight);
        if (seen.has(dedupeKey)) {
          out[seen.get(dedupeKey)] = rec;
        } else {
          seen.set(dedupeKey, out.length);
          out.push(rec);
        }
      });
    });

    return { records: out, totalRaw, duplicatesMerged: Math.max(0, totalRaw - out.length) };
  }

  function populateModalBranchOptions(selectedKey) {
    const sel = document.getElementById('modalBranchSelect');
    if (!sel) return;
    sel.innerHTML = BRANCH_CATALOG.map(b =>
      `<option value="${escapeStr(b.shortCode)}" ${selectedKey === b.shortCode ? 'selected' : ''}>${escapeStr(b.shortCode)} — ${escapeStr(b.name)} (${escapeStr(b.code)})</option>`
    ).join('') + `<option value="CUSTOM" ${selectedKey === 'CUSTOM' ? 'selected' : ''}>Custom / Other Branch...</option>`;
  }

  function openAddSvcDialog(editCardId) {
    const existing = editCardId ? state.cards.find(c => c.id === editCardId) : null;
    if (existing) {
      state.dialog.editCardId = existing.id;
      state.dialog.branchKey = existing.branchKey;
      state.dialog.customLabel = existing.customLabel || '';
      state.dialog.svcCode = existing.svcCode || getBranchMeta(existing.branchKey, existing.customLabel).code || '';
      state.dialog.stagedFiles = existing.files.map(f => ({
        id: f.id,
        name: f.name,
        headers: f.headers.slice(),
        rowCount: f.rowCount,
        rawObjects: f.rawObjects.slice()
      }));
    } else {
      const nextBranch = getNextUnusedBranchKey();
      const meta = getBranchMeta(nextBranch, '');
      state.dialog.editCardId = null;
      state.dialog.branchKey = nextBranch;
      state.dialog.customLabel = '';
      state.dialog.svcCode = meta.code || '';
      state.dialog.stagedFiles = [];
    }

    state.dialog.inputMode = 'drop';
    state.dialog.open = true;

    populateModalBranchOptions(state.dialog.branchKey);

    const customInp = document.getElementById('modalCustomBranchInput');
    const codeInp = document.getElementById('modalSvcCodeInput');
    const pasteTa = document.getElementById('modalPasteTextarea');
    if (customInp) customInp.value = state.dialog.customLabel;
    if (codeInp) codeInp.value = state.dialog.svcCode;
    if (pasteTa) pasteTa.value = '';

    setText('addSvcDialogTitle', existing ? 'Edit Service Center Files' : 'Add Service Center');
    setText('addSvcDialogSubtitle', existing
      ? 'Drop additional files, paste rows, or remove existing files for this branch'
      : 'Select a branch and drag & drop multiple Excel/CSV files or paste table rows');
    setText('modalBtnCommitLabel', existing ? 'Save Service Center' : 'Add Service Center');

    renderAddSvcDialogState();

    const modal = document.getElementById('addSvcDialogModal');
    if (modal) modal.classList.remove('hidden');
  }

  function closeAddSvcDialog() {
    state.dialog.open = false;
    const modal = document.getElementById('addSvcDialogModal');
    if (modal) modal.classList.add('hidden');
  }

  function renderAddSvcDialogState() {
    const meta = getBranchMeta(state.dialog.branchKey, state.dialog.customLabel);
    const customInp = document.getElementById('modalCustomBranchInput');
    if (customInp) customInp.classList.toggle('hidden', state.dialog.branchKey !== 'CUSTOM');

    setText('modalDropBranchHint', meta.shortCode);

    // Input mode tabs
    const isDrop = state.dialog.inputMode === 'drop';
    const tabDrop = document.getElementById('modalTabDrop');
    const tabPaste = document.getElementById('modalTabPaste');
    const panelDrop = document.getElementById('modalPanelDrop');
    const panelPaste = document.getElementById('modalPanelPaste');
    if (tabDrop) {
      tabDrop.className = isDrop
        ? 'px-3.5 py-1.5 rounded-md text-xs font-semibold bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3.5 py-1.5 rounded-md text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (tabPaste) {
      tabPaste.className = !isDrop
        ? 'px-3.5 py-1.5 rounded-md text-xs font-semibold bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3.5 py-1.5 rounded-md text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (panelDrop) panelDrop.classList.toggle('hidden', !isDrop);
    if (panelPaste) panelPaste.classList.toggle('hidden', isDrop);

    // Staged files list (Right-hand horizontal panel)
    const staged = state.dialog.stagedFiles;
    const emptyState = document.getElementById('modalStagedEmptyState');
    const wrap = document.getElementById('modalStagedFilesWrap');
    const listEl = document.getElementById('modalStagedFilesList');
    const clearBtn = document.getElementById('modalBtnClearStaged');

    if (emptyState) emptyState.classList.toggle('hidden', staged.length > 0);
    if (wrap) wrap.classList.toggle('hidden', staged.length === 0);
    if (clearBtn) clearBtn.classList.toggle('hidden', staged.length === 0);
    setText('modalStagedCountLabel', `${staged.length} file${staged.length !== 1 ? 's' : ''} staged`);

    if (listEl) {
      listEl.innerHTML = staged.map(f => `
        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs">
          <div class="min-w-0 truncate flex items-center gap-2">
            <svg class="w-4 h-4 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            <span class="font-semibold text-slate-800 truncate" title="${escapeStr(f.name)}">${escapeStr(f.name)}</span>
            <span class="text-slate-500 font-mono tabular-nums shrink-0">${f.rowCount.toLocaleString()} rows</span>
          </div>
          <button
            type="button"
            data-remove-staged="${escapeStr(f.id)}"
            class="btn-remove-staged text-slate-400 hover:text-rose-600 font-bold px-1.5 py-0.5 rounded hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
            title="Remove staged file"
            aria-label="Remove staged file"
          >✕</button>
        </div>
      `).join('');
    }

    // Validation summary bar
    const preview = evaluateStagedPreviewRecords(
      state.dialog.branchKey,
      state.dialog.customLabel,
      state.dialog.svcCode,
      staged
    );
    const valBar = document.getElementById('modalValidationBar');
    const valIcon = document.getElementById('modalValidationIcon');
    const valText = document.getElementById('modalValidationText');
    const valStats = document.getElementById('modalValidationStats');
    const pasteTa = document.getElementById('modalPasteTextarea');
    const hasPasteText = !!(pasteTa && pasteTa.value && pasteTa.value.trim().length > 0);

    if (valBar) {
      if (staged.length > 0) {
        const avg = preview.records.length > 0
          ? (preview.records.reduce((s, r) => s + r.aging, 0) / preview.records.length).toFixed(1)
          : '0.0';
        const crit = preview.records.filter(r => r.isCritical).length;
        valBar.className = 'mt-3 px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-900 text-xs flex flex-col gap-1';
        if (valIcon) valIcon.textContent = '✓';
        if (valText) {
          const dupNote = preview.duplicatesMerged > 0 ? ` · ${preview.duplicatesMerged} dup merged` : '';
          valText.textContent = `${meta.shortCode}: ${preview.records.length.toLocaleString()} unique calls (${staged.length} file${staged.length !== 1 ? 's' : ''}${dupNote})`;
        }
        if (valStats) valStats.textContent = `Avg ${avg}d${crit > 0 ? ` · ${crit} critical` : ''}`;
      } else {
        valBar.classList.add('hidden');
      }
    }

    // Check if adding to an existing branch
    const footerHint = document.getElementById('modalFooterHint');
    if (footerHint) {
      if (!state.dialog.editCardId) {
        const dupBranch = state.cards.find(c =>
          getBranchMeta(c.branchKey, c.customLabel).shortCode.toLowerCase() === meta.shortCode.toLowerCase()
        );
        footerHint.textContent = dupBranch
          ? `${meta.shortCode} is already in your list — staged files will be merged into ${meta.shortCode}.`
          : 'Duplicate calls inside the same branch are merged automatically by ASC Ref. No.';
      } else {
        footerHint.textContent = 'Changes update all Average Aging tables and the merged export immediately.';
      }
    }

    const btnPreview = document.getElementById('modalBtnPreviewRaw');
    const btnCommit = document.getElementById('modalBtnCommitSvc');
    if (btnPreview) btnPreview.disabled = preview.records.length === 0;
    if (btnCommit) btnCommit.disabled = staged.length === 0 && !hasPasteText;
  }

  async function stageFilesInDialog(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return 0;

    let addedFiles = 0;
    let addedRows = 0;

    for (const file of files) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      let grid = [];

      try {
        if ((ext === 'xlsx' || ext === 'xls') && typeof XLSX !== 'undefined') {
          const buf = await file.arrayBuffer();
          // Use raw: true + cellDates: false so Excel date serials stay exact numbers (no US MM/DD/YY distortion)
          const wb = XLSX.read(buf, { type: 'array', cellDates: false });
          const firstSheet = wb.SheetNames && wb.SheetNames[0];
          if (firstSheet) {
            grid = XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { header: 1, defval: '', raw: true });
          }
          if (!grid || grid.length <= 1) {
            const fallbackText = await file.text();
            grid = parseDelimitedTextToGrid(fallbackText);
          }
        } else {
          const text = await file.text();
          grid = parseDelimitedTextToGrid(text);
        }
      } catch (err) {
        console.error('[OpenPending Dialog Upload]', file.name, err);
      }

      const payload = parseGridToFilePayload(grid, file.name);
      if (payload) {
        state.dialog.stagedFiles.push(payload);
        addedFiles++;
        addedRows += payload.rowCount;
      }
    }

    if (addedFiles === 0) {
      notify('No valid service-order rows found in dropped file(s)', 'error');
      return 0;
    }

    renderAddSvcDialogState();
    notify(`Staged ${addedRows.toLocaleString()} rows from ${addedFiles} file${addedFiles > 1 ? 's' : ''}`, 'success');
    return addedFiles;
  }

  function stagePastedTextInDialog(rawText, silent) {
    if (!rawText || !rawText.trim()) {
      if (!silent) notify('Please paste tabular rows first', 'error');
      return false;
    }
    const grid = parseDelimitedTextToGrid(rawText);
    const label = `Pasted Batch ${state.dialog.stagedFiles.length + 1}`;
    const payload = parseGridToFilePayload(grid, label);
    if (!payload) {
      if (!silent) notify('Could not recognize valid call rows in pasted text', 'error');
      return false;
    }

    state.dialog.stagedFiles.push(payload);
    const pasteTa = document.getElementById('modalPasteTextarea');
    if (pasteTa) pasteTa.value = '';
    renderAddSvcDialogState();
    if (!silent) notify(`Staged ${payload.rowCount.toLocaleString()} pasted rows`, 'success');
    return true;
  }

  function commitAddSvcDialog() {
    // Auto-stage any un-staged pasted text if present
    const pasteTa = document.getElementById('modalPasteTextarea');
    if (pasteTa && pasteTa.value && pasteTa.value.trim()) {
      const ok = stagePastedTextInDialog(pasteTa.value, true);
      if (!ok && state.dialog.stagedFiles.length === 0) {
        notify('Could not parse pasted text — check headers and rows', 'error');
        return false;
      }
    }

    if (state.dialog.branchKey === 'CUSTOM' && !String(state.dialog.customLabel || '').trim()) {
      notify('Please enter a custom branch code/name', 'error');
      const customInp = document.getElementById('modalCustomBranchInput');
      if (customInp) customInp.focus();
      return false;
    }

    if (state.dialog.stagedFiles.length === 0) {
      notify('Drop at least one Excel/CSV file or paste rows before adding', 'error');
      return false;
    }

    const meta = getBranchMeta(state.dialog.branchKey, state.dialog.customLabel);
    const cleanCode = String(state.dialog.svcCode || '').trim() || meta.code || '';

    if (state.dialog.editCardId) {
      const card = state.cards.find(c => c.id === state.dialog.editCardId);
      if (card) {
        card.branchKey = state.dialog.branchKey;
        card.customLabel = state.dialog.customLabel;
        card.svcCode = cleanCode;
        card.files = state.dialog.stagedFiles.slice();
      }
      rebuildMergedRecords();
      saveToStorage();
      closeAddSvcDialog();
      renderAll();
      notify(`Updated ${meta.shortCode} (${state.dialog.stagedFiles.length} file${state.dialog.stagedFiles.length !== 1 ? 's' : ''})`, 'success');
      return true;
    }

    // Check if branch already exists -> merge files smoothly into existing branch
    const existingSame = state.cards.find(c =>
      getBranchMeta(c.branchKey, c.customLabel).shortCode.toLowerCase() === meta.shortCode.toLowerCase()
    );
    if (existingSame) {
      existingSame.files.push(...state.dialog.stagedFiles);
      if (cleanCode) existingSame.svcCode = cleanCode;
      rebuildMergedRecords();
      saveToStorage();
      closeAddSvcDialog();
      renderAll();
      notify(`Merged ${state.dialog.stagedFiles.length} file${state.dialog.stagedFiles.length !== 1 ? 's' : ''} into ${meta.shortCode}`, 'success');
      return true;
    }

    state.cards.push({
      id: `svc_${state.nextCardId++}`,
      branchKey: state.dialog.branchKey,
      customLabel: state.dialog.customLabel,
      svcCode: cleanCode,
      files: state.dialog.stagedFiles.slice()
    });

    rebuildMergedRecords();
    saveToStorage();
    closeAddSvcDialog();
    renderAll();
    notify(`Added ${meta.shortCode} (${state.dialog.stagedFiles.length} file${state.dialog.stagedFiles.length !== 1 ? 's' : ''})`, 'success');
    return true;
  }

  // ── Raw Records Preview Modal ─────────────────────────────────────────────
  function openRawPreview(title, subtitle, records) {
    state.rawPreview = {
      title: title || 'Raw Records Preview',
      subtitle: subtitle || '',
      records: Array.isArray(records) ? records : []
    };
    setText('rawPreviewTitle', state.rawPreview.title);
    setText('rawPreviewSubtitle', state.rawPreview.subtitle);
    const searchEl = document.getElementById('rawPreviewSearch');
    if (searchEl) searchEl.value = '';
    renderRawPreviewBody('');
    const modal = document.getElementById('rawPreviewModal');
    if (modal) modal.classList.remove('hidden');
  }

  function closeRawPreview() {
    const modal = document.getElementById('rawPreviewModal');
    if (modal) modal.classList.add('hidden');
  }

  function renderRawPreviewBody(query) {
    const tbody = document.getElementById('rawPreviewBody');
    if (!tbody) return;
    const q = String(query || '').trim().toLowerCase();
    const list = q
      ? state.rawPreview.records.filter(r =>
          [r.branch, r.ascRefNo, r.modelCode, r.serialNo, r.customerName, r.serviceType, r.sourceFile]
            .join(' ').toLowerCase().includes(q)
        )
      : state.rawPreview.records;

    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="13" class="text-center py-8 text-slate-500 text-xs">No matching records found.</td></tr>';
      return;
    }

    const limit = Math.min(list.length, 600);
    let html = '';
    for (let i = 0; i < limit; i++) {
      const r = list[i];
      const typeClass = r.isCritical
        ? 'text-rose-700 font-semibold'
        : (r.isHighAging ? 'text-amber-700 font-semibold' : 'text-slate-500');
      const agingClass = r.aging > 7
        ? 'text-rose-700 font-bold'
        : (r.aging > 2 ? 'text-amber-700 font-semibold' : 'text-emerald-700 font-semibold');

      html += `<tr>
        <td class="font-mono text-xs text-slate-400 tabular-nums">${i + 1}</td>
        <td class="font-bold text-[#0f2e59]">${escapeStr(r.branch)}</td>
        <td class="${typeClass}">${escapeStr(r.typeLabel)}</td>
        <td class="font-mono font-semibold text-slate-900 tabular-nums">${escapeStr(r.ascRefNo)}</td>
        <td class="font-mono tabular-nums text-slate-700">${escapeStr(r.requestedDate || '—')}</td>
        <td class="text-slate-800">${escapeStr(r.serviceType)}</td>
        <td class="text-right font-mono tabular-nums ${agingClass}">${r.aging}</td>
        <td class="font-semibold text-slate-700">${escapeStr(r.product)}</td>
        <td class="font-mono text-xs text-slate-800">${escapeStr(r.modelCode || '—')}</td>
        <td class="font-mono text-xs text-slate-600">${escapeStr(r.serialNo || '—')}</td>
        <td class="text-slate-800 max-w-[200px] truncate" title="${escapeStr(r.customerName)}">${escapeStr(r.customerName || '—')}</td>
        <td class="font-mono tabular-nums ${r.isCritical ? 'text-rose-700 font-semibold' : 'text-slate-700'}">${escapeStr(r.firstAnticipatedDate || '—')}</td>
        <td class="text-xs text-slate-500 max-w-[160px] truncate" title="${escapeStr(r.sourceFile)}">${escapeStr(r.sourceFile || '—')}</td>
      </tr>`;
    }
    if (list.length > limit) {
      html += `<tr><td colspan="13" class="text-center py-3 text-xs font-semibold text-slate-500 bg-slate-50">Showing first ${limit.toLocaleString()} of ${list.length.toLocaleString()} rows</td></tr>`;
    }
    tbody.innerHTML = html;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 8. RENDERING ENGINE
  // ═════════════════════════════════════════════════════════════════════════
  function renderAll() {
    const cutoffEl = document.getElementById('cutoffDateInput');
    if (cutoffEl) cutoffEl.value = state.cutoffDateIso;

    renderServiceCenterList();

    const hasData = state.mergedRecords.length > 0;
    const reportWorkspace = document.getElementById('reportWorkspace');
    const btnHeaderCopy = document.getElementById('btnHeaderCopyReport');
    const btnHeaderDownload = document.getElementById('btnHeaderDownloadMerged');
    const btnDeckCopy = document.getElementById('btnDeckCopyReport');
    const btnDeckDownload = document.getElementById('btnDeckDownloadMerged');

    if (reportWorkspace) reportWorkspace.classList.toggle('hidden', !hasData);
    if (btnHeaderCopy) btnHeaderCopy.disabled = !hasData;
    if (btnHeaderDownload) btnHeaderDownload.disabled = !hasData;
    if (btnDeckCopy) btnDeckCopy.disabled = !hasData;
    if (btnDeckDownload) btnDeckDownload.disabled = !hasData;

    const totalFiles = state.cards.reduce((sum, c) => sum + c.files.length, 0);
    setText(
      'svcCountSummary',
      state.cards.length === 0
        ? '0 branches added'
        : `${state.cards.length} branch${state.cards.length !== 1 ? 'es' : ''} · ${totalFiles} file${totalFiles !== 1 ? 's' : ''} · ${state.mergedRecords.length.toLocaleString()} calls`
    );

    const metaLine = document.getElementById('workspaceMetaLine');
    if (metaLine) {
      if (!hasData) {
        metaLine.textContent = 'Click Add Service Center to drop multiple Excel/CSV files per branch, analyze Average Aging, copy report, and download the merged file';
      } else {
        const activeBranches = new Set(state.mergedRecords.map(r => r.branch)).size;
        metaLine.textContent = `${state.mergedRecords.length.toLocaleString()} merged calls · ${activeBranches} active service center${activeBranches !== 1 ? 's' : ''} · ${totalFiles} file${totalFiles !== 1 ? 's' : ''} · Cutoff ${formatDisplayDate(state.cutoffDateIso)}`;
      }
    }

    if (!hasData) return;

    renderKpis();
    renderBranchAverageTable();
    renderAgingBuckets();
    renderServiceTypeCountTable();
    syncBranchSelectors();
    renderProductSummaryTable();
    renderCharts();
    renderMergedTable();
  }

  function renderServiceCenterList() {
    const container = document.getElementById('svcRowsContainer');
    if (!container) return;

    if (state.cards.length === 0) {
      container.innerHTML = `
        <div id="svcEmptyState" class="py-10 px-4 text-center border-2 border-dashed border-slate-200 rounded-xl bg-slate-50/60">
          <div class="w-11 h-11 rounded-xl bg-slate-100 text-[#0f2e59] flex items-center justify-center mx-auto mb-3">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
          </div>
          <h3 class="font-display text-base font-bold text-slate-900">No Service Centers Added Yet</h3>
          <p class="text-xs text-slate-500 max-w-lg mx-auto mt-1 mb-4">
            Click Add Service Center to pick a branch from the dropdown and drag &amp; drop multiple Excel, CSV, or TSV files (or paste rows). Reports and merged exports update automatically.
          </p>
          <button
            type="button"
            id="btnEmptyAddSvc"
            class="btn-open-add-svc inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#0f2e59] hover:bg-[#163d6e] text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M12 4v16m8-8H4" />
            </svg>
            <span>Add Service Center</span>
          </button>
        </div>
      `;
      return;
    }

    container.innerHTML = state.cards.map((card, index) => {
      const meta = getBranchMeta(card.branchKey, card.customLabel);
      const ascCode = (card.svcCode && String(card.svcCode).trim()) || meta.code || '';
      const cardRecords = state.mergedRecords.filter(r => r.cardId === card.id);
      const avg = cardRecords.length > 0
        ? (cardRecords.reduce((s, r) => s + r.aging, 0) / cardRecords.length).toFixed(1)
        : '0.0';
      const crit = cardRecords.filter(r => r.isCritical).length;
      const fileNamesTitle = card.files.map(f => `${f.name} (${f.rowCount})`).join(', ');

      return `
        <div class="svc-row-enter flex items-center gap-2.5" data-svc-row="${escapeStr(card.id)}">
          <div class="flex-1 flex flex-col md:flex-row md:items-center justify-between gap-3 px-4 py-3 bg-slate-50/80 hover:bg-slate-100/70 border border-slate-200 rounded-xl transition-colors">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-8 h-8 rounded-lg bg-[#0f2e59] text-white flex items-center justify-center font-mono font-bold text-xs tabular-nums shrink-0">
                ${index + 1}
              </div>
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span class="font-display font-bold text-slate-900">${escapeStr(meta.shortCode)}</span>
                  ${meta.name && meta.name !== meta.shortCode ? `<span class="text-xs text-slate-500">· ${escapeStr(meta.name)}</span>` : ''}
                  ${ascCode ? `<span class="text-xs font-mono text-slate-600 tabular-nums">· ${escapeStr(ascCode)}</span>` : ''}
                </div>
                <div class="text-xs text-slate-500 mt-0.5 tabular-nums truncate" title="${escapeStr(fileNamesTitle)}">
                  ${card.files.length} file${card.files.length !== 1 ? 's' : ''} · ${cardRecords.length.toLocaleString()} calls · Avg <span class="font-mono font-semibold text-slate-700">${avg}d</span>${crit > 0 ? ` · <span class="text-rose-700 font-semibold">${crit} critical</span>` : ''}
                </div>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                data-edit-card="${escapeStr(card.id)}"
                class="btn-edit-card inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
              >
                <svg class="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                </svg>
                <span>Edit / Add Files</span>
              </button>

              <button
                type="button"
                data-preview-card="${escapeStr(card.id)}"
                class="btn-preview-card inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
              >
                <svg class="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
                <span>Preview Raw</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            data-remove-card="${escapeStr(card.id)}"
            class="btn-remove-card w-9 h-9 rounded-full border border-slate-300 hover:border-rose-500 bg-white hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            title="Remove ${escapeStr(meta.shortCode)}"
            aria-label="Remove ${escapeStr(meta.shortCode)}"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      `;
    }).join('');
  }

  function renderKpis() {
    const total = state.mergedRecords.length;
    const fresh = state.mergedRecords.filter(r => r.aging <= 2).length;
    const critical = state.mergedRecords.filter(r => r.isCritical).length;
    const highAging = state.mergedRecords.filter(r => r.isHighAging).length;
    const sumAging = state.mergedRecords.reduce((s, r) => s + r.aging, 0);
    const maxAging = state.mergedRecords.reduce((m, r) => Math.max(m, r.aging), 0);
    const avgAging = total > 0 ? (sumAging / total).toFixed(1) : '0.0';
    const activeBranches = new Set(state.mergedRecords.map(r => r.branch)).size;

    const freshPct = total > 0 ? ((fresh / total) * 100).toFixed(1) : '0.0';
    const critPct = total > 0 ? ((critical / total) * 100).toFixed(1) : '0.0';
    const highPct = total > 0 ? ((highAging / total) * 100).toFixed(1) : '0.0';

    setText('kpiTotalCalls', total.toLocaleString());
    setText('kpiBranchesCount', `${activeBranches} center${activeBranches !== 1 ? 's' : ''}`);
    setText('kpiFreshMeta', `${fresh.toLocaleString()} fresh (≤2d · ${freshPct}%)`);
    const freshBar = document.getElementById('kpiFreshBar');
    if (freshBar) freshBar.style.width = `${freshPct}%`;

    setText('kpiOverallAvgAging', avgAging);
    setText('kpiMaxAging', `Max ${maxAging}d`);

    setText('kpiCriticalCalls', critical.toLocaleString());
    setText('kpiCriticalPct', `${critPct}%`);

    setText('kpiHighAgingCalls', highAging.toLocaleString());
    setText('kpiHighAgingPct', `${highPct}%`);
  }

  function getOrderedCardBranches() {
    return state.cards.map(c => getBranchMeta(c.branchKey, c.customLabel).shortCode);
  }

  function renderBranchAverageTable() {
    const tbody = document.getElementById('branchAvgAgingBody');
    const btnAvg = document.getElementById('btnBranchMatrixAvg');
    const btnCnt = document.getElementById('btnBranchMatrixCount');
    if (!tbody) return;

    const isAvg = state.branchMatrixMode === 'avg';
    if (btnAvg) {
      btnAvg.className = isAvg
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (btnCnt) {
      btnCnt.className = !isAvg
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }

    const { rows, overallRow } = computeBranchAverageMatrix(state.mergedRecords, getOrderedCardBranches());
    const allRows = rows.length > 1 ? [...rows, overallRow] : rows;

    // Update top-left header text
    const thFirst = document.querySelector('#branchAvgAgingTable thead th:first-child');
    if (thFirst) thFirst.textContent = isAvg ? 'Average Aging' : 'Call Counts';

    tbody.innerHTML = allRows.map(row => {
      const colsHtml = SERVICE_TYPE_COLS.map(code => {
        const cell = row.cells[code];
        if (isAvg) {
          return `<td style="background-color:${cell.style.bg};color:${cell.style.text};font-weight:700;" title="${escapeStr(row.branch)} · ${code}: ${cell.count} call(s), avg ${cell.avg.toFixed(2)} days">${cell.style.display}</td>`;
        }
        return `<td style="background-color:${cell.count > 0 ? '#ffffff' : '#f8fafc'};color:${cell.count > 0 ? '#0f172a' : '#94a3b8'};font-weight:${cell.count > 0 ? '700' : '400'};">${cell.count}</td>`;
      }).join('');

      const totCell = isAvg
        ? `<td style="background-color:${row.total.style.bg};color:${row.total.style.text};font-weight:800;" title="${escapeStr(row.branch)} Total: ${row.total.count} call(s), avg ${row.total.avg.toFixed(2)} days">${row.total.style.display}</td>`
        : `<td style="background-color:#eff6ff;color:#0f2e59;font-weight:800;">${row.total.count}</td>`;

      return `<tr class="${row.isTotalRow ? 'total-summary-row' : ''}">
        <td class="branch-label-cell">${escapeStr(row.branch)}</td>
        ${colsHtml}
        ${totCell}
      </tr>`;
    }).join('');
  }

  function renderAgingBuckets() {
    const strip = document.getElementById('agingBucketsStrip');
    if (!strip) return;
    const buckets = [
      { key: '0–2 Days', accent: 'text-emerald-700' },
      { key: '3–7 Days', accent: 'text-amber-700' },
      { key: '8–10 Days', accent: 'text-orange-700' },
      { key: '11–14 Days', accent: 'text-rose-700' },
      { key: '15–30 Days', accent: 'text-red-700' },
      { key: '30+ Days', accent: 'text-red-900' }
    ];
    const counts = {};
    buckets.forEach(b => { counts[b.key] = 0; });
    state.mergedRecords.forEach(r => {
      counts[getAgingBucket(r.aging)] += 1;
    });
    const total = state.mergedRecords.length || 1;

    strip.innerHTML = buckets.map(b => {
      const c = counts[b.key];
      const pct = ((c / total) * 100).toFixed(0);
      return `<div class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 flex items-center justify-between">
        <div>
          <div class="text-[11px] font-semibold text-slate-500">${b.key}</div>
          <div class="font-display text-lg font-bold tabular-nums ${b.accent}">${c}</div>
        </div>
        <span class="text-[11px] font-mono text-slate-500 tabular-nums">${pct}%</span>
      </div>`;
    }).join('');
  }

  function syncBranchSelectors() {
    const activeBranches = [];
    const seen = new Set();
    getOrderedCardBranches().forEach(b => {
      if (state.mergedRecords.some(r => r.branch === b) && !seen.has(b)) {
        seen.add(b);
        activeBranches.push(b);
      }
    });

    const scopeSel = document.getElementById('productBranchScopeSelect');
    if (scopeSel) {
      if (state.productBranchScope !== 'ALL' && !seen.has(state.productBranchScope)) {
        state.productBranchScope = 'ALL';
      }
      scopeSel.innerHTML = '<option value="ALL">All Service Centers Combined</option>' +
        activeBranches.map(b => `<option value="${escapeStr(b)}" ${state.productBranchScope === b ? 'selected' : ''}>${escapeStr(b)}</option>`).join('');
    }

    const filterBranchSel = document.getElementById('filterBranchSelect');
    if (filterBranchSel) {
      if (state.filters.branch !== 'ALL' && !seen.has(state.filters.branch)) {
        state.filters.branch = 'ALL';
      }
      filterBranchSel.innerHTML = '<option value="ALL">All Branches</option>' +
        activeBranches.map(b => `<option value="${escapeStr(b)}" ${state.filters.branch === b ? 'selected' : ''}>${escapeStr(b)}</option>`).join('');
    }
  }

  function renderServiceTypeCountTable() {
    const tbody = document.getElementById('svcCountReportBody');
    const bannerEl = document.getElementById('svcCountBannerTitle');
    const btnAll = document.getElementById('btnCountReportAll');
    const btnD7 = document.getElementById('btnCountReportD7');
    if (!tbody) return;

    const allTotal = state.mergedRecords.length;
    const d7Total = state.mergedRecords.filter(r => r.aging > 7).length;
    setText('countModeAllBadge', allTotal.toLocaleString());
    setText('countModeD7Badge', d7Total.toLocaleString());

    const isD7 = state.countReportMode === 'd7';
    if (btnAll) {
      btnAll.className = !isD7
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (btnD7) {
      btnD7.className = isD7
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }

    const matrix = computeServiceTypeCountMatrix(state.mergedRecords, getOrderedCardBranches(), state.countReportMode);
    if (bannerEl) bannerEl.textContent = matrix.bannerLabel;

    const renderRow = (row) => {
      const cellsHtml = SVC_COUNT_GROUPS.map(g => {
        const val = row.groups[g] || 0;
        return `<td class="count-data-cell">${val}</td>`;
      }).join('');
      const otherTitle = row.other > 0 ? ` title="Includes ${row.other} unclassified call(s)"` : '';
      return `<tr class="${row.isTotalRow ? 'grand-total-row' : ''}">
        <td class="peach-branch-cell">${escapeStr(row.branch)}</td>
        ${cellsHtml}
        <td class="count-total-cell"${otherTitle}>${row.total}</td>
      </tr>`;
    };

    const allRowsHtml = matrix.rows.map(renderRow).join('') + renderRow(matrix.totalRow);
    tbody.innerHTML = allRowsHtml;
  }

  function renderProductSummaryTable() {
    const tbody = document.getElementById('productAvgAgingBody');
    const sub = document.getElementById('productMatrixSubtitle');
    const cornerTh = document.getElementById('productMatrixCornerHeader');
    const btnAvg = document.getElementById('btnProductMatrixAvg');
    const btnCnt = document.getElementById('btnProductMatrixCount');
    if (!tbody) return;

    const isAvg = state.productMatrixMode === 'avg';
    if (btnAvg) {
      btnAvg.className = isAvg
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (btnCnt) {
      btnCnt.className = !isAvg
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
    if (cornerTh) cornerTh.textContent = isAvg ? 'Average Aging' : 'Call Counts';

    const scopedRecords = state.productBranchScope === 'ALL'
      ? state.mergedRecords
      : state.mergedRecords.filter(r => r.branch === state.productBranchScope);

    if (sub) {
      sub.textContent = state.productBranchScope === 'ALL'
        ? `Combined across all uploaded service centers (${scopedRecords.length.toLocaleString()} calls) · REF · WM · DTV · AC · IT · Other · Total`
        : `Service Center: ${state.productBranchScope} (${scopedRecords.length.toLocaleString()} calls) · REF · WM · DTV · AC · IT · Other · Total`;
    }

    const { avgMatrix, allCols } = computeProductSummaryMatrix(scopedRecords);
    tbody.innerHTML = PRODUCT_SUMMARY_ROWS.map(rKey => {
      const cellsHtml = allCols.map(pCol => {
        const cell = avgMatrix[rKey][pCol];
        const isTotalCol = pCol === 'Total';
        if (isAvg) {
          return `<td style="background-color:${cell.style.bg};color:${cell.style.text};font-weight:${isTotalCol || rKey === 'Total' ? '800' : '700'};" title="${rKey} / ${pCol}: ${cell.count} call(s), avg ${cell.avg.toFixed(2)} days">${cell.style.display}</td>`;
        }
        const bg = isTotalCol || rKey === 'Total' ? '#eff6ff' : (cell.count > 0 ? '#ffffff' : '#f8fafc');
        const fg = isTotalCol || rKey === 'Total' ? '#0f2e59' : (cell.count > 0 ? '#0f172a' : '#94a3b8');
        const fw = isTotalCol || rKey === 'Total' ? '800' : (cell.count > 0 ? '700' : '400');
        return `<td style="background-color:${bg};color:${fg};font-weight:${fw};" title="${rKey} / ${pCol}: ${cell.count} call(s)">${cell.count}</td>`;
      }).join('');
      return `<tr><td class="row-label">${rKey}</td>${cellsHtml}</tr>`;
    }).join('');
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    const { rows } = computeBranchAverageMatrix(state.mergedRecords, getOrderedCardBranches());

    const labels = rows.map(r => r.branch);
    const avgVals = rows.map(r => Number((Math.round(r.total.avg * 10) / 10).toFixed(1)));
    const avgColors = rows.map(r => r.total.style.bg);

    const ctxAvg = document.getElementById('chartBranchAvg');
    if (ctxAvg) {
      if (state.charts.branchAvg) state.charts.branchAvg.destroy();
      state.charts.branchAvg = new Chart(ctxAvg.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [{
            label: 'Avg Aging (Days)',
            data: avgVals,
            backgroundColor: avgColors,
            borderRadius: 5,
            maxBarThickness: 36
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, grid: { color: '#f1f5f9' }, ticks: { font: { size: 11 } } },
            x: { grid: { display: false }, ticks: { font: { size: 11, weight: '600' } } }
          }
        }
      });
    }

    const ctxVol = document.getElementById('chartBranchVolume');
    if (ctxVol) {
      if (state.charts.branchVolume) state.charts.branchVolume.destroy();
      state.charts.branchVolume = new Chart(ctxVol.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Total Calls', data: rows.map(r => r.total.count), backgroundColor: '#0f2e59', borderRadius: 4 },
            { label: 'Critical', data: rows.map(r => r.criticalCount), backgroundColor: '#e11d48', borderRadius: 4 },
            { label: 'High Aging', data: rows.map(r => r.highAgingCount), backgroundColor: '#d97706', borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'top', align: 'end', labels: { boxWidth: 10, font: { size: 11 } } }
          },
          scales: {
            y: { beginAtZero: true, grid: { color: '#f1f5f9' }, ticks: { precision: 0, font: { size: 11 } } },
            x: { grid: { display: false }, ticks: { font: { size: 11, weight: '600' } } }
          }
        }
      });
    }
  }

  function getFilteredMergedRecords() {
    const q = state.filters.search.trim().toLowerCase();
    return state.mergedRecords.filter(r => {
      if (state.activeTableTab === 'critical' && !r.isCritical) return false;
      if (state.activeTableTab === 'highAging' && !r.isHighAging) return false;
      if (state.filters.branch !== 'ALL' && r.branch !== state.filters.branch) return false;
      if (state.filters.serviceCode !== 'ALL' && r.serviceCode !== state.filters.serviceCode) return false;
      if (state.filters.product !== 'ALL' && r.product !== state.filters.product) return false;

      if (q) {
        const hay = [
          r.branch,
          r.ascCode,
          r.ascRefNo,
          r.trackingNo,
          r.modelCode,
          r.serialNo,
          r.customerName,
          r.serviceType,
          r.product
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderMergedTable() {
    const tbody = document.getElementById('mergedCallsBody');
    if (!tbody) return;

    const allCount = state.mergedRecords.length;
    const critCount = state.mergedRecords.filter(r => r.isCritical).length;
    const highCount = state.mergedRecords.filter(r => r.isHighAging).length;

    setText('tabCountAll', allCount.toLocaleString());
    setText('tabCountCritical', critCount.toLocaleString());
    setText('tabCountHighAging', highCount.toLocaleString());

    document.querySelectorAll('.merged-tab-btn').forEach(btn => {
      const active = btn.dataset.tab === state.activeTableTab;
      btn.className = active
        ? 'merged-tab-btn px-3.5 py-1.5 rounded-md text-xs font-semibold bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'merged-tab-btn px-3.5 py-1.5 rounded-md text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    });

    const visible = getFilteredMergedRecords();
    setText('tableShowingMeta', `Showing ${visible.length.toLocaleString()} of ${allCount.toLocaleString()} merged calls`);

    if (visible.length === 0) {
      tbody.innerHTML = '<tr><td colspan="12" class="text-center py-10 text-slate-500 text-xs">No calls match the selected filters.</td></tr>';
      return;
    }

    const previewLimit = Math.min(visible.length, 1000);
    let html = '';
    for (let i = 0; i < previewLimit; i++) {
      const r = visible[i];
      const typeClass = r.isCritical
        ? 'text-rose-700 font-semibold'
        : (r.isHighAging ? 'text-amber-700 font-semibold' : 'text-slate-500');
      const agingClass = r.aging > 7
        ? 'text-rose-700 font-bold'
        : (r.aging > 2 ? 'text-amber-700 font-semibold' : 'text-emerald-700 font-semibold');

      html += `<tr>
        <td class="font-bold text-[#0f2e59]">${escapeStr(r.branch)}</td>
        <td class="font-mono text-xs text-slate-600 tabular-nums">${escapeStr(r.ascCode || '—')}</td>
        <td class="${typeClass}">${escapeStr(r.typeLabel)}</td>
        <td class="font-mono font-semibold text-slate-900 tabular-nums">${escapeStr(r.ascRefNo)}</td>
        <td class="font-mono tabular-nums text-slate-700">${escapeStr(r.requestedDate || '—')}</td>
        <td class="text-slate-800">${escapeStr(r.serviceType)}</td>
        <td class="text-right font-mono tabular-nums ${agingClass}">${r.aging}</td>
        <td class="font-semibold text-slate-700">${escapeStr(r.product)}</td>
        <td class="font-mono text-xs text-slate-800">${escapeStr(r.modelCode || '—')}</td>
        <td class="font-mono text-xs text-slate-600">${escapeStr(r.serialNo || '—')}</td>
        <td class="text-slate-800 max-w-[220px] truncate" title="${escapeStr(r.customerName)}">${escapeStr(r.customerName || '—')}</td>
        <td class="font-mono tabular-nums ${r.isCritical ? 'text-rose-700 font-semibold' : 'text-slate-700'}">${escapeStr(r.firstAnticipatedDate || '—')}</td>
      </tr>`;
    }

    if (visible.length > previewLimit) {
      html += `<tr><td colspan="12" class="text-center py-3 text-xs font-semibold text-slate-500 bg-slate-50">Showing first ${previewLimit.toLocaleString()} of ${visible.length.toLocaleString()} rows in preview · Copy &amp; Download include all rows.</td></tr>`;
    }
    tbody.innerHTML = html;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 9. COPY REPORT (RICH HTML + TSV) & DOWNLOAD MERGED EXCEL WORKBOOK
  // ═════════════════════════════════════════════════════════════════════════
  function buildBranchReportHtmlAndTsv() {
    const { rows, overallRow } = computeBranchAverageMatrix(state.mergedRecords, getOrderedCardBranches());
    const allRows = rows.length > 1 ? [...rows, overallRow] : rows;
    const isAvg = state.branchMatrixMode === 'avg';
    const headers = [isAvg ? 'Average Aging' : 'Call Counts', ...SERVICE_TYPE_COLS, 'Total'];

    const tsvLines = [headers.join('\t')];
    let html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:12px;color:#0f172a;">` +
      `<p style="margin:0 0 8px 0;font-weight:700;font-size:13px;">Open Pending Service Center ${isAvg ? 'Average Aging' : 'Call Count'} Report (Date: ${formatDisplayDate(state.cutoffDateIso)} · Total Calls: ${state.mergedRecords.length})</p>` +
      `<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:12px;min-width:680px;">` +
      `<thead><tr>` +
      headers.map(h => `<th style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${escapeStr(h)}</th>`).join('') +
      `</tr></thead><tbody>`;

    allRows.forEach(row => {
      const tsvRow = [row.branch];
      const labelBg = row.isTotalRow ? '#ffc000' : '#ffffff';
      html += `<tr><td style="background-color:${labelBg};color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:left;">${escapeStr(row.branch)}</td>`;

      SERVICE_TYPE_COLS.forEach(code => {
        const cell = row.cells[code];
        const val = isAvg ? cell.style.display : String(cell.count);
        tsvRow.push(val);
        if (isAvg) {
          html += `<td style="background-color:${cell.style.bg};color:${cell.style.text};font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${val}</td>`;
        } else {
          html += `<td style="background-color:#ffffff;color:#0f172a;font-weight:600;border:1px solid #000000;padding:8px 14px;text-align:center;">${val}</td>`;
        }
      });

      const totVal = isAvg ? row.total.style.display : String(row.total.count);
      tsvRow.push(totVal);
      if (isAvg) {
        html += `<td style="background-color:${row.total.style.bg};color:${row.total.style.text};font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${totVal}</td>`;
      } else {
        html += `<td style="background-color:#eff6ff;color:#0f2e59;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${totVal}</td>`;
      }

      html += `</tr>`;
      tsvLines.push(tsvRow.join('\t'));
    });

    html += `</tbody></table></div>`;
    return { html, tsv: tsvLines.join('\n') };
  }

  async function copyRichHtmlAndTsv(html, tsv, successMessage) {
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && navigator.clipboard.write) {
        const item = new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([tsv], { type: 'text/plain' })
        });
        await navigator.clipboard.write([item]);
        notify(successMessage, 'success');
        return;
      }
      await navigator.clipboard.writeText(tsv);
      notify(successMessage, 'success');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = tsv;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(ta);
      notify(successMessage, 'success');
    }
  }

  function copyBranchReport() {
    if (state.mergedRecords.length === 0) {
      notify('Upload at least one service center report first', 'error');
      return;
    }
    const { html, tsv } = buildBranchReportHtmlAndTsv();
    copyRichHtmlAndTsv(html, tsv, 'Copied Service Center Average Aging report for Mail & Excel');
  }

  function buildServiceTypeCountHtmlAndTsv(modeOverride) {
    const mode = modeOverride || state.countReportMode;
    const matrix = computeServiceTypeCountMatrix(state.mergedRecords, getOrderedCardBranches(), mode);
    const headers = ['Branch', ...SVC_COUNT_GROUPS, 'TOTAL'];

    const tsvLines = [
      ['Open Pending', matrix.bannerLabel].join('\t'),
      headers.join('\t')
    ];

    let html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:12px;color:#000000;">` +
      `<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:12px;min-width:560px;">` +
      `<thead>` +
      `<tr>` +
      `<th style="background-color:#92d050;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">Open Pending</th>` +
      `<th colspan="5" style="background-color:#92d050;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${escapeStr(matrix.bannerLabel)}</th>` +
      `</tr>` +
      `<tr>` +
      headers.map(h => `<th style="background-color:#ffffcc;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${escapeStr(h)}</th>`).join('') +
      `</tr>` +
      `</thead><tbody>`;

    const allRows = [...matrix.rows, matrix.totalRow];
    allRows.forEach(row => {
      const tsvRow = [row.branch];
      const fw = row.isTotalRow ? '700' : '600';
      html += `<tr><td style="background-color:#f8cbad;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${escapeStr(row.branch)}</td>`;
      SVC_COUNT_GROUPS.forEach(g => {
        const val = row.groups[g] || 0;
        tsvRow.push(String(val));
        html += `<td style="background-color:#ffffff;color:#000000;font-weight:${fw};border:1px solid #000000;padding:8px 14px;text-align:center;">${val}</td>`;
      });
      tsvRow.push(String(row.total));
      html += `<td style="background-color:#ffffff;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${row.total}</td></tr>`;
      tsvLines.push(tsvRow.join('\t'));
    });

    html += `</tbody></table></div>`;
    return { html, tsv: tsvLines.join('\n'), matrix };
  }

  function copyServiceTypeCountReport() {
    if (state.mergedRecords.length === 0) {
      notify('Upload at least one service center report first', 'error');
      return;
    }
    const { html, tsv, matrix } = buildServiceTypeCountHtmlAndTsv(state.countReportMode);
    copyRichHtmlAndTsv(html, tsv, `Copied Open Pending Count Report (${matrix.bannerLabel}) for Mail & Excel`);
  }

  function copyProductReport() {
    const scoped = state.productBranchScope === 'ALL'
      ? state.mergedRecords
      : state.mergedRecords.filter(r => r.branch === state.productBranchScope);
    if (scoped.length === 0) return;

    const isAvg = state.productMatrixMode === 'avg';
    const { avgMatrix, allCols } = computeProductSummaryMatrix(scoped);
    const titleLabel = state.productBranchScope === 'ALL' ? 'All Service Centers' : state.productBranchScope;
    const headers = [isAvg ? 'Average Aging' : 'Call Counts', ...allCols];
    const tsvLines = [headers.join('\t')];

    let html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:12px;">` +
      `<p style="margin:0 0 8px 0;font-weight:700;">Product-Wise ${isAvg ? 'Average Aging' : 'Call Counts'} — ${escapeStr(titleLabel)} (${formatDisplayDate(state.cutoffDateIso)})</p>` +
      `<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:12px;">` +
      `<thead><tr>` +
      headers.map(h => `<th style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${h}</th>`).join('') +
      `</tr></thead><tbody>`;

    PRODUCT_SUMMARY_ROWS.forEach(rKey => {
      const tsvRow = [rKey];
      html += `<tr><td style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${rKey}</td>`;
      allCols.forEach(pCol => {
        const cell = avgMatrix[rKey][pCol];
        const val = isAvg ? cell.style.display : String(cell.count);
        tsvRow.push(val);
        if (isAvg) {
          html += `<td style="background-color:${cell.style.bg};color:${cell.style.text};font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${val}</td>`;
        } else {
          const bg = (pCol === 'Total' || rKey === 'Total') ? '#eff6ff' : '#ffffff';
          const fg = (pCol === 'Total' || rKey === 'Total') ? '#0f2e59' : '#0f172a';
          html += `<td style="background-color:${bg};color:${fg};font-weight:700;border:1px solid #000000;padding:8px 14px;text-align:center;">${val}</td>`;
        }
      });
      html += `</tr>`;
      tsvLines.push(tsvRow.join('\t'));
    });

    html += `</tbody></table></div>`;
    copyRichHtmlAndTsv(html, tsvLines.join('\n'), `Copied Product-Wise ${isAvg ? 'Average Aging' : 'Call Counts'} (${titleLabel})`);
  }

  function copyMergedRows() {
    const visible = getFilteredMergedRecords();
    if (visible.length === 0) {
      notify('No merged rows available to copy', 'error');
      return;
    }

    const extraCols = state.mergedRawColumns;
    const headers = ['Branch', 'ASC Code', 'SLA Type', 'Aging (Days)', 'Product', ...extraCols];
    const lines = [headers.join('\t')];

    visible.forEach(r => {
      const row = [
        r.branch,
        r.ascCode,
        r.typeLabel,
        String(r.aging),
        r.product,
        ...extraCols.map(c => String((r.rawAligned && r.rawAligned[c]) || '').replace(/[\t\r\n]+/g, ' '))
      ];
      lines.push(row.join('\t'));
    });

    copyRichHtmlAndTsv(`<pre>${escapeStr(lines.join('\n'))}</pre>`, lines.join('\n'), `Copied ${visible.length.toLocaleString()} merged rows to clipboard`);
  }

  function hexToArgb(hex) {
    return 'FF' + String(hex || '#ffffff').replace('#', '').toUpperCase();
  }

  async function downloadMergedExcel() {
    if (state.mergedRecords.length === 0) {
      notify('Upload at least one service center file first', 'error');
      return;
    }

    const dateStamp = state.cutoffDateIso;
    const fileName = `Open_Pending_Merged_Report_${dateStamp}.xlsx`;
    const { rows: branchRows, overallRow } = computeBranchAverageMatrix(state.mergedRecords, getOrderedCardBranches());
    const allBranchRows = branchRows.length > 1 ? [...branchRows, overallRow] : branchRows;
    const { avgMatrix: prodAvgMatrix } = computeProductSummaryMatrix(state.mergedRecords);

    if (typeof ExcelJS !== 'undefined') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'GSPN Tools';
      wb.created = new Date();

      const thinBorder = {
        top: { style: 'thin', color: { argb: 'FF000000' } },
        left: { style: 'thin', color: { argb: 'FF000000' } },
        bottom: { style: 'thin', color: { argb: 'FF000000' } },
        right: { style: 'thin', color: { argb: 'FF000000' } }
      };

      // Sheet 1: Branch Average Aging (Exact visual match to screenshot & /reports.html)
      const wsBranch = wb.addWorksheet('Branch Average Aging');
      const headerRow1 = wsBranch.addRow(['Average Aging', ...SERVICE_TYPE_COLS, 'Total']);
      headerRow1.height = 28;
      headerRow1.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = thinBorder;
      });

      allBranchRows.forEach(row => {
        const vals = [row.branch];
        SERVICE_TYPE_COLS.forEach(c => vals.push(row.cells[c].count > 0 ? Number(row.cells[c].style.display) : 0));
        vals.push(row.total.count > 0 ? Number(row.total.style.display) : 0);

        const exRow = wsBranch.addRow(vals);
        exRow.height = 24;
        exRow.eachCell((cell, colIdx) => {
          cell.border = thinBorder;
          if (colIdx === 1) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: row.isTotalRow ? 'FFFFC000' : 'FFFFFFFF' } };
            cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
            cell.alignment = { horizontal: 'left', vertical: 'middle' };
          } else {
            const isTotalCol = colIdx === SERVICE_TYPE_COLS.length + 2;
            const metaCell = isTotalCol ? row.total : row.cells[SERVICE_TYPE_COLS[colIdx - 2]];
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(metaCell.style.bg) } };
            cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            if (metaCell.count > 0) cell.numFmt = '0.0';
          }
        });
      });

      wsBranch.getColumn(1).width = 20;
      for (let i = 2; i <= SERVICE_TYPE_COLS.length + 2; i++) {
        wsBranch.getColumn(i).width = 13;
      }

      // Sheet 2: Service Type Counts (All Calls & D+7 Calls, matching user screenshot)
      const wsCounts = wb.addWorksheet('Service Type Counts');
      const appendCountBlock = (countMatrix) => {
        const bannerRow = wsCounts.addRow(['Open Pending', countMatrix.bannerLabel, '', '', '', '']);
        bannerRow.height = 26;
        wsCounts.mergeCells(bannerRow.number, 2, bannerRow.number, 6);
        bannerRow.eachCell({ includeEmpty: true }, (cell, colIdx) => {
          if (colIdx > 6) return;
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF92D050' } };
          cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = thinBorder;
        });

        const subRow = wsCounts.addRow(['Branch', ...SVC_COUNT_GROUPS, 'TOTAL']);
        subRow.height = 24;
        subRow.eachCell(cell => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFCC' } };
          cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = thinBorder;
        });

        const rowsToWrite = [...countMatrix.rows, countMatrix.totalRow];
        rowsToWrite.forEach(row => {
          const vals = [row.branch, ...SVC_COUNT_GROUPS.map(g => row.groups[g] || 0), row.total];
          const exRow = wsCounts.addRow(vals);
          exRow.height = 22;
          exRow.eachCell((cell, colIdx) => {
            cell.border = thinBorder;
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            if (colIdx === 1) {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8CBAD' } };
              cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
            } else {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
              cell.font = { name: 'Calibri', size: 11, bold: row.isTotalRow || colIdx === 6, color: { argb: 'FF000000' } };
            }
          });
        });
      };

      const countAllMatrix = computeServiceTypeCountMatrix(state.mergedRecords, getOrderedCardBranches(), 'all');
      const countD7Matrix = computeServiceTypeCountMatrix(state.mergedRecords, getOrderedCardBranches(), 'd7');
      appendCountBlock(countAllMatrix);
      wsCounts.addRow([]);
      appendCountBlock(countD7Matrix);
      wsCounts.getColumn(1).width = 18;
      for (let i = 2; i <= 6; i++) {
        wsCounts.getColumn(i).width = 14;
      }

      // Sheet 3: Product-Wise Summary (Overall with RH/SR row & Total column)
      const { allCols: prodAllCols } = computeProductSummaryMatrix(state.mergedRecords);
      const wsProd = wb.addWorksheet('Product-Wise Aging');
      const prodHeader = wsProd.addRow(['Average Aging', ...prodAllCols]);
      prodHeader.height = 26;
      prodHeader.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = thinBorder;
      });
      PRODUCT_SUMMARY_ROWS.forEach(rKey => {
        const vals = [rKey, ...prodAllCols.map(p => prodAvgMatrix[rKey][p].count > 0 ? Number(prodAvgMatrix[rKey][p].style.display) : 0)];
        const exRow = wsProd.addRow(vals);
        exRow.height = 23;
        exRow.eachCell((cell, colIdx) => {
          cell.border = thinBorder;
          if (colIdx === 1) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
            cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else {
            const pCol = prodAllCols[colIdx - 2];
            const metaCell = prodAvgMatrix[rKey][pCol];
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(metaCell.style.bg) } };
            cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            if (metaCell.count > 0) cell.numFmt = '0.0';
          }
        });
      });
      wsProd.columns.forEach((col, i) => { col.width = i === 0 ? 18 : 13; });

      // Sheet 3: Merged Single-File Dataset (All Service Centers Combined with Original Columns)
      const wsMerged = wb.addWorksheet('Merged Open Pending');
      const mergedHeaders = ['Branch', 'ASC Code', 'SLA Type', 'Aging (Days)', 'Product', ...state.mergedRawColumns];
      const mhRow = wsMerged.addRow(mergedHeaders);
      mhRow.height = 24;
      mhRow.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
        };
      });

      state.mergedRecords.forEach(r => {
        const line = [
          r.branch,
          r.ascCode,
          r.typeLabel,
          r.aging,
          r.product,
          ...state.mergedRawColumns.map(c => (r.rawAligned && r.rawAligned[c]) ? r.rawAligned[c] : '')
        ];
        wsMerged.addRow(line);
      });

      wsMerged.views = [{ state: 'frozen', ySplit: 1 }];
      wsMerged.columns.forEach((col, idx) => {
        const h = mergedHeaders[idx] || '';
        col.width = Math.max(13, Math.min(30, h.length + 5));
      });

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      notify(`Downloaded ${fileName} (${state.mergedRecords.length.toLocaleString()} merged calls)`, 'success');
      return;
    }

    // Fallback via SheetJS
    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();
      const mergedHeaders = ['Branch', 'ASC Code', 'SLA Type', 'Aging (Days)', 'Product', ...state.mergedRawColumns];
      const aoa = [mergedHeaders, ...state.mergedRecords.map(r => [
        r.branch, r.ascCode, r.typeLabel, r.aging, r.product,
        ...state.mergedRawColumns.map(c => (r.rawAligned && r.rawAligned[c]) || '')
      ])];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      XLSX.utils.book_append_sheet(wb, ws, 'Merged Open Pending');
      XLSX.writeFile(wb, fileName);
      notify(`Downloaded ${fileName}`, 'success');
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 10. MODALS, TOASTS & EVENT WIRING
  // ═════════════════════════════════════════════════════════════════════════
  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function notify(msg, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type || 'success');
      return;
    }
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const div = document.createElement('div');
    const bg = type === 'error' ? '#dc2626' : (type === 'info' ? '#0f2e59' : '#059669');
    div.style.cssText = `background:${bg};color:#fff;padding:10px 14px;border-radius:10px;font-size:12.5px;font-weight:600;box-shadow:0 8px 24px rgba(15,23,42,0.18);pointer-events:auto;`;
    div.textContent = msg;
    container.appendChild(div);
    setTimeout(() => { div.remove(); }, 2800);
  }

  function openClearModal() {
    const modal = document.getElementById('clearConfirmModal');
    if (modal) modal.classList.remove('hidden');
  }

  function closeClearModal() {
    const modal = document.getElementById('clearConfirmModal');
    if (modal) modal.classList.add('hidden');
  }

  function bindEvents() {
    // Today / Cutoff Date
    const cutoffEl = document.getElementById('cutoffDateInput');
    if (cutoffEl) {
      cutoffEl.value = state.cutoffDateIso;
      cutoffEl.addEventListener('change', () => {
        if (!cutoffEl.value) return;
        state.cutoffDateIso = cutoffEl.value;
        rebuildMergedRecords();
        saveToStorage();
        renderAll();
      });
    }

    // Open Add Service Center Dialog buttons (Toolbar + Section Footer)
    ['btnAddServiceCenter', 'btnDeckAddSvc'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', () => openAddSvcDialog(null));
    });

    // Copy Report & Download Merged buttons
    ['btnHeaderCopyReport', 'btnDeckCopyReport', 'btnCopyBranchReport'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', copyBranchReport);
    });
    ['btnHeaderDownloadMerged', 'btnDeckDownloadMerged', 'btnDownloadMergedExcel', 'btnTableDownloadMerged'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', downloadMergedExcel);
    });

    const btnCopySvcCount = document.getElementById('btnCopySvcCountReport');
    if (btnCopySvcCount) btnCopySvcCount.addEventListener('click', copyServiceTypeCountReport);

    const btnCopyProd = document.getElementById('btnCopyProductReport');
    if (btnCopyProd) btnCopyProd.addEventListener('click', copyProductReport);

    const btnCopyMerged = document.getElementById('btnCopyMergedTable');
    if (btnCopyMerged) btnCopyMerged.addEventListener('click', copyMergedRows);

    // Branch Average Aging Matrix Mode Switch
    const btnAvg = document.getElementById('btnBranchMatrixAvg');
    const btnCnt = document.getElementById('btnBranchMatrixCount');
    if (btnAvg) btnAvg.addEventListener('click', () => { state.branchMatrixMode = 'avg'; renderBranchAverageTable(); });
    if (btnCnt) btnCnt.addEventListener('click', () => { state.branchMatrixMode = 'count'; renderBranchAverageTable(); });

    // Count-Only Service Type Report Mode Switch (All Calls vs D+7 Calls)
    const btnCountAll = document.getElementById('btnCountReportAll');
    const btnCountD7 = document.getElementById('btnCountReportD7');
    if (btnCountAll) btnCountAll.addEventListener('click', () => { state.countReportMode = 'all'; renderServiceTypeCountTable(); });
    if (btnCountD7) btnCountD7.addEventListener('click', () => { state.countReportMode = 'd7'; renderServiceTypeCountTable(); });

    // Product Matrix Mode Switch & Scope Selector
    const btnProdAvg = document.getElementById('btnProductMatrixAvg');
    const btnProdCnt = document.getElementById('btnProductMatrixCount');
    if (btnProdAvg) btnProdAvg.addEventListener('click', () => { state.productMatrixMode = 'avg'; renderProductSummaryTable(); });
    if (btnProdCnt) btnProdCnt.addEventListener('click', () => { state.productMatrixMode = 'count'; renderProductSummaryTable(); });

    const prodScope = document.getElementById('productBranchScopeSelect');
    if (prodScope) {
      prodScope.addEventListener('change', () => {
        state.productBranchScope = prodScope.value;
        renderProductSummaryTable();
      });
    }

    // Delegated Active Service Centers Rows Container (Empty Add, Edit, Preview Raw, Remove)
    const rowsContainer = document.getElementById('svcRowsContainer');
    if (rowsContainer) {
      rowsContainer.addEventListener('click', (e) => {
        const emptyAddBtn = e.target.closest('#btnEmptyAddSvc, .btn-open-add-svc');
        if (emptyAddBtn) {
          openAddSvcDialog(null);
          return;
        }
        const editBtn = e.target.closest('.btn-edit-card');
        if (editBtn) {
          openAddSvcDialog(editBtn.dataset.editCard);
          return;
        }
        const previewBtn = e.target.closest('.btn-preview-card');
        if (previewBtn) {
          const cardId = previewBtn.dataset.previewCard;
          const card = state.cards.find(c => c.id === cardId);
          if (card) {
            const meta = getBranchMeta(card.branchKey, card.customLabel);
            const recs = state.mergedRecords.filter(r => r.cardId === card.id);
            openRawPreview(
              `Raw Records — ${meta.shortCode}`,
              `${recs.length.toLocaleString()} parsed open-pending calls across ${card.files.length} file${card.files.length !== 1 ? 's' : ''}`,
              recs
            );
          }
          return;
        }
        const removeBtn = e.target.closest('.btn-remove-card');
        if (removeBtn) {
          removeServiceCenterCard(removeBtn.dataset.removeCard);
        }
      });
    }

    // ── Add / Edit Service Center Dialog Events ─────────────────────────────
    const modalBranchSel = document.getElementById('modalBranchSelect');
    const modalCustomInp = document.getElementById('modalCustomBranchInput');
    const modalCodeInp = document.getElementById('modalSvcCodeInput');
    if (modalBranchSel) {
      modalBranchSel.addEventListener('change', () => {
        state.dialog.branchKey = modalBranchSel.value;
        const meta = getBranchMeta(state.dialog.branchKey, state.dialog.customLabel);
        state.dialog.svcCode = state.dialog.branchKey === 'CUSTOM' ? '' : (meta.code || '');
        if (modalCodeInp) modalCodeInp.value = state.dialog.svcCode;
        renderAddSvcDialogState();
        if (state.dialog.branchKey === 'CUSTOM' && modalCustomInp) modalCustomInp.focus();
      });
    }
    if (modalCustomInp) {
      modalCustomInp.addEventListener('input', () => {
        state.dialog.customLabel = modalCustomInp.value;
        renderAddSvcDialogState();
      });
    }
    if (modalCodeInp) {
      modalCodeInp.addEventListener('input', () => {
        state.dialog.svcCode = modalCodeInp.value;
      });
    }

    // Dialog Input Mode Tabs
    const tabDrop = document.getElementById('modalTabDrop');
    const tabPaste = document.getElementById('modalTabPaste');
    const btnSwitchPaste = document.getElementById('modalBtnSwitchToPaste');
    if (tabDrop) tabDrop.addEventListener('click', () => { state.dialog.inputMode = 'drop'; renderAddSvcDialogState(); });
    if (tabPaste) tabPaste.addEventListener('click', () => { state.dialog.inputMode = 'paste'; renderAddSvcDialogState(); });
    if (btnSwitchPaste) {
      btnSwitchPaste.addEventListener('click', (e) => {
        e.stopPropagation();
        state.dialog.inputMode = 'paste';
        renderAddSvcDialogState();
        const ta = document.getElementById('modalPasteTextarea');
        if (ta) setTimeout(() => ta.focus(), 50);
      });
    }

    // Dialog Multi-File Drag & Drop + Browse
    const modalDropzone = document.getElementById('modalDropzone');
    const modalFileInput = document.getElementById('modalFileInput');
    const modalBrowseBtn = document.getElementById('modalBtnBrowseFiles');

    if (modalBrowseBtn && modalFileInput) {
      modalBrowseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        modalFileInput.click();
      });
    }
    if (modalDropzone && modalFileInput) {
      modalDropzone.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        modalFileInput.click();
      });
      modalDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        modalDropzone.classList.add('is-dragover');
      });
      modalDropzone.addEventListener('dragleave', (e) => {
        if (!modalDropzone.contains(e.relatedTarget)) {
          modalDropzone.classList.remove('is-dragover');
        }
      });
      modalDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        modalDropzone.classList.remove('is-dragover');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          stageFilesInDialog(e.dataTransfer.files);
        }
      });
    }
    if (modalFileInput) {
      modalFileInput.addEventListener('change', () => {
        if (modalFileInput.files && modalFileInput.files.length > 0) {
          stageFilesInDialog(modalFileInput.files);
          modalFileInput.value = '';
        }
      });
    }

    // Dialog Paste Controls
    const modalPasteTa = document.getElementById('modalPasteTextarea');
    const modalBtnStagePaste = document.getElementById('modalBtnStagePaste');
    const modalBtnClearPasteText = document.getElementById('modalBtnClearPasteText');
    if (modalPasteTa) {
      modalPasteTa.addEventListener('input', () => renderAddSvcDialogState());
    }
    if (modalBtnStagePaste) {
      modalBtnStagePaste.addEventListener('click', () => {
        stagePastedTextInDialog(modalPasteTa ? modalPasteTa.value : '', false);
      });
    }
    if (modalBtnClearPasteText) {
      modalBtnClearPasteText.addEventListener('click', () => {
        if (modalPasteTa) modalPasteTa.value = '';
        renderAddSvcDialogState();
      });
    }

    // Remove individual staged file / Clear all staged files
    const stagedList = document.getElementById('modalStagedFilesList');
    if (stagedList) {
      stagedList.addEventListener('click', (e) => {
        const rmBtn = e.target.closest('.btn-remove-staged');
        if (!rmBtn) return;
        const fid = rmBtn.dataset.removeStaged;
        state.dialog.stagedFiles = state.dialog.stagedFiles.filter(f => f.id !== fid);
        renderAddSvcDialogState();
      });
    }
    const btnClearStaged = document.getElementById('modalBtnClearStaged');
    if (btnClearStaged) {
      btnClearStaged.addEventListener('click', () => {
        state.dialog.stagedFiles = [];
        renderAddSvcDialogState();
      });
    }

    // Dialog Preview Raw, Cancel, Close, Commit
    const modalBtnPreviewRaw = document.getElementById('modalBtnPreviewRaw');
    if (modalBtnPreviewRaw) {
      modalBtnPreviewRaw.addEventListener('click', () => {
        const meta = getBranchMeta(state.dialog.branchKey, state.dialog.customLabel);
        const preview = evaluateStagedPreviewRecords(
          state.dialog.branchKey,
          state.dialog.customLabel,
          state.dialog.svcCode,
          state.dialog.stagedFiles
        );
        openRawPreview(
          `Staged Preview — ${meta.shortCode}`,
          `${preview.records.length.toLocaleString()} validated calls across ${state.dialog.stagedFiles.length} staged file${state.dialog.stagedFiles.length !== 1 ? 's' : ''}`,
          preview.records
        );
      });
    }

    ['modalBtnCloseAddSvc', 'modalBtnCancelAddSvc'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', closeAddSvcDialog);
    });

    const btnCommitSvc = document.getElementById('modalBtnCommitSvc');
    if (btnCommitSvc) btnCommitSvc.addEventListener('click', commitAddSvcDialog);

    // ── Raw Preview Modal Events ────────────────────────────────────────────
    const btnCloseRaw = document.getElementById('btnCloseRawPreview');
    const rawSearch = document.getElementById('rawPreviewSearch');
    if (btnCloseRaw) btnCloseRaw.addEventListener('click', closeRawPreview);
    if (rawSearch) rawSearch.addEventListener('input', () => renderRawPreviewBody(rawSearch.value));

    // Merged Table Tabs & Secondary Filters
    document.querySelectorAll('.merged-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTableTab = btn.dataset.tab || 'all';
        renderMergedTable();
      });
    });

    const searchEl = document.getElementById('filterSearchInput');
    const branchSel = document.getElementById('filterBranchSelect');
    const svcSel = document.getElementById('filterServiceSelect');
    const prodSel = document.getElementById('filterProductSelect');

    if (searchEl) searchEl.addEventListener('input', () => { state.filters.search = searchEl.value; renderMergedTable(); });
    if (branchSel) branchSel.addEventListener('change', () => { state.filters.branch = branchSel.value; renderMergedTable(); });
    if (svcSel) svcSel.addEventListener('change', () => { state.filters.serviceCode = svcSel.value; renderMergedTable(); });
    if (prodSel) prodSel.addEventListener('change', () => { state.filters.product = prodSel.value; renderMergedTable(); });

    // Clear All Modal Events
    const btnOpenClear = document.getElementById('btnOpenClearModal');
    const btnCancelClear = document.getElementById('btnCancelClearModal');
    const btnConfirmClear = document.getElementById('btnConfirmClearAll');
    if (btnOpenClear) btnOpenClear.addEventListener('click', openClearModal);
    if (btnCancelClear) btnCancelClear.addEventListener('click', closeClearModal);
    if (btnConfirmClear) {
      btnConfirmClear.addEventListener('click', () => {
        closeClearModal();
        clearAllSession();
      });
    }

    // Backdrop click close
    const addModalEl = document.getElementById('addSvcDialogModal');
    if (addModalEl) addModalEl.addEventListener('click', (e) => { if (e.target === addModalEl) closeAddSvcDialog(); });
    const rawModalEl = document.getElementById('rawPreviewModal');
    if (rawModalEl) rawModalEl.addEventListener('click', (e) => { if (e.target === rawModalEl) closeRawPreview(); });
    const clearModalEl = document.getElementById('clearConfirmModal');
    if (clearModalEl) clearModalEl.addEventListener('click', (e) => { if (e.target === clearModalEl) closeClearModal(); });

    // Escape closes top-most open modal first
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (rawModalEl && !rawModalEl.classList.contains('hidden')) {
          closeRawPreview();
          return;
        }
        closeAddSvcDialog();
        closeClearModal();
      }
    });
  }

  // Expose testable helpers cleanly for verification
  window.OpenPendingMultiSVCEngine = {
    SERVICE_TYPE_COLS,
    SVC_COUNT_GROUPS,
    PRODUCT_COLS,
    PRODUCT_SUMMARY_ROWS,
    parseDateAny,
    parseDelimitedTextToGrid,
    parseGridToFilePayload,
    computeBranchAverageMatrix,
    computeServiceTypeCountMatrix,
    computeProductSummaryMatrix,
    getHeatmapStyle,
    evaluateRecordMetrics,
    classifyProduct,
    classifyServiceType,
    addServiceCenterCard,
    openAddSvcDialog,
    closeAddSvcDialog,
    stagePastedTextInDialog,
    commitAddSvcDialog,
    rebuildMergedRecords,
    buildBranchReportHtmlAndTsv,
    buildServiceTypeCountHtmlAndTsv,
    getState: () => state
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    hydrateFromStorage();
  });
})();
