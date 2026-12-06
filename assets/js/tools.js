/**
 * tools.js — Page controller for tools.html
 * Handles Step 1 (Print Text Data) and Step 2 (Management Lite Data).
 * Features 18-column standard GGN_OPEN_PENDING template, robust date/time splitting,
 * TAT IFS formula categorization, and Model Product categorization.
 */

var combinedState = {
  rawRecords: [],
  rawOriginalRecords: [], // Preserves pure raw records without calculated/augmented fields
  columns: [],
  data: [],
  template: 'GGN_STANDARD',
  sortCol: null,
  sortDir: 1,
  activeFilter: 'ALL' // 'ALL' | 'INSTALL_ALL' | 'INSTALL_AC' | 'INSTALL_NON_AC' | 'IH_PS' | 'OTHERS'
};

// Helper: Check whether a record represents an Installation or Demo call
function isInstallationCall(r) {
  if (!r) return false;
  var st = (r['Service Type'] || r['Service Type (Status)'] || r['svcType'] || '').toString().toUpperCase().trim();
  return st.indexOf('INSTALLATION') !== -1 || st.indexOf('II') !== -1 || st.indexOf('DEMO') !== -1 || st === 'IIDM' || st.indexOf('DM') !== -1;
}

// Helper: Check whether a record represents an AC product
function isAcProduct(r) {
  if (!r) return false;
  var prod = (r['Product'] || '').toString().toUpperCase().trim();
  if (prod === 'AC') return true;
  var m = (r['Model Name'] || r['Model'] || '').toString().toUpperCase().trim();
  return m.startsWith('A') || m.includes('AR1') || m.includes('AR2') || m.includes('AC');
}

// Helper: Check whether a record represents In-Home or Pick-up Service
function isIhPsCall(r) {
  if (!r) return false;
  var st = (r['Service Type'] || r['Service Type (Status)'] || r['svcType'] || '').toString().toUpperCase().trim();
  return st === 'IH' || st === 'PS' || st === 'PU' ||
         st.indexOf('IN-HOME') !== -1 || st.indexOf('IN HOME') !== -1 ||
         st.indexOf('PICK-UP') !== -1 || st.indexOf('PICKUP') !== -1;
}

// ── Standard 28-Column Template for GGN Standerd ─────────────────────────────
var MASTER_COLUMNS_GGN = [
  'Date',
  'SVC',
  'No.',
  'Service Order No.',
  'Assigned Date',
  'Aging',
  'TAT',
  'Model Name',
  'Product',
  'WIFI',
  'Engineer',
  'TL Name',
  'Telephone (Mobile)',
  'Remarks',
  'Sub Remarks',
  'Address',
  'SR.',
  'Wty Status',
  'Customer Name',
  'App Date',
  'App Time',
  'Service Type (Status)',
  'Status (GSPN)',
  'Reason (GSPN)',
  'Pending At',
  'Pending Reason',
  '1st Service Comment',
  'REDO'
];

var LS_KEY = 'gspn_tools_state';

// ── Custom Template Helpers ──────────────────────────────────────────────────
function getSavedCustomTemplates() {
  try {
    var raw = localStorage.getItem('gspn_custom_templates');
    return raw ? JSON.parse(raw) : [];
  } catch(e) {
    return [];
  }
}

function loadCustomTemplatesInTools() {
  var grid = document.getElementById('combinedTemplateGrid');
  if (!grid) return;

  // Remove existing custom cards and new template button
  grid.querySelectorAll('.custom-tpl-card, .btn-new-tpl-card').forEach(function(el) { el.remove(); });

  var customList = getSavedCustomTemplates();
  customList.forEach(function(tpl) {
    var card = document.createElement('div');
    card.className = 'template-card custom-tpl-card' + (combinedState.template === ('CUSTOM_' + tpl.id) ? ' selected' : '');
    card.dataset.template = 'CUSTOM_' + tpl.id;
    card.onclick = function() { selectCombinedTemplate('CUSTOM_' + tpl.id, card); };

    var colCount = tpl.columns ? tpl.columns.length : 0;
    card.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
      '  <div class="template-badge badge-green" style="margin-bottom:0;">Custom Puzzle</div>' +
      '  <div style="display:flex;gap:6px;align-items:center;">' +
      '    <a href="custom-template.html?edit=' + tpl.id + '" title="Edit in Template Builder" onclick="event.stopPropagation();" style="color:var(--text-soft);text-decoration:none;font-size:12px;">✏️</a>' +
      '    <span title="Delete Template" onclick="event.stopPropagation();deleteCustomTemplateFromTools(\'' + tpl.id + '\');" style="color:#dc2626;cursor:pointer;font-size:12px;font-weight:700;">🗑️</span>' +
      '  </div>' +
      '</div>' +
      '<div class="template-name">' + escapeHtml(tpl.name) + '</div>' +
      '<div class="template-desc">' + colCount + ' mapped column(s). Click to apply format.</div>';

    grid.appendChild(card);
  });

  // Also append "+ New Custom Template" button card
  var addCard = document.createElement('a');
  addCard.href = 'custom-template.html';
  addCard.className = 'template-card btn-new-tpl-card';
  addCard.style.cssText = 'border:2px dashed #cbd5e1;background:rgba(248,250,252,0.6);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;text-decoration:none;cursor:pointer;padding:14px;';
  addCard.innerHTML =
    '<div style="font-size:22px;margin-bottom:4px;">🧩</div>' +
    '<div style="font-weight:700;font-size:12.5px;color:var(--primary);">+ New Custom Template</div>' +
    '<div style="font-size:11px;color:var(--text-soft);">Drag &amp; drop puzzle builder</div>';
  grid.appendChild(addCard);
}

function deleteCustomTemplateFromTools(tplId) {
  if (!confirm('Delete this custom template?')) return;
  var list = getSavedCustomTemplates().filter(function(t) { return t.id !== tplId; });
  try { localStorage.setItem('gspn_custom_templates', JSON.stringify(list)); } catch(e) {}
  if (combinedState.template === 'CUSTOM_' + tplId) {
    combinedState.template = 'GGN_STANDARD';
  }
  loadCustomTemplatesInTools();
  if (combinedState.rawRecords && combinedState.rawRecords.length > 0) {
    applySelectedTemplate();
    renderCombinedPreview(combinedState.columns, combinedState.data);
    saveState();
  }
  showToast('Custom template deleted.', 'idle');
}

// ── Template Application ─────────────────────────────────────────────────────
function applySelectedTemplate() {
  if (!combinedState.rawRecords || combinedState.rawRecords.length === 0) {
    if (combinedState.data && combinedState.data.length > 0) {
      combinedState.rawRecords = combinedState.data;
    } else {
      return;
    }
  }

  var raw = combinedState.rawRecords;

  if (combinedState.template === 'RAW_DATA') {
    // PURE RAW DATA: Show exact original extracted rows without calculated or augmented fields
    var sourceRecords = (combinedState.rawOriginalRecords && combinedState.rawOriginalRecords.length > 0)
      ? combinedState.rawOriginalRecords
      : raw;

    var seen = {}, cols = [];
    for (var i = 0; i < sourceRecords.length; i++) {
      for (var k in sourceRecords[i]) {
        // Exclude internal merge flags and non-raw augmented fields if rawOriginalRecords was used
        if (k !== '_isMerged' && !seen[k]) {
          seen[k] = true;
          cols.push(k);
        }
      }
    }
    combinedState.columns = cols;
    combinedState.data = sourceRecords.map(function(r) { return Object.assign({}, r); });

  } else if (combinedState.template === 'ENG_NAME') {
    // Eng Name 3-column template: No., Service Order No., Engineer ("-" if unavailable)
    combinedState.columns = ['No.', 'Service Order No.', 'Engineer'];
    combinedState.data = raw.map(function(r, idx) {
      var row = {};
      if (r['_isMerged']) row['_isMerged'] = true;

      row['No.'] = idx + 1;

      var soVal = (r['Service Order No.'] || r['Service Order No'] || r['SO No'] || '').toString().replace(/\s*Edit\s*$/i, '').trim();
      if (!soVal || !/^4\d{9}$/.test(soVal)) {
        var candidates = [
          r['Service Order No.'],
          r['Service Order No'],
          r['ASC Job No'],
          r['ASC_JOB_NO'],
          r['Tracking No'],
          r['ASC Ref. No'],
          r['Customer No'],
          r['SO No']
        ];
        for (var c = 0; c < candidates.length; c++) {
          var cand = (candidates[c] || '').toString().trim();
          var m = cand.match(/\b(4\d{9})\b/);
          if (m) {
            soVal = m[1];
            break;
          }
        }
      }
      if (!soVal) {
        soVal = (r['Service Order No.'] || r['Service Order No'] || r['ASC Job No'] || r['Tracking No'] || r['SO No'] || '').toString().replace(/\s*Edit\s*$/i, '').trim();
      }
      row['Service Order No.'] = soVal;

      var engRaw = (r['Engineer'] || r['Engineer Name'] || r['Eng Name'] || r['Technician'] || '').toString().trim();
      if (!engRaw || /^(-|n\/a|na|null|undefined)$/i.test(engRaw)) {
        engRaw = '-';
      }
      row['Engineer'] = engRaw;

      return row;
    });

  } else if (combinedState.template === 'GGN_STANDARD' || combinedState.template === 'GGN_OPEN_PENDING' || combinedState.template === 'GGN Standerd') {
    // Standard Samsung GGN Standerd 28-column template
    combinedState.columns = MASTER_COLUMNS_GGN.slice();
    combinedState.data = raw.map(function(r, idx) {
      var row = {};
      if (r['_isMerged']) row['_isMerged'] = true;

      // 1. Date (Today's date format -> mm/DD/yyyy)
      row['Date'] = typeof formatTodayDate === 'function' ? formatTodayDate('/', 'mm/dd/yyyy') : (function() {
        var d = new Date();
        var mm = String(d.getMonth() + 1).padStart(2, '0');
        var dd = String(d.getDate()).padStart(2, '0');
        return mm + '/' + dd + '/' + d.getFullYear();
      })();

      // 2. SVC (Service center name: if no service center data, leave empty "")
      var svcVal = (r['SVC'] || r['Service Center'] || r['Service Center Name'] || r['ASC Name'] || '').toString().trim();
      if (/^4\d{9}$/.test(svcVal) || /^\d{8,}$/.test(svcVal)) {
        svcVal = '';
      }
      row['SVC'] = svcVal;

      // 3. No. (Index of the column like SR. NO.: 1, 2, 3...)
      row['No.'] = idx + 1;
      row['S. No'] = idx + 1;
      row['No'] = idx + 1;

      // 4. Service Order No. (Call ID starting from 4******* [10 digits], fallback to ASC Job No / Customer No)
      var soVal = (r['Service Order No.'] || r['Service Order No'] || r['SO No'] || '').toString().trim();
      if (!soVal || !/^4\d{9}$/.test(soVal)) {
        var candidates = [
          r['ASC Job No'],
          r['ASC_JOB_NO'],
          r['Customer No'],
          r['Service Order No.'],
          r['Service Order No'],
          r['SO No']
        ];
        for (var c = 0; c < candidates.length; c++) {
          var cand = (candidates[c] || '').toString().trim();
          var m = cand.match(/\b(4\d{9})\b/);
          if (m) {
            soVal = m[1];
            break;
          }
        }
      }
      if (!soVal) {
        soVal = (r['Service Order No.'] || r['Service Order No'] || r['ASC Job No'] || r['ASC_JOB_NO'] || r['Customer No'] || r['SO No'] || '').toString().trim();
      }
      row['Service Order No.'] = soVal;
      row['Service Order No'] = soVal;

      // 5. Assigned Date (robust date split)
      var assignedDate = r['Assigned Date'] || r['Assigned'] || '';
      if (!assignedDate) {
        var rawAssigned = r['ASC Assigned'] || '';
        if (typeof splitDateTime === 'function') {
          var sAssigned = splitDateTime(rawAssigned);
          assignedDate = sAssigned.date;
        } else {
          assignedDate = rawAssigned;
        }
      }
      row['Assigned Date'] = assignedDate;

      // 6. Aging (formula: =TODAY() - ASSIGNED_DATE)
      var agingVal = (r['Aging'] !== undefined && r['Aging'] !== null && r['Aging'] !== '') ? r['Aging'] : '';
      if ((agingVal === '' || isNaN(parseFloat(agingVal))) && assignedDate) {
        if (typeof calcAging === 'function') {
          agingVal = calcAging(assignedDate);
        }
      }
      row['Aging'] = (agingVal !== undefined && agingVal !== null) ? agingVal : '';

      // 7. TAT (computed via getTATLabel)
      var tatVal = r['TAT'] || '';
      if (!tatVal && row['Aging'] !== '') {
        tatVal = typeof getTATLabel === 'function' ? getTATLabel(row['Aging']) : '';
      }
      row['TAT'] = tatVal;

      // 8. Model Name
      row['Model Name'] = r['Model Name'] || r['Model'] || '';

      // 9. Product (15-branch formula)
      row['Product'] = r['Product'] || (typeof getProductCategory === 'function' ? getProductCategory(row['Model Name']) : '');

      // 10. WIFI
      row['WIFI'] = r['WIFI'] || r['Wifi'] || '';

      // 11. Engineer
      row['Engineer'] = r['Engineer'] || '';

      // 12. TL Name
      row['TL Name'] = r['TL Name'] || '';

      // 13. Telephone (Mobile)
      row['Telephone (Mobile)'] = r['Telephone (Mobile)'] || r['Telephone(Mobile)'] || r['Mobile'] || '';

      // 14. Remarks & 15. Sub Remarks (Rule 6: MUST BE STRICTLY BLANK)
      row['Remarks'] = '';
      row['Sub Remarks'] = '';

      // 16. Address
      row['Address'] = r['Address'] || '';

      // 17. SR.
      row['SR.'] = r['SR.'] || r['Serial'] || r['Serial No.'] || r['Serial No'] || '';

      // 18. Wty Status
      row['Wty Status'] = r['Wty Status'] || r['Warranty Status'] || r['Wty. Status'] || '';

      // 19. Customer Name (Changed from City to Customer Name as requested)
      row['Customer Name'] = r['Customer Name'] || '';

      // 20. App Date & 21. App Time
      var appDate = r['App Date'] || '';
      var appTime = r['App Time'] || '';
      if (!appDate || !appTime) {
        var rawApp = r['Appointment Date'] || r['App Date'] || '';
        if (typeof splitDateTime === 'function') {
          var sApp = splitDateTime(rawApp);
          if (!appDate) appDate = sApp.date;
          if (!appTime) appTime = sApp.time;
        } else {
          appDate = rawApp;
        }
      }
      row['App Date'] = appDate;
      row['App Time'] = appTime;

      // 22. Service Type (Status) (with abbreviation conversion e.g. IH -> IN-HOME)
      var svcType = r['Service Type (Status)'] || r['Service Type'] || '';
      if (typeof convertServiceType === 'function') {
        svcType = convertServiceType(svcType);
      }
      row['Service Type (Status)'] = svcType;

      // 23. Status (GSPN)
      row['Status (GSPN)'] = r['Status (GSPN)'] || r['Status'] || '';

      // 24. Reason (GSPN)
      row['Reason (GSPN)'] = r['Reason (GSPN)'] || r['Reason'] || '';

      // 25. Pending At & 26. Pending Reason (Rule 6: MUST BE STRICTLY BLANK)
      row['Pending At'] = '';
      row['Pending Reason'] = '';

      // 27. 1st Service Comment
      row['1st Service Comment'] = r['1st Service Comment'] || '';

      // 28. REDO (Coming from Management_lite)
      row['REDO'] = (r['REDO'] !== undefined && r['REDO'] !== null && r['REDO'] !== '') ? r['REDO'] : (r['Redo'] || 'N');

      return row;
    });

  } else if (combinedState.template.indexOf('CUSTOM_') === 0) {
    var tplId = combinedState.template.substring(7);
    var templates = getSavedCustomTemplates();
    var found = null;
    for (var t = 0; t < templates.length; t++) {
      if (templates[t].id === tplId || templates[t].name === tplId) {
        found = templates[t];
        break;
      }
    }

    if (found && found.columns && found.columns.length > 0) {
      combinedState.columns = found.columns.map(function(c) { return c.name; });
      combinedState.data = raw.map(function(r, idx) {
        var row = {};
        if (r['_isMerged']) row['_isMerged'] = true;
        for (var c = 0; c < found.columns.length; c++) {
          var colDef = found.columns[c];
          if (colDef.name === 'No' && (!colDef.sources || colDef.sources.length === 0)) {
            row['No'] = idx + 1;
          } else if (!colDef.sources || colDef.sources.length === 0) {
            row[colDef.name] = '';
          } else {
            var parts = [];
            for (var s = 0; s < colDef.sources.length; s++) {
              var src = colDef.sources[s];
              if (src.indexOf('__STATIC__:') === 0) {
                parts.push(src.substring(10));
              } else if (r[src] !== undefined && r[src] !== null && r[src] !== '') {
                parts.push(r[src]);
              }
            }
            row[colDef.name] = parts.join(colDef.separator !== undefined ? colDef.separator : ' ');
          }
        }
        return row;
      });
    } else {
      // Fallback to GGN standard
      combinedState.columns = MASTER_COLUMNS_GGN.slice();
      combinedState.data = raw.map(function(r) { return Object.assign({}, r); });
    }
  }
}

// ── Template Selection ───────────────────────────────────────────────────────
function selectCombinedTemplate(templateName, cardEl) {
  var grid = document.getElementById('combinedTemplateGrid');
  if (grid) {
    grid.querySelectorAll('.template-card').forEach(function(c) {
      c.classList.toggle('selected', c.dataset.template === templateName);
    });
  }
  combinedState.template = templateName;

  if (combinedState.rawRecords && combinedState.rawRecords.length > 0) {
    applySelectedTemplate();
    renderCombinedPreview(combinedState.columns, combinedState.data);
    saveState();
    var displayName = (templateName === 'GGN_STANDARD' || templateName === 'GGN_OPEN_PENDING' || templateName === 'GGN Standerd')
      ? 'GGN Standerd'
      : (templateName === 'ENG_NAME'
        ? 'Eng Name'
        : (templateName === 'RAW_DATA'
          ? 'Raw Data'
          : (templateName.indexOf('CUSTOM_') === 0 ? 'Custom Template' : templateName)));
    showToast('Applied template: ' + displayName, 'success');
  }
}

function scrollToElement(elId) {
  setTimeout(function() {
    var el = document.getElementById(elId);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 120);
}
function scrollToTop() { window.scrollTo({ top: 0, behavior: 'smooth' }); }


// ═══════════════════════════════════════════════════════════════════════════════
// EXTRACTION & COMBINATION
// ═══════════════════════════════════════════════════════════════════════════════
function extractAllCombined() {
  var mlCheckbox = document.getElementById('toggleManagementLite');
  var includeMl = mlCheckbox ? Boolean(mlCheckbox.checked) : true;
  var raw2 = (document.getElementById('inputStep2') || {}).value || '';
  var raw3 = includeMl ? ((document.getElementById('inputStep3') || {}).value || '') : '';
  var t2 = raw2.trim(), t3 = raw3.trim();

  if (!t2 && !t3) {
    setStatus('globalStatusBar', 'globalStatusText', 'error', includeMl
      ? 'Please paste data into Step 1 or Step 2 first.'
      : 'Please paste Print Text Data into Step 1 first.');
    showToast('No data to extract.', 'error');
    return;
  }

  setStatus('globalStatusBar', 'globalStatusText', 'loading', 'Extracting & combining...');

  try {
    var pcRecords = [], mlRecords = [];

    // Step 1: Print Text Data
    if (t2) {
      var res2 = parsePrintCommandText(t2);
      if (res2 && res2.data) pcRecords = pcRecords.concat(res2.data);
    }
    // Step 2: Management Lite Data (only when Show - Management Lite is enabled)
    if (includeMl && t3) {
      var res3 = parseManagementLiteText(t3);
      if (res3 && res3.data) mlRecords = res3.data;
    }

    var combined = [], mergedCount = 0;

    if (pcRecords.length > 0 && mlRecords.length > 0) {
      // Merge Step 1 and Step 2 by matching Service Order No
      var map = {};
      for (var i = 0; i < mlRecords.length; i++) {
        var mRow = mlRecords[i];
        var so = (mRow['Service Order No.'] || mRow['Service Order No'] || '').trim();
        if (so) map[so] = Object.assign({}, mRow);
        else combined.push(Object.assign({}, mRow));
      }

      for (var j = 0; j < pcRecords.length; j++) {
        var pRow = pcRecords[j];
        var pso = (pRow['Service Order No.'] || pRow['Service Order No'] || '').trim();
        if (pso && map[pso]) {
          var target = map[pso];
          for (var key in pRow) {
            // Never overwrite core Management Lite status/reason/redo fields from Print Command
            if (key === 'Reason' || key === 'Reason (GSPN)' || key === 'Status' || key === 'Status (GSPN)' || key === 'REDO') {
              continue;
            }
            if (pRow[key] && (!target[key] || key === 'Address' || key === 'Telephone(Mobile)' ||
                key === 'Engineer' || key === 'Customer No' || key.indexOf('Symptom') !== -1 ||
                key === '1st Service Comment' || key === 'Remark' || key === 'VOC')) {
              target[key] = pRow[key];
            }
          }
          if (pRow['Model Name'] && !target['Model']) target['Model'] = pRow['Model Name'];
          if (pRow['Customer Name'] && !target['Customer Name']) target['Customer Name'] = pRow['Customer Name'];
          if (pRow['City'] && !target['City']) target['City'] = pRow['City'];
          target['_isMerged'] = true;
          mergedCount++;
        } else if (pso) {
          var nr = Object.assign({}, pRow);
          if (nr['Model Name'] && !nr['Model']) nr['Model'] = nr['Model Name'];
          map[pso] = nr;
        } else {
          combined.push(Object.assign({}, pRow));
        }
      }
      for (var k in map) combined.push(map[k]);

    } else if (mlRecords.length > 0) {
      combined = mlRecords;
    } else {
      combined = pcRecords;
      for (var i = 0; i < combined.length; i++) {
        if (combined[i]['Model Name'] && !combined[i]['Model']) {
          combined[i]['Model'] = combined[i]['Model Name'];
        }
      }
    }

    if (combined.length === 0) {
      setStatus('globalStatusBar', 'globalStatusText', 'error', 'No valid records found.');
      showToast('No records found. Check pasted formats.', 'error');
      return;
    }

    // Capture pure original extracted records before augmenting, for the Raw Data template
    combinedState.rawOriginalRecords = combined.map(function(r) { return Object.assign({}, r); });

    // Apply New Internal Logic: Aging/TAT, Product Category, Date/Time separation
    for (var i = 0; i < combined.length; i++) {
      var item = combined[i];

      // Sequential No
      item['No'] = i + 1;

      // Standard Service Order No.
      if (!item['Service Order No.'] && item['Service Order No']) {
        item['Service Order No.'] = item['Service Order No'];
      }

      // Model & Product categorization (15-branch IF formula)
      var modelVal = item['Model Name'] || item['Model'] || '';
      item['Model Name'] = modelVal;
      item['Model'] = modelVal;
      item['Product'] = typeof getProductCategory === 'function' ? getProductCategory(modelVal) : '';

      // Date & Time Separation for Assigned Date
      var rawAssigned = item['Assigned Date'] || item['ASC Assigned'] || item['Assigned'] || '';
      if (rawAssigned && typeof splitDateTime === 'function') {
        var sAssigned = splitDateTime(rawAssigned);
        if (sAssigned.date) {
          item['Assigned Date'] = sAssigned.date;
          item['Assigned'] = sAssigned.date;
        }
        if (sAssigned.time && !item['Assigned Time']) item['Assigned Time'] = sAssigned.time;
      } else if (rawAssigned) {
        item['Assigned Date'] = rawAssigned;
        item['Assigned'] = rawAssigned;
      }

      // Date & Time Separation for App Date
      var rawApp = item['Appointment Date'] || item['App Date'] || '';
      if (rawApp && typeof splitDateTime === 'function') {
        var sApp = splitDateTime(rawApp);
        if (sApp.date) item['App Date'] = sApp.date;
        if (sApp.time && !item['App Time']) item['App Time'] = sApp.time;
      }

      // Service Type expansion (e.g. IH -> IN-HOME)
      var curSvcType = item['Service Type (Status)'] || item['Service Type'] || '';
      if (curSvcType && typeof convertServiceType === 'function') {
        curSvcType = convertServiceType(curSvcType);
        item['Service Type'] = curSvcType;
        item['Service Type (Status)'] = curSvcType;
      }

      // TAT & Aging (formula: =TODAY() - ASSIGNED_DATE)
      var assignedForAging = item['Assigned Date'] || item['Assigned'] || item['ASC Assigned'] || '';
      if (assignedForAging) {
        var agingDays = typeof calcAging === 'function' ? calcAging(assignedForAging) : calcTAT(assignedForAging);
        if (typeof agingDays === 'number' && !isNaN(agingDays)) {
          item['Aging'] = agingDays;
          item['TAT'] = typeof getTATLabel === 'function' ? getTATLabel(agingDays) : '';
        }
      }
    }

    combinedState.rawRecords = combined;
    applySelectedTemplate();

    combinedState.sortCol = null;
    combinedState.sortDir = 1;

    var statusMsg = 'Extracted ' + combined.length + ' record(s)';
    if (mergedCount > 0) statusMsg += ' (' + mergedCount + ' merged)';
    statusMsg += '. Results below ↓';

    setStatus('globalStatusBar', 'globalStatusText', 'success', statusMsg);
    showToast(combined.length + ' record(s) extracted!', 'success');
    showCombinedStats('combinedStats', combined, mergedCount);
    renderCombinedPreview(combinedState.columns, combinedState.data);
    showElement('combinedResultsSection');
    toggleBtn('btnExportCombined', true);
    toggleBtn('btnCopyCombined', true);
    saveState();
    scrollToElement('combinedResultsSection');
  } catch (err) {
    console.error('[Extract]', err);
    setStatus('globalStatusBar', 'globalStatusText', 'error', 'Error: ' + err.message);
    showToast('Failed: ' + err.message, 'error');
  }
}

// ── Persist / Restore ────────────────────────────────────────────────────────
function saveState() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      inputs: {
        step2: (document.getElementById('inputStep2') || {}).value || '',
        step3: (document.getElementById('inputStep3') || {}).value || ''
      },
      rawRecords: combinedState.rawRecords,
      rawOriginalRecords: combinedState.rawOriginalRecords,
      columns: combinedState.columns,
      data: combinedState.data,
      template: combinedState.template
    }));
    // Also save extracted data for custom template builder and reports
    localStorage.setItem('gspn_extracted_data', JSON.stringify({
      columns: combinedState.columns,
      data: combinedState.data,
      rawRecords: combinedState.rawRecords,
      rawOriginalRecords: combinedState.rawOriginalRecords,
      source: 'Combined',
      timestamp: new Date().toISOString()
    }));
  } catch(e) {}
}

function restoreState() {
  loadCustomTemplatesInTools();
  try {
    var raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    var saved = JSON.parse(raw);
    if (!saved) return;

    if (saved.inputs) {
      var in2 = document.getElementById('inputStep2');
      var in3 = document.getElementById('inputStep3');
      if (in2 && saved.inputs.step2) in2.value = saved.inputs.step2;
      if (in3 && saved.inputs.step3) {
        in3.value = saved.inputs.step3;
        if (saved.inputs.step3.trim()) {
          onToggleManagementLite(true);
        }
      }
    }

    if (saved.template) {
      combinedState.template = saved.template;
      var grid = document.getElementById('combinedTemplateGrid');
      if (grid) {
        grid.querySelectorAll('.template-card').forEach(function(c) {
          c.classList.toggle('selected', c.dataset.template === saved.template);
        });
      }
    }

    if (saved.rawOriginalRecords && saved.rawOriginalRecords.length > 0) {
      combinedState.rawOriginalRecords = saved.rawOriginalRecords;
    }
    if (saved.rawRecords && saved.rawRecords.length > 0) {
      combinedState.rawRecords = saved.rawRecords;
    } else if (saved.data && saved.data.length > 0) {
      combinedState.rawRecords = saved.data;
    }

    if (combinedState.rawRecords && combinedState.rawRecords.length > 0) {
      applySelectedTemplate();
      renderCombinedPreview(combinedState.columns, combinedState.data);
      showCombinedStats('combinedStats', combinedState.rawRecords, 0);
      showElement('combinedResultsSection');
      toggleBtn('btnExportCombined', true);
      toggleBtn('btnCopyCombined', true);
      setStatus('globalStatusBar', 'globalStatusText', 'success',
        'Restored ' + combinedState.data.length + ' record(s) from last session.');
    }
  } catch(e) {}
}

function clearAllInputs() {
  var in2 = document.getElementById('inputStep2');
  var in3 = document.getElementById('inputStep3');
  if (in2) in2.value = '';
  if (in3) in3.value = '';
  combinedState.rawRecords = [];
  combinedState.columns = [];
  combinedState.data = [];
  combinedState.sortCol = null;
  try {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem('gspn_extracted_data');
  } catch(e) {}
  var mlCb = document.getElementById('toggleManagementLite');
  var showMl = mlCb ? Boolean(mlCb.checked) : false;
  setStatus('globalStatusBar', 'globalStatusText', 'idle', showMl
    ? 'Paste data into Step 1 or Step 2 below, then click Extract & Combine Data.'
    : 'Paste data into Step 1 below, then click Extract & Combine Data.');
  hideElement('combinedResultsSection');
  toggleBtn('btnExportCombined', false);
  toggleBtn('btnCopyCombined', false);
  scrollToTop();
  showToast('Cleared all data.', 'idle');
}

function exportCombinedExcel() {
  if (!combinedState.data.length) return;
  var safeName = combinedState.template.replace(/[^a-zA-Z0-9_-]/g, '_');
  downloadExcel(combinedState.columns, combinedState.data, 'GSPN_' + safeName, combinedState.template);
  showToast('Excel downloaded (' + combinedState.columns.length + ' cols)!', 'success');
}

async function copyCombinedExcel() {
  if (!combinedState.data.length) return;
  var ok = await copyToClipboard(combinedState.columns, combinedState.data);
  showToast(ok ? 'Copied ' + combinedState.data.length + ' row(s) to clipboard!' : 'Failed to copy.', ok ? 'success' : 'error');
}

// ═══════════════════════════════════════════════════════════════════════════════
// UI RENDERING
// ═══════════════════════════════════════════════════════════════════════════════
function showCombinedStats(statsId, data, mergedCount) {
  var statsEl = document.getElementById(statsId);
  if (!statsEl) return;

  var inW = 0, outW = 0, prodCounts = {};
  var installAcCount = 0;
  var installNonAcCount = 0;
  var installTotalCount = 0;
  var ihPsCount = 0;
  var othersCount = 0;

  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    var wty = (r['Wty Status'] || r['Warranty Status'] || '').toLowerCase();
    if (wty.indexOf('in warranty') !== -1 || wty.indexOf('in_warranty') !== -1) inW++;
    else outW++;

    var prod = r['Product'] || (typeof getProductCategory === 'function' ? getProductCategory(r['Model Name'] || r['Model']) : 'Other');
    prodCounts[prod] = (prodCounts[prod] || 0) + 1;

    // Tally Demo + Installation calls
    var isInstall = isInstallationCall(r);
    if (isInstall) {
      installTotalCount++;
      if (isAcProduct(r)) {
        installAcCount++;
      } else {
        installNonAcCount++;
      }
    } else if (isIhPsCall(r)) {
      ihPsCount++;
    } else {
      othersCount++;
    }
  }

  var topProduct = 'N/A', topCount = 0;
  for (var p in prodCounts) {
    if (prodCounts[p] > topCount) { topCount = prodCounts[p]; topProduct = p; }
  }

  var mb = mergedCount > 0 ? '<div class="stat-item"><div class="stat-value" style="color:#7c3aed;">' + mergedCount + '</div><div class="stat-label">Merged Calls</div></div>' : '';

  statsEl.innerHTML =
    '<div class="stat-item"><div class="stat-value">' + data.length + '</div><div class="stat-label">Total Calls</div></div>' +
    // PROMINENT DEMO + INSTALLATION AC & NON-AC CARDS
    '<div class="stat-item" style="background:#eff6ff; border-color:#bfdbfe;"><div class="stat-value" style="color:#0284c7;">' + installTotalCount + '</div><div class="stat-label" style="color:#0369a1; font-weight:700;">Demo+Install Total</div></div>' +
    '<div class="stat-item" style="background:#f0fdf4; border-color:#bbf7d0;"><div class="stat-value" style="color:#16a34a;">' + installAcCount + '</div><div class="stat-label" style="color:#15803d; font-weight:700;">Demo+Install AC</div></div>' +
    '<div class="stat-item" style="background:#fffbeb; border-color:#fde68a;"><div class="stat-value" style="color:#d97706;">' + installNonAcCount + '</div><div class="stat-label" style="color:#b45309; font-weight:700;">Demo+Install Non-AC</div></div>' +
    '<div class="stat-item"><div class="stat-value" style="color:var(--accent-green);">' + inW + '</div><div class="stat-label">In Warranty</div></div>' +
    '<div class="stat-item"><div class="stat-value" style="color:var(--accent-red);">' + outW + '</div><div class="stat-label">Out Warranty</div></div>' +
    '<div class="stat-item"><div class="stat-value" style="color:#475569;">' + topProduct + ' (' + topCount + ')</div><div class="stat-label">Top Product</div></div>' + mb;
}

// ── Filter Controller ────────────────────────────────────────────────────────
window.setToolsTableFilter = function(filter) {
  combinedState.activeFilter = filter;
  var tags = [
    { id: 'filterTagAll', f: 'ALL' },
    { id: 'filterTagInstallAll', f: 'INSTALL_ALL' },
    { id: 'filterTagInstallAc', f: 'INSTALL_AC' },
    { id: 'filterTagInstallNonAc', f: 'INSTALL_NON_AC' },
    { id: 'filterTagIhPs', f: 'IH_PS' },
    { id: 'filterTagOthers', f: 'OTHERS' }
  ];

  tags.forEach(function(item) {
    var el = document.getElementById(item.id);
    if (!el) return;
    if (item.f === filter) {
      el.style.background = '#2563eb';
      el.style.color = '#ffffff';
      el.style.borderColor = '#2563eb';
    } else {
      el.style.background = '#ffffff';
      el.style.color = item.f.indexOf('INSTALL') !== -1 ? (item.f === 'INSTALL_NON_AC' ? '#b45309' : '#0284c7') : '#475569';
      el.style.borderColor = '#cbd5e1';
    }
  });

  renderCombinedPreview(combinedState.columns, combinedState.data);
  var filterLabels = {
    'ALL': 'All Calls',
    'INSTALL_ALL': 'Installation Only',
    'INSTALL_AC': 'Demo+Install AC Only',
    'INSTALL_NON_AC': 'Demo+Install Non-AC Only',
    'IH_PS': 'In-Home & Pick-Up Only',
    'OTHERS': 'Others / Customer Care Only'
  };
  showToast('Table filtered: ' + (filterLabels[filter] || filter));
};

// ── Sort Controllers ─────────────────────────────────────────────────────────
window.onToolsSortSelectChange = function(colName) {
  if (!colName) return;
  combinedState.sortCol = colName;
  applySorting();
};

window.toggleToolsSortDirection = function() {
  combinedState.sortDir = combinedState.sortDir * -1;
  var btn = document.getElementById('btnToggleSortDir');
  if (btn) {
    btn.textContent = combinedState.sortDir === 1 ? '▲ ASC' : '▼ DESC';
  }
  applySorting();
};

function applySorting() {
  var colName = combinedState.sortCol;
  if (!colName) return;
  var dir = combinedState.sortDir;
  combinedState.data.sort(function(a, b) {
    var av = (a[colName] || '').toString().toLowerCase();
    var bv = (b[colName] || '').toString().toLowerCase();
    var an = parseFloat(av), bn = parseFloat(bv);
    if (!isNaN(an) && !isNaN(bn)) return dir * (an - bn);
    return dir * av.localeCompare(bv);
  });
  renderCombinedPreview(combinedState.columns, combinedState.data);
}

function sortBy(colName) {
  combinedState.sortDir = (combinedState.sortCol === colName) ? combinedState.sortDir * -1 : 1;
  combinedState.sortCol = colName;
  var sortSelect = document.getElementById('toolsTableSortSelect');
  if (sortSelect) sortSelect.value = colName;
  var btn = document.getElementById('btnToggleSortDir');
  if (btn) btn.textContent = combinedState.sortDir === 1 ? '▲ ASC' : '▼ DESC';
  applySorting();
}

// ── Render Table ─────────────────────────────────────────────────────────────
function renderCombinedPreview(columns, data) {
  var thead = document.getElementById('combinedPreviewHead');
  var tbody = document.getElementById('combinedPreviewBody');
  var info  = document.getElementById('combinedPreviewInfo');
  var searchBox = document.getElementById('tableSearchBox');
  if (!thead || !tbody) return;

  var filter = combinedState.activeFilter || 'ALL';
  var displayData = data;

  // Apply Quick Installation / Service Type filter
  if (filter !== 'ALL') {
    displayData = displayData.filter(function(row) {
      if (filter === 'INSTALL_ALL') {
        return isInstallationCall(row);
      }
      if (filter === 'INSTALL_AC') {
        return isInstallationCall(row) && isAcProduct(row);
      }
      if (filter === 'INSTALL_NON_AC') {
        return isInstallationCall(row) && !isAcProduct(row);
      }
      if (filter === 'IH_PS') {
        return isIhPsCall(row);
      }
      if (filter === 'OTHERS') {
        return !isInstallationCall(row) && !isIhPsCall(row);
      }
      return true;
    });
  }

  // Apply Search Box
  var searchVal = searchBox ? searchBox.value.toLowerCase().trim() : '';
  if (searchVal) {
    displayData = displayData.filter(function(row) {
      return columns.some(function(col) {
        return (row[col] || '').toString().toLowerCase().indexOf(searchVal) !== -1;
      });
    });
  }

  // Header
  var hHTML = '<tr><th style="font-size:10px;color:#94a3b8;font-weight:600;width:38px;text-align:center;user-select:none;">#</th>';
  for (var c = 0; c < columns.length; c++) {
    var col = columns[c];
    var isSort = combinedState.sortCol === col;
    var arrow = isSort ? (combinedState.sortDir === 1 ? ' ▲' : ' ▼') : ' ⇅';
    hHTML += '<th onclick="sortBy(\'' + col.replace(/'/g, "\\'") + '\')" style="cursor:pointer;user-select:none;white-space:nowrap;">' +
      escapeHtml(col) + '<span style="font-size:9px;color:' + (isSort ? '#2563eb' : '#cbd5e1') + ';">' + arrow + '</span></th>';
  }
  hHTML += '</tr>';
  thead.innerHTML = hHTML;

  // Rows
  var bHTML = '';
  for (var r = 0; r < displayData.length; r++) {
    var isMerged = displayData[r]['_isMerged'];
    bHTML += '<tr' + (isMerged ? ' style="background:rgba(124,58,237,0.04);"' : '') + '>';
    bHTML += '<td style="text-align:center;font-size:10px;color:#94a3b8;font-weight:600;background:rgba(241,245,249,0.7);border-right:1px solid #e2e8f0;">' + (r + 1) + '</td>';
    for (var c = 0; c < columns.length; c++) {
      var col = columns[c];
      var cellVal = displayData[r][col];
      var valStr = (cellVal !== undefined && cellVal !== null) ? String(cellVal) : '';

      if (col === 'TAT' && valStr) {
        var agingVal = displayData[r]['Aging'];
        var style = typeof getTATStyle === 'function' ? getTATStyle(agingVal) : { class: '', bg: '', color: '' };
        bHTML += '<td style="text-align:center;"><span class="' + (style.class || '') + '" style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;' + (style.bg ? 'background:' + style.bg + ';color:' + style.color + ';' : '') + '">' + escapeHtml(valStr) + '</span></td>';
      } else if (col === 'Service Type' || col === 'Service Type (Status)') {
        var isInst = isInstallationCall(displayData[r]);
        var tagStyle = isInst ? 'color:#0284c7;font-weight:700;' : '';
        bHTML += '<td style="' + tagStyle + '">' + escapeHtml(valStr) + '</td>';
      } else {
        bHTML += '<td>' + escapeHtml(valStr) + '</td>';
      }
    }
    bHTML += '</tr>';
  }
  tbody.innerHTML = bHTML;

  if (info) {
    var shown = displayData.length, total = data.length;
    var filterNotice = filter !== 'ALL' ? ' [Filter: ' + filter + ']' : '';
    info.textContent = (shown < total ? shown + '/' + total + ' shown · ' : total + ' record(s) · ') +
      columns.length + ' cols · ' + combinedState.template + filterNotice;
  }
}

function onTableSearch() {
  if (combinedState.data.length > 0) renderCombinedPreview(combinedState.columns, combinedState.data);
}

function toggleBtn(btnId, enabled) {
  var btn = document.getElementById(btnId);
  if (btn) btn.disabled = !enabled;
}
function hideElement(id) { var el = document.getElementById(id); if (el) el.classList.add('hidden'); }
function showElement(id) { var el = document.getElementById(id); if (el) el.classList.remove('hidden'); }

// ═══════════════════════════════════════════════════════════════════════════════
// TAB GROUP ("Extract" | "Merge File") & "Show - Management Lite" TOGGLE
// ═══════════════════════════════════════════════════════════════════════════════
function switchToolsTab(tab) {
  var isMerge = tab === 'merge';
  var extractPanel = document.getElementById('extractTabPanel');
  var mergePanel = document.getElementById('mergeFileTabPanel');
  var extractControls = document.getElementById('extractModeControls');
  var btnExtract = document.getElementById('tabBtnExtract');
  var btnMerge = document.getElementById('tabBtnMerge');

  if (extractPanel) extractPanel.classList.toggle('hidden', isMerge);
  if (mergePanel) mergePanel.classList.toggle('hidden', !isMerge);
  if (extractControls) extractControls.classList.toggle('hidden', isMerge);

  if (btnExtract) {
    btnExtract.classList.toggle('active', !isMerge);
    btnExtract.setAttribute('aria-selected', String(!isMerge));
  }
  if (btnMerge) {
    btnMerge.classList.toggle('active', isMerge);
    btnMerge.setAttribute('aria-selected', String(isMerge));
  }
}

function onToggleManagementLite(checked) {
  var isChecked = Boolean(checked);
  var cb = document.getElementById('toggleManagementLite');
  var label = document.getElementById('mlToggleLabel');
  var grid = document.getElementById('extractStepsGrid');
  var step2Card = document.getElementById('stepCardManagementLite');

  if (cb && cb.checked !== isChecked) cb.checked = isChecked;
  if (label) label.classList.toggle('is-checked', isChecked);
  if (grid) grid.classList.toggle('single-step', !isChecked);
  if (step2Card) step2Card.classList.toggle('hidden', !isChecked);

  // Update idle hint if no extracted dataset yet
  if (!combinedState.data || combinedState.data.length === 0) {
    setStatus('globalStatusBar', 'globalStatusText', 'idle', isChecked
      ? 'Paste data into Step 1 or Step 2 below, then click Extract & Combine Data.'
      : 'Paste data into Step 1 below, then click Extract & Combine Data.');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MERGE FILE ENGINE (SESSION-ONLY IN-MEMORY, HEADER-TO-HEADER MATCHING)
// ═══════════════════════════════════════════════════════════════════════════════
var mergeSessionState = {
  sources: [],    // [{ id, name, headers, rows, rowCount, colCount }]
  columns: [],    // Canonical merged header list
  rows: [],       // Array of row objects aligned header-to-header
  nextId: 1
};

var mergePasteCloseTimer = null;

function normalizeMergeHeader(header) {
  return String(header || '')
    .replace(/^\uFEFF/, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseDelimitedTextToGridMerge(rawText) {
  if (!rawText || !String(rawText).trim()) return [];
  var text = String(rawText).replace(/^\uFEFF/, '');

  // Support HTML tables (e.g. .xls HTML exports or rich copied tables)
  if (/<table[\s>]/i.test(text) && /<tr[\s>]/i.test(text) && typeof DOMParser !== 'undefined') {
    try {
      var doc = new DOMParser().parseFromString(text, 'text/html');
      var trs = doc.querySelectorAll('table tr');
      if (trs.length > 0) {
        var htmlGrid = [];
        trs.forEach(function(tr) {
          var rowArr = [];
          tr.querySelectorAll('th, td').forEach(function(cell) {
            rowArr.push((cell.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim());
          });
          if (rowArr.some(function(v) { return v !== ''; })) {
            htmlGrid.push(rowArr);
          }
        });
        if (htmlGrid.length > 0) return htmlGrid;
      }
    } catch (e) {}
  }

  var normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  var nonEmptyLines = normalized.split('\n').filter(function(l) { return l.trim() !== ''; });
  if (nonEmptyLines.length === 0) return [];

  // Detect delimiter from first non-empty line
  var firstLine = nonEmptyLines[0];
  var tabCount = (firstLine.match(/\t/g) || []).length;
  var commaCount = (firstLine.match(/,/g) || []).length;
  var semiCount = (firstLine.match(/;/g) || []).length;
  var delim = '\t';
  if (tabCount > 0) {
    delim = '\t';
  } else if (commaCount >= semiCount && commaCount > 0) {
    delim = ',';
  } else if (semiCount > 0) {
    delim = ';';
  }

  // RFC-4180 quote-aware parser
  var rows = [];
  var curRow = [];
  var curCell = '';
  var inQuotes = false;

  for (var i = 0; i < normalized.length; i++) {
    var ch = normalized[i];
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
      if (curRow.some(function(v) { return v !== ''; })) {
        rows.push(curRow);
      }
      curRow = [];
      curCell = '';
    } else {
      curCell += ch;
    }
  }
  curRow.push(curCell.trim());
  if (curRow.some(function(v) { return v !== ''; })) {
    rows.push(curRow);
  }

  return rows;
}

function gridToMergeSource(grid, name) {
  if (!Array.isArray(grid) || grid.length === 0) return null;

  // Find first non-empty row as header row
  var headerIdx = -1;
  for (var i = 0; i < grid.length; i++) {
    if (Array.isArray(grid[i]) && grid[i].some(function(cell) { return String(cell || '').trim() !== ''; })) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return null;

  var rawHeaderRow = grid[headerIdx];
  var maxCols = rawHeaderRow.length;
  for (var r = headerIdx + 1; r < grid.length; r++) {
    if (Array.isArray(grid[r]) && grid[r].length > maxCols) {
      maxCols = grid[r].length;
    }
  }

  // Build cleaned unique headers for this source
  var headers = [];
  var localCounts = {};
  for (var c = 0; c < maxCols; c++) {
    var rawH = String(rawHeaderRow[c] !== undefined && rawHeaderRow[c] !== null ? rawHeaderRow[c] : '')
      .replace(/^\uFEFF/, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Check if column has any non-empty values in data rows if header is empty
    if (!rawH) {
      var hasData = false;
      for (var d = headerIdx + 1; d < grid.length; d++) {
        if (grid[d] && String(grid[d][c] || '').trim() !== '') {
          hasData = true;
          break;
        }
      }
      if (!hasData) {
        headers.push('');
        continue;
      }
      rawH = 'Column ' + (c + 1);
    }

    var normH = normalizeMergeHeader(rawH);
    localCounts[normH] = (localCounts[normH] || 0) + 1;
    var finalH = localCounts[normH] > 1 ? (rawH + ' (' + localCounts[normH] + ')') : rawH;
    headers.push(finalH);
  }

  var activeCols = [];
  for (var idx = 0; idx < headers.length; idx++) {
    if (headers[idx] !== '') activeCols.push({ index: idx, name: headers[idx] });
  }
  if (activeCols.length === 0) return null;

  var dataRows = [];
  for (var rIdx = headerIdx + 1; rIdx < grid.length; rIdx++) {
    var rawRow = grid[rIdx];
    if (!Array.isArray(rawRow)) continue;
    var obj = {};
    var hasValue = false;
    for (var k = 0; k < activeCols.length; k++) {
      var colMeta = activeCols[k];
      var val = rawRow[colMeta.index];
      var strVal = (val !== undefined && val !== null) ? String(val).replace(/\u00A0/g, ' ').trim() : '';
      if (strVal !== '') hasValue = true;
      obj[colMeta.name] = strVal;
    }
    if (hasValue) dataRows.push(obj);
  }

  if (dataRows.length === 0) return null;

  return {
    id: 'src_' + (mergeSessionState.nextId++),
    name: name || ('Source ' + mergeSessionState.sources.length + 1),
    headers: activeCols.map(function(c) { return c.name; }),
    rows: dataRows,
    rowCount: dataRows.length,
    colCount: activeCols.length
  };
}

function mergeSourcesHeaderToHeader(sources) {
  var canonicalCols = [];
  var normToCanonical = {};

  for (var s = 0; s < sources.length; s++) {
    var srcHeaders = sources[s].headers || [];
    for (var h = 0; h < srcHeaders.length; h++) {
      var display = srcHeaders[h];
      var norm = normalizeMergeHeader(display);
      if (!norm) continue;
      if (!normToCanonical[norm]) {
        normToCanonical[norm] = display;
        canonicalCols.push(display);
      }
    }
  }

  var mergedRows = [];
  for (var sIdx = 0; sIdx < sources.length; sIdx++) {
    var src = sources[sIdx];
    var headerMap = {};
    for (var hi = 0; hi < src.headers.length; hi++) {
      var sh = src.headers[hi];
      var canonical = normToCanonical[normalizeMergeHeader(sh)];
      if (canonical) headerMap[sh] = canonical;
    }

    for (var rIdx = 0; rIdx < src.rows.length; rIdx++) {
      var srcRow = src.rows[rIdx];
      var outRow = {};
      for (var cIdx = 0; cIdx < canonicalCols.length; cIdx++) {
        outRow[canonicalCols[cIdx]] = '';
      }
      for (var key in srcRow) {
        if (Object.prototype.hasOwnProperty.call(srcRow, key) && headerMap[key]) {
          outRow[headerMap[key]] = srcRow[key];
        }
      }
      mergedRows.push(outRow);
    }
  }

  return { columns: canonicalCols, rows: mergedRows };
}

function rebuildMergedDataset() {
  var result = mergeSourcesHeaderToHeader(mergeSessionState.sources);
  mergeSessionState.columns = result.columns;
  mergeSessionState.rows = result.rows;
  renderMergeUI();
}

function renderMergeUI() {
  var countBadge = document.getElementById('mergeTabCountBadge');
  var sourcesWrap = document.getElementById('mergeSourcesWrap');
  var sourcesList = document.getElementById('mergeSourcesList');
  var clearBtn = document.getElementById('btnMergeClearSession');
  var resultsSection = document.getElementById('mergeResultsSection');

  var srcCount = mergeSessionState.sources.length;
  var hasData = srcCount > 0 && mergeSessionState.rows.length > 0;

  if (countBadge) {
    countBadge.textContent = String(srcCount);
    countBadge.classList.toggle('hidden', srcCount === 0);
  }
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasData);
  if (sourcesWrap) sourcesWrap.classList.toggle('hidden', srcCount === 0);
  if (resultsSection) resultsSection.classList.toggle('hidden', !hasData);

  if (sourcesList) {
    sourcesList.innerHTML = mergeSessionState.sources.map(function(src) {
      return '<div class="merge-source-chip">'
        + '<span style="font-weight:700;">' + escapeHtml(src.name) + '</span>'
        + '<span class="merge-source-chip-meta">' + src.rowCount + ' rows &middot; ' + src.colCount + ' cols</span>'
        + '<button type="button" class="merge-source-remove" onclick="removeMergeSource(\'' + src.id + '\')" title="Remove source" aria-label="Remove ' + escapeHtml(src.name) + '">✕</button>'
        + '</div>';
    }).join('');
  }

  if (hasData) {
    renderMergePreview();
  }
}

function renderMergePreview() {
  var thead = document.getElementById('mergePreviewHead');
  var tbody = document.getElementById('mergePreviewBody');
  var info = document.getElementById('mergePreviewInfo');
  var searchEl = document.getElementById('mergeSearchBox');
  if (!thead || !tbody) return;

  var cols = mergeSessionState.columns;
  var allRows = mergeSessionState.rows;
  var query = searchEl ? searchEl.value.toLowerCase().trim() : '';

  var displayRows = allRows;
  if (query) {
    displayRows = allRows.filter(function(row) {
      return cols.some(function(col) {
        return String(row[col] || '').toLowerCase().indexOf(query) !== -1;
      });
    });
  }

  var hHTML = '<tr><th style="font-size:10px;color:#94a3b8;font-weight:600;width:40px;text-align:center;">#</th>';
  for (var c = 0; c < cols.length; c++) {
    hHTML += '<th style="white-space:nowrap;">' + escapeHtml(cols[c]) + '</th>';
  }
  hHTML += '</tr>';
  thead.innerHTML = hHTML;

  // Render up to 1000 rows in DOM preview for snappy performance (full dataset is always copied/downloaded/analyzed)
  var previewLimit = Math.min(displayRows.length, 1000);
  var bHTML = '';
  for (var r = 0; r < previewLimit; r++) {
    bHTML += '<tr>';
    bHTML += '<td style="text-align:center;font-size:10px;color:#94a3b8;font-weight:600;background:rgba(241,245,249,0.7);border-right:1px solid #e2e8f0;">' + (r + 1) + '</td>';
    for (var ci = 0; ci < cols.length; ci++) {
      var val = displayRows[r][cols[ci]];
      bHTML += '<td>' + escapeHtml(val !== undefined && val !== null ? String(val) : '') + '</td>';
    }
    bHTML += '</tr>';
  }
  if (displayRows.length > previewLimit) {
    bHTML += '<tr><td colspan="' + (cols.length + 1) + '" style="text-align:center;padding:12px;color:#64748b;font-weight:600;background:#f8fafc;">Showing first ' + previewLimit + ' of ' + displayRows.length + ' rows in preview &mdash; Copy, Download Excel &amp; Analyze in Reports include all ' + allRows.length + ' rows.</td></tr>';
  }
  tbody.innerHTML = bHTML;

  if (info) {
    var srcLabel = mergeSessionState.sources.length + ' file' + (mergeSessionState.sources.length > 1 ? 's' : '');
    var rowLabel = query
      ? (displayRows.length + '/' + allRows.length + ' rows shown')
      : (allRows.length + ' merged rows');
    info.textContent = rowLabel + ' · ' + cols.length + ' matched headers · ' + srcLabel + ' · Session-only';
  }
}

async function handleMergeFiles(fileList) {
  var files = Array.from(fileList || []);
  if (files.length === 0) return;

  var addedCount = 0;
  var addedRows = 0;

  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    var ext = (file.name.split('.').pop() || '').toLowerCase();
    var grid = [];

    try {
      if ((ext === 'xlsx' || ext === 'xls') && typeof XLSX !== 'undefined') {
        var buf = await file.arrayBuffer();
        var wb = XLSX.read(buf, { type: 'array', cellDates: false });
        var firstSheetName = wb.SheetNames && wb.SheetNames[0];
        if (firstSheetName) {
          grid = XLSX.utils.sheet_to_json(wb.Sheets[firstSheetName], { header: 1, defval: '', raw: false });
        }
        // Fallback if .xls file is actually HTML table markup
        if (!grid || grid.length <= 1) {
          var fallbackText = await file.text();
          grid = parseDelimitedTextToGridMerge(fallbackText);
        }
      } else {
        var text = await file.text();
        grid = parseDelimitedTextToGridMerge(text);
      }
    } catch (err) {
      console.error('[MergeFile]', file.name, err);
    }

    var src = gridToMergeSource(grid, file.name);
    if (src) {
      mergeSessionState.sources.push(src);
      addedCount++;
      addedRows += src.rowCount;
    }
  }

  var fileInput = document.getElementById('mergeFileInput');
  if (fileInput) fileInput.value = '';

  if (addedCount === 0) {
    showToast('No valid header & data rows found in selected file(s).', 'error');
    return;
  }

  rebuildMergedDataset();
  showToast('Merged ' + addedCount + ' file' + (addedCount > 1 ? 's' : '') + ' (+' + addedRows + ' rows) header-to-header!', 'success');
}

function openMergePasteModal() {
  var modal = document.getElementById('mergePasteModal');
  var ta = document.getElementById('mergePasteTextarea');
  if (!modal) return;
  if (mergePasteCloseTimer) { clearTimeout(mergePasteCloseTimer); mergePasteCloseTimer = null; }
  modal.classList.add('is-open');
  requestAnimationFrame(function() {
    modal.classList.add('is-visible');
  });
  if (ta) setTimeout(function() { ta.focus(); }, 120);
}

function closeMergePasteModal() {
  var modal = document.getElementById('mergePasteModal');
  if (!modal || !modal.classList.contains('is-open')) return;
  modal.classList.remove('is-visible');
  mergePasteCloseTimer = setTimeout(function() {
    modal.classList.remove('is-open');
    mergePasteCloseTimer = null;
  }, 180);
}

function submitMergePasteData() {
  var ta = document.getElementById('mergePasteTextarea');
  var labelInput = document.getElementById('mergePasteLabel');
  var rawText = ta ? ta.value : '';

  if (!rawText || !rawText.trim()) {
    if (ta) {
      ta.classList.remove('is-error');
      void ta.offsetWidth;
      ta.classList.add('is-error');
      setTimeout(function() { ta.classList.remove('is-error'); }, 700);
      ta.focus();
    }
    showToast('Please paste tabular data with a header row first.', 'error');
    return;
  }

  var grid = parseDelimitedTextToGridMerge(rawText);
  var defaultName = 'Pasted Batch ' + (mergeSessionState.sources.length + 1);
  var label = (labelInput && labelInput.value.trim()) ? labelInput.value.trim() : defaultName;
  var src = gridToMergeSource(grid, label);

  if (!src) {
    showToast('Need at least 1 header row and 1 data row to merge.', 'error');
    return;
  }

  mergeSessionState.sources.push(src);
  rebuildMergedDataset();

  if (ta) ta.value = '';
  if (labelInput) labelInput.value = '';
  closeMergePasteModal();
  showToast('Added "' + src.name + '" (+' + src.rowCount + ' rows) to merged session!', 'success');
}

function removeMergeSource(sourceId) {
  mergeSessionState.sources = mergeSessionState.sources.filter(function(s) { return s.id !== sourceId; });
  rebuildMergedDataset();
  showToast('Removed source from session.', 'idle');
}

function clearMergeSession() {
  mergeSessionState.sources = [];
  mergeSessionState.columns = [];
  mergeSessionState.rows = [];
  var searchEl = document.getElementById('mergeSearchBox');
  if (searchEl) searchEl.value = '';
  renderMergeUI();
  showToast('Cleared Merge File session.', 'idle');
}

async function copyMergedFile() {
  if (!mergeSessionState.rows.length || !mergeSessionState.columns.length) return;
  var cols = mergeSessionState.columns;
  var rows = mergeSessionState.rows;
  var lines = [cols.join('\t')];

  for (var r = 0; r < rows.length; r++) {
    var cells = [];
    for (var c = 0; c < cols.length; c++) {
      var val = rows[r][cols[c]];
      var str = (val !== undefined && val !== null) ? String(val).replace(/[\t\r\n]+/g, ' ') : '';
      cells.push(str);
    }
    lines.push(cells.join('\t'));
  }

  var text = lines.join('\n');
  var ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (err) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }
  showToast(ok ? ('Copied ' + rows.length + ' merged row(s) to clipboard!') : 'Failed to copy merged data.', ok ? 'success' : 'error');
}

function downloadMergedExcel() {
  if (!mergeSessionState.rows.length || !mergeSessionState.columns.length) return;
  var cols = mergeSessionState.columns;
  var rows = mergeSessionState.rows;
  var stamp = typeof getTimestamp === 'function' ? getTimestamp() : new Date().toISOString().slice(0, 10);

  if (typeof XLSX !== 'undefined') {
    var aoa = [cols];
    for (var r = 0; r < rows.length; r++) {
      var line = [];
      for (var c = 0; c < cols.length; c++) {
        line.push(rows[r][cols[c]] !== undefined && rows[r][cols[c]] !== null ? String(rows[r][cols[c]]) : '');
      }
      aoa.push(line);
    }
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map(function(col) { return { wch: Math.max(14, Math.min(34, col.length + 6)) }; });
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Merged Data');
    XLSX.writeFile(wb, 'GSPN_Merged_Files_' + stamp + '.xlsx');
    showToast('Downloaded merged Excel (' + rows.length + ' rows, ' + cols.length + ' cols)!', 'success');
  } else if (typeof downloadExcel === 'function') {
    downloadExcel(cols, rows, 'GSPN_Merged_Files', 'RAW_DATA');
    showToast('Downloaded merged Excel (' + rows.length + ' rows)!', 'success');
  }
}

function analyzeMergedInReports() {
  if (!mergeSessionState.rows.length || !mergeSessionState.columns.length) {
    showToast('Merge at least one file first to analyze in Reports.', 'error');
    return;
  }
  var srcNames = mergeSessionState.sources.map(function(s) { return s.name; });
  var sourceSummary = srcNames.length === 1
    ? ('Merged: ' + srcNames[0])
    : ('Merged ' + srcNames.length + ' Files');

  try {
    sessionStorage.setItem('gspn_reports_handoff', JSON.stringify({
      columns: mergeSessionState.columns,
      data: mergeSessionState.rows,
      source: sourceSummary,
      timestamp: new Date().toISOString()
    }));
  } catch (e) {
    showToast('Merged dataset is too large for browser session transfer. Download Excel and upload in Reports.', 'error');
    return;
  }
  window.location.href = '../svc/reports.html';
}

function initMergeDropzoneAndModal() {
  var dropzone = document.getElementById('mergeDropzone');
  var fileInput = document.getElementById('mergeFileInput');
  var selectBtn = document.getElementById('btnMergeSelectFiles');
  var pasteModal = document.getElementById('mergePasteModal');

  if (selectBtn && fileInput) {
    selectBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      fileInput.click();
    });
  }

  if (dropzone && fileInput) {
    dropzone.addEventListener('click', function(e) {
      if (e.target.closest('button') || e.target.closest('a')) return;
      fileInput.click();
    });
    dropzone.addEventListener('dragover', function(e) {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', function() {
      dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', function(e) {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleMergeFiles(e.dataTransfer.files);
      }
    });
    fileInput.addEventListener('change', function(e) {
      if (e.target.files && e.target.files.length > 0) {
        handleMergeFiles(e.target.files);
      }
    });
  }

  if (pasteModal) {
    pasteModal.addEventListener('click', function(e) {
      if (e.target === pasteModal) closeMergePasteModal();
    });
  }
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && pasteModal && pasteModal.classList.contains('is-open')) {
      closeMergePasteModal();
    }
  });
}

// Expose pure helpers for automated testing
window.ToolsMergeEngine = {
  normalizeMergeHeader: normalizeMergeHeader,
  parseDelimitedTextToGridMerge: parseDelimitedTextToGridMerge,
  gridToMergeSource: gridToMergeSource,
  mergeSourcesHeaderToHeader: mergeSourcesHeaderToHeader,
  getSessionState: function() { return mergeSessionState; }
};

// ── DOMContentLoaded ─────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function() {
  onToggleManagementLite(false);
  initMergeDropzoneAndModal();
  restoreState();
  try {
    var tab  = sessionStorage.getItem('gspn_preload_tab');
    var pdata = sessionStorage.getItem('gspn_preload_data');
    if (tab && pdata) {
      sessionStorage.removeItem('gspn_preload_tab');
      sessionStorage.removeItem('gspn_preload_data');
      if (tab === 'ml') onToggleManagementLite(true);
      var inEl = tab === 'pc' ? document.getElementById('inputStep2')
               : tab === 'ml' ? document.getElementById('inputStep3') : null;
      if (inEl) { inEl.value = pdata; extractAllCombined(); }
    }
  } catch(e) {}
});
