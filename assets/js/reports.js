/**
 * reports.js — Excel-to-Analytics Controller for /reports.html
 *
 * Features:
 * - Multi-file Excel (.xlsx/.xls), CSV, TSV upload, direct GSPN copy-paste, and cross-page handoff
 * - Product-Wise (REF, WM, DTV, AC, IT, Other) x Service-Type-Wise (IH/PS, IIDM, CC/CI, Total)
 *   Average Aging heatmap summary (<=1.5 Green, 1.5-2.0 Amber, >2.0 Red) with Copy for Mail & Summary Excel
 * - Automated SLA evaluation:
 *     * Critical Calls: First Anticipated Date < Today (Cutoff Date)
 *     * High Aging Calls: II/DM > 2d, IH/PS > 4d, SR > 7d, RH > 20d
 * - Single formatted table with Tab filtering, checkboxes, Current Status dropdown, editable Remarks
 * - Separate explicit buttons for Copy Selected / Copy All and Export Selected / Export All
 * - Browser localStorage persistence keyed by ASC Ref. No + full Clear All session reset
 */

(function () {
  'use strict';

  // ═════════════════════════════════════════════════════════════════════════
  // 1. CONSTANTS & STORAGE KEYS
  // ═════════════════════════════════════════════════════════════════════════
  const STORAGE_DATASET_KEY = 'gspn_reports_dataset_v1';
  const STORAGE_ANNOTATIONS_KEY = 'gspn_reports_annotations_v1';
  const STORAGE_LAST_EXTRACTED_TS = 'gspn_reports_last_ext_ts_v1';
  const CROSS_PAGE_STORAGE_KEY = 'gspn_extracted_data';

  const PRODUCT_COLS = ['REF', 'WM', 'DTV', 'AC', 'IT', 'Other'];
  const SUMMARY_ROWS = ['IH/PS', 'IIDM', 'CC/CI', 'RH/SR', 'Total'];
  const COLOR_CODING_RULES = [
    { name: 'Stock Repair',         code: 'SR', greenLt: 4,   yellowMax: 7, greenLabel: '< 4',  yellowLabel: '4<>7',   redLabel: '>7' },
    { name: 'Initial Installation', code: 'II', greenLt: 1.5, yellowMax: 2, greenLabel: '<1.5', yellowLabel: '1.5<>2', redLabel: '>2' },
    { name: 'IN-HOME',              code: 'IH', greenLt: 2,   yellowMax: 3, greenLabel: '< 2',  yellowLabel: '2<>3',   redLabel: '>3' },
    { name: 'Customer Care',        code: 'CC', greenLt: 2,   yellowMax: 3, greenLabel: '< 2',  yellowLabel: '2<>3',   redLabel: '>3' },
    { name: 'Pickup Service',       code: 'PS', greenLt: 3,   yellowMax: 5, greenLabel: '< 3',  yellowLabel: '3<>5',   redLabel: '>5' },
    { name: 'Carry In',             code: 'CI', greenLt: 1.5, yellowMax: 2, greenLabel: '<1.5', yellowLabel: '1.5<>2', redLabel: '>2' },
    { name: 'Demonstration',        code: 'DM', greenLt: 1.5, yellowMax: 2, greenLabel: '<1.5', yellowLabel: '1.5<>2', redLabel: '>2' }
  ];
  const STATUS_OPTIONS = [
    'Part Pending',
    'Eng Assign',
    'Pending At Brand',
    'Approval',
    'VOC',
    'RC',
    'GD',
    'Cancelled'
  ];

  // ═════════════════════════════════════════════════════════════════════════
  // 2. APPLICATION STATE
  // ═════════════════════════════════════════════════════════════════════════
  const state = {
    records: [],              // Normalized call objects
    sourceLabel: '',          // File name(s) or cross-page source
    cutoffDateIso: getTodayIso(),
    activeTab: 'all',         // 'all' | 'critical' | 'highAging'
    summaryMode: 'avg',       // 'avg' | 'count'
    selectedIds: new Set(),   // Checked row IDs
    filters: {
      search: '',
      product: 'ALL',
      serviceGroup: 'ALL',
      status: 'ALL'
    },
    annotations: {},          // { [ascRefNo]: { status, remarks } }
    charts: {
      aging: null,
      product: null
    }
  };

  // ═════════════════════════════════════════════════════════════════════════
  // 3. PURE CLASSIFICATION, DATE & SLA HELPERS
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
      const utc = Math.round((val - 25569) * 86400 * 1000);
      const dt = new Date(utc);
      return isNaN(dt.getTime()) ? null : new Date(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
    }
    let s = String(val).replace(/\s*\(.*?\)\s*/g, '').trim();
    if (!s || s === '-' || s === '—' || s.startsWith('00.00') || s.startsWith('00/00') || s.startsWith('0000-00')) {
      return null;
    }
    // Strip trailing time
    if (s.includes(' ')) s = s.split(/\s+/)[0];

    // DD.MM.YYYY or DD/MM/YYYY or DD-MM-YYYY
    let m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2,4})$/);
    if (m) {
      let day = parseInt(m[1], 10);
      let month = parseInt(m[2], 10);
      let year = parseInt(m[3], 10);
      if (year < 100) year += 2000;
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        return new Date(year, month - 1, day);
      }
      return null;
    }

    // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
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

  /**
   * Classifies Samsung Model Code into the 6 confirmed summary columns:
   * REF, WM, DTV, AC, IT, Other
   */
  function classifyProduct(modelCode) {
    const m = String(modelCode || '').toUpperCase().trim();
    if (!m) return 'Other';
    if (/^(RT|RR|RS|RF|RB|RL|RA|RH|R[A-Z0-9])/.test(m)) return 'REF';
    if (/^(WA|WW|WD|WF|WT|W[A-Z0-9])/.test(m)) return 'WM';
    if (/^(UA|UE|UN|QA|QE|QN|GQ|U[A-Z0-9]|Q[A-Z0-9])/.test(m)) return 'DTV';
    if (/^(AR|AJ|AC|AM|A[A-Z0-9])/.test(m)) return 'AC';
    if (/^(NP|NT|XE|LH|LC|LS|HG|BE|N[A-Z0-9])/.test(m)) return 'IT';
    return 'Other';
  }

  /**
   * Normalizes Service Type string to canonical code + Summary row group
   */
  function classifyServiceType(rawServiceType) {
    const raw = String(rawServiceType || '').replace(/\s+/g, ' ').trim();
    const u = raw.toUpperCase();

    if (u === 'IH' || u.includes('IN-HOME') || u.includes('IN HOME')) {
      return { label: raw || 'IN-HOME', code: 'IH', group: 'IH/PS' };
    }
    if (u === 'PS' || u === 'PU' || u.includes('PICK-UP') || u.includes('PICK UP') || u.includes('PICKUP')) {
      return { label: raw || 'PICK-UP SERVICE', code: 'PS', group: 'IH/PS' };
    }
    if (u === 'II' || u.includes('INITIAL INSTALLATION') || u.includes('INSTALLATION')) {
      return { label: raw || 'Initial Installation', code: 'II', group: 'IIDM' };
    }
    if (u === 'DM' || u.includes('DEMONSTRATION') || u.includes('DEMO')) {
      return { label: raw || 'Demonstration', code: 'DM', group: 'IIDM' };
    }
    if (u === 'CC' || u.includes('CUSTOMER CARE') || u.includes('CARE')) {
      return { label: raw || 'Customer Care', code: 'CC', group: 'CC/CI' };
    }
    if (u === 'CI' || u.includes('CARRY IN') || u.includes('CARRY-IN') || u.includes('CARRYIN')) {
      return { label: raw || 'Carry In', code: 'CI', group: 'CC/CI' };
    }
    if (u === 'SR' || u.includes('STOCK REPAIR') || u.includes('STOCK')) {
      return { label: raw || 'Stock Repair', code: 'SR', group: 'SR' };
    }
    if (u === 'RH' || u.includes('RETURN HANDLING') || u.includes('RETURN')) {
      return { label: raw || 'Return Handling', code: 'RH', group: 'RH' };
    }
    return { label: raw || 'Other', code: 'OTHER', group: 'OTHER' };
  }

  /**
   * Evaluates Aging, Critical Call, and High Aging SLA status relative to Cutoff Date
   */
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
    let slaRule = '';
    if (rec.serviceCode === 'II' || rec.serviceCode === 'DM') {
      isHighAging = aging > 2;
      slaRule = 'II/DM > 2d';
    } else if (rec.serviceCode === 'IH' || rec.serviceCode === 'PS') {
      isHighAging = aging > 4;
      slaRule = 'IH/PS > 4d';
    } else if (rec.serviceCode === 'SR') {
      isHighAging = aging > 7;
      slaRule = 'SR > 7d';
    } else if (rec.serviceCode === 'RH') {
      isHighAging = aging > 20;
      slaRule = 'RH > 20d';
    }

    rec.aging = aging;
    rec.isCritical = isCritical;
    rec.isHighAging = isHighAging;
    rec.slaRule = slaRule;
    rec.typeLabel = getTypeTextLabel(rec);
    return rec;
  }

  function getTypeTextLabel(rec) {
    if (rec.isCritical && rec.isHighAging) return 'Critical · High Aging';
    if (rec.isCritical) return 'Critical';
    if (rec.isHighAging) return 'High Aging';
    return 'Normal';
  }

  function getAgingBucket(aging) {
    if (aging <= 2) return '0–2 Days';
    if (aging <= 7) return '3–7 Days';
    if (aging <= 10) return '8–10 Days';
    if (aging <= 14) return '11–14 Days';
    if (aging <= 30) return '15–30 Days';
    return '30+ Days';
  }

  /**
   * Hardcore Service-Type Colour Coding Rules:
   * - SR / RH/SR / RH : GREEN < 4   | YELLOW 4<>7   | RED > 7
   * - IIDM / II / DM  : GREEN < 1.5 | YELLOW 1.5<>2 | RED > 2
   * - IH / IH/PS      : GREEN < 2   | YELLOW 2<>3   | RED > 3
   * - CC / CC/CI      : GREEN < 2   | YELLOW 2<>3   | RED > 3
   * - PS / PU         : GREEN < 3   | YELLOW 3<>5   | RED > 5
   * - CI              : GREEN < 1.5 | YELLOW 1.5<>2 | RED > 2
   * - Total / Default : GREEN < 2   | YELLOW 2<>3   | RED > 3
   */
  function getServiceTypeColorThresholds(serviceKey) {
    const k = String(serviceKey || '').trim().toUpperCase();
    if (k === 'RH' || k.includes('RETURN')) {
      return { greenLt: 7, yellowMax: 12, code: 'RH' };
    }
    if (k === 'SR' || k === 'RH/SR' || k.includes('STOCK')) {
      return { greenLt: 4, yellowMax: 7, code: 'SR' };
    }
    if (k === 'II' || k.includes('INSTALL')) {
      return { greenLt: 1.5, yellowMax: 2, code: 'II' };
    }
    if (k === 'DM' || k.includes('DEMO')) {
      return { greenLt: 1.5, yellowMax: 2, code: 'DM' };
    }
    if (k === 'IIDM') {
      return { greenLt: 1.5, yellowMax: 2, code: 'IIDM' };
    }
    if (k === 'PS' || k === 'PU' || k.includes('PICK')) {
      return { greenLt: 3, yellowMax: 5, code: 'PS' };
    }
    if (k === 'CI' || k.includes('CARRY')) {
      return { greenLt: 1.5, yellowMax: 2, code: 'CI' };
    }
    if (k === 'IH' || k === 'IH/PS' || k.includes('IN-HOME') || k.includes('IN HOME')) {
      return { greenLt: 2, yellowMax: 3, code: 'IH' };
    }
    if (k === 'CC' || k === 'CC/CI' || k.includes('CARE')) {
      return { greenLt: 2, yellowMax: 3, code: 'CC' };
    }
    return { greenLt: 2, yellowMax: 3, code: 'TOTAL' };
  }

  function getHeatmapStyle(avgVal, count, serviceKey) {
    if (!count || count === 0) {
      return { bg: '#00b050', text: '#ffffff', display: '0', tier: 'zero' };
    }
    const { greenLt, yellowMax } = getServiceTypeColorThresholds(serviceKey);
    const rounded = Math.round(avgVal * 10) / 10;
    const display = rounded.toFixed(1);
    if (rounded < greenLt) {
      return { bg: '#00b050', text: '#ffffff', display, tier: 'green' };
    }
    if (rounded <= yellowMax) {
      return { bg: '#ffc000', text: '#000000', display, tier: 'yellow' };
    }
    return { bg: '#ff0000', text: '#ffffff', display, tier: 'red' };
  }

  function escapeStr(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 4. MULTI-SOURCE PARSER (Excel / CSV / TSV / HTML / Cross-Page Handoff)
  // ═════════════════════════════════════════════════════════════════════════
  function normalizeHeaderKey(rawHeader) {
    const clean = String(rawHeader || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) return '';
    if (clean === 'trackingno' || clean === 'trackingnumber' || clean === 'tracking' || clean === 'serviceorderno' || clean === 'serviceorder' || clean === 'sono') return 'trackingNo';
    if (clean === 'cpcode' || clean === 'asccode') return 'cpCode';
    if (clean === 'cpname' || clean === 'branchname' || clean === 'svc') return 'cpName';
    if (clean === 'ascrefno' || clean === 'ascrefnumber' || clean === 'ascref' || clean === 'ascjobno' || clean === 'jobno') return 'ascRefNo';
    if (clean === 'requesteddate' || clean === 'requestdate' || clean === 'reqdate' || clean === 'created' || clean === 'createddate' || clean === 'creationdate') return 'requestedDate';
    if (clean === 'servicetype' || clean === 'svctype' || clean === 'calltype') return 'serviceType';
    if (clean === 'modelcode' || clean === 'model' || clean === 'modelno' || clean === 'modelnumber') return 'modelCode';
    if (clean === 'serialno' || clean === 'serial' || clean === 'serialnumber' || clean === 'imei') return 'serialNo';
    if (clean === 'customername' || clean === 'customer' || clean === 'custname' || clean === 'cxname') return 'customerName';
    if (clean === 'firstanticipateddate' || clean === 'anticipateddate' || clean === 'appdate' || clean === 'appointmentdate' || clean === 'promisedate') return 'firstAnticipatedDate';
    if (clean === 'currentstatus' || clean === 'status') return 'currentStatus';
    if (clean === 'remarks' || clean === 'remark') return 'remarks';
    return '';
  }

  function parseDelimitedTextToGrid(text) {
    const raw = String(text || '');
    const trimmed = raw.trim();
    if (!trimmed) return [];

    // HTML Table paste support
    if (/<table[\s>]/i.test(trimmed) || /<tr[\s>]/i.test(trimmed)) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(trimmed, 'text/html');
      return Array.from(doc.querySelectorAll('tr')).map(tr =>
        Array.from(tr.querySelectorAll('th, td')).map(c => c.textContent.replace(/\s+/g, ' ').trim())
      ).filter(row => row.some(cell => cell.length > 0));
    }

    // Detect delimiter (tab first, else comma, else multi-space)
    const firstNonEmpty = raw.split(/\r?\n/).find(l => l.trim().length > 0) || '';
    const delimiter = firstNonEmpty.includes('\t') ? '\t' : (firstNonEmpty.includes(',') ? ',' : null);

    if (delimiter) {
      const rows = [];
      let row = [];
      let field = '';
      let inQuotes = false;
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (inQuotes) {
          if (ch === '"' && raw[i + 1] === '"') {
            field += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            field += ch;
          }
        } else {
          if (ch === '"' && field.length === 0) {
            inQuotes = true;
          } else if (ch === delimiter) {
            row.push(field.replace(/\s+/g, ' ').trim());
            field = '';
          } else if (ch === '\r') {
            continue;
          } else if (ch === '\n') {
            row.push(field.replace(/\s+/g, ' ').trim());
            if (row.some(c => c.length > 0)) rows.push(row);
            row = [];
            field = '';
          } else {
            field += ch;
          }
        }
      }
      row.push(field.replace(/\s+/g, ' ').trim());
      if (row.some(c => c.length > 0)) rows.push(row);
      return rows;
    }

    return raw
      .split(/\r?\n/)
      .filter(l => l.trim().length > 0)
      .map(l => l.trim().split(/\s{2,}/).map(c => c.replace(/\s+/g, ' ').trim()));
  }

  function parseGridToRecords(grid) {
    if (!grid || grid.length === 0) return [];

    // Locate header row within first 8 rows
    let headerIdx = -1;
    let colMap = {};
    for (let r = 0; r < Math.min(grid.length, 8); r++) {
      const mapped = {};
      let hits = 0;
      grid[r].forEach((cell, idx) => {
        const key = normalizeHeaderKey(cell);
        if (key && mapped[key] === undefined) {
          mapped[key] = idx;
          hits++;
        }
      });
      if (hits >= 3 && (mapped.trackingNo !== undefined || mapped.ascRefNo !== undefined || mapped.modelCode !== undefined)) {
        headerIdx = r;
        colMap = mapped;
        break;
      }
    }

    // Fallback positional mapping matching Image 2 (10 columns) if pasted without headers
    if (headerIdx === -1) {
      colMap = {
        trackingNo: 0,
        cpCode: 1,
        cpName: 2,
        ascRefNo: 3,
        requestedDate: 4,
        serviceType: 5,
        modelCode: 6,
        serialNo: 7,
        customerName: 8,
        firstAnticipatedDate: 9
      };
    }

    const startRow = headerIdx === -1 ? 0 : headerIdx + 1;
    const rawObjects = [];

    for (let r = startRow; r < grid.length; r++) {
      const row = grid[r];
      if (!row || !row.some(c => String(c || '').trim().length > 0)) continue;

      const getVal = (key) => {
        const idx = colMap[key];
        if (idx === undefined || idx >= row.length) return '';
        return String(row[idx] === null || row[idx] === undefined ? '' : row[idx]).replace(/\s+/g, ' ').trim();
      };

      const trackingNo = cleanCallId(getVal('trackingNo'));
      const ascRefNo = cleanCallId(getVal('ascRefNo')) || trackingNo;
      const modelCode = getVal('modelCode').toUpperCase();
      const requestedDateRaw = getVal('requestedDate');

      // Skip repeated header rows or completely blank/noise rows
      if (!ascRefNo && !modelCode) continue;
      if (normalizeHeaderKey(ascRefNo) === 'ascrefno' || normalizeHeaderKey(trackingNo) === 'trackingno') continue;

      rawObjects.push({
        trackingNo: trackingNo || ascRefNo,
        cpCode: getVal('cpCode'),
        cpName: getVal('cpName'),
        ascRefNo,
        requestedDate: formatDisplayDate(requestedDateRaw) || requestedDateRaw,
        serviceType: getVal('serviceType'),
        modelCode,
        serialNo: getVal('serialNo'),
        customerName: getVal('customerName'),
        firstAnticipatedDate: formatDisplayDate(getVal('firstAnticipatedDate')),
        importedStatus: getVal('currentStatus'),
        importedRemarks: getVal('remarks')
      });
    }

    return buildNormalizedRecords(rawObjects);
  }

  function parseCrossPageObjects(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const rawObjects = [];

    rows.forEach((obj) => {
      if (!obj || typeof obj !== 'object') return;
      const lookup = {};
      Object.keys(obj).forEach((k) => {
        const nk = normalizeHeaderKey(k);
        if (nk && lookup[nk] === undefined) {
          lookup[nk] = obj[k];
        }
      });

      const trackingNo = cleanCallId(lookup.trackingNo || obj['Tracking No'] || obj['Service Order No.'] || obj['Service Order No'] || '');
      const ascRefNo = cleanCallId(lookup.ascRefNo || obj['ASC Ref. No'] || obj['ASC Job No'] || '') || trackingNo;
      const modelCode = String(lookup.modelCode || obj['Model Code'] || obj['Model'] || '').toUpperCase().trim();
      if (!ascRefNo && !modelCode) return;

      const reqRaw = lookup.requestedDate || obj['Requested Date'] || obj['Created'] || obj['ASC Assigned'] || obj['Assigned'] || '';
      const antRaw = lookup.firstAnticipatedDate || obj['First Anticipated Date'] || obj['App Date'] || obj['Appointment Date'] || '';

      rawObjects.push({
        trackingNo: trackingNo || ascRefNo,
        cpCode: String(lookup.cpCode || '').trim(),
        cpName: String(lookup.cpName || '').trim(),
        ascRefNo,
        requestedDate: formatDisplayDate(reqRaw) || String(reqRaw || '').trim(),
        serviceType: String(lookup.serviceType || obj['Service Type'] || '').trim(),
        modelCode,
        serialNo: String(lookup.serialNo || obj['Serial No'] || obj['Serial'] || '').trim(),
        customerName: String(lookup.customerName || obj['Customer Name'] || '').trim(),
        firstAnticipatedDate: formatDisplayDate(antRaw),
        importedStatus: '',
        importedRemarks: ''
      });
    });

    return buildNormalizedRecords(rawObjects);
  }

  function buildNormalizedRecords(rawObjects) {
    const cutoffMidnight = isoToMidnight(state.cutoffDateIso);
    const seen = new Map();
    const result = [];

    rawObjects.forEach((item, idx) => {
      const refKey = item.ascRefNo || item.trackingNo || `ROW_${idx + 1}`;
      // Deduplicate identical ASC Ref. No across multiple uploaded files (latest wins)
      if (seen.has(refKey)) {
        const existingIdx = seen.get(refKey);
        result[existingIdx] = createRecordObject(item, refKey, cutoffMidnight);
      } else {
        seen.set(refKey, result.length);
        result.push(createRecordObject(item, refKey, cutoffMidnight));
      }
    });

    return result;
  }

  function createRecordObject(item, refKey, cutoffMidnight) {
    const svc = classifyServiceType(item.serviceType);
    const product = classifyProduct(item.modelCode);
    const saved = state.annotations[refKey] || {};

    // Only accept importedStatus if it matches one of the valid dropdown choices
    const validImportedStatus = STATUS_OPTIONS.includes(item.importedStatus) ? item.importedStatus : '';
    const currentStatus = saved.status !== undefined ? saved.status : validImportedStatus;
    const remarks = saved.remarks !== undefined ? saved.remarks : (item.importedRemarks || '');

    const rec = {
      id: refKey,
      trackingNo: item.trackingNo || refKey,
      cpCode: item.cpCode || '',
      cpName: item.cpName || '',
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
      currentStatus,
      remarks,
      aging: 0,
      isCritical: false,
      isHighAging: false,
      slaRule: '',
      typeLabel: 'Normal'
    };

    return evaluateRecordMetrics(rec, cutoffMidnight);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 5. PERSISTENCE (localStorage keyed by ASC Ref. No + Session Cache)
  // ═════════════════════════════════════════════════════════════════════════
  function loadAnnotationsFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_ANNOTATIONS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.annotations = parsed;
        }
      }
    } catch (e) {
      state.annotations = {};
    }
  }

  function saveAnnotationsToStorage() {
    try {
      localStorage.setItem(STORAGE_ANNOTATIONS_KEY, JSON.stringify(state.annotations));
    } catch (e) {}
  }

  function saveDatasetToStorage() {
    // Keep uploaded call dataset strictly in-memory for the active session so old
    // sessions never leak into new uploads. Purge any legacy cached dataset.
    try { localStorage.removeItem(STORAGE_DATASET_KEY); } catch (e) {}
  }

  const SESSION_HANDOFF_KEY = 'gspn_reports_handoff';

  function hydrateInitialSession() {
    loadAnnotationsFromStorage();
    try { localStorage.removeItem(STORAGE_DATASET_KEY); } catch (e) {}

    // Only accept explicit one-time sessionStorage handoff (e.g. Tools -> Merge File -> Analyze in Reports)
    try {
      const rawHandoff = sessionStorage.getItem(SESSION_HANDOFF_KEY);
      if (rawHandoff) {
        sessionStorage.removeItem(SESSION_HANDOFF_KEY);
        const handoff = JSON.parse(rawHandoff);
        if (handoff && Array.isArray(handoff.data) && handoff.data.length > 0) {
          let parsed = parseCrossPageObjects(handoff.data);
          if (parsed.length === 0 && Array.isArray(handoff.columns) && handoff.columns.length > 0) {
            const aoa = [handoff.columns].concat(
              handoff.data.map(row => handoff.columns.map(col => (row && row[col] !== undefined && row[col] !== null) ? row[col] : ''))
            );
            parsed = parseGridToRecords(aoa);
          }
          if (parsed.length > 0) {
            state.records = parsed;
            state.selectedIds.clear();
            state.sourceLabel = handoff.source || 'Merged Files (Session)';
            renderAll();
            notify(`Analyzed ${parsed.length} calls from ${state.sourceLabel}`, 'success');
            return;
          }
        }
      }
    } catch (e) {}

    // Always start clean — never auto-load stale previous sessions or sample data
    state.records = [];
    renderAll();
  }

  function clearAllSessionStorage() {
    try {
      localStorage.removeItem(STORAGE_DATASET_KEY);
      localStorage.removeItem(STORAGE_ANNOTATIONS_KEY);
      localStorage.removeItem(STORAGE_LAST_EXTRACTED_TS);
      localStorage.removeItem(CROSS_PAGE_STORAGE_KEY);
    } catch (e) {}

    state.records = [];
    state.sourceLabel = '';
    state.cutoffDateIso = getTodayIso();
    state.activeTab = 'all';
    state.selectedIds.clear();
    state.annotations = {};
    state.filters = { search: '', product: 'ALL', serviceGroup: 'ALL', status: 'ALL' };

    // Reset filter inputs
    const searchEl = document.getElementById('filterSearchInput');
    const prodEl = document.getElementById('filterProductSelect');
    const svcEl = document.getElementById('filterServiceSelect');
    const stEl = document.getElementById('filterStatusSelect');
    if (searchEl) searchEl.value = '';
    if (prodEl) prodEl.value = 'ALL';
    if (svcEl) svcEl.value = 'ALL';
    if (stEl) stEl.value = 'ALL';

    destroyCharts();
    renderAll();
    notify('Cleared all session data, saved statuses, and remarks for this page', 'success');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 6. ANALYTICS & SUMMARY MATRIX COMPUTATION
  // ═════════════════════════════════════════════════════════════════════════
  function computeSummaryMatrices() {
    const sums = {};
    const counts = {};

    SUMMARY_ROWS.forEach(rKey => {
      sums[rKey] = {};
      counts[rKey] = {};
      PRODUCT_COLS.forEach(pCol => {
        sums[rKey][pCol] = 0;
        counts[rKey][pCol] = 0;
      });
    });

    state.records.forEach(rec => {
      const p = PRODUCT_COLS.includes(rec.product) ? rec.product : 'Other';
      const rowGroup = (rec.serviceGroup === 'SR' || rec.serviceGroup === 'RH') ? 'RH/SR' : rec.serviceGroup;
      if (sums[rowGroup]) {
        sums[rowGroup][p] += rec.aging;
        counts[rowGroup][p] += 1;
      }
      // Always include in Total row for that product
      sums['Total'][p] += rec.aging;
      counts['Total'][p] += 1;
    });

    const avgMatrix = {};
    SUMMARY_ROWS.forEach(rKey => {
      avgMatrix[rKey] = {};
      PRODUCT_COLS.forEach(pCol => {
        const cnt = counts[rKey][pCol];
        const avg = cnt > 0 ? sums[rKey][pCol] / cnt : 0;
        avgMatrix[rKey][pCol] = {
          avg,
          count: cnt,
          style: getHeatmapStyle(avg, cnt, rKey)
        };
      });
    });

    return { avgMatrix, counts };
  }

  function getFilteredRecords() {
    const search = state.filters.search.trim().toLowerCase();
    return state.records.filter(rec => {
      if (state.activeTab === 'critical' && !rec.isCritical) return false;
      if (state.activeTab === 'highAging' && !rec.isHighAging) return false;

      if (state.filters.product !== 'ALL' && rec.product !== state.filters.product) return false;
      if (state.filters.serviceGroup !== 'ALL' && rec.serviceGroup !== state.filters.serviceGroup) return false;
      if (state.filters.status === '__UNSET__') {
        if (rec.currentStatus) return false;
      } else if (state.filters.status !== 'ALL' && rec.currentStatus !== state.filters.status) {
        return false;
      }

      if (search) {
        const hay = [
          rec.ascRefNo,
          rec.trackingNo,
          rec.modelCode,
          rec.serialNo,
          rec.customerName,
          rec.serviceType,
          rec.product,
          rec.currentStatus,
          rec.remarks
        ].join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 7. RENDERING ENGINE
  // ═════════════════════════════════════════════════════════════════════════
  function renderAll() {
    const cutoffInput = document.getElementById('cutoffDateInput');
    if (cutoffInput) cutoffInput.value = state.cutoffDateIso;

    const emptySection = document.getElementById('emptyStateSection');
    const contentSection = document.getElementById('analyticsContent');
    const metaLine = document.getElementById('workspaceMetaLine');

    if (state.records.length === 0) {
      if (emptySection) emptySection.classList.remove('hidden');
      if (contentSection) contentSection.classList.add('hidden');
      if (metaLine) {
        metaLine.textContent = 'Upload GSPN Excel/CSV/TSV files or analyze data from Extraction Tools · Critical & High Aging SLA tracking';
      }
      return;
    }

    if (emptySection) emptySection.classList.add('hidden');
    if (contentSection) contentSection.classList.remove('hidden');
    if (metaLine) {
      metaLine.textContent = `${state.sourceLabel || 'Uploaded Data'} · ${state.records.length} calls · Cutoff ${formatDisplayDate(state.cutoffDateIso)}`;
    }

    renderKpis();
    renderSummaryTables();
    renderAgingBucketsStrip();
    renderCharts();
    renderTabCounts();
    renderCallsTable();
  }

  function renderKpis() {
    const total = state.records.length;
    let fresh = 0;
    let critical = 0;
    let highAging = 0;
    let sumAging = 0;
    let maxAging = 0;

    state.records.forEach(r => {
      if (r.aging <= 2) fresh++;
      if (r.isCritical) critical++;
      if (r.isHighAging) highAging++;
      sumAging += r.aging;
      if (r.aging > maxAging) maxAging = r.aging;
    });

    const freshPct = total > 0 ? ((fresh / total) * 100).toFixed(1) : '0.0';
    const critPct = total > 0 ? ((critical / total) * 100).toFixed(1) : '0.0';
    const highPct = total > 0 ? ((highAging / total) * 100).toFixed(1) : '0.0';
    const avgAging = total > 0 ? (sumAging / total).toFixed(1) : '0.0';

    setText('kpiTotalCalls', String(total));
    setText('kpiFreshMeta', `${fresh} fresh (≤2d) · ${freshPct}%`);
    const freshBar = document.getElementById('kpiFreshBar');
    if (freshBar) freshBar.style.width = `${freshPct}%`;

    setText('kpiCriticalCalls', String(critical));
    setText('kpiCriticalPct', `${critPct}%`);

    setText('kpiHighAgingCalls', String(highAging));
    setText('kpiHighAgingPct', `${highPct}%`);

    setText('kpiAvgAging', avgAging);
    setText('kpiMaxAging', `Max ${maxAging}d`);
  }

  function renderSummaryTables() {
    const { avgMatrix, counts } = computeSummaryMatrices();

    // Average Aging Matrix Body
    const avgBody = document.getElementById('avgAgingBody');
    if (avgBody) {
      avgBody.innerHTML = SUMMARY_ROWS.map(rowKey => {
        const cells = PRODUCT_COLS.map(pCol => {
          const cell = avgMatrix[rowKey][pCol];
          const title = `${rowKey} · ${pCol}: Avg ${cell.style.display}d (${cell.count} calls)`;
          return `<td title="${escapeStr(title)}" style="background-color:${cell.style.bg}; color:${cell.style.text}; font-weight:700;">${cell.style.display}</td>`;
        }).join('');
        return `<tr><td class="row-label">${escapeStr(rowKey)}</td>${cells}</tr>`;
      }).join('');
    }

    // Call Count Matrix Body
    const countBody = document.getElementById('countMatrixBody');
    if (countBody) {
      countBody.innerHTML = SUMMARY_ROWS.map(rowKey => {
        let rowTotal = 0;
        const cells = PRODUCT_COLS.map(pCol => {
          const cnt = counts[rowKey][pCol];
          rowTotal += cnt;
          const bg = rowKey === 'Total' ? '#f1f5f9' : '#ffffff';
          return `<td style="background-color:${bg}; color:#0f172a; font-weight:${rowKey === 'Total' ? '700' : '600'};">${cnt}</td>`;
        }).join('');
        return `<tr><td class="row-label">${escapeStr(rowKey)}</td>${cells}<td style="background-color:#e2e8f0; color:#0f172a; font-weight:700;">${rowTotal}</td></tr>`;
      }).join('');
    }

    // Toggle visibility
    const avgWrap = document.getElementById('summaryAvgContainer');
    const cntWrap = document.getElementById('summaryCountContainer');
    const btnAvg = document.getElementById('btnSummaryModeAvg');
    const btnCnt = document.getElementById('btnSummaryModeCount');

    if (avgWrap && cntWrap) {
      avgWrap.classList.toggle('hidden', state.summaryMode !== 'avg');
      cntWrap.classList.toggle('hidden', state.summaryMode !== 'count');
    }
    if (btnAvg && btnCnt) {
      btnAvg.className = state.summaryMode === 'avg'
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
      btnCnt.className = state.summaryMode === 'count'
        ? 'px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    }
  }

  function renderAgingBucketsStrip() {
    const bucketOrder = ['0–2 Days', '3–7 Days', '8–10 Days', '11–14 Days', '15–30 Days', '30+ Days'];
    const bucketColors = {
      '0–2 Days': 'text-emerald-700',
      '3–7 Days': 'text-blue-700',
      '8–10 Days': 'text-amber-700',
      '11–14 Days': 'text-orange-700',
      '15–30 Days': 'text-rose-700',
      '30+ Days': 'text-red-800'
    };
    const counts = {};
    bucketOrder.forEach(b => { counts[b] = 0; });
    state.records.forEach(r => { counts[getAgingBucket(r.aging)]++; });

    const total = state.records.length || 1;
    const strip = document.getElementById('agingBucketsStrip');
    if (!strip) return;

    strip.innerHTML = bucketOrder.map(b => {
      const c = counts[b];
      const pct = Math.round((c / total) * 100);
      return `
        <div class="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 flex items-center justify-between">
          <div>
            <div class="text-[11px] font-semibold text-slate-500">${b}</div>
            <div class="font-display text-lg font-bold tabular-nums ${bucketColors[b]}">${c}</div>
          </div>
          <span class="text-xs font-mono text-slate-500 tabular-nums">${pct}%</span>
        </div>
      `;
    }).join('');
  }

  function destroyCharts() {
    if (state.charts.aging) {
      state.charts.aging.destroy();
      state.charts.aging = null;
    }
    if (state.charts.product) {
      state.charts.product.destroy();
      state.charts.product = null;
    }
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    destroyCharts();

    // 1. Aging Buckets Donut
    const bucketLabels = ['0–2d', '3–7d', '8–10d', '11–14d', '15–30d', '30+d'];
    const bucketFull = ['0–2 Days', '3–7 Days', '8–10 Days', '11–14 Days', '15–30 Days', '30+ Days'];
    const bucketVals = bucketFull.map(label => state.records.filter(r => getAgingBucket(r.aging) === label).length);

    const agingCanvas = document.getElementById('chartAgingBuckets');
    if (agingCanvas) {
      state.charts.aging = new Chart(agingCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: bucketLabels,
          datasets: [{
            data: bucketVals,
            backgroundColor: ['#16a34a', '#2563eb', '#d97706', '#ea580c', '#dc2626', '#7f1d1d'],
            borderWidth: 1,
            borderColor: '#ffffff'
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
          plugins: {
            legend: {
              position: 'right',
              labels: { boxWidth: 10, font: { family: 'Plus Jakarta Sans', size: 11 } }
            }
          }
        }
      });
    }

    // 2. Product-Wise Grouped Bar (Total vs Critical vs High Aging)
    const prodTotals = PRODUCT_COLS.map(p => state.records.filter(r => r.product === p).length);
    const prodCrit = PRODUCT_COLS.map(p => state.records.filter(r => r.product === p && r.isCritical).length);
    const prodHigh = PRODUCT_COLS.map(p => state.records.filter(r => r.product === p && r.isHighAging).length);

    const prodCanvas = document.getElementById('chartProductBreakdown');
    if (prodCanvas) {
      state.charts.product = new Chart(prodCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: PRODUCT_COLS,
          datasets: [
            { label: 'Total Calls', data: prodTotals, backgroundColor: '#0f2e59', borderRadius: 4 },
            { label: 'Critical', data: prodCrit, backgroundColor: '#dc2626', borderRadius: 4 },
            { label: 'High Aging', data: prodHigh, backgroundColor: '#d97706', borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'top',
              align: 'end',
              labels: { boxWidth: 10, font: { family: 'Plus Jakarta Sans', size: 11 } }
            }
          },
          scales: {
            x: { grid: { display: false }, ticks: { font: { family: 'Plus Jakarta Sans', size: 11, weight: '600' } } },
            y: { beginAtZero: true, ticks: { precision: 0, font: { family: 'JetBrains Mono', size: 11 } } }
          }
        }
      });
    }
  }

  function renderTabCounts() {
    const allCount = state.records.length;
    const critCount = state.records.filter(r => r.isCritical).length;
    const highCount = state.records.filter(r => r.isHighAging).length;

    setText('tabCountAll', String(allCount));
    setText('tabCountCritical', String(critCount));
    setText('tabCountHighAging', String(highCount));

    document.querySelectorAll('.tab-filter-btn').forEach(btn => {
      const isActive = btn.dataset.tab === state.activeTab;
      btn.className = isActive
        ? 'tab-filter-btn px-3.5 py-1.5 rounded-md text-xs font-semibold bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap cursor-pointer'
        : 'tab-filter-btn px-3.5 py-1.5 rounded-md text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer';
    });
  }

  function renderCallsTable() {
    const visible = getFilteredRecords();
    const tbody = document.getElementById('formattedCallsBody');
    if (!tbody) return;

    setText('tableShowingMeta', `Showing ${visible.length} of ${state.records.length} calls`);
    updateSelectionCounters(visible);

    if (visible.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="12" class="text-center py-10 text-slate-500 text-sm">
            No calls match the active tab and filter criteria.
          </td>
        </tr>
      `;
      return;
    }

    const rowsHtml = visible.map(rec => {
      const checked = state.selectedIds.has(rec.id);
      const rowClass = checked ? 'row-selected' : '';

      // Explicit text flag (never hue-only)
      let typeHtml = '<span class="text-xs font-medium text-slate-500">Normal</span>';
      if (rec.isCritical && rec.isHighAging) {
        typeHtml = '<span class="text-xs font-bold text-rose-700">Critical</span> <span class="text-slate-300">·</span> <span class="text-xs font-bold text-amber-700">High Aging</span>';
      } else if (rec.isCritical) {
        typeHtml = '<span class="text-xs font-bold text-rose-700">Critical</span>';
      } else if (rec.isHighAging) {
        typeHtml = '<span class="text-xs font-bold text-amber-700">High Aging</span>';
      }

      const statusOptionsHtml = ['<option value="">— Select —</option>']
        .concat(STATUS_OPTIONS.map(opt =>
          `<option value="${escapeStr(opt)}"${rec.currentStatus === opt ? ' selected' : ''}>${escapeStr(opt)}</option>`
        ))
        .join('');

      const agingClass = rec.isHighAging
        ? 'font-mono font-bold text-rose-700 text-right tabular-nums'
        : 'font-mono font-semibold text-slate-800 text-right tabular-nums';

      const antDateClass = rec.isCritical
        ? 'font-mono font-bold text-rose-700 tabular-nums'
        : 'font-mono text-slate-700 tabular-nums';

      const svcDisplay = rec.serviceCode !== 'OTHER'
        ? `${escapeStr(rec.serviceType)} <span class="text-slate-400 font-mono text-[11px]">(${rec.serviceCode})</span>`
        : escapeStr(rec.serviceType);

      return `
        <tr class="${rowClass}" data-id="${escapeStr(rec.id)}">
          <td class="text-center">
            <input
              type="checkbox"
              class="row-checkbox w-4 h-4 rounded border-slate-300 text-blue-600 cursor-pointer accent-blue-600"
              data-id="${escapeStr(rec.id)}"
              ${checked ? 'checked' : ''}
              aria-label="Select ${escapeStr(rec.ascRefNo)}"
            />
          </td>
          <td>${typeHtml}</td>
          <td>
            <select class="cell-select" data-id="${escapeStr(rec.id)}" aria-label="Current Status for ${escapeStr(rec.ascRefNo)}">
              ${statusOptionsHtml}
            </select>
          </td>
          <td class="font-mono font-semibold text-[#0f2e59] tabular-nums">${escapeStr(rec.ascRefNo)}</td>
          <td class="font-mono text-slate-700 tabular-nums">${escapeStr(rec.requestedDate || '—')}</td>
          <td>${svcDisplay}</td>
          <td class="${agingClass}" title="${escapeStr(rec.slaRule || 'Days from Requested Date')}">${rec.aging}d</td>
          <td class="font-mono text-slate-800">${escapeStr(rec.modelCode || '—')} <span class="text-[11px] text-slate-400">· ${rec.product}</span></td>
          <td class="font-mono text-slate-600">${escapeStr(rec.serialNo || '—')}</td>
          <td class="max-w-[240px] truncate" title="${escapeStr(rec.customerName)}">${escapeStr(rec.customerName || '—')}</td>
          <td class="${antDateClass}">${escapeStr(rec.firstAnticipatedDate || '—')}</td>
          <td>
            <input
              type="text"
              class="cell-remark"
              data-id="${escapeStr(rec.id)}"
              value="${escapeStr(rec.remarks)}"
              placeholder="Add remark..."
              aria-label="Remarks for ${escapeStr(rec.ascRefNo)}"
            />
          </td>
        </tr>
      `;
    }).join('');

    tbody.innerHTML = rowsHtml;
  }

  function updateSelectionCounters(visibleRecords) {
    const visible = visibleRecords || getFilteredRecords();
    const visibleSelectedCount = visible.filter(r => state.selectedIds.has(r.id)).length;
    const totalSelectedCount = state.selectedIds.size;

    setText('countCopySelected', String(totalSelectedCount));
    setText('countExportSelected', String(totalSelectedCount));
    setText('countCopyAll', String(visible.length));
    setText('countExportAll', String(visible.length));

    const btnCopySel = document.getElementById('btnCopySelected');
    const btnExpSel = document.getElementById('btnExportSelected');
    if (btnCopySel) btnCopySel.disabled = totalSelectedCount === 0;
    if (btnExpSel) btnExpSel.disabled = totalSelectedCount === 0;

    const selectAllCb = document.getElementById('selectAllVisibleCheckbox');
    if (selectAllCb) {
      selectAllCb.checked = visible.length > 0 && visibleSelectedCount === visible.length;
      selectAllCb.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < visible.length;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 8. COPY FOR MAIL & EXCEL EXPORTS
  // ═════════════════════════════════════════════════════════════════════════
  async function writeClipboardHtmlAndText(html, plainText, successMsg) {
    try {
      if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        const item = new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' })
        });
        await navigator.clipboard.write([item]);
        notify(successMsg, 'success');
        return;
      }
    } catch (e) {
      // Fallback below
    }

    try {
      const temp = document.createElement('div');
      temp.style.position = 'fixed';
      temp.style.left = '-9999px';
      temp.innerHTML = html;
      document.body.appendChild(temp);
      const range = document.createRange();
      range.selectNodeContents(temp);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('copy');
      sel.removeAllRanges();
      document.body.removeChild(temp);
      notify(successMsg, 'success');
    } catch (err) {
      notify('Copy failed — please allow clipboard permissions', 'error');
    }
  }

  function copySummaryForMail() {
    if (state.records.length === 0) return;
    const { avgMatrix, counts } = computeSummaryMatrices();
    const isCount = state.summaryMode === 'count';

    let html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:13px;color:#0f172a;">`;
    html += `<div style="font-weight:700;margin-bottom:6px;">${isCount ? 'Product &amp; Service Type Call Count' : 'Average Aging Summary'} (${formatDisplayDate(state.cutoffDateIso)})</div>`;
    html += `<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:12px;text-align:center;">`;

    // Header row
    const headers = isCount ? ['Call Count', ...PRODUCT_COLS, 'Row Total'] : ['Average Aging', ...PRODUCT_COLS];
    html += `<tr>${headers.map(h => `<th style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:6px 14px;min-width:68px;">${h}</th>`).join('')}</tr>`;

    const tsvRows = [headers.join('\t')];

    SUMMARY_ROWS.forEach(rowKey => {
      const tsvLine = [rowKey];
      let rowHtml = `<tr><td style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:6px 14px;">${rowKey}</td>`;
      let rowSum = 0;

      PRODUCT_COLS.forEach(pCol => {
        if (isCount) {
          const cnt = counts[rowKey][pCol];
          rowSum += cnt;
          tsvLine.push(String(cnt));
          const bg = rowKey === 'Total' ? '#f1f5f9' : '#ffffff';
          rowHtml += `<td style="background-color:${bg};color:#000000;font-weight:${rowKey === 'Total' ? '700' : '400'};border:1px solid #000000;padding:6px 14px;">${cnt}</td>`;
        } else {
          const cell = avgMatrix[rowKey][pCol];
          tsvLine.push(cell.style.display);
          rowHtml += `<td style="background-color:${cell.style.bg};color:${cell.style.text};font-weight:700;border:1px solid #000000;padding:6px 14px;">${cell.style.display}</td>`;
        }
      });

      if (isCount) {
        tsvLine.push(String(rowSum));
        rowHtml += `<td style="background-color:#e2e8f0;color:#000000;font-weight:700;border:1px solid #000000;padding:6px 14px;">${rowSum}</td>`;
      }

      rowHtml += `</tr>`;
      html += rowHtml;
      tsvRows.push(tsvLine.join('\t'));
    });

    html += `</table>`;
    if (!isCount) {
      html += `<br/><table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:11px;min-width:440px;">` +
        `<tr><th colspan="2" style="background-color:#f8fafc;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:left;">Service Type</th>` +
        `<th colspan="3" style="background-color:#f8fafc;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">Colour Coding</th></tr>` +
        `<tr><th style="background-color:#ffffff;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:left;">Service Type</th>` +
        `<th style="background-color:#ffffff;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">Code</th>` +
        `<th style="background-color:#00b050;color:#ffffff;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">GREEN</th>` +
        `<th style="background-color:#ffc000;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">YELLOW</th>` +
        `<th style="background-color:#ff0000;color:#ffffff;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">RED</th></tr>` +
        COLOR_CODING_RULES.map(rule =>
          `<tr><td style="background-color:#ffffff;color:#000000;border:1px solid #000000;padding:5px 10px;text-align:left;">${escapeStr(rule.name)}</td>` +
          `<td style="background-color:#ffffff;color:#000000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">${escapeStr(rule.code)}</td>` +
          `<td style="background-color:#e2efda;color:#006100;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">${escapeStr(rule.greenLabel)}</td>` +
          `<td style="background-color:#fff2cc;color:#7f6000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">${escapeStr(rule.yellowLabel)}</td>` +
          `<td style="background-color:#fce4d6;color:#c00000;font-weight:700;border:1px solid #000000;padding:5px 10px;text-align:center;">${escapeStr(rule.redLabel)}</td></tr>`
        ).join('') + `</table>`;
    }
    html += `</div>`;
    writeClipboardHtmlAndText(
      html,
      tsvRows.join('\n'),
      `Copied ${isCount ? 'Call Count' : 'Average Aging'} summary for Email`
    );
  }

  function buildExportRows(recordsList) {
    return recordsList.map(r => ({
      'Type': r.typeLabel,
      'Current Status': r.currentStatus || '',
      'ASC Ref. No': r.ascRefNo,
      'Requested Date': r.requestedDate,
      'Service Type': r.serviceType,
      'Aging': r.aging,
      'Model Code': r.modelCode,
      'Product': r.product,
      'Serial No': r.serialNo,
      'Customer Name': r.customerName,
      'First Anticipated Date': r.firstAnticipatedDate,
      'Remarks': r.remarks || ''
    }));
  }

  function copyCallsToClipboard(recordsList, label) {
    if (!recordsList || recordsList.length === 0) {
      notify('No rows available to copy', 'error');
      return;
    }

    const rows = buildExportRows(recordsList);
    const headers = Object.keys(rows[0]);

    let html = `<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:12px;">`;
    html += `<tr>${headers.map(h => `<th style="background-color:#0f2e59;color:#ffffff;font-weight:700;border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">${escapeStr(h)}</th>`).join('')}</tr>`;
    const tsv = [headers.join('\t')];

    rows.forEach((row, idx) => {
      const bg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
      html += `<tr>${headers.map(h => `<td style="background-color:${bg};color:#0f172a;border:1px solid #cbd5e1;padding:5px 10px;">${escapeStr(row[h])}</td>`).join('')}</tr>`;
      tsv.push(headers.map(h => String(row[h] === null || row[h] === undefined ? '' : row[h]).replace(/\t|\r|\n/g, ' ')).join('\t'));
    });

    html += `</table>`;
    writeClipboardHtmlAndText(html, tsv.join('\n'), `Copied ${recordsList.length} ${label} rows`);
  }

  async function downloadSummaryExcel() {
    if (state.records.length === 0) return;
    const { avgMatrix, counts } = computeSummaryMatrices();
    const fileName = `SVC_Analytics_Summary_${state.cutoffDateIso}.xlsx`;

    if (typeof ExcelJS !== 'undefined') {
      try {
        const wb = new ExcelJS.Workbook();
        wb.creator = 'GSPN Tools';

        // Sheet 1: Summary (Average Aging + Call Counts)
        const ws = wb.addWorksheet('Summary');
        const thinBorder = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          right: { style: 'thin', color: { argb: 'FF000000' } }
        };

        const toArgb = (hex) => 'FF' + hex.replace('#', '').toUpperCase();

        // Title
        ws.mergeCells('A1:G1');
        const tCell = ws.getCell('A1');
        tCell.value = `Average Aging Summary (${formatDisplayDate(state.cutoffDateIso)})`;
        tCell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
        tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
        tCell.alignment = { vertical: 'middle', horizontal: 'center' };
        ws.getRow(1).height = 24;

        // Average Aging Header
        const avgHeaderRow = ws.getRow(2);
        avgHeaderRow.height = 22;
        ['Average Aging', ...PRODUCT_COLS].forEach((h, i) => {
          const c = avgHeaderRow.getCell(i + 1);
          c.value = h;
          c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
          c.alignment = { vertical: 'middle', horizontal: 'center' };
          c.border = thinBorder;
        });

        // Average Aging Data Rows
        SUMMARY_ROWS.forEach((rowKey, rIdx) => {
          const row = ws.getRow(3 + rIdx);
          row.height = 22;
          const lbl = row.getCell(1);
          lbl.value = rowKey;
          lbl.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
          lbl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
          lbl.alignment = { vertical: 'middle', horizontal: 'center' };
          lbl.border = thinBorder;

          PRODUCT_COLS.forEach((pCol, cIdx) => {
            const cellData = avgMatrix[rowKey][pCol];
            const c = row.getCell(cIdx + 2);
            c.value = cellData.count > 0 ? Number(cellData.style.display) : 0;
            c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: toArgb(cellData.style.text) } };
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: toArgb(cellData.style.bg) } };
            c.alignment = { vertical: 'middle', horizontal: 'center' };
            c.border = thinBorder;
          });
        });

        // Call Count Matrix (starting 2 rows below Average Aging)
        const countStartRow = 3 + SUMMARY_ROWS.length + 2;
        ws.mergeCells(countStartRow, 1, countStartRow, PRODUCT_COLS.length + 2);
        const cTitle = ws.getCell(countStartRow, 1);
        cTitle.value = 'Product × Service Type Call Count Breakdown';
        cTitle.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
        cTitle.alignment = { vertical: 'middle', horizontal: 'center' };
        ws.getRow(countStartRow).height = 22;

        const cntHead = ws.getRow(countStartRow + 1);
        cntHead.height = 20;
        ['Call Count', ...PRODUCT_COLS, 'Row Total'].forEach((h, i) => {
          const c = cntHead.getCell(i + 1);
          c.value = h;
          c.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } };
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
          c.alignment = { vertical: 'middle', horizontal: 'center' };
          c.border = thinBorder;
        });

        SUMMARY_ROWS.forEach((rowKey, rIdx) => {
          const row = ws.getRow(countStartRow + 2 + rIdx);
          row.height = 20;
          const lbl = row.getCell(1);
          lbl.value = rowKey;
          lbl.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } };
          lbl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
          lbl.alignment = { vertical: 'middle', horizontal: 'center' };
          lbl.border = thinBorder;

          let rowTotal = 0;
          PRODUCT_COLS.forEach((pCol, cIdx) => {
            const cnt = counts[rowKey][pCol];
            rowTotal += cnt;
            const c = row.getCell(cIdx + 2);
            c.value = cnt;
            c.font = { name: 'Calibri', size: 10, bold: rowKey === 'Total' };
            c.alignment = { vertical: 'middle', horizontal: 'center' };
            c.border = thinBorder;
          });
          const totC = row.getCell(PRODUCT_COLS.length + 2);
          totC.value = rowTotal;
          totC.font = { name: 'Calibri', size: 10, bold: true };
          totC.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
          totC.alignment = { vertical: 'middle', horizontal: 'center' };
          totC.border = thinBorder;
        });

        // Hardcore Colour Coding Reference Table
        const ccStart = countStartRow + 2 + SUMMARY_ROWS.length + 2;
        ws.mergeCells(ccStart, 3, ccStart, 5);
        const rCcTop = ws.getRow(ccStart);
        rCcTop.height = 22;
        for (let c = 1; c <= 5; c++) {
          const cell = rCcTop.getCell(c);
          cell.value = c === 3 ? 'Colour Coding' : '';
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF000000' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c >= 3 ? 'FFE2E8F0' : 'FFFFFFFF' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.border = thinBorder;
        }

        const rCcBand = ws.getRow(ccStart + 1);
        rCcBand.height = 22;
        const ccBandVals = ['', '', 'GREEN', 'YELLOW', 'RED'];
        const ccBandFills = ['FFFFFFFF', 'FFFFFFFF', 'FF00B050', 'FFFFC000', 'FFFF0000'];
        const ccBandFonts = ['FF000000', 'FF000000', 'FFFFFFFF', 'FF000000', 'FFFFFFFF'];
        for (let c = 1; c <= 5; c++) {
          const cell = rCcBand.getCell(c);
          cell.value = ccBandVals[c - 1];
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: ccBandFonts[c - 1] } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ccBandFills[c - 1] } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.border = thinBorder;
        }

        const rCcSub = ws.getRow(ccStart + 2);
        rCcSub.height = 20;
        ['Service Type', 'Code', '', '', ''].forEach((val, idx) => {
          const cell = rCcSub.getCell(idx + 1);
          cell.value = val;
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
          cell.alignment = { vertical: 'middle', horizontal: idx === 0 ? 'left' : 'center' };
          cell.border = thinBorder;
        });

        COLOR_CODING_RULES.forEach((rule, idx) => {
          const r = ws.getRow(ccStart + 3 + idx);
          r.height = 20;
          const vals = [rule.name, rule.code, rule.greenLabel, rule.yellowLabel, rule.redLabel];
          const fills = ['FFFFFFFF', 'FFFFFFFF', 'FFE2EFDA', 'FFFFF2CC', 'FFFCE4D6'];
          const fonts = ['FF000000', 'FF000000', 'FF006100', 'FF7F6000', 'FFC00000'];
          vals.forEach((v, cIdx) => {
            const cell = r.getCell(cIdx + 1);
            cell.value = v;
            cell.font = { name: 'Calibri', size: 10, bold: cIdx >= 1, color: { argb: fonts[cIdx] } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fills[cIdx] } };
            cell.alignment = { vertical: 'middle', horizontal: cIdx === 0 ? 'left' : 'center' };
            cell.border = thinBorder;
          });
        });

        ws.columns = [
          { width: 22 }, { width: 13 }, { width: 13 }, { width: 13 },
          { width: 13 }, { width: 13 }, { width: 13 }, { width: 14 }
        ];

        // Sheet 2: Formatted Calls
        appendCallsWorksheet(wb, 'Formatted Calls', state.records);

        const buf = await wb.xlsx.writeBuffer();
        triggerBlobDownload(buf, fileName);
        notify(`Downloaded ${fileName}`, 'success');
        return;
      } catch (err) {
        console.warn('[Reports] ExcelJS export failed, falling back to SheetJS:', err);
      }
    }

    // SheetJS fallback
    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();
      const sumAoA = [
        ['Average Aging', ...PRODUCT_COLS],
        ...SUMMARY_ROWS.map(rowKey => [rowKey, ...PRODUCT_COLS.map(p => avgMatrix[rowKey][p].style.display)]),
        [],
        ['Call Count', ...PRODUCT_COLS, 'Row Total'],
        ...SUMMARY_ROWS.map(rowKey => {
          const vals = PRODUCT_COLS.map(p => counts[rowKey][p]);
          return [rowKey, ...vals, vals.reduce((a, b) => a + b, 0)];
        })
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sumAoA), 'Summary');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildExportRows(state.records)), 'Formatted Calls');
      XLSX.writeFile(wb, fileName);
      notify(`Downloaded ${fileName}`, 'success');
    }
  }

  async function downloadCallsExcel(recordsList, suffixLabel) {
    if (!recordsList || recordsList.length === 0) {
      notify('No rows available to export', 'error');
      return;
    }

    const fileName = `SVC_Calls_${suffixLabel}_${state.cutoffDateIso}.xlsx`;

    if (typeof ExcelJS !== 'undefined') {
      try {
        const wb = new ExcelJS.Workbook();
        wb.creator = 'GSPN Tools';
        appendCallsWorksheet(wb, 'Formatted Calls', recordsList);
        const buf = await wb.xlsx.writeBuffer();
        triggerBlobDownload(buf, fileName);
        notify(`Exported ${recordsList.length} rows to ${fileName}`, 'success');
        return;
      } catch (err) {
        console.warn('[Reports] ExcelJS calls export failed, falling back to SheetJS:', err);
      }
    }

    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildExportRows(recordsList)), 'Formatted Calls');
      XLSX.writeFile(wb, fileName);
      notify(`Exported ${recordsList.length} rows to ${fileName}`, 'success');
    }
  }

  function appendCallsWorksheet(wb, sheetName, recordsList) {
    const ws = wb.addWorksheet(sheetName);
    const cols = [
      { header: 'Type', key: 'type', width: 20 },
      { header: 'Current Status', key: 'status', width: 18 },
      { header: 'ASC Ref. No', key: 'ref', width: 16 },
      { header: 'Requested Date', key: 'reqDate', width: 15 },
      { header: 'Service Type', key: 'svcType', width: 20 },
      { header: 'Aging', key: 'aging', width: 10 },
      { header: 'Model Code', key: 'model', width: 20 },
      { header: 'Product', key: 'product', width: 10 },
      { header: 'Serial No', key: 'serial', width: 20 },
      { header: 'Customer Name', key: 'customer', width: 28 },
      { header: 'First Anticipated Date', key: 'firstAnt', width: 20 },
      { header: 'Remarks', key: 'remarks', width: 30 }
    ];
    ws.columns = cols;

    const border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
    };

    const hRow = ws.getRow(1);
    hRow.height = 24;
    cols.forEach((c, idx) => {
      const cell = hRow.getCell(idx + 1);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
      cell.alignment = { vertical: 'middle', horizontal: idx === 5 ? 'center' : 'left' };
      cell.border = border;
    });

    recordsList.forEach((r, idx) => {
      const row = ws.addRow({
        type: r.typeLabel,
        status: r.currentStatus || '',
        ref: r.ascRefNo,
        reqDate: r.requestedDate,
        svcType: r.serviceType,
        aging: r.aging,
        model: r.modelCode,
        product: r.product,
        serial: r.serialNo,
        customer: r.customerName,
        firstAnt: r.firstAnticipatedDate,
        remarks: r.remarks || ''
      });
      row.height = 20;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
        if (colNumber === 3 || colNumber === 9) {
          cell.numFmt = '@';
        }
        if (colNumber === 6) {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          if (r.isHighAging) {
            cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFDC2626' } };
          }
        }
        if (colNumber === 11 && r.isCritical) {
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFDC2626' } };
        }
        cell.border = border;
      });
    });
  }

  function triggerBlobDownload(buffer, fileName) {
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 9. FILE UPLOAD & PASTE HANDLERS
  // ═════════════════════════════════════════════════════════════════════════
  async function handleFilesUpload(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const combinedRaw = [];
    const fileNames = [];

    for (const file of files) {
      fileNames.push(file.name);
      const ext = file.name.split('.').pop().toLowerCase();

      if ((ext === 'xlsx' || ext === 'xls') && typeof XLSX !== 'undefined') {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const isZipOrOle = (bytes.length >= 4) && (
          (bytes[0] === 0x50 && bytes[1] === 0x4B) ||
          (bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0)
        );
        const headText = !isZipOrOle
          ? new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 8192)))
          : '';

        if (!isZipOrOle && /<!doctype|<html|<head|<meta|<style|<table|<tr/i.test(headText)) {
          const htmlText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
          const grid = parseDelimitedTextToGrid(htmlText);
          if (window.DateFormatGuard) window.DateFormatGuard.validateGrid(grid, file.name);
          const parsed = parseGridToRecords(grid);
          combinedRaw.push(...parsed);
        } else if (!isZipOrOle && headText.includes('\t') && !/<Workbook\b/i.test(headText)) {
          const tsvText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
          const grid = parseDelimitedTextToGrid(tsvText);
          if (window.DateFormatGuard) window.DateFormatGuard.validateGrid(grid, file.name);
          const parsed = parseGridToRecords(grid);
          combinedRaw.push(...parsed);
        } else {
          const wb = XLSX.read(buffer, { type: 'array', cellDates: false, cellNF: true, cellText: true });
          if (window.DateFormatGuard) window.DateFormatGuard.validateWorkbook(wb, file.name);
          const firstSheet = wb.Sheets[wb.SheetNames[0]];
          const aoa = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '', raw: true });
          const parsed = parseGridToRecords(aoa);
          combinedRaw.push(...parsed);
        }
      } else {
        const text = await file.text();
        const grid = parseDelimitedTextToGrid(text);
        if (window.DateFormatGuard) window.DateFormatGuard.validateGrid(grid, file.name);
        const parsed = parseGridToRecords(grid);
        combinedRaw.push(...parsed);
      }
    }

    if (combinedRaw.length === 0) {
      notify('No valid service-order rows found in the uploaded file(s)', 'error');
      return;
    }

    // Deduplicate & re-attach saved annotations
    state.records = buildNormalizedRecords(combinedRaw);
    state.selectedIds.clear();
    state.sourceLabel = fileNames.length === 1 ? fileNames[0] : `${fileNames.length} files merged`;
    saveDatasetToStorage();
    closeUploadModal();
    renderAll();
    notify(`Loaded ${state.records.length} calls from ${state.sourceLabel}`, 'success');
  }

  function handlePastedText(rawText) {
    if (!rawText || !rawText.trim()) {
      notify('Please paste GSPN table data first', 'error');
      return;
    }

    const grid = parseDelimitedTextToGrid(rawText);
    const parsed = parseGridToRecords(grid);
    if (parsed.length === 0) {
      notify('Could not recognize any call rows in the pasted data', 'error');
      return;
    }

    state.records = parsed;
    state.selectedIds.clear();
    state.sourceLabel = 'Pasted GSPN Data';
    saveDatasetToStorage();
    closeUploadModal();
    renderAll();
    notify(`Analyzed ${state.records.length} pasted calls`, 'success');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 10. UI HELPERS & EVENT WIRING
  // ═════════════════════════════════════════════════════════════════════════
  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function notify(message, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(message, type || 'success');
    }
  }

  function openUploadModal(focusPaste) {
    const modal = document.getElementById('uploadModal');
    if (modal) modal.classList.remove('hidden');
    if (focusPaste) {
      const ta = document.getElementById('pasteDataInput');
      if (ta) setTimeout(() => ta.focus(), 50);
    }
  }

  function closeUploadModal() {
    const modal = document.getElementById('uploadModal');
    if (modal) modal.classList.add('hidden');
    const ta = document.getElementById('pasteDataInput');
    if (ta) ta.value = '';
    const fi = document.getElementById('modalFileInput');
    if (fi) fi.value = '';
    const qfi = document.getElementById('quickFileInput');
    if (qfi) qfi.value = '';
  }

  function openClearModal() {
    const modal = document.getElementById('clearConfirmModal');
    if (modal) modal.classList.remove('hidden');
  }

  function closeClearModal() {
    const modal = document.getElementById('clearConfirmModal');
    if (modal) modal.classList.add('hidden');
  }

  function wireDropzone(zoneEl, inputEl) {
    if (!zoneEl || !inputEl) return;

    zoneEl.addEventListener('click', (e) => {
      if (e.target.closest('button') || e.target.closest('a')) return;
      inputEl.click();
    });

    zoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      zoneEl.classList.add('dropzone-active');
    });

    zoneEl.addEventListener('dragleave', () => {
      zoneEl.classList.remove('dropzone-active');
    });

    zoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      zoneEl.classList.remove('dropzone-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFilesUpload(e.dataTransfer.files);
      }
    });

    inputEl.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleFilesUpload(e.target.files);
      }
    });
  }

  function bindEvents() {
    // Cutoff Date change -> recalculate aging, critical, high aging in real time
    const cutoffInput = document.getElementById('cutoffDateInput');
    if (cutoffInput) {
      cutoffInput.value = state.cutoffDateIso;
      cutoffInput.addEventListener('change', () => {
        if (!cutoffInput.value) return;
        state.cutoffDateIso = cutoffInput.value;
        const cutoffMidnight = isoToMidnight(state.cutoffDateIso);
        state.records.forEach(r => evaluateRecordMetrics(r, cutoffMidnight));
        saveDatasetToStorage();
        renderAll();
      });
    }

    // Upload / Paste modal triggers
    const btnOpenUpload = document.getElementById('btnOpenUploadModal');
    const btnCloseUpload = document.getElementById('btnCloseUploadModal');
    const btnCancelUpload = document.getElementById('btnCancelUploadModal');
    const btnParsePaste = document.getElementById('btnParsePastedData');
    const btnEmptyFiles = document.getElementById('btnEmptyUploadFiles');
    const btnEmptyPaste = document.getElementById('btnEmptyOpenPaste');
    const quickFileInput = document.getElementById('quickFileInput');

    if (btnOpenUpload) btnOpenUpload.addEventListener('click', () => openUploadModal(false));
    if (btnCloseUpload) btnCloseUpload.addEventListener('click', closeUploadModal);
    if (btnCancelUpload) btnCancelUpload.addEventListener('click', closeUploadModal);
    if (btnParsePaste) {
      btnParsePaste.addEventListener('click', () => {
        const ta = document.getElementById('pasteDataInput');
        handlePastedText(ta ? ta.value : '');
      });
    }
    if (btnEmptyFiles && quickFileInput) {
      btnEmptyFiles.addEventListener('click', () => quickFileInput.click());
    }
    if (btnEmptyPaste) {
      btnEmptyPaste.addEventListener('click', () => openUploadModal(true));
    }

    wireDropzone(document.getElementById('inlineDropzone'), quickFileInput);
    wireDropzone(document.getElementById('modalDropzone'), document.getElementById('modalFileInput'));

    // Clear All modal triggers
    const btnOpenClear = document.getElementById('btnOpenClearModal');
    const btnCancelClear = document.getElementById('btnCancelClearModal');
    const btnConfirmClear = document.getElementById('btnConfirmClearAll');

    if (btnOpenClear) btnOpenClear.addEventListener('click', openClearModal);
    if (btnCancelClear) btnCancelClear.addEventListener('click', closeClearModal);
    if (btnConfirmClear) {
      btnConfirmClear.addEventListener('click', () => {
        closeClearModal();
        clearAllSessionStorage();
      });
    }

    // Close modals on backdrop click or Escape key
    ['uploadModal', 'clearConfirmModal'].forEach(id => {
      const m = document.getElementById(id);
      if (m) {
        m.addEventListener('click', (e) => {
          if (e.target === m) m.classList.add('hidden');
        });
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeUploadModal();
        closeClearModal();
      }
    });

    // Summary mode toggle + Mail Copy + Summary Excel
    const btnAvg = document.getElementById('btnSummaryModeAvg');
    const btnCnt = document.getElementById('btnSummaryModeCount');
    if (btnAvg) {
      btnAvg.addEventListener('click', () => {
        state.summaryMode = 'avg';
        renderSummaryTables();
      });
    }
    if (btnCnt) {
      btnCnt.addEventListener('click', () => {
        state.summaryMode = 'count';
        renderSummaryTables();
      });
    }

    const btnCopyMail = document.getElementById('btnCopySummaryMail');
    const btnDownSum = document.getElementById('btnDownloadSummaryExcel');
    if (btnCopyMail) btnCopyMail.addEventListener('click', copySummaryForMail);
    if (btnDownSum) btnDownSum.addEventListener('click', downloadSummaryExcel);

    // Tab group buttons (single table filter)
    document.querySelectorAll('.tab-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab || 'all';
        renderTabCounts();
        renderCallsTable();
      });
    });

    // Secondary filters
    const searchEl = document.getElementById('filterSearchInput');
    const prodEl = document.getElementById('filterProductSelect');
    const svcEl = document.getElementById('filterServiceSelect');
    const stEl = document.getElementById('filterStatusSelect');

    if (searchEl) {
      searchEl.addEventListener('input', () => {
        state.filters.search = searchEl.value;
        renderCallsTable();
      });
    }
    if (prodEl) {
      prodEl.addEventListener('change', () => {
        state.filters.product = prodEl.value;
        renderCallsTable();
      });
    }
    if (svcEl) {
      svcEl.addEventListener('change', () => {
        state.filters.serviceGroup = svcEl.value;
        renderCallsTable();
      });
    }
    if (stEl) {
      stEl.addEventListener('change', () => {
        state.filters.status = stEl.value;
        renderCallsTable();
      });
    }

    // Select-All visible rows checkbox
    const selectAllCb = document.getElementById('selectAllVisibleCheckbox');
    if (selectAllCb) {
      selectAllCb.addEventListener('change', () => {
        const visible = getFilteredRecords();
        visible.forEach(r => {
          if (selectAllCb.checked) state.selectedIds.add(r.id);
          else state.selectedIds.delete(r.id);
        });
        renderCallsTable();
      });
    }

    // Delegated table events: Checkbox, Status dropdown, Remarks input
    const tbody = document.getElementById('formattedCallsBody');
    if (tbody) {
      tbody.addEventListener('change', (e) => {
        const cb = e.target.closest('.row-checkbox');
        if (cb) {
          const id = cb.dataset.id;
          if (cb.checked) state.selectedIds.add(id);
          else state.selectedIds.delete(id);
          const tr = cb.closest('tr');
          if (tr) tr.classList.toggle('row-selected', cb.checked);
          updateSelectionCounters();
          return;
        }

        const sel = e.target.closest('.cell-select');
        if (sel) {
          const id = sel.dataset.id;
          const rec = state.records.find(r => r.id === id);
          if (rec) {
            rec.currentStatus = sel.value;
            state.annotations[rec.ascRefNo] = {
              status: rec.currentStatus,
              remarks: rec.remarks,
              updatedAt: new Date().toISOString()
            };
            saveAnnotationsToStorage();
            // If filtering by Current Status, refresh view
            if (state.filters.status !== 'ALL') {
              renderCallsTable();
            }
          }
        }
      });

      tbody.addEventListener('input', (e) => {
        const inp = e.target.closest('.cell-remark');
        if (inp) {
          const id = inp.dataset.id;
          const rec = state.records.find(r => r.id === id);
          if (rec) {
            rec.remarks = inp.value;
            state.annotations[rec.ascRefNo] = {
              status: rec.currentStatus,
              remarks: rec.remarks,
              updatedAt: new Date().toISOString()
            };
            saveAnnotationsToStorage();
          }
        }
      });
    }

    // Separate Explicit Export & Copy buttons (Selected vs All)
    const btnCopySel = document.getElementById('btnCopySelected');
    const btnCopyAll = document.getElementById('btnCopyAll');
    const btnExpSel = document.getElementById('btnExportSelected');
    const btnExpAll = document.getElementById('btnExportAll');

    if (btnCopySel) {
      btnCopySel.addEventListener('click', () => {
        const selected = state.records.filter(r => state.selectedIds.has(r.id));
        copyCallsToClipboard(selected, 'selected');
      });
    }
    if (btnCopyAll) {
      btnCopyAll.addEventListener('click', () => {
        const visible = getFilteredRecords();
        copyCallsToClipboard(visible, state.activeTab === 'all' ? 'active' : state.activeTab);
      });
    }
    if (btnExpSel) {
      btnExpSel.addEventListener('click', () => {
        const selected = state.records.filter(r => state.selectedIds.has(r.id));
        downloadCallsExcel(selected, 'Selected');
      });
    }
    if (btnExpAll) {
      btnExpAll.addEventListener('click', () => {
        const visible = getFilteredRecords();
        const tabSuffix = state.activeTab === 'critical' ? 'Critical' : (state.activeTab === 'highAging' ? 'HighAging' : 'All');
        downloadCallsExcel(visible, tabSuffix);
      });
    }
  }

  // Expose testable helpers cleanly for verification without polluting globals
  window.SVCReportsEngine = {
    classifyProduct,
    classifyServiceType,
    evaluateRecordMetrics,
    getHeatmapStyle,
    parseDelimitedTextToGrid,
    parseGridToRecords,
    computeSummaryMatrices,
    getState: () => state
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    hydrateInitialSession();
  });
})();
