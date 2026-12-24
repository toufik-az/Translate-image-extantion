/* Shared, DOM-independent pipeline rules. Also loaded by the Node regression tests. */
(function (root) {
  'use strict';
  const DEFAULTS = Object.freeze({
    sourceLang: 'en', targetLang: 'ar', fontSize: 20, displayMode: 'overlay', autoTranslate: false,
    overlayBgColor: '#ffffff', overlayOpacity: 1, textColor: '#111111',
    fontFamily: 'Arial, Tahoma, sans-serif', ocrEngine: 'tesseract',
    verticalText: true, minImageSize: 10000, translationAPI: 'google',
    customAPIUrl: '', apiKey: '', apiTimeout: 30, ocrWorkers: 2,
    enableCache: true, cacheExpiry: 7, debugMode: false, showBoundingBoxes: false
  });
  const LANGUAGES = { en: 'eng', fr: 'fra', ar: 'ara', ja: 'jpn', ko: 'kor', zh: 'chi_sim' };
  function siteKey(url) {
    try {
      const parsed = new URL(url);
      if (['https:', 'http:'].includes(parsed.protocol)) return 'autoSite:' + parsed.origin;
    } catch { /* Restricted browser pages have no website preference. */ }
    return null;
  }
  function settings(input = {}) {
    const s = { ...DEFAULTS, ...input };
    if (!(s.sourceLang in LANGUAGES) && s.sourceLang !== 'auto') s.sourceLang = 'en';
    if (!['overlay', 'panel'].includes(s.displayMode)) s.displayMode = 'overlay';
    if (!/^[a-z]{2}(?:-[A-Za-z]+)?$/.test(s.targetLang)) s.targetLang = 'ar';
    for (const [key, min, max] of [['fontSize', 10, 48], ['apiTimeout', 5, 120], ['cacheExpiry', 1, 30], ['minImageSize', 100, 1000000], ['overlayOpacity', 0, 1]]) {
      s[key] = Number.isFinite(Number(s[key])) ? Math.max(min, Math.min(max, Number(s[key]))) : DEFAULTS[key];
    }
    s.ocrWorkers = [1, 2, 3].includes(Number(s.ocrWorkers)) ? Number(s.ocrWorkers) : DEFAULTS.ocrWorkers;
    return s;
  }
  function ocrLanguage(s) {
    if (s.sourceLang === 'auto') return 'eng+fra+ara+jpn+kor+chi_sim';
    return s.sourceLang === 'ja' && s.verticalText ? 'jpn_vert+jpn' : LANGUAGES[s.sourceLang];
  }
  function cleanText(text) {
    return String(text || '').normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/\s+/gu, ' ').trim();
  }
  function validLine(line) {
    const b = line.bbox;
    return b && [b.x0, b.y0, b.x1, b.y1].every(Number.isFinite) && b.x1 > b.x0 && b.y1 > b.y0 &&
      /[\p{L}\p{N}]/u.test(cleanText(line.text)) && (line.confidence == null || line.confidence >= 30);
  }
  const area = b => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  function overlap(a, b) {
    const intersection = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    return intersection / Math.max(1, Math.min(area(a), area(b)));
  }
  function mergeLines(lines) {
    const out = [];
    // Prefer complete lines: a confident fragment must not replace a whole sentence.
    const score = line => (line.confidence || 0) * Math.sqrt((line.text.match(/[\p{L}\p{N}]/gu) || []).length);
    for (const line of lines.filter(validLine).sort((a, b) => score(b) - score(a))) {
      const other = out.find(other => overlap(other.bbox, line.bbox) > 0.55);
      if (!other) out.push({ ...line, text: cleanText(line.text) });
      else if (!other.vertical && !line.vertical && other.words?.length && line.words?.length) {
        const words = [];
        for (const word of [...other.words, ...line.words].sort((a, b) => b.confidence - a.confidence)) {
          if (!words.some(w => overlap(w.bbox, word.bbox) > 0.5)) words.push(word);
        }
        words.sort((a, b) => other.vertical ? a.bbox.y0 - b.bbox.y0 : other.rtl ? b.bbox.x0 - a.bbox.x0 : a.bbox.x0 - b.bbox.x0);
        other.words = words;
        other.text = words.map(w => w.text).join(other.separator ?? ' ');
        other.bbox = { x0: Math.min(...words.map(w => w.bbox.x0)), y0: Math.min(...words.map(w => w.bbox.y0)), x1: Math.max(...words.map(w => w.bbox.x1)), y1: Math.max(...words.map(w => w.bbox.y1)) };
        other.confidence = words.reduce((sum, w) => sum + w.confidence, 0) / words.length;
      }
    }
    return out.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  }
  function groupLines(lines, source = 'en') {
    const groups = [];
    // Rotate column coordinates into reading order for the same spacing tests.
    const readingBox = ({ vertical, bbox: b }) => vertical
      ? { x0: b.y0, x1: b.y1, y0: -b.x1, y1: -b.x0 } : b;
    const ordered = mergeLines(lines);
    if (source === 'ja') ordered.sort((a, b) => readingBox(a).y0 - readingBox(b).y0);
    for (const line of ordered) {
      const b = readingBox(line), h = b.y1 - b.y0;
      let match;
      for (const group of groups) {
        const last = group.lines[group.lines.length - 1];
        if (last.balloon || line.balloon || !!last.vertical !== !!line.vertical) continue;
        const prev = readingBox(last);
        const ph = prev.y1 - prev.y0;
        const xOverlap = Math.max(0, Math.min(prev.x1, b.x1) - Math.max(prev.x0, b.x0));
        const minWidth = Math.min(prev.x1 - prev.x0, b.x1 - b.x0);
        const gap = b.y0 - prev.y1;
        const centerDistance = Math.abs((b.x0 + b.x1 - prev.x0 - prev.x1) / 2);
        if (gap >= -Math.min(h, ph) * 0.2 && gap < Math.max(h, ph) * 0.85 &&
            xOverlap / minWidth > 0.45 && centerDistance < Math.max(h, ph) * 2.5 &&
            Math.max(h, ph) / Math.min(h, ph) < 2) match = group;
      }
      if (match) {
        match.lines.push(line);
        const box = line.bbox;
        match.bbox = { x0: Math.min(match.bbox.x0, box.x0), y0: Math.min(match.bbox.y0, box.y0), x1: Math.max(match.bbox.x1, box.x1), y1: Math.max(match.bbox.y1, box.y1) };
      } else groups.push({ bbox: { ...line.bbox }, lines: [line] });
    }
    if (source === 'ja') groups.sort((a,b) => a.bbox.y0 - b.bbox.y0 || b.bbox.x1 - a.bbox.x1);
    return groups.map(g => ({ ...g, text: g.lines.map(l => l.text).join(['ja', 'zh'].includes(source) ? '' : ' ') }));
  }
  // Find a rectangle inside the sampled outline. Connected or tapered
  // balloons may be much narrower at the center than their bounding box.
  function letteringBounds(contour) {
    const n = Math.floor(contour.length / 2);
    let best, score = 0;
    for (let i = 0; i < n; i++) {
      let left = 0, right = 100;
      for (let j = i; j < n; j++) {
        left = Math.max(left, contour[j][0]);
        right = Math.min(right, contour[contour.length - 1 - j][0]);
        const top = contour[i][1], bottom = contour[j][1];
        if (right - left < 25) break;
        if (bottom - top < 30) continue;
        const area = (right - left) * (bottom - top);
        if (area > score) {
          best = { left: left + 2, top: top + 2, width: right - left - 4, height: bottom - top - 4 };
          score = area;
        }
      }
    }
    return best || { left: 12, top: 12, width: 76, height: 76 };
  }
  function recoverDialogue(lines, candidates) {
    // Keep fallback columns from one detected bubble together. A single tiny
    // fragment is not enough evidence to cover the whole original bubble.
    for (const { bbox, contour } of candidates) {
      if (lines.some(l => l.balloon && overlap(bbox, l.bbox) > 0.4)) continue;
      const columns = mergeLines(lines.filter(l => l.vertical && overlap(l.bbox, bbox) > 0.85));
      if (!columns.length) continue;
      const text = columns.sort((a,b) => b.bbox.x0 - a.bbox.x0).map(l => l.text).join('');
      const span = Math.max(...columns.map(l => l.bbox.y1 - l.bbox.y0));
      if (text.length < 4 || span < (bbox.y1 - bbox.y0) * 0.28) continue;
      const confidence = columns.reduce((sum,l) => sum + l.confidence, 0) / columns.length;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].balloon && overlap(lines[i].bbox, bbox) > 0.85) lines.splice(i, 1);
      }
      lines.push({ text, bbox, contour, confidence, balloon: true });
    }
  }
  function dialogueRegions(groups) {
    // Prefer a complete bubble to fragments from the page-wide scan.
    const ranked = groups.slice().sort((a, b) =>
      Number(!!b.lines[0].balloon) - Number(!!a.lines[0].balloon) || b.text.length - a.text.length);
    const kept = [];
    for (const group of ranked) {
      const b = group.bbox;
      // Spurious columns spanning several panels can overlap every bubble.
      if (!group.lines[0].balloon && (b.y1 - b.y0 > (b.x1 - b.x0) * 15 || group.text.length < 2)) continue;
      if (kept.some(other => overlap(group.bbox, other.bbox) > 0.25)) continue;
      kept.push(group);
    }
    // Place bubbles sharing a row in right-to-left order.
    const rows = [];
    for (const group of kept.sort((a,b) => a.bbox.y0 - b.bbox.y0)) {
      const row = rows[rows.length - 1], b = group.bbox;
      if (!row || b.y0 >= row.bottom) rows.push({ bottom: b.y0 + (b.y1 - b.y0) * 0.45, items: [group] });
      else row.items.push(group);
    }
    return rows.flatMap(row => row.items.sort((a,b) => b.bbox.x1 - a.bbox.x1));
  }
  function tiles(width, height, size = 1600, overlapSize = 180) {
    const result = [];
    for (let y = 0; y < height; y += size - overlapSize) {
      for (let x = 0; x < width; x += size - overlapSize) {
        result.push({ x, y, width: Math.min(size, width - x), height: Math.min(size, height - y) });
        if (x + size >= width) break;
      }
      if (y + size >= height) break;
    }
    return result;
  }
  function chunks(text, maxBytes = 450) {
    const encoder = new TextEncoder(), result = [];
    let part = '';
    for (const token of text.match(/\s+|\S+/gu) || []) {
      if (encoder.encode(part + token).length <= maxBytes) { part += token; continue; }
      if (part) { result.push(part); part = ''; }
      // Only split within a token when that token alone exceeds the byte limit.
      for (const char of token) {
        if (encoder.encode(part + char).length > maxBytes && part) { result.push(part); part = ''; }
        part += char;
      }
    }
    if (part) result.push(part);
    return result;
  }
  function cacheKey(url, s) {
    // Keep the complete URL (including query), language pair and OCR revision. No prefix collisions.
    return JSON.stringify([s.sourceLang === 'ja' ? 7 : 4, url, s.sourceLang, s.targetLang, !!s.verticalText, s.translationAPI, s.customAPIUrl]);
  }
  function cacheValid(entry, s, now = Date.now()) {
    return entry?.version === 4 && entry.timestamp > now - s.cacheExpiry * 86400000 && Array.isArray(entry.result?.regions) && entry.result.regions.length > 0;
  }
  function planImageQueue(images, viewportHeight, ahead = 5) {
    const usable = images.filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const visible = usable.filter(({ rect }) => rect.bottom > 0 && rect.top < viewportHeight).sort((a, b) => a.rect.top - b.rect.top);
    // Count from the reading position, including completed images. Finishing a
    // job must not move this window and start translating the whole chapter.
    const upcoming = usable.filter(({ rect }) => rect.top >= viewportHeight).sort((a, b) => a.rect.top - b.rect.top).slice(0, ahead);
    const behind = usable.filter(({ rect }) => rect.bottom <= 0 && rect.bottom >= -400).sort((a, b) => b.rect.bottom - a.rect.bottom);
    return [...visible, ...upcoming, ...behind];
  }
  const api = { siteKey, DEFAULTS, LANGUAGES, settings, ocrLanguage, cleanText, validLine, mergeLines, groupLines, letteringBounds, recoverDialogue, dialogueRegions, tiles, chunks, cacheKey, cacheValid, overlap, planImageQueue };
  root.MangaCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
