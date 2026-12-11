(function initContentScript() {
  'use strict';

  if (globalThis.dlabContentInitialized) return;
  globalThis.dlabContentInitialized = true;

  const { DLAB_CONFIG } = globalThis.DLabDefaults;
  const { onSettingsChanged } = globalThis.DLabStorage;
  const crawler = globalThis.DLabCrawler;
  const { mountOrSyncToolbar, unmountToolbar } = globalThis.DLabActions;

  let roots = [];
  let discoverySelector = '';
  let discoveryRoot = null;
  let tabContext;
  let syncTimer = null;
  let syncing = false;
  let pendingSource;

  function isUiNode(node) {
    const element = node.nodeType === 1 ? node : node.parentElement;
    return Boolean(element?.closest('[data-dlab-ext], .tc-copy'));
  }

  function isPageMutation(record) {
    if (isUiNode(record.target)) return false;
    const inside = roots.some(root => root.contains(record.target));
    const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    const discovering = discoverySelector && target?.closest(discoverySelector);
    if (record.type !== 'childList') return inside || discovering;
    if (inside || discovering) {
      return [...record.addedNodes, ...record.removedNodes].some(node => !isUiNode(node));
    }
    return discoverySelector && Array.from(record.addedNodes).some(node => node.nodeType === 1 &&
      !isUiNode(node) && (node.matches(discoverySelector) || node.querySelector(discoverySelector)));
  }

  const observer = new MutationObserver(records => {
    if (discoveryRoot?.isConnected === false || roots.some(root => root.isConnected === false) ||
        records.some(isPageMutation)) {
      scheduleSync('problem-dom');
    }
  });

  function observeRegions(nextRoots, missing = '', page = null) {
    const nextDiscovery = missing ? page : null;
    if (nextDiscovery === discoveryRoot && missing === discoverySelector && nextRoots.length === roots.length &&
        nextRoots.every((el, index) => el === roots[index])) return;
    observer.disconnect();
    roots = nextRoots;
    discoverySelector = missing;
    discoveryRoot = nextDiscovery;
    const parents = new Set();
    for (const root of discoveryRoot ? [...roots, discoveryRoot] : roots) {
      for (let parent = root.parentElement; parent; parent = parent.parentElement) parents.add(parent);
    }
    // Direct removals along these paths tell us when React replaces a watched region.
    for (const parent of parents) {
      observer.observe(parent, { childList: true });
    }
    if (discoveryRoot) observer.observe(discoveryRoot, { childList: true, characterData: true, subtree: true });
    for (const root of roots) {
      observer.observe(root, { childList: true, characterData: true, subtree: true,
        attributes: true, attributeFilter: ['title', 'selected'] });
    }
  }

  async function syncPageUi(eventSource) {
    if (syncing) {
      pendingSource = eventSource;
      return;
    }
    syncing = true;
    try {
      if (!crawler.isSubmitRoute(location.pathname)) {
        observeRegions([]);
        unmountToolbar(document);
        return;
      }
      const page = document.querySelector('main, [role="main"]') ||
        document.querySelector('#root, #app, #__next') || document.body;
      const href = location.href;
      const identity = crawler.extractProblemIdentity(document, href);
      const languageInfo = crawler.extractSelectedLanguage(document);
      const controls = crawler.findSubmissionControls(document);
      const heading = identity.headingEl;
      const statement = crawler.findProblemStatement(document, heading);
      const problemRegion = statement || heading?.closest('.ant-card, .problem-card, article, section');
      // Older layouts can put the heading, samples and editor directly in main.
      const examples = !problemRegion && heading ? crawler.extractExamples(document, heading) : null;
      const sampleRegions = problemRegion ? [problemRegion] : Array.from(examples?.exampleRoots || []);
      if (heading && !sampleRegions.length) sampleRegions.push(page);
      const missing = [];
      if (!statement) missing.push('.problem-statement', 'table', 'pre', 'textarea');
      if (!heading) missing.push(...DLAB_CONFIG.selectors.headingCandidates);
      if (!problemRegion && !controls.fileInput) missing.push(DLAB_CONFIG.selectors.fileInput, 'button', '[type="submit"]');
      if (!languageInfo.languageElement) missing.push('select', ...DLAB_CONFIG.selectors.customSelectValues);
      observeRegions([...new Set([...sampleRegions, heading, languageInfo.languageElement].filter(Boolean))],
        missing.join(','), page);

      if (!tabContext) {
        // Local runtime metadata only. Navigation never sends an HTTP request.
        tabContext = chrome.runtime.sendMessage({ type: 'DLAB_TAB_CONTEXT' }).catch(() => ({}));
      }
      const timestamp = new Date().toISOString();
      tabContext.then(context => console.debug('[DLab Companion] UI sync', {
        eventSource, tabId: context?.tabId, problemCode: identity.problemCode, timestamp,
      }));
      if (heading || controls.fileInput || controls.submitButton) {
        await mountOrSyncToolbar(document, href, { identity, languageInfo, controls, examples });
      }
    } catch (err) {
      console.warn('[DLab Companion] Sync error:', err?.message || err);
    } finally {
      syncing = false;
      if (pendingSource) {
        scheduleSync(pendingSource);
        pendingSource = null;
      }
    }
  }

  function scheduleSync(eventSource) {
    if (syncTimer !== null) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncPageUi(eventSource);
    }, DLAB_CONFIG.observerDebounceMs);
  }

  document.addEventListener('change', event => {
    if (event.target?.tagName === 'SELECT') scheduleSync('language-change');
  });
  window.addEventListener('popstate', () => scheduleSync('popstate'));
  window.addEventListener('hashchange', () => scheduleSync('hashchange'));
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(message => {
      if (message?.type === 'DLAB_ROUTE_CHANGED') scheduleSync('tab-url');
    });
  }
  onSettingsChanged(() => scheduleSync('settings-change'));
  syncPageUi('content-load');
})();
