const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/core');
const line = (text, x0, y0, x1, y1, confidence = 90) => ({ text, bbox: { x0, y0, x1, y1 }, confidence });

test('OCR text preserves Arabic, French accents, single-letter words and punctuation', () => {
  assert.equal(C.cleanText('  Où est l’élève ?\nأنا هنا!  I am 18. '), 'Où est l’élève ? أنا هنا! I am 18.');
  assert.ok(C.validLine(line('I', 0, 0, 10, 20)));
  assert.ok(C.validLine(line('أنا', 0, 0, 40, 20)));
});
test('French and Arabic select their actual OCR models', () => {
  assert.equal(C.ocrLanguage(C.settings({ sourceLang: 'fr' })), 'fra');
  assert.equal(C.ocrLanguage(C.settings({ sourceLang: 'ar' })), 'ara');
  assert.equal(C.ocrLanguage(C.settings({ sourceLang: 'ja', verticalText: true })), 'jpn_vert+jpn');
});
test('cache separates chapter segments, source/target languages, provider and OCR layout', () => {
  const s = C.settings(), url = 'https://example.com/a/very/long/common/chapter/prefix/001.jpg';
  const key = C.cacheKey(url, s);
  assert.notEqual(key, C.cacheKey(url.replace('001', '002'), s));
  for (const change of [{ sourceLang: 'fr' }, { targetLang: 'fr' }, { translationAPI: 'mymemory' }, { verticalText: false }]) assert.notEqual(key, C.cacheKey(url, { ...s, ...change }));
  assert.doesNotThrow(() => C.cacheKey('https://example.com/漫画.png', s));
});
test('obsolete, expired and empty OCR results cannot be reused', () => {
  const s = C.settings({ cacheExpiry: 1 }), now = Date.now();
  assert.equal(C.cacheValid({ translated: 'old result' }, s), false);
  assert.equal(C.cacheValid({ version: 3, timestamp: now, result: { regions: [{}] } }, s), false);
  assert.equal(C.cacheValid({ version: 4, timestamp: now - 2 * 86400000, result: { regions: [{}] } }, s), false);
  assert.equal(C.cacheValid({ version: 4, timestamp: now, result: { regions: [] } }, s), false);
  assert.equal(C.cacheValid({ version: 4, timestamp: now, result: { regions: [{}] } }, s), true);
});
test('two detection passes retain unique text and deduplicate overlapping lines', () => {
  const lines = C.mergeLines([line('HELLO', 10, 10, 80, 30, 95), line('HELLO', 11, 11, 81, 31, 60), line('WORLD', 200, 100, 280, 120)]);
  assert.equal(lines.length, 2); assert.equal(lines[0].confidence, 95);
});
test('nearby lines form a speech region without merging separate balloons', () => {
  const groups = C.groupLines([line("HE’S ACTUALLY BENNY’S", 50, 100, 350, 130), line('GREAT-GRANDSON?', 80, 140, 320, 170), line('WAIT!', 500, 100, 600, 130), line('REALLY?', 70, 400, 200, 430)]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].text, 'HE’S ACTUALLY BENNY’S GREAT-GRANDSON?');
  assert.deepEqual(groups[0].bbox, { x0: 50, y0: 100, x1: 350, y1: 170 });
});
test('a high-confidence partial line cannot erase a lower-confidence complete line', () => {
  const merged = C.mergeLines([line("HE'S ACTUALLY BENNY'S", 50, 100, 350, 130, 87), line("HE'S ACTUALLY", 50, 100, 250, 130, 94)]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, "HE'S ACTUALLY BENNY'S");
});
test('complementary OCR passes keep words found at either end of a line', () => {
  const words = [line('Hello', 10, 10, 70, 30), line('my', 80, 10, 110, 30), line('name', 120, 10, 180, 30), line('is', 190, 10, 210, 30, 20), line('Alice.', 220, 10, 290, 30, 30)];
  const prefix = { ...line('Hello my name', 10, 10, 180, 30), words: words.slice(0, 3) };
  const suffix = { ...line('my name is Alice.', 80, 10, 290, 30, 65), words: words.slice(1) };
  const merged = C.mergeLines([prefix, suffix]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'Hello my name is Alice.');
});
test('overlapping tiles cover a long Webtoon strip without shrinking it', () => {
  const tiles = C.tiles(800, 15000);
  assert.equal(tiles[0].y, 0);
  assert.equal(tiles.at(-1).y + tiles.at(-1).height, 15000);
  for (let i = 1; i < tiles.length; i++) assert.ok(tiles[i].y < tiles[i - 1].y + tiles[i - 1].height);
  assert.ok(tiles.every(t => t.width === 800 && t.height <= 1600));
});
test('translation chunks respect UTF-8 byte limits without dropping punctuation or splitting Unicode', () => {
  const input = 'أين أنت؟ Bonjour, ça va! 漫画 😀 '.repeat(30);
  const chunks = C.chunks(input, 450);
  assert.equal(chunks.join(''), input);
  assert.ok(chunks.every(c => Buffer.byteLength(c) <= 450));
});

test('Japanese columns read right to left and retain page coordinates', () => {
  const column = (...args) => ({ ...line(...args), vertical: true });
  const groups = C.groupLines([column('です', 30, 10, 50, 65), column('今日', 60, 15, 80, 70), column('別', 10, 140, 30, 165)], 'ja');
  assert.deepEqual(groups.map(g => g.text), ['今日です', '別']);
  assert.deepEqual(groups[0].bbox, { x0: 30, y0: 10, x1: 80, y1: 70 });
});

test('independent balloons do not merge with neighboring dialogue', () => {
  const first = { ...line('会話', 10, 10, 100, 90), balloon: true };
  const second = { ...line('返事', 10, 100, 100, 180), balloon: true };
  assert.equal(C.groupLines([first, second], 'ja').length, 2);
});
test('deduplication keeps overlapping column glyphs in top-to-bottom order', () => {
  const words = [line('日', 22, 10, 40, 30), line('本', 20, 32, 40, 52)];
  const column = { ...line('日本', 20, 10, 40, 52), vertical: true, separator: '', words };
  assert.equal(C.mergeLines([column, column])[0].text, '日本');
});

test('dialogue keeps intact balloons, excludes duplicates and reads right to left', () => {
  const group = (x,y,balloon=true) => ({text:'日本語',bbox:{x0:x,x1:x+100,y0:y,y1:y+90},lines:[{balloon}]});
  const a=group(5,10),b=group(140,25), c=group(8,150);
  assert.deepEqual(C.dialogueRegions([a,c,b,group(20,12,false)]),[b,a,c]);
});

test('lettering bounds stay inside the narrow waist of a double balloon', () => {
  const outline=[[10,0],[10,25],[30,50],[10,75],[10,100],[90,100],[90,75],[70,50],[90,25],[90,0]];
  const fit=C.letteringBounds(outline);
  assert.ok(fit.left>=30 && fit.left+fit.width<=70);
  assert.ok(fit.height>50);
});

test('fallback columns reuse the complete speech bubble contour in reading order', () => {
  const columns = [{...line('今日',65,20,85,88),vertical:true},{...line('です',24,18,41,70),vertical:true}];
  const outside = line('外側',150,10,205,40);
  const candidate = {bbox:{x0:0,y0:0,x1:100,y1:100},contour:[[0,0],[0,100],[100,100],[100,0]]};
  const lines=[...columns,outside];
  C.recoverDialogue(lines,[candidate]);
  assert.equal(lines.length,2);
  assert.equal(lines[1].text,'今日です');
  assert.equal(lines[1].contour,candidate.contour);
  assert.equal(lines[0],outside);
  const tiny=[columns[0]];
  C.recoverDialogue(tiny,[candidate]);
  assert.equal(tiny[0],columns[0]);
});

test('auto-translate settings follow the exact website without saving chapter paths', () => {
  assert.equal(C.siteKey('https://example.org/episode/12?private=1'), 'autoSite:https://example.org');
  assert.equal(C.siteKey('https://example.org:443/episode/13'), C.siteKey('https://example.org/'));
  for (const url of ['http://example.org', 'https://example.org:8080', 'https://sub.example.org']) {
    assert.notEqual(C.siteKey(url), C.siteKey('https://example.org'));
  }
  for (const url of ['about:config', 'file:///test', 'moz-extension://id/popup.html', undefined]) {
    assert.equal(C.siteKey(url), null);
  }
});
