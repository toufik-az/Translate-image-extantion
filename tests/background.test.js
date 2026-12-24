const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Core = require('../shared/core');
function context(fetch) {
  const ctx = vm.createContext({ MangaCore: Core, console, TextEncoder, URL, URLSearchParams, AbortController, setTimeout, clearTimeout, fetch,
    browser: { permissions: { contains: async () => true }, storage: { sync: { get: async () => ({}), set: async () => {} } }, tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } }, runtime: { onMessage: { addListener() {} } } } });
  vm.runInContext(fs.readFileSync(require.resolve('../background/background.js'), 'utf8'), ctx);
  vm.runInContext('sessions.set(1, "test");', ctx);
  ctx.job = { tabId: 1, session: 'test', controller: new AbortController(), settings: Core.settings({ sourceLang: 'en', targetLang: 'fr' }) };
  return ctx;
}
test('Google request uses selected languages and includes every response segment', async () => {
  let requested;
  const ctx = context(async url => { requested = new URL(url); return { ok: true, json: async () => [[['Bonjour.'], [' Comment ça va ?']]] }; });
  assert.equal(await vm.runInContext('translate(job, "Hello. How are you?")', ctx), 'Bonjour. Comment ça va ?');
  assert.equal(requested.searchParams.get('sl'), 'en'); assert.equal(requested.searchParams.get('tl'), 'fr');
});
test('unchanged names and same-language text are valid, not retried as failures', async () => {
  const ctx = context(async () => ({ ok: true, json: async () => [[['Benny']]] }));
  assert.equal(await vm.runInContext('translate(job, "Benny")', ctx), 'Benny');
  ctx.job.settings.targetLang = 'en';
  assert.equal(await vm.runInContext('translate(job, "Hello!")', ctx), 'Hello!');
});
test('custom LibreTranslate endpoint and key are actually honored', async () => {
  let request;
  const ctx = context(async (url, options) => { request = { url, body: JSON.parse(options.body) }; return { ok: true, json: async () => ({ translatedText: 'Salut' }) }; });
  Object.assign(ctx.job.settings, { translationAPI: 'libretranslate-custom', customAPIUrl: 'http://localhost:5000/', apiKey: 'test-key' });
  assert.equal(await vm.runInContext('translate(job, "Hello")', ctx), 'Salut');
  assert.equal(request.url, 'http://localhost:5000/translate'); assert.equal(request.body.api_key, 'test-key');
});
test('provider errors are surfaced and never silently sent to another service', async () => {
  let count = 0;
  const ctx = context(async () => { count++; return { ok: false, status: 429 }; });
  await assert.rejects(vm.runInContext('translate(job, "Hello")', ctx), /429/); assert.equal(count, 1);
});

test('a revoked API-key permission prevents transmission before a network request', async () => {
  let requests = 0;
  const ctx = context(async () => { requests++; throw new Error('Key must not be sent'); });
  Object.assign(ctx.job.settings, { translationAPI: 'libretranslate-custom', customAPIUrl: 'https://example.org', apiKey: 'private-key' });
  ctx.browser.permissions.contains = async input => {
    assert.equal(input.data_collection[0], 'authenticationInfo');
    return false;
  };
  await assert.rejects(vm.runInContext('translate(job, "Hello")', ctx), /Permission to send your API key is disabled/);
  assert.equal(requests, 0);
});

test('LibreTranslate without an API key does not request authentication consent', async () => {
  const ctx = context(async () => ({ ok: true, json: async () => ({ translatedText: 'Bonjour' }) }));
  Object.assign(ctx.job.settings, { translationAPI: 'libretranslate-custom', customAPIUrl: 'https://example.org', apiKey: '' });
  ctx.browser.permissions.contains = async () => { throw new Error('No authentication data is sent'); };
  assert.equal(await vm.runInContext('translate(job, "Hello")', ctx), 'Bonjour');
});
test('MyMemory quota errors and unsupported auto source are not treated as translations', async () => {
  const ctx = context(async () => ({ ok: true, json: async () => ({ responseStatus: 403, responseDetails: 'Quota exceeded', responseData: { translatedText: 'LIMIT' } }) }));
  ctx.job.settings.translationAPI = 'mymemory';
  await assert.rejects(vm.runInContext('translate(job, "Hello")', ctx), /Quota/);
  ctx.job.settings.sourceLang = 'auto';
  await assert.rejects(vm.runInContext('translate(job, "Hello")', ctx), /specific source/);
});
test('cancelling a tab promptly releases an in-flight OCR wait', async () => {
  const ctx = context(async () => { throw new Error('Unexpected network request'); });
  const pending = vm.runInContext('slots[0].job = job; bounded(job, () => new Promise(() => {}), 10000, "OCR")', ctx);
  vm.runInContext('cancelTab(1)', ctx);
  await assert.rejects(pending, /cancelled/);
});

test('Japanese batches retain the reading order and split translations by bubble', async () => {
  const inputs = [];
  const ctx = context(async url => {
    inputs.push(new URL(url).searchParams.get('q'));
    return {ok:true,json:async()=>[[['Hello.\n'],['Goodbye.']]]};
  });
  ctx.browser.tabs.sendMessage = async () => {};
  ctx.job.settings.sourceLang = 'ja';
  ctx.regions = [{text:'こんにちは'}, {text:'さようなら'}];
  await vm.runInContext('translateRegions(job, regions)',ctx);
  assert.deepEqual(inputs,['こんにちは\nさようなら']);
  assert.deepEqual(ctx.regions.map(r=>r.translated), ['Hello.', 'Goodbye.']);
});
test('joined batch responses are retried separately to avoid misplacing text', async () => {
  const outputs=['Joined','A','B'];
  const ctx = context(async () => ({ok:true,json:async()=>[[[outputs.shift()]]]}));
  ctx.browser.tabs.sendMessage = async () => {};
  ctx.job.settings.sourceLang='ja';
  ctx.regions=[{text:'一'}, {text:'二'}];
  await vm.runInContext('translateRegions(job, regions)',ctx);
  assert.deepEqual(ctx.regions.map(r=>r.translated), ['A','B']);
});

test('correcting one bubble only sends the edited source', async () => {
  const ctx = context(async url => {
    assert.equal(new URL(url).searchParams.get('q'), 'Correct me');
    return {ok:true,json:async()=>[[['Corrige-moi']]]};
  });
  Object.assign(ctx.job,{action:'correctText',text:' Correct   me '});
  const result=await vm.runInContext('runJob(job)',ctx);
  assert.equal(result.translated,'Corrige-moi');
  assert.equal(result.text, 'Correct me');
});

test('a rate limit keeps previously translated bubbles and reports the failure', async () => {
  let calls=0;
  const ctx = context(async () => ++calls===1 ? {ok:true,json:async()=>[[['Bonjour']]]} : {ok:false,status:429});
  ctx.browser.tabs.sendMessage=async()=>{};
  ctx.job.url='data:image/png;base64,AA';
  ctx.loadImage=async()=>({width:20,height:30,close(){}});
  ctx.recognize=async()=>[{text:'Hello'},{text:'Goodbye'}];
  const result=await vm.runInContext('runJob(job)',ctx);
  assert.equal(result.regions.length,1);
  assert.equal(result.regions[0].translated,'Bonjour');
  assert.match(result.error,/429/);
});

test('three slots run concurrently, manual work goes next and other jobs stay bounded', async () => {
  const ctx = context();
  const started = [], release = [];
  ctx.runJob = job => new Promise(resolve => {
    started.push(job.id);
    release[job.id] = resolve;
  });
  const promises = [0,1,2,3,4].map(id => ctx.schedule({...ctx.job, settings: Core.settings({ocrWorkers:3}), id, force:id===4}));
  assert.deepEqual(started,[0,1,2]);
  release[2]();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(started,[0,1,2,4]);
  release[1]();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(started,[0,1,2,4,3]);
  for(const finish of release) finish();
  await Promise.all(promises);
});

test('cancelling all work for one tab leaves another tab running', async () => {
  const ctx=context();
  const jobs=[1,1,1,2].map(tabId=>({...ctx.job,tabId,controller:new AbortController()}));
  ctx.runJob=job=>new Promise(resolve=>job.controller.signal.addEventListener('abort',()=>resolve('stopped')));
  const results=jobs.map(job=>ctx.schedule(job).catch(e=>e.message));
  ctx.cancelTab(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(jobs.map(j=>j.controller.signal.aborted),[true,true,false,false]);
  ctx.cancelTab(2);
  assert.deepEqual(await Promise.all(results),['stopped','stopped','Translation cancelled','stopped']);
});

test('worker count defaults to two for old settings and only accepts one to three', () => {
  assert.equal(Core.settings({maxConcurrent:1}).ocrWorkers,2);
  assert.equal(Core.settings({ocrWorkers:12}).ocrWorkers,2);
  assert.equal(Core.settings({ocrWorkers:'3'}).ocrWorkers,3);
  assert.equal(Core.settings({ocrWorkers:'1'}).ocrWorkers,1);
});
