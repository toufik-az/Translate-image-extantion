/* OCR and network access stay in the extension, independent of site CSP and CORS. */
'use strict';
const Core = MangaCore;
const sessions = new Map();
// A slot owns one Tesseract Web Worker. Never share its PSM or callbacks
// between concurrent pages, including pages in different tabs.
const slots = Array.from({ length: 3 }, () => ({ job: null, worker: null, language: '', generation: 0 }));
const waiting = [];
function schedule(job) {
  return new Promise((resolve, reject) => {
    waiting.push({ job, resolve, reject });
    pump();
  });
}
function pump() {
  while (waiting.length) {
    const priority = waiting.findIndex(({ job }) => job.force || job.action === 'correctText');
    const index = Math.max(0, priority);
    const { job, resolve, reject } = waiting[index];
    const slot = slots.slice(0, job.settings.ocrWorkers).find(s => !s.job);
    if (!slot) return;
    waiting.splice(index, 1);
    clearTimeout(slot.idleTimer);
    slot.job = job;
    job.slot = slot;
    runJob(job).then(resolve, reject).finally(() => {
      slot.job = null;
      // Release extra WebAssembly heaps after a reading pause.
      if (slot !== slots[0] && slot.worker) slot.idleTimer = setTimeout(() => disposeWorker(slot), 120000);
      pump();
    });
  }
}
let cacheWrites = Promise.resolve();

async function initializeSettings() {
  const saved = await browser.storage.sync.get();
  await browser.storage.sync.set(Object.fromEntries(Object.entries(Core.DEFAULTS).filter(([key]) => saved[key] === undefined)));
}
initializeSettings().catch(console.error);
function cancelTab(tabId) {
  sessions.delete(tabId);
  for (const slot of slots) if (slot.job?.tabId === tabId) slot.job.controller.abort();
  for (let i = waiting.length - 1; i >= 0; i--) {
    if (waiting[i].job.tabId === tabId) waiting.splice(i, 1)[0].reject(new Error('Translation cancelled'));
  }
}
browser.tabs.onRemoved.addListener(cancelTab);
browser.tabs.onUpdated.addListener((id, info) => { if (info.status === 'loading') cancelTab(id); });
browser.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id;
  if (message.action === 'beginSession' && tabId != null) {
    cancelTab(tabId);
    sessions.set(tabId, message.session);
    return Promise.resolve({ ok: true });
  }
  if (message.action === 'cancelSession' && tabId != null) {
    if (sessions.get(tabId) === message.session) cancelTab(tabId);
    return Promise.resolve({ ok: true });
  }
  if (message.action === 'captureArea' && sender.frameId === 0 && tabId != null && sessions.get(tabId) === message.session) {
    return captureArea(tabId, message);
  }
  if (['processImage', 'correctText'].includes(message.action) && tabId != null) {
    const job = { ...message, tabId, pageUrl: sender.tab.url, controller: new AbortController(), settings: Core.settings(message.settings) };
    const pending = schedule(job);
    return pending.then(result => ({ ok: true, result }), error => ({ ok: false, error: error.message }));
  }
  return undefined;
});
async function captureArea(tabId, { rect, session }) {
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite) || width < 8 || height < 8) throw new Error('Invalid selection');
  // Firefox captureTab uses document CSS coordinates. Bind the capture to the
  // requesting tab even if the user switches tabs while the popup closes.
  const url = await browser.tabs.captureTab(tabId, { format: 'png', rect, scale: 2 });
  if (sessions.get(tabId) !== session) throw new Error('Selection cancelled');
  return url;
}
function check(job) {
  if (job.controller.signal.aborted || sessions.get(job.tabId) !== job.session) throw new Error(job.fatalError || 'Translation cancelled');
}
function progress(job, message) {
  browser.tabs.sendMessage(job.tabId, { action: 'jobProgress', session: job.session, message }).catch(() => {});
}
function disposeWorker(slot) {
  const old = slot.worker;
  slot.generation++;
  slot.worker = null; slot.language = '';
  if (old) Promise.resolve(old.terminate()).catch(() => {});
}
async function bounded(job, task, ms, label) {
  check(job);
  let timer, onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(new Error(job.fatalError || 'Translation cancelled'));
    job.controller.signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => { job.expired = true; reject(new Error(`${label} timed out. Check your connection and retry.`)); }, ms);
  });
  try { return await Promise.race([Promise.resolve().then(task), cancelled]); }
  finally { clearTimeout(timer); job.controller.signal.removeEventListener('abort', onAbort); }
}
async function getWorker(job) {
  const language = Core.ocrLanguage(job.settings);
  const { slot } = job;
  if (slot.worker && slot.language === language) return slot.worker;
  disposeWorker(slot);
  const generation = slot.generation;
  const owner = () => slot.generation === generation ? slot.job : null;
  const bundled = language.split('+').every(code => ['eng', 'fra', 'ara'].includes(code));
  progress(job, `Loading OCR languages: ${language}${bundled ? '' : ' (first use downloads language data)'}…`);
  const created = await Tesseract.createWorker({
    workerPath: browser.runtime.getURL('libs/worker.min.js'),
    corePath: browser.runtime.getURL('libs/tesseract-core-simd.wasm.js'),
    langPath: bundled ? browser.runtime.getURL('libs/traineddata') : 'https://tessdata.projectnaptha.com/4.0.0', workerBlobURL: false,
    logger: m => { const currentJob = owner(); if (currentJob) progress(currentJob, `${m.status} ${Math.round((m.progress || 0) * 100)}%`); },
    errorHandler: error => { const currentJob = owner(); console.error('[Manga Translator OCR]', error); if (currentJob) { currentJob.fatalError = `OCR failed: ${error.message || error}`; currentJob.controller.abort(); } }
  });
  try { check(job); if (job.expired) throw new Error('OCR initialization timed out'); }
  catch (error) { await created.terminate(); throw error; }
  slot.worker = created;
  await created.loadLanguage(language);
  await created.initialize(language, Tesseract.OEM.LSTM_ONLY);
  await created.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300' });
  check(job);
  if (job.expired || owner() !== job) throw new Error('OCR initialization cancelled');
  slot.language = language;
  return created;
}
async function fetchChecked(job, url, options = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  job.controller.signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, job.settings.apiTimeout * 1000);
  try {
    check(job);
    const response = await fetch(url, { ...options, signal: controller.signal, credentials: 'omit' });
    if (response.status === 429 && options.responseType !== 'blob') {
      throw new Error('Translation limit reached (HTTP 429). Retry later or choose another service in Settings.');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
    return options.responseType === 'blob' ? await response.blob() : await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Request cancelled or timed out');
    throw error;
  } finally { clearTimeout(timer); job.controller.signal.removeEventListener('abort', abort); }
}
async function loadImage(job) {
  const url = new URL(job.url);
  if (!['https:', 'http:', 'data:'].includes(url.protocol) || (url.protocol === 'data:' && !job.url.startsWith('data:image/'))) throw new Error('Unsupported image URL');
  // Some manga CDNs reject downloads without the reader's Referer. Scope this to
  // our own single image request; never change requests made by a website.
  const extensionOrigin = browser.runtime.getURL('');
  const referer = (() => { try { return new URL(job.pageUrl).origin + '/'; } catch { return ''; } })();
  const addReferer = details => {
    if (details.url !== url.href || !details.originUrl?.startsWith(extensionOrigin) || !/^https?:/.test(referer)) return {};
    const headers = (details.requestHeaders || []).filter(h => h.name.toLowerCase() !== 'referer');
    headers.push({ name: 'Referer', value: referer });
    return { requestHeaders: headers };
  };
  if (url.protocol !== 'data:') browser.webRequest.onBeforeSendHeaders.addListener(addReferer, { urls: ['<all_urls>'], types: ['xmlhttprequest'] }, ['blocking', 'requestHeaders']);
  let blob;
  try { blob = await fetchChecked(job, url.href, { responseType: 'blob', cache: 'force-cache' }); }
  finally { if (browser.webRequest.onBeforeSendHeaders.hasListener(addReferer)) browser.webRequest.onBeforeSendHeaders.removeListener(addReferer); }
  if (blob.size > 40 * 1024 * 1024) throw new Error('Image exceeds the 40 MB processing limit');
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width * bitmap.height > 60000000) { bitmap.close(); throw new Error('Image exceeds the 60 megapixel processing limit'); }
  return bitmap;
}
async function readBalloon(job, worker, image) {
  const { data } = await bounded(job, () => worker.recognize(image), 90000, 'Balloon recognition');
  const text = data.text.replace(/\s+/gu, '');
  const glyphs = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) || [];
  const content = text.replace(/[。、！？…「」『』ー・!?]/gu, '');
  if (data.confidence < 52 || new Set(glyphs).size < 2 || glyphs.length < content.length * 0.85) return null;
  if (/^[ーっッァィゥェォュャョ]+/u.test(text) && !/\p{Script=Han}/u.test(text)) return null;
  return { text, confidence: data.confidence };
}

async function recognize(job, bitmap) {
  const w = await bounded(job, () => getWorker(job), 180000, 'OCR initialization');
  const crop = job.crop || (job.manual && bitmap.width < 800 && bitmap.height < 900 ? { x: 0, y: 0, width: bitmap.width, height: bitmap.height } : null);
  const bounds = crop ? { x: Math.max(0, crop.x), y: Math.max(0, crop.y), width: Math.min(crop.width, bitmap.width - crop.x), height: Math.min(crop.height, bitmap.height - crop.y) } : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
  if (!(bounds.width > 0 && bounds.height > 0)) throw new Error('Invalid selected area');
  const vertical = job.settings.sourceLang === 'ja' && job.settings.verticalText;
  const pieces = Core.tiles(bounds.width, bounds.height, vertical ? 2200 : 1600).map(t => ({ ...t, x: t.x + bounds.x, y: t.y + bounds.y }));
  const lines = [];
  for (let i = 0; i < pieces.length; i++) {
    check(job);
    progress(job, `Reading image section ${i + 1}/${pieces.length}…`);
    const tile = pieces[i], scale = Math.min(2, 2000 / Math.max(tile.width, tile.height)), padding = 24;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(tile.width * scale) + padding * 2;
    canvas.height = Math.round(tile.height * scale) + padding * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, tile.x, tile.y, tile.width, tile.height, padding, padding, canvas.width - padding * 2, canvas.height - padding * 2);
    const balloons = [];
    const horizontal = ['en', 'fr'].includes(job.settings.sourceLang);
    const masked = crop ? null : speechMask(canvas, vertical || horizontal ? balloons : null, vertical);
    const enhanced = vertical ? null : strengthenInk(masked || canvas);
    const mode = Tesseract.PSM;
    const passes = vertical ? (crop ? [
      { image: canvas, psm: mode.SINGLE_BLOCK_VERT_TEXT, confidence: 25, vertical: true },
      { image: canvas, psm: mode.SINGLE_BLOCK, confidence: 25 }
    ] : [
      { image: masked, psm: mode.AUTO, confidence: 48, vertical: true },
      { image: canvas, psm: mode.AUTO, confidence: 65, vertical: true }
    ]) : crop ? [
      { image: canvas, psm: mode.SINGLE_BLOCK, confidence: 25 },
      { image: enhanced, psm: mode.SINGLE_BLOCK, confidence: 25 }
    ] : [
      { image: masked, psm: mode.SPARSE_TEXT, confidence: 40 },
      { image: canvas, psm: mode.SPARSE_TEXT, confidence: 65 },
      { image: enhanced, psm: mode.SPARSE_TEXT, confidence: 40, recovery: true }
    ];
    // Read enclosed balloons independently. Whole-page segmentation often
    // treats vertical dialogue as panel borders or combines adjacent bubbles.
    const candidates = [];
    if (vertical && balloons.length) {
      await w.setParameters({ tessedit_pageseg_mode: mode.SINGLE_BLOCK_VERT_TEXT });
      for (const b of balloons.slice(0, 36)) {
        const block = document.createElement('canvas');
        block.width = b.width; block.height = b.height;
        const context = block.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, b.width, b.height);
        context.save(); context.clip(b.path);
        context.drawImage(masked, b.x, b.y, b.width, b.height, 0, 0, b.width, b.height);
        context.restore();
        if (!prepareDialogue(block)) continue;
        if ((b.width < 95 && b.height < 115) || (b.height < 100 && b.width > b.height * 1.65)) continue;
        const bbox = { x0: tile.x + (b.x - padding) / scale, y0: tile.y + (b.y - padding) / scale,
          x1: tile.x + (b.x + b.width - padding) / scale, y1: tile.y + (b.y + b.height - padding) / scale };
        let reading = await readBalloon(job, w, block);
        if (!reading) {
          const aligned = alignDialogue(block);
          if (aligned) {
            reading = await readBalloon(job, w, aligned.image);
            const columns = aligned.columns;
            if (!reading && columns.length >= 2 && columns.length <= 5 && b.width >= 100 && b.height >= 115) {
              const parts = [];
              for (const col of columns) {
                const strip = document.createElement('canvas');
                strip.width = Math.ceil(col.width); strip.height = Math.ceil(col.height);
                strip.getContext('2d').drawImage(aligned.image, -col.x, -col.y);
                const part = await readBalloon(job, w, strip);
                if (part) parts.push(part);
              }
              if (parts.length >= Math.ceil(columns.length * 0.66)) {
                reading = { text: parts.map(p => p.text).join(''), confidence: Math.min(...parts.map(p => p.confidence)) };
              }
            }
          }
        }
        if (!reading) {
          candidates.push({ bbox, contour: b.contour });
          continue;
        }
        const { text, confidence } = reading;
        if (!lines.some(l => l.balloon && Core.overlap(l.bbox, bbox) > 0.4)) {
          lines.push({ text, bbox, confidence, balloon: true, contour: b.contour });
        }
      }
    }
    // A second unmasked scan of dense artwork mainly redetects borders.
    if (vertical && !crop && lines.filter(l => l.balloon && l.bbox.y0 >= tile.y && l.bbox.x0 >= tile.x).length >= 3) passes.pop();
    for (const pass of passes) {
      const data = await bounded(job, async () => {
        await w.setParameters({ tessedit_pageseg_mode: pass.psm });
        return (await w.recognize(pass.image)).data;
      }, 90000, 'Text recognition');
      const sx = (canvas.width - padding * 2) / tile.width, sy = (canvas.height - padding * 2) / tile.height;
      const mapBox = b => ({ x0: Math.max(0, tile.x + (b.x0 - padding) / sx), y0: Math.max(0, tile.y + (b.y0 - padding) / sy), x1: Math.min(bitmap.width, tile.x + (b.x1 - padding) / sx), y1: Math.min(bitmap.height, tile.y + (b.y1 - padding) / sy) });
      for (const line of readableLines(data, canvas, pass.confidence, !!crop, pass.vertical)) {
        if (job.settings.sourceLang === 'ja') {
          line.vertical = !!pass.vertical && line.bbox.y1 - line.bbox.y0 > line.bbox.x1 - line.bbox.x0;
          line.words.sort((a,b) => line.vertical ? a.bbox.y0 - b.bbox.y0 : a.bbox.x0 - b.bbox.x0);
          line.text = line.words.map(w => w.text).join('').replace(/\s+/g, '');
          if (!crop) {
            // Artwork often yields isolated characters, repeated strokes or mixed Latin noise.
            const glyphs = line.text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) || [];
            const letters = line.text.replace(/[。、！？…「」『』ー・!?]/gu, '');
            if (glyphs.length < 2 || glyphs.length < letters.length * 0.85 || new Set(glyphs).size < 2 ||
                line.confidence < (line.vertical ? 55 : 80)) continue;
          }
        }
        const mapped = { ...line, rtl: job.settings.sourceLang === 'ar' || (job.settings.sourceLang === 'auto' && /\p{Script=Arabic}/u.test(line.text)), separator: ['ja', 'zh'].includes(job.settings.sourceLang) ? '' : ' ', bbox: mapBox(line.bbox), words: line.words.map(word => ({ ...word, bbox: mapBox(word.bbox) })) };
        if (vertical && lines.some(l => l.balloon && Core.overlap(l.bbox, mapped.bbox) > 0.45)) continue;
        if (pass.recovery) {
          // Boosted contrast can turn isolated artwork marks into letters. Keep
          // recovered sentence fragments, or independently supported phrases.
          const phrase = line.words.filter(word => /[\p{L}\p{N}]/u.test(word.text)).length >= 2 && line.confidence >= 65;
          const connected = lines.some(other => {
            const a = other.bbox, b = mapped.bbox, h = a.y1 - a.y0, bh = b.y1 - b.y0;
            const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
            const gap = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
            return overlapY > Math.min(h, bh) * 0.5 && Math.max(h, bh) < Math.min(h, bh) * 2.2 && gap < Math.max(h, bh) * 3;
          });
          if (!phrase && !connected) continue;
        }
        lines.push(mapped);
      }
    }
    if (candidates.length) Core.recoverDialogue(lines, candidates);
    // Sparse segmentation may skip a whole horizontal bubble. Retry only
    // uncovered light regions, where a single block is a better assumption.
    if (horizontal) {
      for (const b of balloons.slice(0, 12)) {
        const x = tile.x + (b.x - padding) / scale, y = tile.y + (b.y - padding) / scale;
        const bounds = { x0: x, y0: y, x1: x + b.width / scale, y1: y + b.height / scale };
        if (lines.some(l => Core.overlap(l.bbox, bounds) > 0.25)) continue;
        const block = document.createElement('canvas');
        block.width = b.width; block.height = b.height;
        const ctx = block.getContext('2d');
        ctx.fillStyle = 'white'; ctx.fillRect(0, 0, b.width, b.height);
        ctx.clip(b.path);
        ctx.drawImage(masked, -b.x, -b.y);
        const { data } = await bounded(job, async () => {
          await w.setParameters({ tessedit_pageseg_mode: mode.SINGLE_BLOCK });
          return w.recognize(block);
        }, 90000, 'Bubble recognition');
        for (const line of readableLines(data, block, 70)) {
          if (line.confidence < 70 || line.words.length < 2) continue;
          const box = line.bbox;
          lines.push({ text: line.text, confidence: line.confidence, bbox: {
            x0: x + box.x0 / scale, y0: y + box.y0 / scale, x1: x + box.x1 / scale, y1: y + box.y1 / scale
          } });
        }
      }
    }
    if (masked) masked.width = masked.height = 1;
    if (enhanced) enhanced.width = enhanced.height = 1;
    canvas.width = canvas.height = 1;
  }
  const groups = Core.groupLines(lines, job.settings.sourceLang);
  return vertical && !crop ? Core.dialogueRegions(groups) : groups;
}
async function translate(job, text) {
  const s = job.settings;
  if (s.sourceLang === s.targetLang) return text;
  const service = s.translationAPI, translated = [];
  for (const part of Core.chunks(text, service === 'mymemory' ? 450 : 3000)) {
    check(job);
    let output;
    if (service === 'google') {
      const url = new URL('https://translate.googleapis.com/translate_a/single');
      url.search = new URLSearchParams({ client: 'gtx', sl: s.sourceLang, tl: s.targetLang, dt: 't', q: part });
      const data = await fetchChecked(job, url.href);
      output = Array.isArray(data?.[0]) ? data[0].map(segment => segment?.[0] || '').join('') : '';
    } else if (service === 'mymemory') {
      if (s.sourceLang === 'auto') throw new Error('MyMemory needs a specific source language. Select English, French, Arabic, etc.');
      const url = new URL('https://api.mymemory.translated.net/get');
      url.search = new URLSearchParams({ q: part, langpair: `${s.sourceLang}|${s.targetLang}` });
      const data = await fetchChecked(job, url.href);
      if (Number(data.responseStatus) !== 200 || data.quotaFinished) throw new Error(data.responseDetails || 'MyMemory quota exceeded');
      output = data.responseData?.translatedText;
    } else if (service === 'libretranslate' || service === 'libretranslate-custom') {
      const base = (service === 'libretranslate-custom' ? s.customAPIUrl.trim() : 'https://libretranslate.com').replace(/\/+$/, '');
      if (!base) throw new Error('Set your LibreTranslate server URL in Settings');
      const url = new URL(base + (base.endsWith('/translate') ? '' : '/translate'));
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('LibreTranslate URL must use HTTP or HTTPS');
      const body = { q: part, source: s.sourceLang, target: s.targetLang, format: 'text' };
      if (s.apiKey) {
        if (!await browser.permissions.contains({ data_collection: ['authenticationInfo'] })) throw new Error('Permission to send your API key is disabled. Save your settings in Advanced settings to request permission again, or clear the API key.');
        body.api_key = s.apiKey;
      }
      const data = await fetchChecked(job, url.href, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (data.error) throw new Error(data.error);
      output = data.translatedText;
    } else throw new Error(`Unknown translation service: ${service}`);
    if (typeof output !== 'string' || !output.trim()) throw new Error('Translation service returned no text');
    translated.push(output);
  }
  return translated.join(' ');
}
async function translateRegions(job, regions) {
  const s = job.settings;
  const together = s.translationAPI === 'google' && s.sourceLang === 'ja' && s.targetLang !== 'ja';
  for (let i = 0; i < regions.length;) {
    check(job);
    const group = [regions[i]];
    let bytes = new TextEncoder().encode(group[0].text).length;
    // Stay within a single request so a sentence cannot be split across batches.
    while (together && group.length < 8 && i + group.length < regions.length) {
      const next = regions[i + group.length];
      bytes += 1 + new TextEncoder().encode(next.text).length;
      if (bytes > 1500) break;
      group.push(next);
    }
    progress(job, 'Translating ' + (i + group.length) + '/' + regions.length + ' regions…');
    const output = await translate(job, group.map(r => r.text).join('\n'));
    const parts = output.trim().split(/\r?\n/).map(t => t.trim());
    if (group.length === 1) group[0].translated = output;
    else if (parts.length === group.length && parts.every(Boolean)) {
      group.forEach((region, index) => { region.translated = parts[index]; });
    } else {
      // A service can join sentences or insert extra line breaks. Don't shift
      // the remaining translations onto unrelated speech bubbles.
      for (const region of group) region.translated = await translate(job, region.text);
    }
    i += group.length;
  }
}
async function writeCache(key, result) {
  cacheWrites = cacheWrites.catch(() => {}).then(async () => {
    const { translationCache = {} } = await browser.storage.local.get('translationCache');
    translationCache[key] = { version: 4, timestamp: Date.now(), result };
    const entries = Object.entries(translationCache).filter(([, e]) => e.version === 4 && e.timestamp > Date.now() - 30 * 86400000).sort((a, b) => b[1].timestamp - a[1].timestamp).slice(0, 150);
    await browser.storage.local.set({ translationCache: Object.fromEntries(entries) });
  });
  await cacheWrites;
}
async function runJob(job) {
  check(job);
  let bitmap;
  try {
    if (job.action === 'correctText') {
      const text = Core.cleanText(job.text);
      if (!text || text.length > 1500) throw new Error('Enter between 1 and 1500 characters.');
      const translated = await translate(job, text);
      check(job);
      return { text, translated };
    }
    const key = job.settings.enableCache && !job.crop && !job.url.startsWith('data:') ? Core.cacheKey(job.url, job.settings) : null;
    if (key && !job.force) {
      const { translationCache = {} } = await browser.storage.local.get('translationCache');
      if (Core.cacheValid(translationCache[key], job.settings)) return translationCache[key].result;
    }
    progress(job, 'Loading original image…');
    bitmap = await loadImage(job);
    const regions = await recognize(job, bitmap);
    if (!regions.length && (job.crop || job.manual)) throw new Error('No readable text found in this area. Check the source language and select a larger area.');
    try {
      await translateRegions(job, regions);
    } catch (error) {
      check(job);
      const completed = regions.filter(r => r.translated);
      if (!completed.length) throw error;
      return { width: bitmap.width, height: bitmap.height, regions: completed, error: error.message };
    }
    check(job);
    const result = { width: bitmap.width, height: bitmap.height, regions };
    if (key && regions.length) await writeCache(key, result).catch(console.warn);
    return result;
  } catch (error) {
    if (job.slot && (job.expired || job.controller.signal.aborted || !job.slot.language)) disposeWorker(job.slot);
    throw error;
  } finally { bitmap?.close(); }
}
