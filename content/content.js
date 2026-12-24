(() => {
  'use strict';
  if (globalThis.__mangaTranslatorInstalled) return;
  globalThis.__mangaTranslatorInstalled = true;
  const C = MangaCore;
  let settings = C.settings(), active = false, processing = false, session = '', original = false;
  let entries = new Map(), pending = [], running = 0, message = '', lastError = '';
  let observer, mutations, resize, timer, scanTimer, frame, selection;
  const host = document.createElement('div');
  host.id = 'manga-translator-root';
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host{font-family:Arial,Tahoma,sans-serif}
    .layer{position:absolute;pointer-events:none;overflow:hidden}
    .box{position:absolute;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;padding:3px;border-radius:3px;pointer-events:auto;overflow:hidden;}
    .text{width:100%;white-space:normal;overflow-wrap:break-word;line-height:1.15;font-weight:600;unicode-bidi:plaintext}
    .box.dialogue{background:none!important;overflow:visible;padding:0}
    .dialogue::before{content:"";position:absolute;inset:0;background:var(--paper);clip-path:var(--outline)}
    .dialogue .text{position:relative;width:80%;text-wrap:balance;line-height:1.08;overflow-wrap:anywhere}
    .box .text[dir=rtl]{overflow-wrap:normal;word-break:normal;hyphens:none;line-height:1.23;unicode-bidi:isolate}
    .reading-copy{position:fixed;box-sizing:border-box;max-height:45vh;overflow:auto;pointer-events:auto;border-radius:8px;padding:12px 14px;background:white;color:#171717;box-shadow:0 3px 18px #0005;font:17px/1.45 system-ui,sans-serif;z-index:5;white-space:pre-wrap;overflow-wrap:anywhere}
    .reading-copy button{display:block;margin:10px 0 0;border:none;background:#eaf1ff;color:#154493;font:600 13px system-ui;padding:7px 10px;border-radius:5px;cursor:pointer}
    .image-tools{position:absolute;display:flex;gap:5px;z-index:2;pointer-events:auto}
    .image-tools button{width:30px;height:30px;padding:0;border:0;border-radius:50%;background:#fffffff2;color:#1a73e8;font:700 12px/1 system-ui,sans-serif;cursor:pointer;box-shadow:0 1px 3px #0004}
    .image-tools button:hover{background:#1a73e8;color:white}.image-tools button:focus-visible{outline:2px solid #1a73e8;outline-offset:2px}
    .reader-panel{box-sizing:border-box;height:100%;padding:44px 18px 18px;background:#fff;color:#202124;overflow:auto;pointer-events:auto;font:16px/1.6 system-ui,Tahoma,sans-serif}
    .reader-panel p{margin:0 0 12px;unicode-bidi:plaintext}.reader-panel details{font-size:12px;color:#5f6368;margin-bottom:16px}.reader-panel summary{cursor:pointer}.reader-panel .heading{font-size:12px;color:#5f6368;margin-bottom:18px}
    @media(prefers-color-scheme:dark){.reader-panel{background:#1f1f23;color:#e8eaed}.reader-panel details,.reader-panel .heading{color:#9aa0a6}.image-tools button{background:#1f1f23;color:#8ab4f8}}
    .box:hover{opacity:.16}.box:focus{opacity:1;outline:2px solid #3478ef;overflow:auto}
    .badge{position:fixed;bottom:12px;left:12px;max-width:380px;padding:9px 12px;background:#17212f;color:white;font:13px/1.4 Arial,sans-serif;border-radius:6px;box-shadow:0 2px 10px #0003;pointer-events:none}
    .select{position:fixed;inset:0;cursor:crosshair;pointer-events:auto;background:#0002;touch-action:none;z-index:10}
    .rect{position:absolute;border:2px solid #2684ff;background:#2684ff22;pointer-events:none}
    @media print{.badge{display:none}}
  </style>`;
  const badge = document.createElement('div'); badge.className = 'badge'; badge.hidden = true; shadow.append(badge);
  function stats() {
    const images = [...entries.values()].filter(e => !e.canvas || visiblePage(e.img));
    const count = status => images.filter(e => e.status === status).length;
    return { total: images.length, processed: count('done'), skipped: count('empty'), failed: count('error') };
  }
  const snapshot = () => ({ isActive: active, isProcessing: processing, inFlight: running, showingOriginal: original, hasTranslations: [...entries.values()].some(e => e.result?.regions.length), stats: stats(), message, error: lastError });
  function report(text) {
    if (text) message = text;
    badge.hidden = !active;
    badge.textContent = message;
    browser.runtime.sendMessage({ action: 'updatePopup', ...snapshot() }).catch(() => {});
  }
  function imageURL(img) {
    // Webtoon keeps the full chapter URLs in data-url while src is a 1px placeholder.
    const lazy = img.getAttribute('data-url') || img.getAttribute('data-src') || img.getAttribute('data-lazy-src');
    const src = lazy || img.currentSrc || img.src;
    try { return src ? new URL(src, document.baseURI).href : ''; } catch { return ''; }
  }
  const jumpReader = location.hostname === 'shonenjumpplus.com' && location.pathname.startsWith('/episode/');
  function visiblePage(img) {
    const r = img.getBoundingClientRect();
    return r.right > 1 && r.left < innerWidth - 1 && r.bottom > 0 && r.top < innerHeight && r.width > 0 && r.height > 0;
  }
  function updateQueue() {
    if (!active) return;
    const planned = C.planImageQueue([...entries.values()].filter(e => e.img.isConnected && !e.manual && (!e.canvas || visiblePage(e.img))).map(entry => ({ entry, rect: entry.img.getBoundingClientRect() })), innerHeight);
    const rank = new Map(planned.map(({ entry }, index) => [entry, index]));
    // Drop automatic work left behind by a jump, but retain explicit retries
    // and selections. An already running image is allowed to finish.
    pending = pending.filter(task => {
      const valid = task.entry.img.isConnected && task.src === task.entry.src && task.session === session;
      if (valid && (task.force || rank.has(task.entry))) return true;
      if (task.entry.status === 'queued' && task.src === task.entry.src && task.session === session) task.entry.status = 'idle';
      return false;
    });
    for (const { entry } of planned) enqueue(entry);
    pending.sort((a, b) => Number(b.force) - Number(a.force) || (rank.get(a.entry) ?? Infinity) - (rank.get(b.entry) ?? Infinity));
  }
  function discover() {
    if (!active) return;
    const chapter = document.querySelector('#_imageList');
    const images = jumpReader ? document.querySelectorAll('canvas.js-page-image') : (chapter || document).querySelectorAll('img');
    for (const img of images) {
      const canvas = img.tagName === 'CANVAS';
      const src = canvas ? 'canvas:' + img.width + 'x' + img.height : imageURL(img), rect = img.getBoundingClientRect();
      const width = Math.max(img.naturalWidth || 0, rect.width), height = Math.max(img.naturalHeight || 0, rect.height);
      if ((canvas && (!img.width || !img.height)) || !src || width < 100 || height < 70 || width * height < settings.minImageSize || getComputedStyle(img).display === 'none') continue;
      let entry = entries.get(img);
      if (!entry) {
        entry = { img, src, canvas, status: 'idle', layer: null, result: null };
        entries.set(img, entry); createControls(entry); observer.observe(img); resize.observe(img);
      } else if (entry.src !== src) {
        entry.src = src; entry.status = 'idle'; entry.result = null; entry.layer?.remove(); entry.layer = null;
      }
    }
    for (const [img, entry] of entries) if (!img.isConnected || (entry.manual && !entry.anchor.isConnected)) {
      if (entry.manual) img.remove();
      observer.unobserve(img); resize.unobserve(img); entry.layer?.remove(); entry.controls?.remove(); entries.delete(img);
    }
    updateQueue(); report();
  }
  function enqueue(entry, force = false, crop = null) {
    if (!active || (['queued', 'working'].includes(entry.status)) || (!force && entry.status !== 'idle')) return;
    entry.status = 'queued';
    pending.push({ entry, force, crop, src: entry.src, session });
    // Batch discovery before starting, so an earlier DOM image cannot beat the
    // image currently on screen merely because it was discovered first.
    queueMicrotask(() => void drain());
  }
  async function drain() {
    if (!active || !pending.length || running >= settings.ocrWorkers) return;
    if (!running) lastError = '';
    running++;
    const runSession = session;
    try {
      while (active && runSession === session) {
        updateQueue();
        if (!pending.length) break;
        const task = pending.shift(), { entry } = task;
        if (!entry.img.isConnected || task.src !== entry.src || task.session !== session) continue;
        processing = true; entry.status = 'working';
        report('Reading image…');
        try {
          let url = task.src;
          if (entry.canvas) {
            url = entry.img.toDataURL('image/png');
          } else if (url.startsWith('blob:')) {
            const canvas = document.createElement('canvas');
            canvas.width = entry.img.naturalWidth; canvas.height = entry.img.naturalHeight;
            canvas.getContext('2d').drawImage(entry.img, 0, 0);
            url = canvas.toDataURL('image/png');
          }
          const response = await browser.runtime.sendMessage({ action: 'processImage', session: runSession, url, settings, force: task.force, crop: task.crop, manual: entry.manual });
          if (!active || session !== runSession || entry.src !== task.src || !entries.has(entry.img)) continue;
          if (!response?.ok) throw new Error(response?.error || 'Extension background did not respond');
          let result = response.result;
          if (task.crop && entry.result) result = { ...result, regions: [...entry.result.regions.filter(r => C.overlap(r.bbox, { x0: task.crop.x, y0: task.crop.y, x1: task.crop.x + task.crop.width, y1: task.crop.y + task.crop.height }) < 0.2), ...result.regions] };
          entry.result = result; entry.status = result.regions.length ? 'done' : 'empty'; entry.error = '';
          if (result.error) {
            entry.status = 'error'; entry.error = lastError = result.error;
          } else if (entry.manual) entry.src = '';
          render(entry);
        } catch (error) {
          if (!active || session !== runSession || entry.src !== task.src || !entries.has(entry.img)) continue;
          entry.status = 'error'; entry.error = error.message; lastError = error.message;
          report(error.message);
        }
      }
    } finally {
      if (runSession === session) running--;
      if (runSession === session && !running) {
        processing = false;
        const s = stats();
        report(lastError || `${s.processed}/${s.total} images translated${s.skipped ? ` · ${s.skipped} without detected text` : ''}${s.failed ? ` · ${s.failed} need retry` : ''}. Scroll to read more.`);
      }
      if (active && pending.length) void drain();
    }
  }
  function render(entry) {
    if (entry.layer?.contains(shadow.activeElement)) shadow.activeElement.blur();
    entry.layer?.remove();
    if (!entry.result.regions.length) { entry.layer = null; return; }
    const layer = document.createElement('div'); layer.className = 'layer';
    entry.layer = layer;
    if (settings.displayMode === 'panel') {
      const panel = document.createElement('section'); panel.className = 'reader-panel';
      const heading = document.createElement('div'); heading.className = 'heading'; heading.textContent = 'Translation'; panel.append(heading);
      for (const region of entry.result.regions) {
        const text = document.createElement('p'); text.textContent = region.translated; text.lang = settings.targetLang; text.dir = ['ar', 'he', 'fa', 'ur'].includes(settings.targetLang) ? 'rtl' : 'ltr';
        const source = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = 'Original text';
        const originalText = document.createElement('p'); originalText.textContent = region.text; originalText.dir = 'auto'; source.append(summary, originalText); panel.append(text, source);
      }
      layer.append(panel); shadow.append(layer); layoutEntry(entry); return;
    }
    for (const region of entry.result.regions) {
      const box = document.createElement('div'); box.className = 'box'; box.tabIndex = 0;
      const contour = region.lines?.[0]?.contour;
      if (contour?.length > 3) {
        box.classList.add('dialogue');
        box._bounds = C.letteringBounds(contour);
        box.style.setProperty('--outline', 'polygon(' + contour.map(([x,y]) => x + '% ' + y + '%').join(',') + ')');
      }
      box.title = region.text; box.setAttribute('aria-label', `${region.translated} — ${region.text}`);
      const text = document.createElement('div'); text.className = 'text';
      text.textContent = region.translated; text.lang = settings.targetLang;
      text.dir = ['ar', 'he', 'fa', 'ur'].includes(settings.targetLang) ? 'rtl' : 'ltr';
      box.append(text); layer.append(box); box._region = region;
      box.onfocus = () => {
        const copy = document.createElement('div');
        copy.className = 'reading-copy'; copy.dir = text.dir; copy.lang = text.lang;
        const enlarged = document.createElement('div');
        enlarged.textContent = region.translated;
        const correct = document.createElement('button');
        correct.type = 'button'; correct.textContent = 'Correct original text';
        correct.onclick = async event => {
          event.stopPropagation();
          if (!event.isTrusted || correct.disabled) return;
          const input = window.prompt('Correct the source text. Translate this bubble again?', region.text);
          if (!input?.trim() || !box.isConnected) return;
          correct.disabled = true; correct.textContent = 'Translating…';
          try {
            const reply = await browser.runtime.sendMessage({ action: 'correctText', session, settings, text: input });
            if (!box.isConnected) return;
            if (!reply?.ok) throw new Error(reply?.error || 'Could not translate this correction');
            Object.assign(region, reply.result);
            render(entry);
          } catch (error) {
            if (box.isConnected) report(error.message);
          } finally { correct.disabled = false; correct.textContent = 'Correct original text'; }
        };
        copy.append(enlarged, correct);
        const bounds = box.getBoundingClientRect();
        const width = Math.min(310, innerWidth - 24);
        copy.style.width = width + 'px';
        copy.style.left = Math.max(12, Math.min(innerWidth - width - 12, bounds.left + bounds.width / 2 - width / 2)) + 'px';
        shadow.append(copy);
        copy.style.top = Math.max(8, bounds.bottom + 8 + copy.offsetHeight < innerHeight ? bounds.bottom + 8 : bounds.top - copy.offsetHeight - 8) + 'px';
        copy.onpointerdown = e => e.preventDefault();
        copy.onclick = () => box.blur();
        box.onblur = event => { if (!copy.contains(event.relatedTarget)) copy.remove(); };
        copy.onfocusout = event => { if (!copy.contains(event.relatedTarget)) copy.remove(); };
        copy.onkeydown = event => { if (event.key === 'Escape') { copy.remove(); box.blur(); } };
      };
      box.onkeydown = e => {
        if (e.key === 'Escape') box.blur();
        if (e.key === 'Enter') {
          const button = shadow.querySelector('.reading-copy button');
          if (button) { e.preventDefault(); button.focus(); }
        }
      };
    }
    shadow.append(layer); layoutEntry(entry);
  }
  function createControls(entry) {
    const controls = document.createElement('div'); controls.className = 'image-tools';
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = '文A'; toggle.title = 'Translate this image / show original'; toggle.setAttribute('aria-label', toggle.title);
    toggle.onclick = () => { if (entry.result?.regions.length) { entry.hidden = !entry.hidden; layoutEntry(entry); } else enqueue(entry, true); };
    const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '↻'; retry.title = 'Read and translate this image again'; retry.setAttribute('aria-label', retry.title);
    retry.onclick = () => { entry.hidden = false; enqueue(entry, true); };
    controls.append(toggle, retry); shadow.append(controls); entry.controls = controls; layoutEntry(entry);
  }
  function layoutEntry(entry) {
    if (entry.manual) {
      const a = entry.anchor.getBoundingClientRect();
      Object.assign(entry.img.style, { left: (a.left + entry.dx) + 'px', top: (a.top + entry.dy) + 'px', width: entry.width + 'px', height: entry.height + 'px' });
    }
    const r = entry.img.getBoundingClientRect(), result = entry.result, layer = entry.layer;
    const invisible = !active || (entry.canvas && !visiblePage(entry.img)) || r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight;
    if (entry.controls) {
      Object.assign(entry.controls.style, { display: invisible ? 'none' : 'flex', left: `${r.left + 8}px`, top: `${r.top + 8}px` });
      entry.controls.firstChild.textContent = ['working', 'queued'].includes(entry.status) ? '…' : entry.status === 'error' ? '!' : entry.result?.regions.length && !entry.hidden && !original ? '✓' : '文A';
    }
    if (!layer || !result) return;
    layer.style.display = original || entry.hidden || invisible ? 'none' : 'block';
    Object.assign(layer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    if (settings.displayMode === 'panel') return;
    if (layer.style.display === 'none' && layer.contains(shadow.activeElement)) shadow.activeElement.blur();
    if (layer._width === r.width && layer._height === r.height && !original && !entry.hidden) return;
    if (layer.style.display === 'none') return;
    layer._width = r.width; layer._height = r.height;
    const sx = r.width / result.width, sy = r.height / result.height;
    for (const box of layer.children) {
      const dialogue = box.classList.contains('dialogue');
      const b = box._region.bbox, pad = dialogue ? 0 : 5;
      const x = Math.max(0, b.x0 * sx - pad), y = Math.max(0, b.y0 * sy - pad);
      const width = Math.min(r.width - x, (b.x1 - b.x0) * sx + pad * 2), height = Math.min(r.height - y, (b.y1 - b.y0) * sy + pad * 2);
      const hex = /^#[0-9a-f]{6}$/i.test(settings.overlayBgColor) ? settings.overlayBgColor : '#ffffff';
      const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
      Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, background: `rgba(${rgb},${settings.overlayOpacity})`, color: settings.textColor, fontFamily: settings.fontFamily, outline: settings.showBoundingBoxes ? '2px solid #2684ff' : '' });
      box.style.setProperty('--paper', 'rgba(' + rgb + ',' + settings.overlayOpacity + ')');
      const text = box.firstElementChild;
      if (dialogue) {
        const fit = box._bounds;
        Object.assign(text.style, {
          position: 'absolute', left: fit.left + '%', width: fit.width + '%',
          top: (fit.top + fit.height / 2) + '%', transform: 'translateY(-50%)'
        });
      }
      let size = Math.min(settings.fontSize, Math.max(12, height * 0.65));
      text.style.fontSize = `${size}px`;
      // scrollWidth/clientWidth are rounded integers. Comparing them with a
      // fractional CSS width can shrink perfectly fitting text down to 9px.
      text.style.maxHeight = ''; text.style.overflow = '';
      const available = dialogue ? height * box._bounds.height / 100 : box.clientHeight - 5;
      const rtl = text.dir === 'rtl';
      const minimum = rtl || dialogue ? 8 : 9;
      while (size > minimum && (text.scrollHeight > available || text.scrollWidth > text.clientWidth + 1)) {
        size = Math.max(minimum, size - (rtl ? 0.5 : 1));
        text.style.fontSize = size + 'px';
      }
      // A very narrow OCR fragment may not fit even one Arabic word.
      // Keep the word intact and let the reader open the full copy.
      if (rtl && text.scrollWidth > text.clientWidth + 1) {
        text.style.textOverflow = 'ellipsis';
        text.style.overflow = 'hidden';
      }
      if (text.scrollHeight > available) {
        text.style.maxHeight = Math.max(1, available) + 'px';
        text.style.overflow = 'auto';
      }
    }
  }
  function layout() { frame = null; for (const e of entries.values()) layoutEntry(e); updateQueue(); }
  function scheduleLayout() { if (!frame) frame = requestAnimationFrame(layout); }
  function scheduleScan() { clearTimeout(scanTimer); scanTimer = setTimeout(discover, 150); }
  async function start(input) {
    stop(); settings = C.settings(input); active = true; original = false; lastError = '';
    session = `${Date.now()}-${Math.random()}`;
    const thisSession = session;
    document.documentElement.append(host);
    await browser.runtime.sendMessage({ action: 'beginSession', session });
    if (!active || thisSession !== session) return;
    observer = new IntersectionObserver(scheduleLayout, { rootMargin: '800px 0px' });
    resize = new ResizeObserver(scheduleLayout);
    mutations = new MutationObserver(scheduleScan);
    mutations.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'data-src', 'data-url', 'data-lazy-src'] });
    document.addEventListener('load', scheduleScan, true);
    window.addEventListener('scroll', scheduleLayout, true); window.addEventListener('resize', scheduleLayout);
    timer = setInterval(scheduleLayout, 750);
    if (jumpReader) document.addEventListener('transitionend', scheduleLayout, true);
    discover();
    if (!entries.size) report('No images found. Use Select image or area to highlight text.');
  }
  function stop() {
    const old = session;
    active = false; processing = false; running = 0; session = ''; pending = []; lastError = '';
    observer?.disconnect(); mutations?.disconnect(); resize?.disconnect();
    document.removeEventListener('transitionend', scheduleLayout, true);
    clearInterval(timer); clearTimeout(scanTimer); cancelAnimationFrame(frame); frame = null;
    document.removeEventListener('load', scheduleScan, true);
    window.removeEventListener('scroll', scheduleLayout, true); window.removeEventListener('resize', scheduleLayout);
    closeSelection();
    shadow.querySelector('.reading-copy')?.remove();
    for (const e of entries.values()) { e.layer?.remove(); e.controls?.remove(); if (e.manual) e.img.remove(); }
    entries = new Map(); host.remove();
    if (old) browser.runtime.sendMessage({ action: 'cancelSession', session: old }).catch(() => {});
    report('Inactive');
  }
  function closeSelection() { selection?.remove(); selection = null; window.removeEventListener('keydown', cancelSelection); }
  function cancelSelection(e) { if (e.key === 'Escape') { closeSelection(); report('Area selection cancelled.'); } }
  async function captureSelection(left, top, width, height, token) {
    const rect = { x: Math.round(left + scrollX), y: Math.round(top + scrollY), width: Math.round(width), height: Math.round(height) };
    const anchor = document.elementsFromPoint(left + width / 2, top + height / 2).find(el => el !== host) || document.documentElement;
    const bounds = anchor.getBoundingClientRect();
    const img = document.createElement('div');
    img.style.cssText = 'position:absolute;pointer-events:none';
    shadow.append(img);
    const entry = { img, manual: true, status: 'capturing', anchor, dx: left - bounds.left, dy: top - bounds.top, width, height };
    entries.set(img, entry);
    try {
      host.style.visibility = 'hidden';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (session !== token || !entries.has(img)) return;
      entry.src = await browser.runtime.sendMessage({ action: 'captureArea', session, rect });
      if (session !== token || !entries.has(img)) return;
      if (!entry.src) throw new Error('Could not capture this area.');
      entry.status = 'idle';
      enqueue(entry, true);
    } catch (error) {
      entries.delete(img); img.remove();
      if (session === token) { lastError = error.message; report(lastError); }
    } finally { host.style.visibility = ''; }
  }
  function selectArea() {
    if (!active) throw new Error('Activate translation first');
    closeSelection();
    selection = document.createElement('div'); selection.className = 'select';
    const rect = document.createElement('div'); rect.className = 'rect'; selection.append(rect); shadow.append(selection);
    report('Drag over any visible image or bubble. Press Escape to cancel.');
    let point, entry;
    selection.onpointerdown = e => {
      if (!e.isTrusted || e.button !== 0 || point || !e.isPrimary) return;
      entry = document.elementsFromPoint(e.clientX, e.clientY).map(el => entries.get(el)).find(Boolean);
      point = { x: e.clientX, y: e.clientY }; selection.setPointerCapture(e.pointerId);
    };
    selection.onpointermove = e => { if (point) Object.assign(rect.style, { left: `${Math.min(point.x, e.clientX)}px`, top: `${Math.min(point.y, e.clientY)}px`, width: `${Math.abs(e.clientX - point.x)}px`, height: `${Math.abs(e.clientY - point.y)}px` }); };
    selection.onpointercancel = () => { closeSelection(); report('Area selection cancelled.'); };
    selection.onpointerup = e => {
      if (!point || !e.isTrusted || !e.isPrimary) return;
      const left = Math.max(0, Math.min(point.x, e.clientX)), top = Math.max(0, Math.min(point.y, e.clientY));
      const width = Math.min(innerWidth, Math.max(point.x, e.clientX)) - left;
      const height = Math.min(innerHeight, Math.max(point.y, e.clientY)) - top;
      closeSelection();
      if (width < 8 || height < 8) { report('Select a larger area.'); return; }
      original = false;
      const bounds = entry?.img.getBoundingClientRect();
      if (!entry || entry.manual || left < bounds.left || top < bounds.top || left + width > bounds.right || top + height > bounds.bottom ||
          ['queued','working','error'].includes(entry.status) || !(entry.img.naturalWidth || entry.canvas)) {
        void captureSelection(left, top, width, height, session);
        return;
      }
      entry.hidden = false;
      const r = bounds;
      const nw = entry.result?.width || entry.img.naturalWidth || entry.img.width, nh = entry.result?.height || entry.img.naturalHeight || entry.img.height;
      const x0 = Math.max(r.left, Math.min(point.x, e.clientX)), y0 = Math.max(r.top, Math.min(point.y, e.clientY));
      const x1 = Math.min(r.right, Math.max(point.x, e.clientX)), y1 = Math.min(r.bottom, Math.max(point.y, e.clientY));
      if (x1 - x0 < 8 || y1 - y0 < 8 || !nw || !nh) { report('Select a larger area on a loaded image.'); return; }
      enqueue(entry, true, { x: (x0 - r.left) * nw / r.width, y: (y0 - r.top) * nh / r.height, width: (x1 - x0) * nw / r.width, height: (y1 - y0) * nh / r.height });
    };
    window.addEventListener('keydown', cancelSelection);
  }
  browser.runtime.onMessage.addListener(msg => {
    switch (msg.action) {
      case 'ping': return Promise.resolve({ status: 'ready' });
      case 'getState': return Promise.resolve(snapshot());
      case 'startTranslation': void start(msg.settings).catch(e => { stop(); lastError = e.message; report(e.message); }); return Promise.resolve({ success: true });
      case 'stopTranslation': stop(); return Promise.resolve({ success: true });
      case 'toggleView': original = !original; layout(); report(); return Promise.resolve(snapshot());
      case 'retryFailed': for (const e of entries.values()) if (e.status === 'error') enqueue(e, true); return Promise.resolve({ success: true });
      case 'selectArea': selectArea(); return Promise.resolve({ success: true });
      case 'updateSettings': if (active) void start({ ...settings, ...msg }); return Promise.resolve({ success: true });
      case 'jobProgress': if (msg.session === session && active) report(msg.message); return undefined;
      default: return undefined;
    }
  });
  const siteKey = C.siteKey(location.href);
  let siteOverride, revision = 0, suspended = false;
  async function restoreAuto() {
    const request = ++revision;
    const [input, local] = await Promise.all([
      browser.storage.sync.get(), siteKey ? browser.storage.local.get(siteKey) : {}
    ]);
    if (suspended || request !== revision) return;
    siteOverride = local[siteKey];
    if (!active && (siteOverride ?? input.autoTranslate)) await start(input);
  }
  browser.storage.onChanged.addListener((changes, area) => {
    const siteChanged = area === 'local' && siteKey && changes[siteKey];
    if (suspended || (area !== 'sync' && !siteChanged)) return;
    if (siteChanged) siteOverride = siteChanged.newValue;
    void browser.storage.sync.get().then(input => {
      if (suspended) return;
      const next = C.settings(input);
      if (siteChanged || (changes.autoTranslate && siteOverride === undefined)) {
        if (!(siteOverride ?? next.autoTranslate)) return stop();
        if (!active) return start(next);
      }
      if (active && (C.cacheKey('', settings) !== C.cacheKey('', next) || settings.minImageSize !== next.minImageSize || settings.ocrWorkers !== next.ocrWorkers)) return start(next);
      settings = next;
      if (active) { for (const e of entries.values()) if (e.result) render(e); report(); }

    }).catch(console.error);
  });
  void restoreAuto().catch(console.error);
  window.addEventListener('pagehide', () => { suspended = true; revision++; stop(); });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { suspended = false; void restoreAuto().catch(console.error); }
  });
})();
