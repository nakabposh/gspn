/**
 * main.js — Shared initialization for all GSPN Website Tools pages
 * Handles dropdown navigation, tab switching, active highlighting, and page setup.
 */

(function() {
  'use strict';

  // ── Tab Switching (tools.html & custom-template.html) ─────────────────────────
  var pageTabs = document.querySelectorAll('.page-tab');
  if (pageTabs.length > 0) {
    pageTabs.forEach(function(tab) {
      tab.addEventListener('click', function() {
        var target = this.getAttribute('data-tab');

        // Deactivate all tabs
        pageTabs.forEach(function(t) { t.classList.remove('active'); });

        // Activate clicked tab
        this.classList.add('active');

        // Hide all panes
        var panes = document.querySelectorAll('.tab-pane');
        panes.forEach(function(p) { p.classList.add('hidden'); p.classList.remove('active'); });

        // Show target pane
        var targetPane = document.getElementById('pane-' + target);
        if (targetPane) {
          targetPane.classList.remove('hidden');
          targetPane.classList.add('active');
        }
      });
    });
  }

  // ── Dropdown Navigation System ──────────────────────────────────────────────
  var dropdowns = document.querySelectorAll('.nav-dropdown');

  dropdowns.forEach(function(dd) {
    var btn = dd.querySelector('.nav-dropdown-btn');
    if (!btn) return;

    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      var wasOpen = dd.classList.contains('open');

      // Close all other dropdowns
      dropdowns.forEach(function(other) {
        if (other !== dd) {
          other.classList.remove('open');
          var otherBtn = other.querySelector('.nav-dropdown-btn');
          if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
        }
      });

      // Toggle this one
      if (wasOpen) {
        dd.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      } else {
        dd.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });

  // Close dropdowns when clicking outside
  document.addEventListener('click', function(e) {
    if (!e.target.closest('.nav-dropdown')) {
      dropdowns.forEach(function(dd) {
        dd.classList.remove('open');
        var btn = dd.querySelector('.nav-dropdown-btn');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
    }
  });

  // Close dropdowns on Escape key
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      dropdowns.forEach(function(dd) {
        dd.classList.remove('open');
        var btn = dd.querySelector('.nav-dropdown-btn');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
    }
  });

  // ── Navigation Active Highlight ─────────────────────────────────────────────
  var currentPath = window.location.pathname.replace(/\/+$/, '');
  var segments = currentPath.split('/').filter(Boolean);
  var rawPage = segments.length > 0 ? segments[segments.length - 1] : 'index.html';
  var parentDir = segments.length > 1 ? segments[segments.length - 2].toLowerCase() : '';

  var plainPage = rawPage || 'index.html';
  if (plainPage.indexOf('.') === -1) {
    plainPage = plainPage + '.html';
  }
  var plainLower = plainPage.toLowerCase();

  // Define route-to-group mappings (lowercased for case-safe matching)
  var routeMap = {
    'tools': ['tools.html', 'custom-template.html'],
    'reports': ['openpending.html', 'reportmaking.html', 'mastercloser.html', 'multiplebranchescloser.html', 'cancellationreport.html'],
    'svc': ['svccancellation.html', 'saltreport.html', 'reports.html', 'closer.html'],
    'context': ['context.html', 'formats.html', 'svcinformation.html']
  };

  function getGroupForPage(dir, pageLower) {
    if (routeMap[dir]) return dir;
    for (var key in routeMap) {
      if (routeMap[key].indexOf(pageLower) !== -1) return key;
    }
    return '';
  }

  var activeGroup = getGroupForPage(parentDir, plainLower);

  function extractPageLower(href) {
    if (!href) return '';
    var clean = href.split('#')[0].split('?')[0].replace(/\/+$/, '');
    var last = clean.split('/').pop() || 'index.html';
    if (last.indexOf('.') === -1) last = last + '.html';
    return last.toLowerCase();
  }

  // 1. Highlight Top Nav links
  var topNavLinks = document.querySelectorAll('.nav-link:not(.nav-dropdown-btn)');
  topNavLinks.forEach(function(link) {
    var href = link.getAttribute('href') || '';
    var pageLower = extractPageLower(href);
    link.classList.remove('active');
    if (pageLower === plainLower || (plainLower === 'index.html' && (pageLower === 'index.html' || href === '/' || href === './'))) {
      link.classList.add('active');
    }
  });

  // 2. Highlight Top Nav Dropdowns
  var toolsDd = document.getElementById('dropdownTools');
  var reportsDd = document.getElementById('dropdownReports');
  var svcDd = document.getElementById('dropdownSVC');
  var contextDd = document.getElementById('dropdownContext');

  if (toolsDd && activeGroup === 'tools') {
    var b = toolsDd.querySelector('.nav-dropdown-btn');
    if (b) b.classList.add('active');
    toolsDd.classList.add('active');
  }

  if (reportsDd && activeGroup === 'reports') {
    var b = reportsDd.querySelector('.nav-dropdown-btn');
    if (b) b.classList.add('active');
    reportsDd.classList.add('active');
  }

  if (svcDd && activeGroup === 'svc') {
    var b = svcDd.querySelector('.nav-dropdown-btn');
    if (b) b.classList.add('active');
    svcDd.classList.add('active');
  }

  if (contextDd && activeGroup === 'context') {
    var b = contextDd.querySelector('.nav-dropdown-btn');
    if (b) b.classList.add('active');
    contextDd.classList.add('active');
  }

  // 3. Highlight specific dropdown items
  var dropdownItems = document.querySelectorAll('.dropdown-item');
  dropdownItems.forEach(function(item) {
    var itemLower = extractPageLower(item.getAttribute('href') || '');
    item.classList.remove('active');
    if (itemLower === plainLower) {
      item.classList.add('active');
    }
  });

  // 4. Highlight Bottom Nav
  var bottomNavItems = document.querySelectorAll('.bottom-nav-item');
  bottomNavItems.forEach(function(item) {
    var itemLower = extractPageLower(item.getAttribute('href') || '');
    item.classList.remove('active');

    if (itemLower === plainLower && (plainLower === 'index.html' || activeGroup === '')) {
      item.classList.add('active');
    } else if (item.id === 'navTools' && activeGroup === 'tools') {
      item.classList.add('active');
    } else if (item.id === 'navMaster' && activeGroup === 'reports') {
      item.classList.add('active');
    } else if (item.id === 'navSvcReports' && activeGroup === 'svc') {
      item.classList.add('active');
    } else if (item.id === 'navContext' && activeGroup === 'context') {
      item.classList.add('active');
    }
  });

})();
