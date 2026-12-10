/**
 * GD Summary Report — Multi-File Branch & In-Warranty Parts Analyzer
 * - Multi-file drag & drop (.xls HTML/XML/TSV/BIFF8, .xlsx, .csv, .tsv, .txt) + Paste TSV
 * - Auto-maps zero-padded Branch Code (e.g. 0009225951 -> Gurgaon-CE) via master catalog
 * - Deduplicates across all uploaded files by ASC Claim No
 * - Counts all unique calls by Service Type (IH, PS, II, DM, CC, CI, SR, RH), Total, PU Calls, NPU
 * - Calculates IW Parts Value strictly excluding Status 80 (Out of Warranty) and Status 95 (Rejected)
 * - Clean neutral table (zero color coding) + "Summary" checkbox toggle (hides IH..RH)
 * - Copy for Email (HTML + TSV) & Formatted Excel export (GD Summary + Call Details sheets)
 */
(function () {
  'use strict';

  const SERVICE_TYPE_COLS = ['IH', 'PS', 'II', 'DM', 'CC', 'CI', 'SR', 'RH'];

  const DEFAULT_BRANCH_CATALOG = [
    { code: '9225951', name: 'Gurgaon', displayName: 'Gurgaon-CE', order: 1 },
    { code: '8200354', name: 'Lucknow', displayName: 'Lucknow-CE', order: 2 },
    { code: '4917449', name: 'Ahmedabad', displayName: 'Ahmedabad-CE', order: 3 },
    { code: '4915414', name: 'Ghaziabad', displayName: 'Ghaziabad-CE', order: 4 },
    { code: '4936933', name: 'Surat', displayName: 'Surat-CE', order: 5 },
    { code: '6451772', name: 'Gandhinagar', displayName: 'Gandhinagar-CE', order: 6 },
    { code: '6458704', name: 'Cochin', displayName: 'Cochin-CE', order: 7 },
    { code: '3871175', name: 'Lucknow-HHP', displayName: 'Lucknow-HHP', order: 8 },
    { code: '4776004', name: 'Moradabad-HHP', displayName: 'Moradabad-HHP', order: 9 }
  ];

  // ═════════════════════════════════════════════════════════════════════════
  // 1. STATE (Pure In-Memory Session — Never Auto-Loads Stale Data)
  // ═════════════════════════════════════════════════════════════════════════
  const state = {
    files: [],            // [{ id, fileName, totalRows, uniqueAdded, duplicatesInFile, branchesDetected, rawRecords }]
    records: [],          // Deduplicated claim records across all files
    duplicateCount: 0,    // Total skipped duplicate ASC Claim No rows
    summaryOnly: false,     // "Summary" checkbox: hides IH..RH, shows Branch | Total | PU | NPU | IW Parts Value
    showCallDetails: false, // "Call Details Verification" checkbox: deferred by default to keep large files fast
    activeTab: 'all',       // 'all' | 'pu' | 'npu' | 'excluded'
    filterBranch: 'ALL',
    filterSvcType: 'ALL',
    searchQuery: '',
    currentPage: 1,
    pageSize: 50
  };

  let fileIdCounter = 1;

  // ═════════════════════════════════════════════════════════════════════════
  // 2. NORMALIZATION & MASTER BRANCH RESOLUTION
  // ═════════════════════════════════════════════════════════════════════════
  function normalizeBranchCode(raw) {
    if (raw === null || raw === undefined) return '';
    let s = String(raw).trim();
    if (!s) return '';
    // Handle Excel numeric formatting like "9225951.0"
    s = s.replace(/\.0+$/, '');
    // Keep digits if purely numeric with leading zeros
    if (/^0+\d+$/.test(s)) {
      s = s.replace(/^0+/, '');
    }
    return s;
  }

  function buildBranchLookupMap() {
    const map = new Map();
    const orderMap = new Map();

    DEFAULT_BRANCH_CATALOG.forEach((b) => {
      const norm = normalizeBranchCode(b.code);
      map.set(norm, b.displayName);
      orderMap.set(norm, b.order);
    });

    if (typeof window !== 'undefined' && Array.isArray(window.GSPN_BRANCHES)) {
      window.GSPN_BRANCHES.forEach((b, idx) => {
        const code = normalizeBranchCode(b.code || b.mscCode);
        if (!code) return;
        const rawName = String(b.name || b.mscName || '').trim();
        if (!rawName) return;
        if (!map.has(code)) {
          const displayName = /-(CE|HHP)$/i.test(rawName) ? rawName : `${rawName}-CE`;
          map.set(code, displayName);
          orderMap.set(code, 50 + idx);
        }
      });
    }

    return { map, orderMap };
  }

  function resolveBranchInfo(branchCodeRaw, ascCodeRaw) {
    const { map, orderMap } = buildBranchLookupMap();
    const code = normalizeBranchCode(branchCodeRaw) || normalizeBranchCode(ascCodeRaw);
    if (!code) {
      return { branchCode: 'UNKNOWN', branchName: 'Unknown Branch', sortOrder: 9999 };
    }
    if (map.has(code)) {
      return {
        branchCode: code,
        branchName: map.get(code),
        sortOrder: orderMap.get(code) ?? 500
      };
    }
    return {
      branchCode: code,
      branchName: `Branch ${code}`,
      sortOrder: 9000
    };
  }

  function normalizeServiceType(raw) {
    const s = String(raw ?? '').trim().toUpperCase();
    if (!s) return 'OTHER';

    if (s === 'IH' || s === 'IN-HOME' || s === 'IN HOME' || s === 'INHOME') return 'IH';
    if (s === 'PS' || s === 'PICKUP SERVICE' || s === 'PICKUP' || s === 'PICK UP' || s === 'PICK-UP') return 'PS';
    if (s === 'II' || s === 'INITIAL INSTALLATION' || s === 'INSTALLATION') return 'II';
    if (s === 'DM' || s === 'DEMONSTRATION' || s === 'DEMO') return 'DM';
    if (s === 'CC' || s === 'CUSTOMER CARE' || s === 'CA') return 'CC';
    if (s === 'CI' || s === 'CARRY IN' || s === 'CARRY-IN' || s === 'CARRYIN') return 'CI';
    if (s === 'SR' || s === 'STOCK REPAIR' || s === 'CR') return 'SR';
    if (s === 'RH' || s === 'RETURN HANDLING' || s === 'RETURN') return 'RH';

    // Check partial phrase fallbacks
    if (s.includes('IN-HOME') || s.includes('IN HOME')) return 'IH';
    if (s.includes('PICKUP') || s.includes('PICK UP')) return 'PS';
    if (s.includes('INSTALL')) return 'II';
    if (s.includes('DEMO')) return 'DM';
    if (s.includes('CUSTOMER CARE')) return 'CC';
    if (s.includes('CARRY')) return 'CI';
    if (s.includes('STOCK')) return 'SR';
    if (s.includes('RETURN')) return 'RH';

    return s;
  }

  function normalizeStatus(raw) {
    if (raw === null || raw === undefined) return '';
    let s = String(raw).trim();
    if (!s) return '';
    s = s.replace(/\.0+$/, '');
    if (/^0+\d+$/.test(s)) {
      s = s.replace(/^0+/, '');
    }
    return s.toUpperCase();
  }

  function parseNumericAmount(raw) {
    if (raw === null || raw === undefined || raw === '') return 0;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : 0;
    }
    const cleaned = String(raw)
      .replace(/[₹$,\s]/g, '')
      .replace(/^INR/i, '')
      .trim();
    if (!cleaned) return 0;
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
  }

  function normalizeClaimId(raw) {
    if (raw === null || raw === undefined) return '';
    let s = String(raw).trim();
    if (!s) return '';
    s = s.replace(/\.0+$/, '');
    return s;
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString('en-IN');
  }

  function formatAmount(n) {
    const val = Number(n || 0);
    return val.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 3. RESILIENT MULTI-FORMAT FILE PARSER (HTML .xls, XML .xls, TSV, CSV, XLSX)
  // ═════════════════════════════════════════════════════════════════════════
  function parseDelimitedTextToGrid(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const lines = clean.split(/\r\n|\n|\r/);
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length === 0) return [];

    // Detect delimiter (prefer tab if present in header lines)
    const sample = nonEmpty.slice(0, 5).join('\n');
    const tabCount = (sample.match(/\t/g) || []).length;
    const commaCount = (sample.match(/,/g) || []).length;
    const delimiter = tabCount >= commaCount && tabCount > 0 ? '\t' : ',';

    if (delimiter === '\t') {
      return nonEmpty.map((line) =>
        line.split('\t').map((cell) => {
          let c = cell.trim();
          if (c.length >= 2 && c.startsWith('"') && c.endsWith('"')) {
            c = c.slice(1, -1).replace(/""/g, '"');
          }
          return c.replace(/\u00A0/g, ' ').trim();
        })
      );
    }

    // RFC-4180 CSV parser
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          row.push(field.replace(/\u00A0/g, ' ').trim());
          field = '';
        } else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && clean[i + 1] === '\n') i++;
          row.push(field.replace(/\u00A0/g, ' ').trim());
          if (row.some((v) => v !== '')) rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field.replace(/\u00A0/g, ' ').trim());
      if (row.some((v) => v !== '')) rows.push(row);
    }
    return rows;
  }

  function parseHtmlTableToGrid(htmlText) {
    if (typeof DOMParser === 'undefined') return null;
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, 'text/html');
    const tables = Array.from(doc.querySelectorAll('table'));
    if (tables.length === 0) return null;

    // Pick table with the most rows
    let bestTable = tables[0];
    let maxRows = 0;
    tables.forEach((tbl) => {
      const count = tbl.querySelectorAll('tr').length;
      if (count > maxRows) {
        maxRows = count;
        bestTable = tbl;
      }
    });

    const grid = [];
    bestTable.querySelectorAll('tr').forEach((tr) => {
      const cells = Array.from(tr.querySelectorAll('th, td')).map((el) =>
        (el.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim()
      );
      if (cells.some((c) => c !== '')) {
        grid.push(cells);
      }
    });
    return grid.length > 0 ? grid : null;
  }

  function parseSpreadsheetMlXmlToGrid(xmlText) {
    if (typeof DOMParser === 'undefined') return null;
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.querySelector('parsererror')) return null;

    const rowNodes = Array.from(doc.getElementsByTagName('Row'));
    if (rowNodes.length === 0) return null;

    const grid = [];
    rowNodes.forEach((rowNode) => {
      const cells = [];
      let colCursor = 0;
      Array.from(rowNode.children).forEach((cellNode) => {
        if (cellNode.localName !== 'Cell') return;
        const idxAttr = cellNode.getAttribute('ss:Index') || cellNode.getAttribute('Index');
        if (idxAttr) {
          const targetIdx = parseInt(idxAttr, 10) - 1;
          while (colCursor < targetIdx) {
            cells.push('');
            colCursor++;
          }
        }
        const dataNode = cellNode.getElementsByTagName('Data')[0];
        const text = (dataNode ? dataNode.textContent : cellNode.textContent || '')
          .replace(/\u00A0/g, ' ')
          .trim();
        cells.push(text);
        colCursor++;
      });
      if (cells.some((c) => c !== '')) {
        grid.push(cells);
      }
    });
    return grid.length > 0 ? grid : null;
  }

  async function parseFileToGrid(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();

    // Text formats directly
    if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
      const txt = await file.text();
      return parseDelimitedTextToGrid(txt);
    }

    const arrayBuf = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);

    // Detect binary signatures: ZIP (PK\x03\x04 for .xlsx) or OLE2/BIFF8 (D0 CF 11 E0 for true binary .xls)
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const isOle2 = bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;

    if (!isZip && !isOle2) {
      // GSPN .xls exports are frequently HTML tables, XML SpreadsheetML, or TSV files with .xls extension
      const decoder = new TextDecoder('utf-8');
      const headText = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
      const headTrim = headText.replace(/^\uFEFF/, '').trimStart().toLowerCase();

      if (headTrim.startsWith('<html') || headTrim.startsWith('<!doctype') || headTrim.includes('<table') || headTrim.includes('<tr')) {
        const fullText = decoder.decode(bytes);
        const htmlGrid = parseHtmlTableToGrid(fullText);
        if (htmlGrid && htmlGrid.length > 0) return htmlGrid;
      }

      if (headTrim.startsWith('<?xml') || headTrim.includes('<workbook')) {
        const fullText = decoder.decode(bytes);
        const xmlGrid = parseSpreadsheetMlXmlToGrid(fullText);
        if (xmlGrid && xmlGrid.length > 0) return xmlGrid;
      }

      if (headText.includes('\t') || headText.includes(',')) {
        const fullText = decoder.decode(bytes);
        const delimGrid = parseDelimitedTextToGrid(fullText);
        if (delimGrid && delimGrid.length > 1) return delimGrid;
      }
    }

    // Fallback to SheetJS for binary .xls / .xlsx
    if (typeof XLSX === 'undefined') {
      throw new Error('Spreadsheet library (SheetJS) failed to load.');
    }
    const workbook = XLSX.read(arrayBuf, { type: 'array', raw: false });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];
    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: false,
      defval: ''
    });
    return rows
      .map((r) =>
        (Array.isArray(r) ? r : []).map((c) =>
          String(c ?? '').replace(/\u00A0/g, ' ').trim()
        )
      )
      .filter((r) => r.some((c) => c !== ''));
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 4. HEADER MATCHING & RECORD EXTRACTION
  // ═════════════════════════════════════════════════════════════════════════
  function normHeader(h) {
    return String(h ?? '')
      .toLowerCase()
      .replace(/[\u00A0_.\-\/()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const HEADER_ALIASES = {
    branchCode: ['branch code', 'branchcode', 'branch id', 'service center code', 'svc code', 'msc code'],
    ascCode: ['asc code', 'asccode', 'asc id'],
    ascClaimNo: ['asc claim no', 'asc claim no.', 'asc claim number', 'asc ref no', 'asc job no', 'claim no'],
    samsungClaimNo: ['samsung claim no', 'samsung claim number', 'service order no', 'so no', 'tracking no'],
    serviceType: ['service type', 'svc type', 'service type code'],
    model: ['model', 'model code', 'model name'],
    defectDesc: ['defect desc', 'defect description', 'symptom'],
    repairDesc: ['repair description', 'repair desc', 'remark'],
    laborAmount: ['labor amount', 'labour amount'],
    partsAmount: ['parts amount', 'part amount', 'parts value', 'parts amt'],
    totalInvoiceAmount: ['total invoice amount', 'invoice amount', 'total amount'],
    status: ['status', 'claim status', 'status code'],
    engineer: ['engineer', 'engineer id', 'technician'],
    trNo: ['tr no', 'tr number'],
    completedDate: ['completed date', 'completion date'],
    deliveryDate: ['delivery date']
  };

  function findHeaderRowAndColumns(grid) {
    const scanLimit = Math.min(grid.length, 25);
    let bestRowIdx = -1;
    let bestScore = 0;
    let bestCols = {};

    for (let r = 0; r < scanLimit; r++) {
      const row = grid[r];
      if (!Array.isArray(row) || row.length < 3) continue;

      const cols = {};
      let score = 0;

      for (let c = 0; c < row.length; c++) {
        const nh = normHeader(row[c]);
        if (!nh) continue;

        for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
          if (cols[key] !== undefined) continue;
          if (aliases.includes(nh)) {
            cols[key] = c;
            score += (key === 'branchCode' || key === 'ascClaimNo' || key === 'partsAmount' || key === 'serviceType' || key === 'status') ? 3 : 1;
            break;
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestRowIdx = r;
        bestCols = cols;
      }
    }

    if (bestRowIdx === -1 || bestScore < 4) {
      return null;
    }

    return { headerRowIdx: bestRowIdx, cols: bestCols };
  }

  function parseGridToClaimRecords(grid, sourceFileName) {
    if (!Array.isArray(grid) || grid.length < 2) {
      throw new Error(`No data rows found in "${sourceFileName}".`);
    }

    const found = findHeaderRowAndColumns(grid);
    if (!found) {
      throw new Error(
        `Could not recognize GD claim columns in "${sourceFileName}". Expected headers like Branch Code, ASC Claim No, Service Type, Parts Amount, and Status.`
      );
    }

    const { headerRowIdx, cols } = found;
    const records = [];

    for (let i = headerRowIdx + 1; i < grid.length; i++) {
      const row = grid[i];
      if (!Array.isArray(row)) continue;

      const getVal = (k) => (cols[k] !== undefined && row[cols[k]] !== undefined ? String(row[cols[k]]).trim() : '');

      const rawBranchCode = getVal('branchCode');
      const rawAscCode = getVal('ascCode');
      const rawAscClaimNo = getVal('ascClaimNo');
      const rawSamsungClaimNo = getVal('samsungClaimNo');
      const rawTrNo = getVal('trNo');
      const rawServiceType = getVal('serviceType');
      const rawStatus = getVal('status');

      // Skip blank or subtotal/footer rows
      const firstNonEmpty = row.find((c) => String(c || '').trim() !== '') || '';
      if (!rawBranchCode && !rawAscCode && !rawAscClaimNo && !rawSamsungClaimNo) continue;
      if (/^(grand\s*)?total$/i.test(firstNonEmpty.trim())) continue;

      const branchInfo = resolveBranchInfo(rawBranchCode, rawAscCode);
      const ascClaimNo = normalizeClaimId(rawAscClaimNo) || normalizeClaimId(rawTrNo) || normalizeClaimId(rawSamsungClaimNo);
      const samsungClaimNo = normalizeClaimId(rawSamsungClaimNo);
      const dedupeKey = ascClaimNo || `ROW_${sourceFileName}_${i}`;

      const serviceType = normalizeServiceType(rawServiceType);
      const status = normalizeStatus(rawStatus);
      const partsAmount = parseNumericAmount(getVal('partsAmount'));
      const laborAmount = parseNumericAmount(getVal('laborAmount'));
      const totalInvoiceAmount = parseNumericAmount(getVal('totalInvoiceAmount'));

      const isPU = partsAmount > 0;
      const isNPU = !isPU;
      const isOW80 = status === '80';
      const isRejected95 = status === '95';
      const isExcludedFromIW = isOW80 || isRejected95;
      const iwPartsValue = isExcludedFromIW ? 0 : partsAmount;

      records.push({
        dedupeKey,
        ascClaimNo: ascClaimNo || '—',
        samsungClaimNo: samsungClaimNo || '—',
        branchCode: branchInfo.branchCode,
        branchName: branchInfo.branchName,
        branchSortOrder: branchInfo.sortOrder,
        serviceType,
        rawServiceType: rawServiceType || '—',
        model: getVal('model') || '—',
        defectDesc: getVal('defectDesc') || '—',
        repairDesc: getVal('repairDesc') || '—',
        engineer: getVal('engineer') || '—',
        completedDate: getVal('completedDate') || '—',
        deliveryDate: getVal('deliveryDate') || '—',
        status: status || '—',
        partsAmount,
        laborAmount,
        totalInvoiceAmount,
        isPU,
        isNPU,
        isOW80,
        isRejected95,
        isExcludedFromIW,
        iwPartsValue,
        sourceFile: sourceFileName
      });
    }

    if (records.length === 0) {
      throw new Error(`No valid claim rows found below header in "${sourceFileName}".`);
    }

    return records;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 5. DEDUPLICATION & BRANCH AGGREGATION ENGINE
  // ═════════════════════════════════════════════════════════════════════════
  function rebuildMergedRecords() {
    const seen = new Set();
    const deduped = [];
    let totalDuplicates = 0;

    state.files.forEach((f) => {
      let added = 0;
      let dupes = 0;
      const branchSet = new Set();

      f.rawRecords.forEach((rec) => {
        branchSet.add(rec.branchName);
        if (seen.has(rec.dedupeKey)) {
          dupes++;
          totalDuplicates++;
          return;
        }
        seen.add(rec.dedupeKey);
        deduped.push(rec);
        added++;
      });

      f.uniqueAdded = added;
      f.duplicatesInFile = dupes;
      f.branchesDetected = Array.from(branchSet);
    });

    state.records = deduped;
    state.duplicateCount = totalDuplicates;
    state.currentPage = 1;
  }

  function computeGDSummaryMatrix(records) {
    const bucketMap = new Map();

    records.forEach((rec) => {
      if (!bucketMap.has(rec.branchName)) {
        const counts = {};
        SERVICE_TYPE_COLS.forEach((st) => { counts[st] = 0; });
        bucketMap.set(rec.branchName, {
          branchCode: rec.branchCode,
          branchName: rec.branchName,
          sortOrder: rec.branchSortOrder,
          counts,
          otherServiceCount: 0,
          totalCalls: 0,
          puCalls: 0,
          npuCalls: 0,
          iwPartsValue: 0,
          excludedPartsValue: 0,
          ow80Count: 0,
          rej95Count: 0
        });
      }

      const b = bucketMap.get(rec.branchName);
      // Count ALL unique calls across service types without status filter
      if (Object.prototype.hasOwnProperty.call(b.counts, rec.serviceType)) {
        b.counts[rec.serviceType] += 1;
      } else {
        b.otherServiceCount += 1;
      }

      b.totalCalls += 1;
      if (rec.isPU) b.puCalls += 1;
      else b.npuCalls += 1;

      // IW Parts Value: ONLY include calls where Status is NOT 80 and NOT 95
      if (rec.isExcludedFromIW) {
        b.excludedPartsValue = Math.round((b.excludedPartsValue + rec.partsAmount) * 100) / 100;
        if (rec.isOW80) b.ow80Count += 1;
        if (rec.isRejected95) b.rej95Count += 1;
      } else {
        b.iwPartsValue = Math.round((b.iwPartsValue + rec.partsAmount) * 100) / 100;
      }
    });

    const rows = Array.from(bucketMap.values()).sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.branchName.localeCompare(b.branchName);
    });

    // Compute Grand Total footer row across all uploaded branches
    const grandTotalCounts = {};
    SERVICE_TYPE_COLS.forEach((st) => { grandTotalCounts[st] = 0; });
    const grandTotal = {
      branchName: 'Grand Total',
      counts: grandTotalCounts,
      totalCalls: 0,
      puCalls: 0,
      npuCalls: 0,
      iwPartsValue: 0,
      excludedPartsValue: 0,
      ow80Count: 0,
      rej95Count: 0
    };

    rows.forEach((r) => {
      SERVICE_TYPE_COLS.forEach((st) => {
        grandTotal.counts[st] += r.counts[st];
      });
      grandTotal.totalCalls += r.totalCalls;
      grandTotal.puCalls += r.puCalls;
      grandTotal.npuCalls += r.npuCalls;
      grandTotal.iwPartsValue = Math.round((grandTotal.iwPartsValue + r.iwPartsValue) * 100) / 100;
      grandTotal.excludedPartsValue = Math.round((grandTotal.excludedPartsValue + r.excludedPartsValue) * 100) / 100;
      grandTotal.ow80Count += r.ow80Count;
      grandTotal.rej95Count += r.rej95Count;
    });

    return { rows, grandTotal };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 6. EMAIL HTML + TSV GENERATOR (Zero Color Coding, Matches Active Mode)
  // ═════════════════════════════════════════════════════════════════════════
  function buildReportHtmlAndTsv(matrix, summaryOnly) {
    const headers = summaryOnly
      ? ['Branch', 'Total', 'PU', 'NPU', 'IW Parts Value']
      : ['Branch', ...SERVICE_TYPE_COLS, 'Total', 'PU', 'NPU', 'IW Parts Value'];

    const tsvLines = [headers.join('\t')];

    const headerCellsHtml = headers
      .map((h, idx) => {
        const align = idx === 0 ? 'left' : (idx === headers.length - 1 ? 'right' : 'center');
        return `<th style="border:1px solid #0f172a;background-color:#ffc000;color:#0f172a;font-weight:700;padding:8px 12px;text-align:${align};white-space:nowrap;font-family:Calibri,Arial,sans-serif;font-size:12px;">${escapeHtml(h)}</th>`;
      })
      .join('');

    const buildRowData = (r) => {
      if (summaryOnly) {
        return [
          r.branchName,
          String(r.totalCalls),
          String(r.puCalls),
          String(r.npuCalls),
          formatAmount(r.iwPartsValue)
        ];
      }
      return [
        r.branchName,
        ...SERVICE_TYPE_COLS.map((st) => String(r.counts[st])),
        String(r.totalCalls),
        String(r.puCalls),
        String(r.npuCalls),
        formatAmount(r.iwPartsValue)
      ];
    };

    const bodyRowsHtml = matrix.rows
      .map((r) => {
        const vals = buildRowData(r);
        tsvLines.push(vals.join('\t'));

        const cellsHtml = vals
          .map((v, idx) => {
            const isBranch = idx === 0;
            const isTotalCol = summaryOnly ? idx === 1 : idx === SERVICE_TYPE_COLS.length + 1;
            const isValueCol = idx === vals.length - 1;
            const align = isBranch ? 'left' : (isValueCol ? 'right' : 'center');
            const weight = isBranch || isTotalCol || isValueCol ? '700' : '400';
            return `<td style="border:1px solid #0f172a;background-color:#ffffff;color:#0f172a;font-weight:${weight};padding:7px 12px;text-align:${align};white-space:nowrap;font-family:Calibri,Arial,sans-serif;font-size:12px;">${escapeHtml(v)}</td>`;
          })
          .join('');

        return `<tr>${cellsHtml}</tr>`;
      })
      .join('');

    // Grand Total footer row
    const gtVals = buildRowData(matrix.grandTotal);
    tsvLines.push(gtVals.join('\t'));

    const gtCellsHtml = gtVals
      .map((v, idx) => {
        const isBranch = idx === 0;
        const isValueCol = idx === gtVals.length - 1;
        const align = isBranch ? 'left' : (isValueCol ? 'right' : 'center');
        return `<td style="border:1px solid #0f172a;background-color:#f1f5f9;color:#0f172a;font-weight:800;padding:8px 12px;text-align:${align};white-space:nowrap;font-family:Calibri,Arial,sans-serif;font-size:12px;">${escapeHtml(v)}</td>`;
      })
      .join('');

    const titleText = summaryOnly ? 'GD Summary Report (Compact Summary)' : 'GD Summary Report (Service Type Wise)';
    const html = `
<div style="font-family:Calibri,Arial,sans-serif;color:#0f172a;">
  <div style="font-size:14px;font-weight:700;margin-bottom:8px;">${escapeHtml(titleText)}</div>
  <table style="border-collapse:collapse;border:1px solid #0f172a;">
    <thead><tr>${headerCellsHtml}</tr></thead>
    <tbody>${bodyRowsHtml}<tr>${gtCellsHtml}</tr></tbody>
  </table>
  <div style="font-size:11px;color:#475569;margin-top:6px;">Note: IW Parts Value excludes Status 80 (Out of Warranty) and Status 95 (Rejected). Unique calls deduplicated by ASC Claim No.</div>
</div>`.trim();

    return { html, tsv: tsvLines.join('\n') };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 7. FORMATTED EXCELJS EXPORT (GD Summary + Call Details Audit Sheet)
  // ═════════════════════════════════════════════════════════════════════════
  async function downloadFormattedExcel() {
    if (state.records.length === 0) {
      showToast('Upload at least one file before downloading Excel.', 'error');
      return;
    }
    if (typeof ExcelJS === 'undefined') {
      showToast('ExcelJS library is not loaded yet.', 'error');
      return;
    }

    try {
      const matrix = computeGDSummaryMatrix(state.records);
      const wb = new ExcelJS.Workbook();
      wb.creator = 'GSPN Helper Tools';
      wb.created = new Date();

      const borderAll = {
        top: { style: 'thin', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FF0F172A' } },
        bottom: { style: 'thin', color: { argb: 'FF0F172A' } },
        right: { style: 'thin', color: { argb: 'FF0F172A' } }
      };

      // ─── Sheet 1: GD Summary ────────────────────────────────────────────
      const ws = wb.addWorksheet('GD Summary', {
        views: [{ state: 'frozen', ySplit: 4 }]
      });

      const headers = state.summaryOnly
        ? ['Branch', 'Total', 'PU', 'NPU', 'IW Parts Value']
        : ['Branch', ...SERVICE_TYPE_COLS, 'Total', 'PU', 'NPU', 'IW Parts Value'];

      const totalCols = headers.length;
      const lastColLetter = ws.getColumn(totalCols).letter;

      // Title Row
      const titleRow = ws.addRow([
        state.summaryOnly ? 'GD Summary Report — Compact View' : 'GD Summary Report — Service Type Wise'
      ]);
      ws.mergeCells(`A1:${lastColLetter}1`);
      titleRow.height = 28;
      titleRow.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
      titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

      // Subtitle Row
      const subRow = ws.addRow([
        `Generated: ${new Date().toLocaleDateString('en-GB')} · Unique Calls: ${matrix.grandTotal.totalCalls} · Branches: ${matrix.rows.length} · IW Parts Value excludes Status 80 (OW) & Status 95 (Rejected)`
      ]);
      ws.mergeCells(`A2:${lastColLetter}2`);
      subRow.height = 20;
      subRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF334155' } };
      subRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      subRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

      // Spacer Row
      ws.addRow([]).height = 8;

      // Table Header Row (Gold #FFC000, Zero data color coding)
      const hdrRow = ws.addRow(headers);
      hdrRow.height = 26;
      hdrRow.eachCell((cell, colNumber) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
        cell.border = borderAll;
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 1 ? 'left' : (colNumber === totalCols ? 'right' : 'center'),
          indent: colNumber === 1 ? 1 : 0
        };
      });

      // Data Rows (Clean White Neutral Cells)
      matrix.rows.forEach((r) => {
        const vals = state.summaryOnly
          ? [r.branchName, r.totalCalls, r.puCalls, r.npuCalls, r.iwPartsValue]
          : [r.branchName, ...SERVICE_TYPE_COLS.map((st) => r.counts[st]), r.totalCalls, r.puCalls, r.npuCalls, r.iwPartsValue];

        const row = ws.addRow(vals);
        row.height = 24;
        row.eachCell((cell, colNumber) => {
          const isBranch = colNumber === 1;
          const isTotalCol = state.summaryOnly ? colNumber === 2 : colNumber === SERVICE_TYPE_COLS.length + 2;
          const isValueCol = colNumber === totalCols;

          cell.font = {
            name: 'Calibri',
            size: 11,
            bold: isBranch || isTotalCol || isValueCol,
            color: { argb: 'FF0F172A' }
          };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
          cell.border = borderAll;
          cell.alignment = {
            vertical: 'middle',
            horizontal: isBranch ? 'left' : (isValueCol ? 'right' : 'center'),
            indent: isBranch ? 1 : 0
          };
          if (isValueCol) {
            cell.numFmt = '#,##0.00';
          } else if (!isBranch) {
            cell.numFmt = '#,##0';
          }
        });
      });

      // Grand Total Footer Row
      const gt = matrix.grandTotal;
      const gtVals = state.summaryOnly
        ? ['Grand Total', gt.totalCalls, gt.puCalls, gt.npuCalls, gt.iwPartsValue]
        : ['Grand Total', ...SERVICE_TYPE_COLS.map((st) => gt.counts[st]), gt.totalCalls, gt.puCalls, gt.npuCalls, gt.iwPartsValue];

      const gtRow = ws.addRow(gtVals);
      gtRow.height = 26;
      gtRow.eachCell((cell, colNumber) => {
        const isBranch = colNumber === 1;
        const isValueCol = colNumber === totalCols;
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = borderAll;
        cell.alignment = {
          vertical: 'middle',
          horizontal: isBranch ? 'left' : (isValueCol ? 'right' : 'center'),
          indent: isBranch ? 1 : 0
        };
        if (isValueCol) {
          cell.numFmt = '#,##0.00';
        } else if (!isBranch) {
          cell.numFmt = '#,##0';
        }
      });

      // Column widths
      ws.getColumn(1).width = 22;
      if (state.summaryOnly) {
        ws.getColumn(2).width = 13;
        ws.getColumn(3).width = 13;
        ws.getColumn(4).width = 13;
        ws.getColumn(5).width = 20;
      } else {
        for (let c = 2; c <= SERVICE_TYPE_COLS.length + 1; c++) {
          ws.getColumn(c).width = 9.5;
        }
        ws.getColumn(SERVICE_TYPE_COLS.length + 2).width = 12;
        ws.getColumn(SERVICE_TYPE_COLS.length + 3).width = 13;
        ws.getColumn(SERVICE_TYPE_COLS.length + 4).width = 12;
        ws.getColumn(SERVICE_TYPE_COLS.length + 5).width = 20;
      }

      // ─── Sheet 2: Call Details (Verification / Cross-Check) ─────────────
      const wsDetails = wb.addWorksheet('Call Details', {
        views: [{ state: 'frozen', ySplit: 1 }]
      });

      const detailHeaders = [
        'Branch',
        'Branch Code',
        'ASC Claim No',
        'Samsung Claim No',
        'Service Type',
        'Model',
        'Status',
        'Parts Amount',
        'PU / NPU',
        'IW Value Status',
        'IW Parts Value',
        'Labor Amount',
        'Total Invoice Amount',
        'Engineer',
        'Source File'
      ];

      const dHdr = wsDetails.addRow(detailHeaders);
      dHdr.height = 24;
      dHdr.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2E59' } };
        cell.border = borderAll;
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      });

      state.records.forEach((rec) => {
        const iwStatusLabel = rec.isOW80
          ? 'Excluded (OW - 80)'
          : rec.isRejected95
            ? 'Excluded (Rejected - 95)'
            : 'IW Included';

        const r = wsDetails.addRow([
          rec.branchName,
          rec.branchCode,
          rec.ascClaimNo,
          rec.samsungClaimNo,
          rec.serviceType,
          rec.model,
          rec.status,
          rec.partsAmount,
          rec.isPU ? 'PU' : 'NPU',
          iwStatusLabel,
          rec.iwPartsValue,
          rec.laborAmount,
          rec.totalInvoiceAmount,
          rec.engineer,
          rec.sourceFile
        ]);
        r.height = 20;
        r.eachCell((cell, colIdx) => {
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
          cell.border = {
            top: { style: 'hair', color: { argb: 'FFCBD5E1' } },
            left: { style: 'hair', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'hair', color: { argb: 'FFCBD5E1' } },
            right: { style: 'hair', color: { argb: 'FFCBD5E1' } }
          };
          if (colIdx === 8 || colIdx === 11 || colIdx === 12 || colIdx === 13) {
            cell.numFmt = '#,##0.00';
            cell.alignment = { vertical: 'middle', horizontal: 'right' };
          } else if (colIdx === 5 || colIdx === 7 || colIdx === 9) {
            cell.alignment = { vertical: 'middle', horizontal: 'center' };
          } else {
            cell.alignment = { vertical: 'middle', horizontal: 'left' };
          }
        });
      });

      const detailWidths = [18, 13, 16, 18, 13, 18, 10, 15, 11, 24, 15, 14, 19, 16, 26];
      detailWidths.forEach((w, idx) => { wsDetails.getColumn(idx + 1).width = w; });

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `GD_Summary_${state.summaryOnly ? 'Compact_' : ''}${stamp}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      showToast('Formatted GD Summary Excel downloaded.');
    } catch (err) {
      console.error('Excel export error:', err);
      showToast(`Excel download failed: ${err.message}`, 'error');
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 8. UI RENDERING
  // ═════════════════════════════════════════════════════════════════════════
  function showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const el = document.createElement('div');
    const bgClass =
      type === 'error'
        ? 'bg-rose-700 text-white border-rose-800'
        : type === 'info'
          ? 'bg-slate-900 text-white border-slate-700'
          : 'bg-emerald-700 text-white border-emerald-800';

    el.className = `px-4 py-2.5 rounded-lg border text-xs font-semibold shadow-lg transition-opacity duration-200 ${bgClass}`;
    el.textContent = message;
    container.appendChild(el);

    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function renderFileList() {
    const listEl = document.getElementById('loadedFilesList');
    const metaEl = document.getElementById('loadedFilesMeta');
    const clearBtn = document.getElementById('btnClearAllFiles');
    if (!listEl) return;

    if (clearBtn) {
      clearBtn.classList.toggle('hidden', state.files.length === 0);
    }

    if (state.files.length === 0) {
      if (metaEl) metaEl.textContent = 'No files uploaded yet';
      listEl.innerHTML = `
        <div class="text-xs text-slate-500 py-4 text-center">
          Uploaded files will appear here with detected branches and deduplicated row counts.
        </div>
      `;
      return;
    }

    if (metaEl) {
      const dupePart = state.duplicateCount > 0 ? ` · ${formatNumber(state.duplicateCount)} duplicate ASC Claim No skipped` : '';
      metaEl.textContent = `${state.files.length} file${state.files.length === 1 ? '' : 's'} · ${formatNumber(state.records.length)} unique calls${dupePart}`;
    }

    listEl.innerHTML = state.files
      .map((f) => {
        const branchesText = f.branchesDetected.length > 0 ? f.branchesDetected.join(', ') : 'Unknown';
        const dupeInfo = f.duplicatesInFile > 0 ? ` · ${formatNumber(f.duplicatesInFile)} dupes skipped` : '';
        return `
          <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 border-b border-slate-100 last:border-b-0 hover:bg-slate-50 transition-colors">
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold text-slate-900 truncate" title="${escapeHtml(f.fileName)}">${escapeHtml(f.fileName)}</div>
              <div class="text-[11px] text-slate-500 mt-0.5 truncate tabular-nums">
                ${escapeHtml(branchesText)} · ${formatNumber(f.uniqueAdded)} unique rows${dupeInfo}
              </div>
            </div>
            <button
              type="button"
              data-remove-file="${f.id}"
              class="px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded border border-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Remove
            </button>
          </div>
        `;
      })
      .join('');
  }

  function renderKpiAndSummaryTable() {
    const emptyEl = document.getElementById('summaryEmptyState');
    const contentEl = document.getElementById('summaryReportContent');
    const headEl = document.getElementById('gdSummaryHead');
    const bodyEl = document.getElementById('gdSummaryBody');

    const kpiTotalCalls = document.getElementById('kpiTotalCalls');
    const kpiBranchesMeta = document.getElementById('kpiBranchesMeta');
    const kpiPuCalls = document.getElementById('kpiPuCalls');
    const kpiNpuMeta = document.getElementById('kpiNpuMeta');
    const kpiIwParts = document.getElementById('kpiIwParts');
    const kpiIwMeta = document.getElementById('kpiIwMeta');
    const kpiExcludedParts = document.getElementById('kpiExcludedParts');
    const kpiExcludedMeta = document.getElementById('kpiExcludedMeta');

    if (state.records.length === 0) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (contentEl) contentEl.classList.add('hidden');
      if (kpiTotalCalls) kpiTotalCalls.textContent = '0';
      if (kpiBranchesMeta) kpiBranchesMeta.textContent = '0 branches loaded';
      if (kpiPuCalls) kpiPuCalls.textContent = '0';
      if (kpiNpuMeta) kpiNpuMeta.textContent = '0 NPU calls';
      if (kpiIwParts) kpiIwParts.textContent = '0.00';
      if (kpiIwMeta) kpiIwMeta.textContent = 'Excludes Status 80 & 95';
      if (kpiExcludedParts) kpiExcludedParts.textContent = '0.00';
      if (kpiExcludedMeta) kpiExcludedMeta.textContent = '0 OW (80) · 0 Rejected (95)';
      return;
    }

    if (emptyEl) emptyEl.classList.add('hidden');
    if (contentEl) contentEl.classList.remove('hidden');

    const matrix = computeGDSummaryMatrix(state.records);
    const gt = matrix.grandTotal;

    if (kpiTotalCalls) kpiTotalCalls.textContent = formatNumber(gt.totalCalls);
    if (kpiBranchesMeta) {
      const dupeStr = state.duplicateCount > 0 ? ` · ${formatNumber(state.duplicateCount)} dupes skipped` : '';
      kpiBranchesMeta.textContent = `${matrix.rows.length} branch${matrix.rows.length === 1 ? '' : 'es'}${dupeStr}`;
    }
    if (kpiPuCalls) kpiPuCalls.textContent = formatNumber(gt.puCalls);
    if (kpiNpuMeta) kpiNpuMeta.textContent = `${formatNumber(gt.npuCalls)} NPU calls (Parts = 0)`;
    if (kpiIwParts) kpiIwParts.textContent = formatAmount(gt.iwPartsValue);
    if (kpiIwMeta) {
      const iwCount = gt.totalCalls - gt.ow80Count - gt.rej95Count;
      kpiIwMeta.textContent = `${formatNumber(iwCount)} in-warranty calls included`;
    }
    if (kpiExcludedParts) kpiExcludedParts.textContent = formatAmount(gt.excludedPartsValue);
    if (kpiExcludedMeta) {
      kpiExcludedMeta.textContent = `${formatNumber(gt.ow80Count)} OW (80) · ${formatNumber(gt.rej95Count)} Rejected (95)`;
    }

    // Build table headers & rows (zero color coding on data cells!)
    const headers = state.summaryOnly
      ? ['Branch', 'Total', 'PU', 'NPU', 'IW Parts Value']
      : ['Branch', ...SERVICE_TYPE_COLS, 'Total', 'PU', 'NPU', 'IW Parts Value'];

    if (headEl) {
      headEl.innerHTML = `
        <tr>
          ${headers
            .map((h, idx) => {
              const cls = idx === 0 ? 'text-left' : (idx === headers.length - 1 ? 'text-right' : 'text-center');
              return `<th class="${cls}">${escapeHtml(h)}</th>`;
            })
            .join('')}
        </tr>
      `;
    }

    if (bodyEl) {
      const dataRowsHtml = matrix.rows
        .map((r) => {
          if (state.summaryOnly) {
            return `
              <tr>
                <td class="branch-cell">${escapeHtml(r.branchName)}</td>
                <td class="num-cell font-bold">${formatNumber(r.totalCalls)}</td>
                <td class="num-cell">${formatNumber(r.puCalls)}</td>
                <td class="num-cell">${formatNumber(r.npuCalls)}</td>
                <td class="val-cell font-bold">${formatAmount(r.iwPartsValue)}</td>
              </tr>
            `;
          }
          const svcCells = SERVICE_TYPE_COLS.map((st) => `<td class="num-cell">${formatNumber(r.counts[st])}</td>`).join('');
          return `
            <tr>
              <td class="branch-cell">${escapeHtml(r.branchName)}</td>
              ${svcCells}
              <td class="num-cell font-bold">${formatNumber(r.totalCalls)}</td>
              <td class="num-cell">${formatNumber(r.puCalls)}</td>
              <td class="num-cell">${formatNumber(r.npuCalls)}</td>
              <td class="val-cell font-bold">${formatAmount(r.iwPartsValue)}</td>
            </tr>
          `;
        })
        .join('');

      const gtRowHtml = state.summaryOnly
        ? `
          <tr class="grand-total-row">
            <td class="branch-cell">Grand Total</td>
            <td class="num-cell">${formatNumber(gt.totalCalls)}</td>
            <td class="num-cell">${formatNumber(gt.puCalls)}</td>
            <td class="num-cell">${formatNumber(gt.npuCalls)}</td>
            <td class="val-cell">${formatAmount(gt.iwPartsValue)}</td>
          </tr>
        `
        : `
          <tr class="grand-total-row">
            <td class="branch-cell">Grand Total</td>
            ${SERVICE_TYPE_COLS.map((st) => `<td class="num-cell">${formatNumber(gt.counts[st])}</td>`).join('')}
            <td class="num-cell">${formatNumber(gt.totalCalls)}</td>
            <td class="num-cell">${formatNumber(gt.puCalls)}</td>
            <td class="num-cell">${formatNumber(gt.npuCalls)}</td>
            <td class="val-cell">${formatAmount(gt.iwPartsValue)}</td>
          </tr>
        `;

      bodyEl.innerHTML = dataRowsHtml + gtRowHtml;
    }
  }

  function populateAuditFilterDropdowns() {
    const branchSel = document.getElementById('auditFilterBranch');
    if (branchSel) {
      const current = state.filterBranch;
      const branches = Array.from(new Set(state.records.map((r) => r.branchName))).sort();
      branchSel.innerHTML =
        '<option value="ALL">All Branches</option>' +
        branches.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
      if (branches.includes(current)) {
        branchSel.value = current;
      } else {
        state.filterBranch = 'ALL';
        branchSel.value = 'ALL';
      }
    }
  }

  function getFilteredAuditRecords() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.records.filter((r) => {
      if (state.activeTab === 'pu' && !r.isPU) return false;
      if (state.activeTab === 'npu' && !r.isNPU) return false;
      if (state.activeTab === 'excluded' && !r.isExcludedFromIW) return false;

      if (state.filterBranch !== 'ALL' && r.branchName !== state.filterBranch) return false;
      if (state.filterSvcType !== 'ALL' && r.serviceType !== state.filterSvcType) return false;

      if (q) {
        const hay = `${r.ascClaimNo} ${r.samsungClaimNo} ${r.branchName} ${r.branchCode} ${r.model} ${r.engineer} ${r.status} ${r.repairDesc}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function syncAuditVisibility() {
    const wrapper = document.getElementById('auditBodyWrapper');
    const tabsBar = document.getElementById('auditTabsBar');
    const bodyEl = document.getElementById('auditTableBody');
    const isVisible = Boolean(state.showCallDetails);

    if (wrapper) wrapper.classList.toggle('hidden', !isVisible);
    if (tabsBar) tabsBar.classList.toggle('hidden', !isVisible);
    if (!isVisible && bodyEl) {
      // Immediately clear DOM rows to free memory when unchecked
      bodyEl.innerHTML = '';
    }
  }

  function renderAuditSection() {
    if (!state.showCallDetails) {
      syncAuditVisibility();
      return;
    }

    syncAuditVisibility();

    const countAllEl = document.getElementById('tabCountAll');
    const countPuEl = document.getElementById('tabCountPu');
    const countNpuEl = document.getElementById('tabCountNpu');
    const countExclEl = document.getElementById('tabCountExcluded');

    const totalAll = state.records.length;
    let totalPu = 0;
    let totalNpu = 0;
    let totalExcl = 0;
    for (let i = 0; i < totalAll; i++) {
      const r = state.records[i];
      if (r.isPU) totalPu++;
      else totalNpu++;
      if (r.isExcludedFromIW) totalExcl++;
    }

    if (countAllEl) countAllEl.textContent = formatNumber(totalAll);
    if (countPuEl) countPuEl.textContent = formatNumber(totalPu);
    if (countNpuEl) countNpuEl.textContent = formatNumber(totalNpu);
    if (countExclEl) countExclEl.textContent = formatNumber(totalExcl);

    // Highlight active tab button
    document.querySelectorAll('[data-audit-tab]').forEach((btn) => {
      const isActive = btn.getAttribute('data-audit-tab') === state.activeTab;
      btn.className = isActive
        ? 'px-3 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer'
        : 'px-3 py-1.5 text-xs font-medium rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer';
    });

    const bodyEl = document.getElementById('auditTableBody');
    const metaEl = document.getElementById('auditPaginationMeta');
    const prevBtn = document.getElementById('btnAuditPrev');
    const nextBtn = document.getElementById('btnAuditNext');
    if (!bodyEl) return;

    const filtered = getFilteredAuditRecords();
    const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
    if (state.currentPage > totalPages) state.currentPage = totalPages;

    const startIdx = (state.currentPage - 1) * state.pageSize;
    const pageRows = filtered.slice(startIdx, startIdx + state.pageSize);

    if (metaEl) {
      if (filtered.length === 0) {
        metaEl.textContent = 'Showing 0 calls';
      } else {
        const endIdx = Math.min(filtered.length, startIdx + pageRows.length);
        const filteredIwSum = filtered.reduce((acc, r) => acc + r.iwPartsValue, 0);
        metaEl.textContent = `Showing ${formatNumber(startIdx + 1)}–${formatNumber(endIdx)} of ${formatNumber(filtered.length)} calls · Filtered IW Parts Value: ${formatAmount(filteredIwSum)}`;
      }
    }
    if (prevBtn) prevBtn.disabled = state.currentPage <= 1;
    if (nextBtn) nextBtn.disabled = state.currentPage >= totalPages;

    if (pageRows.length === 0) {
      bodyEl.innerHTML = `
        <tr>
          <td colspan="10" class="py-10 text-center text-xs text-slate-500">
            ${state.records.length === 0 ? 'Upload GD claim files above to inspect individual calls.' : 'No calls match the current filter.'}
          </td>
        </tr>
      `;
      return;
    }

    bodyEl.innerHTML = pageRows
      .map((r) => {
        const iwStatusText = r.isOW80
          ? 'Excluded · OW (80)'
          : r.isRejected95
            ? 'Excluded · Rejected (95)'
            : 'Included · IW';
        const iwStatusClass = r.isExcludedFromIW ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-medium';
        const puText = r.isPU ? 'PU' : 'NPU';

        return `
          <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors">
            <td class="px-3 py-2 text-xs font-semibold text-slate-900 whitespace-nowrap">${escapeHtml(r.branchName)}</td>
            <td class="px-3 py-2 text-xs font-mono text-slate-800 whitespace-nowrap tabular-nums">${escapeHtml(r.ascClaimNo)}</td>
            <td class="px-3 py-2 text-xs font-mono text-slate-600 whitespace-nowrap tabular-nums">${escapeHtml(r.samsungClaimNo)}</td>
            <td class="px-3 py-2 text-xs font-semibold text-slate-800 text-center whitespace-nowrap">${escapeHtml(r.serviceType)}</td>
            <td class="px-3 py-2 text-xs text-slate-700 whitespace-nowrap">${escapeHtml(r.model)}</td>
            <td class="px-3 py-2 text-xs font-mono text-slate-800 text-center whitespace-nowrap tabular-nums">${escapeHtml(r.status)}</td>
            <td class="px-3 py-2 text-xs font-semibold text-slate-800 text-center whitespace-nowrap">${puText}</td>
            <td class="px-3 py-2 text-xs font-mono text-slate-700 text-right whitespace-nowrap tabular-nums">${formatAmount(r.partsAmount)}</td>
            <td class="px-3 py-2 text-xs font-mono font-semibold text-slate-900 text-right whitespace-nowrap tabular-nums">${formatAmount(r.iwPartsValue)}</td>
            <td class="px-3 py-2 text-xs ${iwStatusClass} whitespace-nowrap">${iwStatusText}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderAll() {
    renderFileList();
    renderKpiAndSummaryTable();
    if (state.showCallDetails) {
      populateAuditFilterDropdowns();
      renderAuditSection();
    } else {
      syncAuditVisibility();
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 9. FILE UPLOAD & PASTE HANDLERS
  // ═════════════════════════════════════════════════════════════════════════
  async function handleFilesUpload(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const dropStatusEl = document.getElementById('dropzoneStatus');
    if (dropStatusEl) {
      dropStatusEl.textContent = `Parsing ${files.length} file${files.length === 1 ? '' : 's'}...`;
      dropStatusEl.classList.remove('hidden');
    }

    let successCount = 0;
    let addedRowsTotal = 0;
    const errors = [];

    for (const file of files) {
      try {
        const grid = await parseFileToGrid(file);
        const parsedRecords = parseGridToClaimRecords(grid, file.name);
        state.files.push({
          id: `gd_file_${fileIdCounter++}`,
          fileName: file.name,
          totalRows: parsedRecords.length,
          uniqueAdded: 0,
          duplicatesInFile: 0,
          branchesDetected: [],
          rawRecords: parsedRecords
        });
        successCount++;
        addedRowsTotal += parsedRecords.length;
      } catch (err) {
        console.error('Failed to parse file:', file.name, err);
        errors.push(`${file.name}: ${err.message}`);
      }
    }

    if (dropStatusEl) {
      dropStatusEl.classList.add('hidden');
    }

    if (successCount > 0) {
      rebuildMergedRecords();
      renderAll();
      showToast(
        `Loaded ${successCount} file${successCount === 1 ? '' : 's'} (${formatNumber(addedRowsTotal)} rows parsed · ${formatNumber(state.records.length)} unique calls).`
      );
    }

    if (errors.length > 0) {
      showToast(errors[0], 'error');
    }
  }

  function handlePasteTextImport(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      showToast('Paste claim table rows first.', 'error');
      return false;
    }
    try {
      const grid = parseDelimitedTextToGrid(trimmed);
      const label = `Pasted Data #${fileIdCounter}`;
      const parsedRecords = parseGridToClaimRecords(grid, label);
      state.files.push({
        id: `gd_file_${fileIdCounter++}`,
        fileName: label,
        totalRows: parsedRecords.length,
        uniqueAdded: 0,
        duplicatesInFile: 0,
        branchesDetected: [],
        rawRecords: parsedRecords
      });
      rebuildMergedRecords();
      renderAll();
      showToast(`Imported ${formatNumber(parsedRecords.length)} pasted rows.`);
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  }

  async function copyReportForEmail() {
    if (state.records.length === 0) {
      showToast('Upload at least one file before copying the report.', 'error');
      return;
    }
    const matrix = computeGDSummaryMatrix(state.records);
    const { html, tsv } = buildReportHtmlAndTsv(matrix, state.summaryOnly);

    try {
      if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        const htmlBlob = new Blob([html], { type: 'text/html' });
        const textBlob = new Blob([tsv], { type: 'text/plain' });
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })
        ]);
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(tsv);
      } else {
        const ta = document.createElement('textarea');
        ta.value = tsv;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(
        state.summaryOnly
          ? 'Compact GD Summary table copied for Email!'
          : 'Full GD Summary table copied for Email!'
      );
    } catch (err) {
      console.error('Copy failed:', err);
      showToast('Could not access clipboard. Please allow clipboard permission.', 'error');
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 10. EVENT BINDINGS
  // ═════════════════════════════════════════════════════════════════════════
  function bindEvents() {
    const dropzone = document.getElementById('gdDropzone');
    const fileInput = document.getElementById('gdFileInput');
    const browseBtn = document.getElementById('btnBrowseFiles');
    const clearAllBtn = document.getElementById('btnClearAllFiles');
    const summaryCheckbox = document.getElementById('chkSummaryMode');
    const copyEmailBtn = document.getElementById('btnCopyEmail');
    const downloadExcelBtn = document.getElementById('btnDownloadExcel');
    const loadedFilesList = document.getElementById('loadedFilesList');

    // Paste Modal controls
    const openPasteBtn = document.getElementById('btnOpenPasteModal');
    const pasteModal = document.getElementById('gdPasteModal');
    const closePasteBtn = document.getElementById('btnClosePasteModal');
    const cancelPasteBtn = document.getElementById('btnCancelPasteModal');
    const applyPasteBtn = document.getElementById('btnApplyPasteData');
    const pasteTextarea = document.getElementById('gdPasteTextarea');

    if (browseBtn && fileInput) {
      browseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.click();
      });
    }

    if (dropzone && fileInput) {
      dropzone.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        fileInput.click();
      });

      ['dragenter', 'dragover'].forEach((ev) => {
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('border-[#0f2e59]', 'bg-blue-50/40');
        });
      });

      ['dragleave', 'drop'].forEach((ev) => {
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('border-[#0f2e59]', 'bg-blue-50/40');
        });
      });

      dropzone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length > 0) {
          handleFilesUpload(dt.files);
        }
      });

      fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
          handleFilesUpload(e.target.files);
          e.target.value = '';
        }
      });
    }

    if (loadedFilesList) {
      loadedFilesList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-file]');
        if (!btn) return;
        const id = btn.getAttribute('data-remove-file');
        state.files = state.files.filter((f) => f.id !== id);
        rebuildMergedRecords();
        renderAll();
        showToast('File removed from current session.', 'info');
      });
    }

    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', () => {
        state.files = [];
        state.records = [];
        state.duplicateCount = 0;
        state.filterBranch = 'ALL';
        state.filterSvcType = 'ALL';
        state.searchQuery = '';
        state.currentPage = 1;
        const searchEl = document.getElementById('auditSearchInput');
        if (searchEl) searchEl.value = '';
        const svcSel = document.getElementById('auditFilterSvcType');
        if (svcSel) svcSel.value = 'ALL';
        renderAll();
        showToast('Cleared all uploaded files.', 'info');
      });
    }

    if (summaryCheckbox) {
      summaryCheckbox.addEventListener('change', (e) => {
        state.summaryOnly = Boolean(e.target.checked);
        renderKpiAndSummaryTable();
      });
    }

    const showCallDetailsCheckbox = document.getElementById('chkShowCallDetails');
    if (showCallDetailsCheckbox) {
      showCallDetailsCheckbox.checked = Boolean(state.showCallDetails);
      showCallDetailsCheckbox.addEventListener('change', (e) => {
        state.showCallDetails = Boolean(e.target.checked);
        if (state.showCallDetails) {
          state.currentPage = 1;
          populateAuditFilterDropdowns();
          renderAuditSection();
        } else {
          syncAuditVisibility();
        }
      });
    }

    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', copyReportForEmail);
    }

    if (downloadExcelBtn) {
      downloadExcelBtn.addEventListener('click', downloadFormattedExcel);
    }

    // Paste modal
    const closePaste = () => {
      if (pasteModal) pasteModal.classList.add('hidden');
      if (pasteTextarea) pasteTextarea.value = '';
    };
    if (openPasteBtn && pasteModal) {
      openPasteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        pasteModal.classList.remove('hidden');
        if (pasteTextarea) setTimeout(() => pasteTextarea.focus(), 50);
      });
    }
    if (closePasteBtn) closePasteBtn.addEventListener('click', closePaste);
    if (cancelPasteBtn) cancelPasteBtn.addEventListener('click', closePaste);
    if (pasteModal) {
      pasteModal.addEventListener('click', (e) => {
        if (e.target === pasteModal) closePaste();
      });
    }
    if (applyPasteBtn && pasteTextarea) {
      applyPasteBtn.addEventListener('click', () => {
        if (handlePasteTextImport(pasteTextarea.value)) {
          closePaste();
        }
      });
    }

    // Audit tabs & filters
    document.querySelectorAll('[data-audit-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.getAttribute('data-audit-tab') || 'all';
        state.currentPage = 1;
        renderAuditSection();
      });
    });

    const branchSel = document.getElementById('auditFilterBranch');
    if (branchSel) {
      branchSel.addEventListener('change', (e) => {
        state.filterBranch = e.target.value || 'ALL';
        state.currentPage = 1;
        renderAuditSection();
      });
    }

    const svcSel = document.getElementById('auditFilterSvcType');
    if (svcSel) {
      svcSel.addEventListener('change', (e) => {
        state.filterSvcType = e.target.value || 'ALL';
        state.currentPage = 1;
        renderAuditSection();
      });
    }

    const searchInput = document.getElementById('auditSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value || '';
        state.currentPage = 1;
        renderAuditSection();
      });
    }

    const prevBtn = document.getElementById('btnAuditPrev');
    const nextBtn = document.getElementById('btnAuditNext');
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (state.currentPage > 1) {
          state.currentPage--;
          renderAuditSection();
        }
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        state.currentPage++;
        renderAuditSection();
      });
    }

    // Escape closes paste modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && pasteModal && !pasteModal.classList.contains('hidden')) {
        closePaste();
      }
    });

    // Shared navbar dropdown toggles (consistent with other pages)
    document.querySelectorAll('.nav-dropdown-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const parent = btn.closest('.nav-dropdown');
        const isOpen = parent.classList.contains('open');
        document.querySelectorAll('.nav-dropdown.open').forEach((d) => d.classList.remove('open'));
        if (!isOpen) parent.classList.add('open');
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('.nav-dropdown.open').forEach((d) => d.classList.remove('open'));
    });
  }

  // Expose testable engine cleanly for verification
  window.GDSummaryEngine = {
    SERVICE_TYPE_COLS,
    normalizeBranchCode,
    resolveBranchInfo,
    normalizeServiceType,
    normalizeStatus,
    parseNumericAmount,
    parseDelimitedTextToGrid,
    parseGridToClaimRecords,
    computeGDSummaryMatrix,
    buildReportHtmlAndTsv,
    rebuildMergedRecords,
    handlePasteTextImport,
    getState: () => state
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    renderAll();
  });
})();
