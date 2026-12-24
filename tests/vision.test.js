const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../background/vision.js'), 'utf8'), context);
const word = (text, confidence, x0, x1, y0 = 40, y1 = 65) => ({ text, confidence, bbox: { x0, x1, y0, y1 } });
function read(words, confidence = 60) {
  const pixels = new Uint8ClampedArray(800 * 200 * 4).fill(255);
  const source = { width: 800, height: 200, getContext: () => ({ getImageData: () => ({ data: pixels }) }) };
  return context.readableLines({ lines: [{ text: words.map(w => w.text).join(' '), words, confidence }] }, source, 65);
}
test('low-confidence sentence endings and names survive when the line supports them', () => {
  const lines = read([word('Hello', 94, 10, 80), word('my', 90, 90, 120), word('name', 93, 130, 200), word('is', 12, 210, 235), word('Amine.', 18, 245, 330)]);
  assert.equal(lines[0].text, 'Hello my name is Amine.');
});
test('a low-confidence middle word is retained rather than silently shortening the sentence', () => {
  const lines = read([word('Where', 90, 10, 90), word('is', 10, 100, 125), word('my', 85, 135, 170), word('brother?', 92, 180, 280)]);
  assert.equal(lines[0].text, 'Where is my brother?');
});
test('unrelated low-confidence artwork far from a sentence is not appended', () => {
  const lines = read([word('Hello', 94, 10, 80), word('there', 93, 90, 160), word('xx', 12, 600, 680)]);
  assert.equal(lines[0].text, 'Hello there');
});

test('vertical Japanese recovers a weak glyph between confident glyphs', () => {
  const pixels = new Uint8ClampedArray(100 * 200 * 4).fill(255);
  const source = { width: 100, height: 200, getContext: () => ({ getImageData: () => ({ data: pixels }) }) };
  const words = [word('日', 95, 20, 42, 10, 30), word('本', 20, 20, 42, 32, 52), word('語', 95, 20, 42, 54, 74)];
  const [line] = context.readableLines({lines: [{words, confidence: 80, bbox: {x0: 20, x1: 42, y0: 10, y1: 74}}]}, source, 50, false, true);
  assert.equal(line.words.length, 3);
});

test('separate furigana strips are excluded from vertical dialogue', () => {
  const pixels = new Uint8ClampedArray(100 * 100 * 4).fill(255);
  for (const [x,w] of [[12,20],[40,8],[63,20]]) {
    for (let y=10;y<90;y++) pixels.fill(0,4*(100*y+x),4*(100*y+x+w));
  }
  assert.deepEqual(Array.from(context.dialogueColumns(pixels,100,100), c=>c.start), [12,63]);
});

test('two vertical columns bridged by a few pixels stay distinct', () => {
  const pixels = new Uint8ClampedArray(100 * 100 * 4).fill(255);
  for (let y=10;y<90;y++) pixels.fill(0,4*(100*y+15),4*(100*y+70));
  for (let y=14;y<90;y++) pixels.fill(255,4*(100*y+42),4*(100*y+43));
  assert.deepEqual(Array.from(context.dialogueColumns(pixels,100,100), c=>c.width),[27,27]);
});
