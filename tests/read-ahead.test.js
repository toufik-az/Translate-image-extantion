const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planImageQueue } = require('../shared/core');
const image = (id, top, height = 1400) => ({ id, rect: { top, bottom: top + height, width: 800, height } });
const chapter = offset => Array.from({ length: 15 }, (_, i) => image(i, i * 1400 - offset));
const ids = items => planImageQueue(items, 800).map(item => item.id);

test('prepare the next five images even when they are many screens away', () => {
  assert.deepEqual(ids(chapter(0)), [0, 1, 2, 3, 4, 5]);
});

test('finishing images while stationary does not advance the read-ahead window', () => {
  const images = chapter(0).map(item => ({ ...item, status: item.id <= 5 ? 'done' : 'idle' }));
  assert.deepEqual(ids(images), [0, 1, 2, 3, 4, 5]);
});

test('jumping ahead prioritizes the new visible image and drops the old queue', () => {
  assert.deepEqual(ids(chapter(8 * 1400 + 100)), [8, 9, 10, 11, 12, 13, 7]);
});

test('a tall image still being read takes priority over the next image', () => {
  assert.deepEqual(ids([image('next', 400), image('current', -6000, 6400)]), ['current', 'next']);
});

test('short visible images do not consume the five-image buffer', () => {
  const images = Array.from({ length: 15 }, (_, i) => image(i, i * 200, 200));
  assert.deepEqual(ids(images), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('hidden images do not consume the buffer and chapter end is bounded', () => {
  const hidden = image('hidden', 1000); hidden.rect.width = 0;
  assert.deepEqual(ids([hidden, image('last', 3000)]), ['last']);
  assert.deepEqual(ids([]), []);
});
