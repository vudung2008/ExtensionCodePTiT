(function initDlabCrawler(root) {
  'use strict';

  /**
   * Resolves DLabDefaults cleanly in browser or CommonJS test environments.
   *
   * @returns {object}
   */
  function getDefaults() {
    if (root.DLabDefaults) return root.DLabDefaults;
    if (typeof require === 'function') return require('../config/defaults');
    throw new Error('DLabDefaults must be loaded before dlabCrawler.js');
  }

  const BLOCK_TAGS = new Set([
    'P',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'UL',
    'OL',
    'BLOCKQUOTE',
    'SECTION',
    'ARTICLE',
    'HEADER',
    'FOOTER',
  ]);

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'SVG',
    'TEMPLATE',
  ]);

  /**
   * Collapses horizontal whitespace and trims edges for inline UI label inspection.
   *
   * @param {string} text
   * @returns {string}
   */
  function normalizeInlineText(text) {
    return String(text || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Checks whether a URL pathname corresponds to a DLab problem/submit route.
   *
   * @param {string} pathname
   * @returns {boolean}
   */
  function isSubmitRoute(pathname) {
    const { DLAB_CONFIG } = getDefaults();
    return DLAB_CONFIG.routePattern.test(String(pathname || ''));
  }

  /**
   * Extracts fallback problemCode from the final `/submit/<code_or_slug>` segment.
   *
   * @param {string} pathname
   * @returns {string}
   */
  function extractProblemCodeFromPath(pathname) {
    const { DLAB_CONFIG } = getDefaults();
    const match = String(pathname || '').match(DLAB_CONFIG.routePattern);
    if (!match || !match[1]) return '';
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }

  /**
   * Checks whether an element belongs to our injected extension UI or is hidden.
   *
   * @param {Element|null} el
   * @returns {boolean}
   */
  function isIgnoredElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hasAttribute('data-dlab-ext') || el.closest?.('[data-dlab-ext]')) return true;
    if (el.hasAttribute('hidden')) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    return false;
  }

  /**
   * Finds the most specific heading element representing the problem title (`Đề bài: ...`).
   * Preferring semantic headings or deepest non-trivial elements prevents selecting large wrappers.
   *
   * @param {Document} doc
   * @param {string} [codeFromPath]
   * @returns {Element|null}
   */
  function findHeadingElement(doc, codeFromPath = '') {
    const { DLAB_CONFIG } = getDefaults();
    const selector = DLAB_CONFIG.selectors.headingCandidates.join(',');
    const candidates = Array.from(doc.querySelectorAll(selector)).filter(
      (el) => !isIgnoredElement(el)
    );

    const scoreCandidate = (el, matchType) => {
      const tagWeight = /^H[1-3]$/.test(el.tagName)
        ? 30
        : el.getAttribute('role') === 'heading'
          ? 20
          : 0;
      const textLenPenalty = Math.min(normalizeInlineText(el.textContent).length, 300) / 100;
      const depthBonus = el.children ? -Math.min(el.children.length, 10) : 0;
      return matchType * 100 + tagWeight + depthBonus - textLenPenalty;
    };

    let bestEl = null;
    let bestScore = -Infinity;

    for (const el of candidates) {
      const text = normalizeInlineText(el.textContent);
      if (!text || text.length > 260) continue;

      if (DLAB_CONFIG.headingPrefixPattern.test(text)) {
        const s = scoreCandidate(el, 3);
        if (s > bestScore) {
          bestScore = s;
          bestEl = el;
        }
      } else if (/Đề\s*bài\s*[:：]/i.test(text)) {
        const s = scoreCandidate(el, 2);
        if (s > bestScore) {
          bestScore = s;
          bestEl = el;
        }
      } else if (
        codeFromPath &&
        /^H[1-3]$/.test(el.tagName) &&
        text.toUpperCase().includes(codeFromPath.toUpperCase())
      ) {
        const s = scoreCandidate(el, 1);
        if (s > bestScore) {
          bestScore = s;
          bestEl = el;
        }
      }
    }

    return bestEl;
  }

  /**
   * Parses time (ms) and memory (MB) numeric limits from text like `1s · 64.0 MB`.
   *
   * @param {string} limitsText
   * @returns {{timeLimitMs: number, memoryLimitMb: number}}
   */
  function parseNumericLimits(limitsText) {
    let timeLimitMs = 1000;
    let memoryLimitMb = 64;

    const timeMatch = String(limitsText || '').match(/(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
    if (timeMatch) {
      const value = Number.parseFloat(timeMatch[1]);
      if (Number.isFinite(value)) {
        timeLimitMs = timeMatch[2].toLowerCase() === 's' ? Math.round(value * 1000) : Math.round(value);
      }
    }

    const memMatch = String(limitsText || '').match(/(\d+(?:\.\d+)?)\s*(KB|MB|GB)\b/i);
    if (memMatch) {
      const value = Number.parseFloat(memMatch[1]);
      const unit = memMatch[2].toUpperCase();
      if (Number.isFinite(value)) {
        if (unit === 'GB') memoryLimitMb = Math.round(value * 1024);
        else if (unit === 'KB') memoryLimitMb = Math.max(1, Math.round(value / 1024));
        else memoryLimitMb = Math.round(value);
      }
    }

    return { timeLimitMs, memoryLimitMb };
  }

  /**
   * Extracts time & memory limit badge text near the problem heading.
   *
   * @param {Document} doc
   * @param {Element|null} headingEl
   * @returns {{limitsText: string, timeLimitMs: number, memoryLimitMb: number}}
   */
  function extractLimits(doc, headingEl) {
    const { DLAB_CONFIG } = getDefaults();
    let limitsText = '';

    let cursor = headingEl;
    for (let depth = 0; depth < 4 && cursor && cursor !== doc.body; depth += 1) {
      const text = normalizeInlineText(cursor.textContent);
      const combinedMatch = text.match(DLAB_CONFIG.limitsPattern);
      if (combinedMatch) {
        limitsText = combinedMatch[1].replace(/\s+/g, ' ').trim();
        break;
      }

      // Support separate time and memory badges inside the same header container
      const timeOnly = text.match(/\b(\d+(?:\.\d+)?\s*(?:ms|s))\b/i);
      const memOnly = text.match(/\b(\d+(?:\.\d+)?\s*(?:KB|MB|GB))\b/i);
      if (timeOnly && memOnly) {
        limitsText = `${timeOnly[1]} · ${memOnly[1]}`;
        break;
      }

      cursor = cursor.parentElement;
    }

    const numeric = parseNumericLimits(limitsText);
    return {
      limitsText,
      ...numeric,
    };
  }

  /**
   * Parses `<code_or_id> — <title>` strings into clean problemCode and problemName.
   *
   * @param {string} rawText
   * @param {string} fallbackCode
   * @returns {{problemCode: string, problemName: string}}
   */
  function splitCodeAndName(rawText, fallbackCode) {
    const { DLAB_CONFIG } = getDefaults();
    const cleaned = normalizeInlineText(rawText)
      .replace(DLAB_CONFIG.headingPrefixPattern, '')
      .replace(DLAB_CONFIG.titleSuffixPattern, '')
      .trim();

    if (!cleaned) {
      return { problemCode: fallbackCode, problemName: '' };
    }

    if (fallbackCode) {
      const escapedCode = fallbackCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const codePrefixRe = new RegExp(`^(${escapedCode})(?:\\s*[—–\\-:]\\s*(.+))?$`, 'i');
      const codeMatch = cleaned.match(codePrefixRe);
      if (codeMatch) {
        return {
          problemCode: codeMatch[1].trim(),
          problemName: (codeMatch[2] || '').trim(),
        };
      }
    }

    const genericMatch = cleaned.match(/^([A-Za-z][A-Za-z0-9_-]{1,20})\s*[—–\-:]\s*(.+)$/);
    if (genericMatch) {
      return {
        problemCode: genericMatch[1].trim(),
        problemName: genericMatch[2].trim(),
      };
    }

    return {
      problemCode: fallbackCode || cleaned,
      problemName: fallbackCode ? cleaned : '',
    };
  }

  /**
   * Extracts normalized problemCode, problemName, limits, and heading reference.
   *
   * @param {Document} doc
   * @param {string} url
   * @returns {object}
   */
  function extractProblemIdentity(doc, url) {
    let pathname = '';
    try {
      pathname = new URL(url).pathname;
    } catch {
      pathname = String(url || '');
    }

    const codeFromPath = extractProblemCodeFromPath(pathname);
    const headingEl = findHeadingElement(doc, codeFromPath);
    const headingText = headingEl ? normalizeInlineText(headingEl.textContent) : '';
    const titleText = normalizeInlineText(doc.title);

    const fromHeading = headingText ? splitCodeAndName(headingText, codeFromPath) : null;
    const fromTitle = titleText ? splitCodeAndName(titleText, codeFromPath) : null;

    const problemCode =
      (fromHeading && fromHeading.problemCode) ||
      (fromTitle && fromTitle.problemCode) ||
      codeFromPath;

    const problemName =
      (fromHeading && fromHeading.problemName) ||
      (fromTitle && fromTitle.problemName) ||
      '';

    const limits = extractLimits(doc, headingEl);
    const fullTitle =
      problemCode && problemName
        ? `${problemCode} - ${problemName}`
        : problemCode || problemName || 'DLab Problem';

    return {
      problemCode,
      problemName,
      fullTitle,
      headingEl,
      ...limits,
    };
  }

  function normalizeExampleText(value) {
    const lines = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n');
    let first = 0;
    let end = lines.length;
    while (first < end && !lines[first].trim()) first++;
    while (end > first && !lines[end - 1].trim()) end--;
    return lines.slice(first, end).join('\n');
  }

  const EXAMPLE_LINE_TAGS = new Set(['DIV', 'P', 'LI', 'PRE', 'TEXTAREA']);

  function isPreformatted(el) {
    return el.tagName === 'PRE' || el.tagName === 'CODE' || el.tagName === 'TEXTAREA' ||
      /\bwhitespace-pre(?:-wrap)?\b/.test(el.className || '') ||
      /white-space\s*:\s*(?:pre|break-spaces)/i.test(el.getAttribute('style') || '');
  }

  // Separate visual block lines once. Literal newlines in preformatted data and
  // explicit <br> elements are data, including consecutive blank lines.
  function serializeExampleNodes(elements) {
    let output = '';
    let pendingBlockBreak = false;
    let afterBoundary = false;
    let plain = [];

    function append(value, explicitBreak = false) {
      if (!value) return;
      if (pendingBlockBreak && output && !output.endsWith('\n') &&
          (explicitBreak || !value.startsWith('\n'))) output += '\n';
      output += value;
      pendingBlockBreak = false;
      afterBoundary = false;
    }

    // Inline wrappers are transparent. Decide whether indentation is next to
    // a visual line break only after collecting the entire inline run.
    function flushPlain(beforeBoundary, atEnd = false) {
      if (!plain.length) return;
      let start = 0;
      let end = plain.length;
      if (afterBoundary || !output) {
        while (start < end && !plain[start].trim()) start++;
      }
      if (beforeBoundary || atEnd) {
        while (end > start && !plain[end - 1].trim()) end--;
      }
      let value = plain.slice(start, end)
        .map(text => /^[ \t\n]*\n[ \t\n]*$/.test(text) ? ' ' : text).join('');
      if (afterBoundary) value = value.replace(/^[ \t]*\n[ \t\n]*/, '');
      if (beforeBoundary) value = value.replace(/[ \t\n]*\n[ \t]*$/, '');
      append(value);
      plain = [];
    }

    function lineBreak(explicit) {
      flushPlain(true);
      if (explicit) append('\n', true);
      else pendingBlockBreak = true;
      afterBoundary = true;
    }

    function walk(node, literal) {
      if (node.nodeType === 3) {
        const text = node.nodeValue.replace(/\r\n?/g, '\n');
        if (literal) {
          flushPlain(false);
          append(text);
        } else {
          plain.push(text);
        }
        return;
      }
      if (node.nodeType !== 1 || isIgnoredElement(node)) return;
      if (node.tagName === 'BR') return lineBreak(true);

      const block = EXAMPLE_LINE_TAGS.has(node.tagName);
      const preserve = literal || isPreformatted(node);
      if (block) lineBreak(false);
      if (node.tagName === 'TEXTAREA') {
        append(node.value ?? node.textContent);
      } else {
        for (const child of node.childNodes) walk(child, preserve);
      }
      if (block) lineBreak(false);
    }

    for (const el of elements) walk(el, false);
    flushPlain(false, true);
    return normalizeExampleText(output);
  }

  /**
   * Recursively converts statement HTML DOM nodes into clean readable plain text
   * while preserving `<br>`, `<p>`, `<li>`, `<pre>`, `<code>`, `<sup>`, `<sub>`, and KaTeX math.
   *
   * @param {Node} rootNode
   * @returns {string}
   */
  function htmlNodeToFormattedText(rootNode) {
    const walk = (node, listContext) => {
      if (!node) return '';

      if (node.nodeType === 3) {
        return String(node.nodeValue || '')
          .replace(/\u00a0/g, ' ')
          .replace(/[ \t\r\n]+/g, ' ');
      }

      if (node.nodeType !== 1 || isIgnoredElement(node)) {
        return '';
      }

      const tag = node.tagName;
      if (tag === 'BUTTON' || node.getAttribute('role') === 'button') {
        return '';
      }

      // KaTeX renders both invisible MathML (<annotation>) and visual HTML; extract TeX once.
      if (node.classList?.contains('katex')) {
        const annotation = node.querySelector?.('.katex-mathml annotation');
        if (annotation && annotation.textContent) {
          return normalizeInlineText(annotation.textContent);
        }
      }
      if (node.classList?.contains('katex-html')) {
        const parentKatex = node.closest?.('.katex');
        if (parentKatex?.querySelector?.('.katex-mathml annotation')) {
          return '';
        }
      }

      if (tag === 'BR') return '\n';
      if (tag === 'HR') return '\n---\n';

      if (tag === 'PRE') {
        const preText = serializeExampleNodes([node]);
        return preText ? `\n${preText}\n\n` : '';
      }

      if (tag === 'SUP' || tag === 'SUB') {
        const inner = normalizeInlineText(node.textContent);
        if (!inner) return '';
        const op = tag === 'SUP' ? '^' : '_';
        return /^[A-Za-z0-9+-]+$/.test(inner) ? `${op}${inner}` : `${op}(${inner})`;
      }

      if (tag === 'TABLE') {
        const rows = Array.from(node.querySelectorAll('tr'))
          .map((tr) =>
            Array.from(tr.children)
              .map((cell) => normalizeInlineText(walk(cell, null)))
              .filter(Boolean)
              .join(' | ')
          )
          .filter(Boolean);
        return rows.length > 0 ? `\n\n${rows.join('\n')}\n\n` : '';
      }

      if (tag === 'LI') {
        let liText = '';
        for (const child of Array.from(node.childNodes)) {
          liText += walk(child, null);
        }
        const cleaned = cleanMultilinePreserveBreaks(liText);
        if (!cleaned) return '';
        const prefix =
          listContext && listContext.ordered ? `${listContext.index}. ` : '- ';
        return `${prefix}${cleaned}\n`;
      }

      let nextContext = null;
      if (tag === 'OL') {
        nextContext = { ordered: true, index: 0 };
      } else if (tag === 'UL') {
        nextContext = { ordered: false, index: 0 };
      }

      let output = '';
      for (const child of Array.from(node.childNodes)) {
        if (nextContext && child.nodeType === 1 && child.tagName === 'LI') {
          nextContext.index += 1;
        }
        output += walk(child, nextContext);
      }

      if (BLOCK_TAGS.has(tag)) {
        const trimmed = cleanMultilinePreserveBreaks(output);
        return trimmed ? `\n\n${trimmed}\n\n` : '';
      }

      if (tag === 'DIV' || tag === 'TR') {
        if (!output.trim()) return '';
        const startsNew = output.startsWith('\n') ? '' : '\n';
        const endsNew = output.endsWith('\n') ? '' : '\n';
        return `${startsNew}${output}${endsNew}`;
      }

      return output;
    };

    return normalizeStatementText(walk(rootNode, null));
  }

  /**
   * Cleans spaces around explicit newlines without merging separate lines together.
   *
   * @param {string} rawText
   * @returns {string}
   */
  function cleanMultilinePreserveBreaks(rawText) {
    return String(rawText || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /**
   * Post-processes full statement text so section labels like `Input:` and `Output:`
   * start cleanly on their own paragraph.
   *
   * @param {string} rawText
   * @returns {string}
   */
  function normalizeStatementText(rawText) {
    return cleanMultilinePreserveBreaks(rawText).replace(
      /([^\n])\n((?:Input|Output|Dữ\s*liệu\s*vào|Kết\s*quả|Dữ\s*liệu\s*ra|Giới\s*hạn|Ràng\s*buộc)(?:\s*[:：]|\s*(?=\n|$)))/gi,
      '$1\n\n$2'
    );
  }

  /**
   * Splits unified statement text into description, inputFormat, and outputFormat.
   *
   * @param {string} statementText
   * @returns {{description: string, inputFormat: string, outputFormat: string}}
   */
  function splitStatementIntoParts(statementText) {
    const text = String(statementText || '').trim();
    if (!text) {
      return { description: '', inputFormat: '', outputFormat: '' };
    }

    const inputMarker = /(?:^|\n)\s*(Input|Dữ\s*liệu\s*vào)(?:\s*[:：]|\s*(?=\n|$))/im;
    const outputMarker = /(?:^|\n)\s*(Output|Kết\s*quả|Dữ\s*liệu\s*ra)(?:\s*[:：]|\s*(?=\n|$))/im;

    const inputMatch = inputMarker.exec(text);
    const outputMatch = outputMarker.exec(text);

    if (!inputMatch && !outputMatch) {
      return { description: text, inputFormat: '', outputFormat: '' };
    }

    const inputStart = inputMatch ? inputMatch.index : -1;
    const outputStart = outputMatch ? outputMatch.index : -1;

    let descriptionEnd = text.length;
    if (inputStart >= 0) descriptionEnd = Math.min(descriptionEnd, inputStart);
    if (outputStart >= 0) descriptionEnd = Math.min(descriptionEnd, outputStart);

    const description = text.slice(0, descriptionEnd).trim();

    let inputFormat = '';
    if (inputMatch) {
      const bodyStart = inputMatch.index + inputMatch[0].length;
      const bodyEnd = outputStart > bodyStart ? outputStart : text.length;
      inputFormat = text.slice(bodyStart, bodyEnd).trim();
    }

    let outputFormat = '';
    if (outputMatch) {
      const bodyStart = outputMatch.index + outputMatch[0].length;
      outputFormat = text.slice(bodyStart).trim();
    }

    return { description, inputFormat, outputFormat };
  }

  /**
   * Strips copy buttons/icons from a header cell before reading its column title.
   *
   * @param {Element} cellEl
   * @returns {string}
   */
  function extractCleanHeaderText(cellEl) {
    if (!cellEl) return '';
    const { DLAB_CONFIG } = getDefaults();
    const clone = cellEl.cloneNode(true);
    const noiseSelector = DLAB_CONFIG.selectors.copyNoise.join(',');
    clone.querySelectorAll(noiseSelector).forEach((el) => el.remove());
    return normalizeInlineText(clone.textContent);
  }

  /**
   * Checks whether a short header/label string denotes an Input column or block.
   *
   * @param {string} label
   * @returns {boolean}
   */
  function isInputHeaderLabel(label) {
    const { DLAB_CONFIG } = getDefaults();
    const clean = normalizeInlineText(label);
    if (!clean || clean.length > 50) return false;
    if (DLAB_CONFIG.keywords.inputHeader.test(clean)) return true;
    return (
      /\b(?:input|đầu\s*vào|dữ\s*liệu\s*vào)\b/i.test(clean) &&
      !/\b(?:output|đầu\s*ra|kết\s*quả|dữ\s*liệu\s*ra)\b/i.test(clean)
    );
  }

  /**
   * Checks whether a short header/label string denotes an Output column or block.
   *
   * @param {string} label
   * @returns {boolean}
   */
  function isOutputHeaderLabel(label) {
    const { DLAB_CONFIG } = getDefaults();
    const clean = normalizeInlineText(label);
    if (!clean || clean.length > 50) return false;
    if (DLAB_CONFIG.keywords.outputHeader.test(clean)) return true;
    return (
      /\b(?:output|đầu\s*ra|kết\s*quả|dữ\s*liệu\s*ra)\b/i.test(clean) &&
      !/\b(?:input|đầu\s*vào|dữ\s*liệu\s*vào)\b/i.test(clean)
    );
  }

  /**
   * Extracts clean multi-line test data from an example table cell or card block.
   * Removes copy buttons, SVGs, and redundant Input/Output cell labels.
   *
   * @param {Element} cellEl
   * @returns {string}
   */
  function extractExampleCellText(cellEl) {
    if (!cellEl) return '';

    const { DLAB_CONFIG } = getDefaults();
    const clone = cellEl.cloneNode(true);

    const noiseSelector = DLAB_CONFIG.selectors.copyNoise.join(',');
    const copyLabel = /^(?:copy|copied|sao\s*chép|đã\s*sao\s*chép)$/i;
    clone.querySelectorAll(noiseSelector + ',[hidden],[aria-hidden="true"]').forEach((el) => {
      // A copyable container may wrap both the data and its button.
      if (el.matches('button,[role="button"],.tc-copy,svg,[data-dlab-ext],[hidden],[aria-hidden="true"]') ||
          !el.textContent.trim() || copyLabel.test(normalizeInlineText(el.textContent))) el.remove();
    });

    if (!isPreformatted(clone)) {
      const blocks = Array.from(clone.querySelectorAll('pre,textarea'))
        .filter(el => !el.parentElement.closest('pre,textarea'));
      if (blocks.length) return serializeExampleNodes(blocks);
    }
    clone.querySelectorAll('span,div,p,strong,b,label,[class*="label"]').forEach((el) => {
      if (el.closest('pre,code,textarea')) return;
      const txt = normalizeInlineText(el.textContent);
      const isLabel = copyLabel.test(txt) || DLAB_CONFIG.keywords.inputHeader.test(txt) ||
        DLAB_CONFIG.keywords.outputHeader.test(txt);
      if (!isLabel || el.querySelector('pre,code,textarea,[class*="whitespace-pre"]')) return;
      // Inside a styled data block only explicit captions are UI.
      if (!el.matches('label,[class*="label"]')) {
        for (let parent = el; parent; parent = parent.parentElement) {
          if (isPreformatted(parent)) return;
        }
      }
      if (Array.from(el.parentElement.childNodes).some(n => n !== el && n.textContent.trim())) el.remove();
    });
    return serializeExampleNodes([clone]);
  }

  /**
   * Parses header cells of a table row to locate Input and Output column indices.
   *
   * @param {Element[]} headerCells
   * @returns {{inputCol: number, outputCol: number}}
   */
  function findInputOutputColumnIndices(headerCells) {
    let inputCol = -1;
    let outputCol = -1;
    headerCells.forEach((cell, idx) => {
      const label = extractCleanHeaderText(cell);
      if (inputCol === -1 && isInputHeaderLabel(label)) {
        inputCol = idx;
      } else if (outputCol === -1 && isOutputHeaderLabel(label)) {
        outputCol = idx;
      }
    });
    return { inputCol, outputCol };
  }

  /**
   * Strategy 1: Parses standard `<table>`, Ant Design split `.ant-table`, and `role="table"`.
   * Also supports vertical key-value tables (`Input` row followed by `Output` row).
   *
   * @param {Document} doc
   * @returns {{tests: Array<{input: string, output: string}>, exampleRoots: Set<Element>}}
   */
  function extractExamplesFromTables(doc) {
    const tests = [];
    const exampleRoots = new Set();
    const handledTables = new Set();

    // 1a. Ant Design split tables (.ant-table-header + .ant-table-body)
    const antContainers = Array.from(
      doc.querySelectorAll('.ant-table-container, .ant-table')
    ).filter((el) => !isIgnoredElement(el));

    for (const container of antContainers) {
      const headerTable = container.querySelector('.ant-table-header table');
      const bodyTable = container.querySelector('.ant-table-body table');
      if (!headerTable || !bodyTable) continue;

      handledTables.add(headerTable);
      handledTables.add(bodyTable);

      const headerRow = headerTable.querySelector('tr');
      if (!headerRow) continue;
      const { inputCol, outputCol } = findInputOutputColumnIndices(
        Array.from(headerRow.querySelectorAll('th, td'))
      );
      if (inputCol === -1 || outputCol === -1) continue;

      const bodyRows = Array.from(bodyTable.querySelectorAll('tr')).filter(
        (tr) =>
          !tr.classList?.contains('ant-table-measure-row') &&
          tr.getAttribute('aria-hidden') !== 'true'
      );

      exampleRoots.add(container);
      for (const row of bodyRows) {
        const dataCells = Array.from(row.querySelectorAll('td, th'));
        if (dataCells.length <= Math.max(inputCol, outputCol)) continue;
        const input = extractExampleCellText(dataCells[inputCol]);
        const output = extractExampleCellText(dataCells[outputCol]);
        if (input.length > 0 || output.length > 0) {
          tests.push({ input, output });
        }
      }
    }

    // 1b. Standard HTML <table>
    const tables = Array.from(doc.querySelectorAll('table')).filter(
      (tbl) => !isIgnoredElement(tbl) && !handledTables.has(tbl)
    );

    for (const table of tables) {
      const rows = Array.from(table.querySelectorAll('tr')).filter(
        (tr) =>
          !tr.classList?.contains('ant-table-measure-row') &&
          tr.getAttribute('aria-hidden') !== 'true'
      );
      if (rows.length < 2) continue;

      let headerRowIndex = -1;
      let inputCol = -1;
      let outputCol = -1;

      for (let r = 0; r < Math.min(rows.length, 2); r += 1) {
        const headerCells = Array.from(rows[r].querySelectorAll('th, td'));
        const cols = findInputOutputColumnIndices(headerCells);
        if (cols.inputCol !== -1 && cols.outputCol !== -1) {
          headerRowIndex = r;
          inputCol = cols.inputCol;
          outputCol = cols.outputCol;
          break;
        }
      }

      if (headerRowIndex !== -1) {
        exampleRoots.add(table);
        for (let r = headerRowIndex + 1; r < rows.length; r += 1) {
          const dataCells = Array.from(rows[r].querySelectorAll('td, th'));
          if (dataCells.length <= Math.max(inputCol, outputCol)) continue;

          const input = extractExampleCellText(dataCells[inputCol]);
          const output = extractExampleCellText(dataCells[outputCol]);
          if (input.length > 0 || output.length > 0) {
            tests.push({ input, output });
          }
        }
        continue;
      }

      // Vertical key-value table: row 0 = Input | <val>, row 1 = Output | <val>
      const kvInputs = [];
      const kvOutputs = [];
      for (const row of rows) {
        const cells = Array.from(row.querySelectorAll('th, td'));
        if (cells.length < 2) continue;
        const keyLabel = extractCleanHeaderText(cells[0]);
        if (isInputHeaderLabel(keyLabel)) {
          kvInputs.push(extractExampleCellText(cells[1]));
        } else if (isOutputHeaderLabel(keyLabel)) {
          kvOutputs.push(extractExampleCellText(cells[1]));
        }
      }
      const kvPairs = Math.min(kvInputs.length, kvOutputs.length);
      if (kvPairs > 0) {
        exampleRoots.add(table);
        for (let i = 0; i < kvPairs; i += 1) {
          if (kvInputs[i].length > 0 || kvOutputs[i].length > 0) {
            tests.push({ input: kvInputs[i], output: kvOutputs[i] });
          }
        }
      }
    }

    // 1c. ARIA role="table"
    if (tests.length === 0) {
      const roleTables = Array.from(doc.querySelectorAll('[role="table"]')).filter(
        (el) => !isIgnoredElement(el)
      );
      for (const rTable of roleTables) {
        const rows = Array.from(rTable.querySelectorAll('[role="row"]'));
        if (rows.length < 2) continue;
        const headerCells = Array.from(
          rows[0].querySelectorAll('[role="columnheader"], [role="cell"]')
        );
        const { inputCol, outputCol } = findInputOutputColumnIndices(headerCells);
        if (inputCol === -1 || outputCol === -1) continue;

        exampleRoots.add(rTable);
        for (let r = 1; r < rows.length; r += 1) {
          const cells = Array.from(rows[r].querySelectorAll('[role="cell"]'));
          if (cells.length <= Math.max(inputCol, outputCol)) continue;
          const input = extractExampleCellText(cells[inputCol]);
          const output = extractExampleCellText(cells[outputCol]);
          if (input.length > 0 || output.length > 0) {
            tests.push({ input, output });
          }
        }
      }
    }

    // 1d. CSS Grid / Flex div-based table (e.g. `<div class="grid"><div>Input</div><div>Output</div></div>`)
    if (tests.length === 0) {
      const divContainers = Array.from(doc.querySelectorAll('div, section')).filter(
        (el) => !isIgnoredElement(el) && el.children && el.children.length >= 2 && el.children.length <= 20
      );
      for (const container of divContainers) {
        const rows = Array.from(container.children);
        const headerCells = Array.from(rows[0].children || []);
        if (headerCells.length < 2 || headerCells.length > 4) continue;

        const { inputCol, outputCol } = findInputOutputColumnIndices(headerCells);
        if (inputCol === -1 || outputCol === -1) continue;

        const matchedRows = [];
        for (let r = 1; r < rows.length; r += 1) {
          const cells = Array.from(rows[r].children || []);
          if (cells.length !== headerCells.length) continue;
          const input = extractExampleCellText(cells[inputCol]);
          const output = extractExampleCellText(cells[outputCol]);
          if (input.length > 0 || output.length > 0) {
            matchedRows.push({ input, output });
          }
        }

        if (matchedRows.length > 0) {
          exampleRoots.add(container);
          tests.push(...matchedRows);
          break;
        }
      }
    }

    return { tests, exampleRoots };
  }

  /**
   * Inspects up to 3 ancestor levels around a data block for an `Input` or `Output` label.
   *
   * @param {Element} dataEl
   * @returns {'input'|'output'|''}
   */
  function detectBlockRole(dataEl) {
    let cursor = dataEl;
    for (let depth = 0; depth < 3 && cursor; depth += 1) {
      const prev = cursor.previousElementSibling;
      if (prev) {
        const prevText = extractCleanHeaderText(prev);
        if (isInputHeaderLabel(prevText)) return 'input';
        if (isOutputHeaderLabel(prevText)) return 'output';
      }

      const parent = cursor.parentElement;
      if (!parent) break;

      const headEl = parent.querySelector?.(
        '.ant-card-head-title, .ant-card-head, [class*="header"], [class*="title"], [class*="label"], strong, b, label'
      );
      if (headEl && !headEl.contains(dataEl)) {
        const headText = extractCleanHeaderText(headEl);
        if (isInputHeaderLabel(headText)) return 'input';
        if (isOutputHeaderLabel(headText)) return 'output';
      }

      // Check immediate text prefix inside parent wrapper when short (e.g. `<div>Input <pre>...</pre></div>`)
      const directLabel = Array.from(parent.childNodes || [])
        .filter((n) => n.nodeType === 3)
        .map((n) => n.nodeValue)
        .join(' ');
      if (isInputHeaderLabel(directLabel)) return 'input';
      if (isOutputHeaderLabel(directLabel)) return 'output';

      cursor = parent;
    }
    return '';
  }

  /**
   * Collects non-nested example code/pre/textarea/monospace candidate elements inside a scope.
   *
   * @param {Element} scopeEl
   * @param {Element|null} [headingEl]
   * @returns {Element[]}
   */
  function collectExampleBlockCandidates(scopeEl, headingEl = null) {
    const raw = Array.from(
      scopeEl.querySelectorAll(
        'pre, textarea, code, [class*="whitespace-pre"], [class*="mono"], [style*="white-space: pre"], [style*="white-space:pre"]'
      )
    ).filter((el) => {
      if (isIgnoredElement(el)) return false;
      const enclosingForm = el.closest('form');
      if (
        enclosingForm &&
        (!headingEl || !enclosingForm.contains(headingEl)) &&
        enclosingForm.querySelector('input[type="file"]')
      ) {
        return false;
      }
      if (el.closest('.ant-upload')) return false;
      // Skip inline <code> inside regular prose paragraphs/lists
      if (el.tagName === 'CODE' && el.closest('p, li')) return false;
      return true;
    });

    // Deduplicate nested candidates (e.g. <code> inside <pre>)
    return raw.filter(
      (el) => !raw.some((other) => other !== el && other.contains(el))
    );
  }

  /**
   * Fallback label-first card scanner when examples use plain <div>/<p> without <pre>/<code>.
   *
   * @param {Element} scopeEl
   * @param {Element|null} afterEl
   * @returns {{tests: Array<{input: string, output: string}>, matchedNodes: Element[]}}
   */
  function extractLabeledCardPairs(scopeEl, afterEl = null) {
    const labelEls = Array.from(
      scopeEl.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, b, label, span, div, p')
    ).filter((el) => {
      if (isIgnoredElement(el)) return false;
      if (el.children && el.children.length > 2) return false;
      const text = extractCleanHeaderText(el);
      return isInputHeaderLabel(text) || isOutputHeaderLabel(text);
    });

    const leafLabels = labelEls.filter(
      (el) => !labelEls.some((other) => other !== el && el.contains(other))
    );

    const allNodes = afterEl ? Array.from(scopeEl.querySelectorAll('*')) : [];
    const afterIdx = afterEl ? allNodes.indexOf(afterEl) : -1;

    const inputValues = [];
    const outputValues = [];
    const matchedNodes = [];

    for (const labelEl of leafLabels) {
      if (afterIdx !== -1 && allNodes.indexOf(labelEl) <= afterIdx) continue;
      const labelText = extractCleanHeaderText(labelEl);
      const role = isInputHeaderLabel(labelText) ? 'input' : 'output';

      // Look for sibling content next to the label or its header wrapper
      let contentEl = labelEl.nextElementSibling;
      if (!contentEl && labelEl.parentElement && labelEl.parentElement !== scopeEl) {
        contentEl = labelEl.parentElement.nextElementSibling;
      }
      if (!contentEl) continue;
      if (isIgnoredElement(contentEl)) continue;
      if (contentEl.querySelector?.('input[type="file"]')) continue;

      const value = extractExampleCellText(contentEl);
      if (!value) continue;

      matchedNodes.push(labelEl, contentEl);
      if (role === 'input') inputValues.push(value);
      else outputValues.push(value);
    }

    const pairCount = Math.min(inputValues.length, outputValues.length);
    const tests = [];
    for (let i = 0; i < pairCount; i += 1) {
      tests.push({ input: inputValues[i], output: outputValues[i] });
    }
    return { tests, matchedNodes };
  }

  /**
   * Strategy 2 fallback: Extracts paired Input/Output blocks when examples use cards, grids,
   * divs, `<pre>`, `<code>`, `<textarea>`, or `whitespace-pre` elements instead of `<table>`.
   *
   * @param {Document} doc
   * @param {Element|null} headingEl
   * @returns {{tests: Array<{input: string, output: string}>, exampleRoots: Set<Element>}}
   */
  function extractExamplesFromBlocks(doc, headingEl = null, statementRoot = null) {
    const { DLAB_CONFIG } = getDefaults();
    const tests = [];
    const exampleRoots = new Set();

    const headingCandidates = Array.from(
      (statementRoot || doc).querySelectorAll(
        'h1, h2, h3, h4, h5, h6, strong, b, p, div, span, label'
      )
    ).filter((el) => {
      if (isIgnoredElement(el)) return false;
      if (el.children && el.children.length > 3) return false;
      const txt = normalizeInlineText(el.textContent);
      return txt.length > 0 && txt.length <= 60 && DLAB_CONFIG.keywords.exampleSection.test(txt);
    });

    // Pick innermost example heading elements
    const exampleHeadings = headingCandidates.filter(
      (el) => !headingCandidates.some((other) => other !== el && el.contains(other))
    );

    if (exampleHeadings.length > 0) {
      const firstHeading = exampleHeadings[0];
      // Walk up until we find a container holding at least 2 candidate I/O blocks
      let scope = firstHeading.parentElement;
      while (scope && scope !== statementRoot && scope !== doc.body && scope !== doc.documentElement) {
        const blocks = collectExampleBlockCandidates(scope, headingEl);
        if (blocks.length >= 2) break;
        scope = scope.parentElement;
      }

      if (scope && scope !== doc.documentElement) {
        // Collect candidate blocks that appear AFTER firstHeading in document order
        const allDescendants = Array.from(scope.querySelectorAll('*'));
        const headingIndex = allDescendants.indexOf(firstHeading);
        const candidates = collectExampleBlockCandidates(scope, headingEl).filter((el) => {
          const idx = allDescendants.indexOf(el);
          return headingIndex === -1 || idx > headingIndex;
        });

        const inputBlocks = [];
        const outputBlocks = [];
        for (const cand of candidates) {
          const role = detectBlockRole(cand);
          if (role === 'input') inputBlocks.push(cand);
          else if (role === 'output') outputBlocks.push(cand);
        }

        const pairCount = Math.min(inputBlocks.length, outputBlocks.length);
        if (pairCount > 0) {
          exampleRoots.add(firstHeading);
          candidates.forEach((c) => exampleRoots.add(c));
          for (let i = 0; i < pairCount; i += 1) {
            const input = extractExampleCellText(inputBlocks[i]);
            const output = extractExampleCellText(outputBlocks[i]);
            if (input.length > 0 || output.length > 0) {
              tests.push({ input, output });
            }
          }
          return { tests, exampleRoots };
        }

        // Plain div/card labeled pairs without <pre>/<code>
        const cardPairs = extractLabeledCardPairs(scope, firstHeading);
        if (cardPairs.tests.length > 0) {
          exampleRoots.add(firstHeading);
          cardPairs.matchedNodes.forEach((n) => exampleRoots.add(n));
          return { tests: cardPairs.tests, exampleRoots };
        }

        // Sequential fallback strictly for candidates strictly after explicit "Ví dụ" heading
        if (candidates.length >= 2 && candidates.length % 2 === 0) {
          exampleRoots.add(firstHeading);
          candidates.forEach((c) => exampleRoots.add(c));
          for (let i = 0; i < candidates.length; i += 2) {
            const input = extractExampleCellText(candidates[i]);
            const output = extractExampleCellText(candidates[i + 1]);
            if (input.length > 0 || output.length > 0) {
              tests.push({ input, output });
            }
          }
          return { tests, exampleRoots };
        }
      }
    }

    // Strategy 2b: No explicit "Ví dụ" heading, scan problem container for labeled Input/Output blocks
    const problemScope = statementRoot || findStatementContainer(doc, headingEl);
    if (problemScope) {
      const candidates = collectExampleBlockCandidates(problemScope, headingEl);
      const inputBlocks = [];
      const outputBlocks = [];
      for (const cand of candidates) {
        const role = detectBlockRole(cand);
        if (role === 'input') inputBlocks.push(cand);
        else if (role === 'output') outputBlocks.push(cand);
      }

      const pairCount = Math.min(inputBlocks.length, outputBlocks.length);
      if (pairCount > 0) {
        inputBlocks.slice(0, pairCount).forEach((c) => exampleRoots.add(c));
        outputBlocks.slice(0, pairCount).forEach((c) => exampleRoots.add(c));
        for (let i = 0; i < pairCount; i += 1) {
          const input = extractExampleCellText(inputBlocks[i]);
          const output = extractExampleCellText(outputBlocks[i]);
          if (input.length > 0 || output.length > 0) {
            tests.push({ input, output });
          }
        }
        return { tests, exampleRoots };
      }

      const cardPairs = extractLabeledCardPairs(problemScope, headingEl);
      if (cardPairs.tests.length > 0) {
        cardPairs.matchedNodes.forEach((n) => exampleRoots.add(n));
        return { tests: cardPairs.tests, exampleRoots };
      }
    }

    return { tests, exampleRoots };
  }

  /**
   * Crawls all example Input/Output pairs on the page.
   *
   * @param {Document} doc
   * @param {Element|null} [headingEl]
   * @returns {{tests: Array<{input: string, output: string}>, exampleRoots: Set<Element>}}
   */
  function extractExamples(doc, headingEl = null) {
    const statement = findProblemStatement(doc, headingEl);
    const fromTables = extractExamplesFromTables(statement || doc);
    if (fromTables.tests.length > 0) {
      return fromTables;
    }
    return extractExamplesFromBlocks(doc, headingEl, statement);
  }

  function findProblemStatement(doc, headingEl) {
    return headingEl?.closest('.ant-card, article')?.querySelector('.problem-statement') ||
      doc.querySelector('.problem-statement');
  }

  /**
   * Finds the tightest container that wraps the problem heading and statement body
   * without spilling into site-wide navigation or sidebars.
   *
   * @param {Document} doc
   * @param {Element|null} headingEl
   * @returns {Element|null}
   */
  function findStatementContainer(doc, headingEl) {
    if (!headingEl) {
      return doc.querySelector('main, article, [class*="problem"], [class*="content"]') || doc.body;
    }

    let cursor = headingEl.parentElement;
    let bestFallback = cursor || doc.body;

    while (cursor && cursor !== doc.body && cursor !== doc.documentElement) {
      const hasBodyContent = Boolean(
        cursor.querySelector('p, ul, ol, pre, table')
      );
      if (hasBodyContent) {
        bestFallback = cursor;
        // Stop once we have a card/container holding both statement body and examples/sections
        const textLen = normalizeInlineText(cursor.textContent).length;
        if (textLen > 120) {
          return cursor;
        }
      }
      cursor = cursor.parentElement;
    }

    return bestFallback;
  }

  /**
   * Checks whether an element marks the start of the Examples section or Submission section.
   *
   * @param {Element} el
   * @param {Set<Element>} exampleRoots
   * @param {Element|null} headingEl
   * @returns {boolean}
   */
  function isStatementStopBoundary(el, exampleRoots, headingEl) {
    if (!el || el.nodeType !== 1) return false;
    const { DLAB_CONFIG } = getDefaults();

    if (exampleRoots.has(el)) return true;

    const text = normalizeInlineText(el.textContent);
    if (
      text.length <= 60 &&
      DLAB_CONFIG.keywords.exampleSection.test(text) &&
      !el.contains(headingEl)
    ) {
      return true;
    }

    // Stop before submission widgets when they are siblings below the statement
    if (!el.contains(headingEl)) {
      if (el.querySelector?.('input[type="file"]')) return true;
      const buttons = Array.from(el.querySelectorAll?.('button, [role="button"]') || []);
      if (
        buttons.some((btn) =>
          DLAB_CONFIG.keywords.submitButton.test(normalizeInlineText(btn.textContent))
        )
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Crawls the problem description, Input format, and Output format located between
   * the title header and the Examples / Upload section.
   *
   * @param {Document} doc
   * @param {Element|null} headingEl
   * @param {Set<Element>} exampleRoots
   * @returns {{statementText: string, description: string, inputFormat: string, outputFormat: string}}
   */
  function extractStatementSections(doc, headingEl, exampleRoots) {
    const { DLAB_CONFIG } = getDefaults();
    const rootContainer = findStatementContainer(doc, headingEl);
    if (!rootContainer) {
      return { statementText: '', description: '', inputFormat: '', outputFormat: '' };
    }

    const fragment = doc.createElement('div');
    let passedHeading = !headingEl;
    let stopped = false;

    const walkAndCopy = (node) => {
      if (stopped || !node || node.nodeType !== 1) return;
      if (isIgnoredElement(node)) return;

      if (headingEl && node === headingEl) {
        passedHeading = true;
        return;
      }

      if (headingEl && node.contains(headingEl)) {
        // Pure header wrapper (no statement paragraphs/lists inside): skip whole wrapper
        const hasStatementElements = Boolean(
          node.querySelector('p, ul, ol, pre, table')
        );
        if (!hasStatementElements) {
          passedHeading = true;
          return;
        }
        // Container holds both heading and statement children: descend
        for (const child of Array.from(node.children)) {
          walkAndCopy(child);
          if (stopped) break;
        }
        return;
      }

      if (!passedHeading) return;

      if (isStatementStopBoundary(node, exampleRoots, headingEl)) {
        stopped = true;
        return;
      }

      // Skip standalone limits badge immediately following heading
      const nodeText = normalizeInlineText(node.textContent);
      if (
        nodeText.length <= 40 &&
        (DLAB_CONFIG.limitsPattern.test(nodeText) ||
          /^\d+(?:\.\d+)?\s*(?:ms|s|KB|MB|GB)$/i.test(nodeText))
      ) {
        return;
      }

      // If a child inside this node starts the Examples/Upload section, descend instead of cloning all
      const containsStopNode =
        Array.from(exampleRoots).some((ex) => node.contains(ex)) ||
        (!node.contains(headingEl) && Boolean(node.querySelector('input[type="file"]')));

      if (containsStopNode) {
        for (const child of Array.from(node.children)) {
          walkAndCopy(child);
          if (stopped) break;
        }
        return;
      }

      fragment.appendChild(node.cloneNode(true));
    };

    walkAndCopy(rootContainer);

    const statementText = htmlNodeToFormattedText(fragment);
    const parts = splitStatementIntoParts(statementText);
    return {
      statementText,
      ...parts,
    };
  }

  /**
   * Detects the currently selected programming language from native `<select>` or custom
   * Ant Design / ARIA combobox selectors on DLab.
   *
   * @param {Document} doc
   * @returns {{language: string, languageElement: Element|null}}
   */
  function extractSelectedLanguage(doc) {
    const { DLAB_CONFIG } = getDefaults();

    // 1. Native <select>
    const selects = Array.from(doc.querySelectorAll(DLAB_CONFIG.selectors.nativeSelect)).filter(
      (el) => !isIgnoredElement(el)
    );

    let bestSelect = null;
    let bestSelectScore = -1;

    for (const sel of selects) {
      const optionTexts = Array.from(sel.options || []).map((opt) =>
        normalizeInlineText(opt.textContent)
      );
      const joinedOptions = optionTexts.join(' ');
      let score = 0;

      if (/\b(c\+\+|python|java|pascal|\bc\b)\b/i.test(joinedOptions)) score += 10;
      const nearbyText = normalizeInlineText(sel.parentElement?.textContent);
      if (DLAB_CONFIG.keywords.languageLabel.test(nearbyText)) score += 5;
      if (/lang|compiler/i.test(`${sel.id} ${sel.name} ${sel.className}`)) score += 5;

      if (score > bestSelectScore) {
        bestSelectScore = score;
        bestSelect = sel;
      }
    }

    if (bestSelect && bestSelectScore > 0) {
      const selectedOption = bestSelect.options?.[bestSelect.selectedIndex];
      const language = normalizeInlineText(
        selectedOption?.textContent || bestSelect.value
      );
      return { language, languageElement: bestSelect };
    }

    // 2. Custom Ant Design / ARIA combobox select
    const customSelector = DLAB_CONFIG.selectors.customSelectValues.join(',');
    const customCandidates = Array.from(doc.querySelectorAll(customSelector)).filter(
      (el) => !isIgnoredElement(el)
    );

    for (const el of customCandidates) {
      const candidateText = normalizeInlineText(
        el.getAttribute('title') || el.textContent || el.value
      );
      if (!candidateText || candidateText.length > 60) continue;

      const wrapper = el.closest('.ant-select, [class*="select"], form, div');
      const wrapperLabel = normalizeInlineText(wrapper?.parentElement?.textContent);

      const looksLikeLang =
        /^(?:c|c\+\+|cpp|python|java|c#|go|rust|javascript|pascal|php|ruby)\b/i.test(
          candidateText
        ) || DLAB_CONFIG.keywords.languageLabel.test(wrapperLabel);

      if (looksLikeLang) {
        return {
          language: candidateText,
          languageElement: el.closest('.ant-select') || el,
        };
      }
    }

    return { language: '', languageElement: null };
  }

  /**
   * Locates the `<input type="file">` upload input and the `Nộp bài` submit button.
   * Note: intentionally includes visually hidden file inputs used by Ant Design `<Upload>`.
   *
   * @param {Document} doc
   * @returns {{fileInput: HTMLInputElement|null, submitButton: HTMLElement|null}}
   */
  function findSubmissionControls(doc) {
    const { DLAB_CONFIG } = getDefaults();

    const submitCandidates = Array.from(
      doc.querySelectorAll('button, [role="button"], input[type="submit"]')
    ).filter((el) => !isIgnoredElement(el));

    const submitButton =
      submitCandidates.find((el) =>
        DLAB_CONFIG.keywords.submitButton.test(
          normalizeInlineText(el.textContent || el.value)
        )
      ) || null;

    const fileInputs = Array.from(
      doc.querySelectorAll(DLAB_CONFIG.selectors.fileInput)
    ).filter((el) => !el.closest('[data-dlab-ext]'));

    let fileInput = null;
    if (fileInputs.length === 1) {
      fileInput = fileInputs[0];
    } else if (fileInputs.length > 1 && submitButton) {
      const formScope = submitButton.closest('form, [class*="submit"], section, main');
      fileInput =
        fileInputs.find((inp) => formScope?.contains(inp)) || fileInputs[0];
    } else if (fileInputs.length > 0) {
      fileInput = fileInputs[0];
    }

    return { fileInput, submitButton };
  }

  /**
   * Determines whether the DLab problem DOM has finished hydrating enough to mount UI.
   *
   * @param {Document} doc
   * @param {string} url
   * @returns {boolean}
   */
  function isProblemDomReady(doc, url) {
    if (!doc || !doc.body) return false;
    const codeFromPath = extractProblemCodeFromPath(
      (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return String(url || '');
        }
      })()
    );
    const headingEl = findHeadingElement(doc, codeFromPath);
    const controls = findSubmissionControls(doc);
    return Boolean(headingEl || controls.fileInput || controls.submitButton);
  }

  /**
   * Computes a clean mount anchor for the extension toolbar near the problem heading.
   *
   * @param {Document} doc
   * @param {Element|null} headingEl
   * @param {{fileInput: Element|null, submitButton: Element|null}} controls
   * @returns {{parent: Element, referenceNode: Element|null}|null}
   */
  function findToolbarMountPoint(doc, headingEl, controls) {
    const statement = findProblemStatement(doc, headingEl);
    if (statement?.parentElement) {
      return { parent: statement.parentElement, referenceNode: statement.nextElementSibling };
    }

    const section = headingEl?.closest('.ant-card, .problem-card, article, section');
    const form = (controls.fileInput || controls.submitButton)?.closest('form');
    if (form?.parentElement && !form.contains(headingEl) && (!section || section.contains(form))) {
      return { parent: form.parentElement, referenceNode: form };
    }

    const fallbackParent = section ||
      doc.querySelector('main, article, [class*="content"]') || doc.body;
    return fallbackParent
      ? { parent: fallbackParent, referenceNode: null }
      : null;
  }

  /**
   * Executes a full problem crawl on the current DLab page.
   *
   * @param {Document} doc
   * @param {string} url
   * @param {Record<string, string>} [extensionMap]
   * @returns {object}
   */
  function crawlDlabProblem(doc, url, extensionMap) {
    const { resolveLanguageMapping } = getDefaults();
    const identity = extractProblemIdentity(doc, url);
    const examples = extractExamples(doc, identity.headingEl);
    const statement = extractStatementSections(
      doc,
      identity.headingEl,
      examples.exampleRoots
    );
    const langInfo = extractSelectedLanguage(doc);
    const langMapping = resolveLanguageMapping(langInfo.language, extensionMap);
    const controls = findSubmissionControls(doc);
    const mountPoint = findToolbarMountPoint(doc, identity.headingEl, controls);

    return {
      problemCode: identity.problemCode,
      problemName: identity.problemName,
      fullTitle: identity.fullTitle,
      url,
      limitsText: identity.limitsText,
      timeLimitMs: identity.timeLimitMs,
      memoryLimitMb: identity.memoryLimitMb,
      statementText: statement.statementText,
      description: statement.description,
      inputFormat: statement.inputFormat,
      outputFormat: statement.outputFormat,
      tests: examples.tests,
      language: langInfo.language || langMapping.languageKey,
      languageKey: langMapping.languageKey,
      extension: langMapping.extension,
      languageMatched: langMapping.matched,
      elements: {
        headingEl: identity.headingEl,
        languageElement: langInfo.languageElement,
        fileInput: controls.fileInput,
        submitButton: controls.submitButton,
        mountPoint,
      },
    };
  }

  const exported = {
    isSubmitRoute,
    extractProblemCodeFromPath,
    findHeadingElement,
    findProblemStatement,
    extractLimits,
    extractProblemIdentity,
    htmlNodeToFormattedText,
    normalizeExampleText,
    extractExampleCellText,
    extractExamples,
    extractStatementSections,
    extractSelectedLanguage,
    findSubmissionControls,
    findToolbarMountPoint,
    isProblemDomReady,
    crawlDlabProblem,
  };

  root.DLabCrawler = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
