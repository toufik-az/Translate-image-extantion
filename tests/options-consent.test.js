const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Core = require('../shared/core');

async function form(allowed) {
  const elements = new Map(), saved = [], requested = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      type: typeof Core.DEFAULTS[id] === 'boolean' ? 'checkbox' : typeof Core.DEFAULTS[id] === 'number' ? 'number' : 'text',
      value: '', checked: false, events: {},
      addEventListener(event, handler) { this.events[event] = handler; }
    });
    return elements.get(id);
  }
  const context = vm.createContext({ MangaCore: Core, document: { getElementById: element }, browser: {
    storage: { sync: { get: async () => Core.DEFAULTS, set: async values => { saved.push(values); } } },
    permissions: { request: async permission => { requested.push(permission); return allowed; } }
  } });
  vm.runInContext(fs.readFileSync(require.resolve('../options/options.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  element('translationAPI').value = 'libretranslate-custom';
  element('customAPIUrl').value = 'https://example.org';
  element('apiKey').value = 'private-key';
  return { element, saved, requested, submit: () => element('settingsForm').events.submit({ preventDefault() {} }) };
}

test('denying API-key consent leaves stored settings untouched', async () => {
  const page = await form(false);
  await page.submit();
  assert.equal(page.requested[0].data_collection[0], 'authenticationInfo');
  assert.equal(page.saved.length, 0);
  assert.match(page.element('status').textContent, /not saved/);
});

test('granting API-key consent saves settings; removing the key needs no consent', async () => {
  const page = await form(true);
  await page.submit();
  assert.equal(page.saved[0].apiKey, 'private-key');
  assert.equal(page.requested.length, 1);
  page.element('apiKey').value = '';
  await page.submit();
  assert.equal(page.saved[1].apiKey, '');
  assert.equal(page.requested.length, 1);
});
