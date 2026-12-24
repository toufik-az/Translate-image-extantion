"""Exercise popup/settings controls in a temporary Firefox profile.

The popup loads in an inactive extension tab while the reader tab is active;
this permits Selenium to exercise its real handlers without native toolbar UI.
"""
import json
import sys
import time
sys.stdout.reconfigure(encoding='utf8')
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / '.test-artifacts'
ART.mkdir(exist_ok=True)
UUID = '467ecbd2-d21f-4326-af13-9c46653f31bb'
ADDON_ID = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['browser_specific_settings']['gecko']['id']


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/chapter'):
            self.send_response(200)
            self.send_header('Content-Type','text/html')
            self.end_headers()
            self.wfile.write(b'<!doctype html><title>Auto-translate demo</title><style>body{background:#e7ecf3;margin:0}img{display:block;margin:24px auto}</style><main><img src="/original.png"></main>')
        else:
            super().do_GET()
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(ROOT / "docs" / "screenshots")))
threading.Thread(target=server.serve_forever, daemon=True).start()
options = Options()
options.add_argument('-headless')
options.set_preference('extensions.webextensions.uuids', json.dumps({ADDON_ID: UUID}))
cached = Path.home() / '.cache/selenium/geckodriver/win64/0.37.1/geckodriver.exe'
service = Service(str(cached) if cached.exists() else None, service_args=['--allow-system-access'], log_output=str(ART / 'ui-firefox.log'))
driver = webdriver.Firefox(options=options, service=service)
driver.set_window_size(1120, 1000)
driver.set_script_timeout(15)
wait = WebDriverWait(driver, 15)

try:
    version=json.loads((ROOT/'manifest.json').read_text())['version']
    driver.install_addon(str(ROOT/f'dist/manga-translator-{version}.xpi'), temporary=True)
    url=f'http://127.0.0.1:{server.server_port}/chapter'
    driver.get(url+'1')
    reader=driver.current_window_handle
    def root():
        return driver.execute_script("return !!document.querySelector('#manga-translator-root')")
    def translated():
        return driver.execute_script("""const r=document.querySelector('#manga-translator-root')?.shadowRoot;return r?[r.querySelector('.badge').textContent,[...r.querySelectorAll('.box')].map(b=>b.textContent)]:null""")
    def finish():
        state=WebDriverWait(driver,80).until(lambda d: (x if (x:=translated()) and ('Scroll to' in x[0] or 'HTTP' in x[0] or 'timed out' in x[0]) else False))
        print(state,flush=True)
        return state
    time.sleep(1)
    assert not root()
    driver.find_element('tag name','main').screenshot(str(ART/'auto-off.png'))
    driver.switch_to.new_window('tab')
    driver.get(f'moz-extension://{UUID}/options/options.html')
    extension=driver.current_window_handle
    old=set(driver.window_handles)
    driver.execute_async_script("""const done=arguments[0];browser.tabs.query({}).then(async tabs=>{
      await browser.storage.sync.set({fontSize:24,enableCache:false});
      await browser.tabs.update(tabs.find(t=>t.url.includes('/chapter1')).id,{active:true});
      await browser.tabs.create({url:browser.runtime.getURL('popup/popup.html'),active:false});done();});""")
    time.sleep(1)
    popup=next(h for h in driver.window_handles if h not in old)
    driver.switch_to.window(popup)
    wait.until(lambda d:d.find_element('id','siteRow').is_displayed())
    assert not driver.find_element('id','siteAuto').is_selected()
    driver.find_element('css selector','#siteRow .slider').click()
    wait.until(lambda d:d.find_element('id','auto').is_selected())
    print('PASS site popup starts page',flush=True)
    driver.switch_to.window(reader)
    state=finish()
    if not state[1]:
        driver.switch_to.window(extension)
        driver.execute_async_script("""browser.storage.sync.set({translationAPI:'mymemory'}).then(arguments[0])""")
        driver.switch_to.window(reader)
        time.sleep(1)
        state=finish()
    assert len(state[1]) == 3 and all(any(0x600 <= ord(c) < 0x700 for c in t) for t in state[1]), state
    driver.find_element('tag name','main').screenshot(str(ART/'auto-on.png'))
    driver.switch_to.window(popup)
    driver.find_element('tag name','body').screenshot(str(ART/'auto-popup.png'))
    driver.switch_to.window(extension)
    driver.execute_async_script("""browser.storage.sync.set({targetLang:'en'}).then(arguments[0])""")
    driver.switch_to.window(reader)
    driver.refresh()
    assert finish()[1]
    driver.get(url+'2')
    assert finish()[1]
    driver.switch_to.new_window('tab')
    driver.get(url+'3')
    assert finish()[1]
    driver.get(url.replace('127.0.0.1','localhost')+'4')
    time.sleep(1)
    assert not root()
    print('PASS refresh, next chapter, new tab, host isolation',flush=True)
    driver.switch_to.window(popup)
    driver.find_element('css selector','.switch .slider').click()
    wait.until(lambda d:not d.find_element('id','auto').is_selected())
    assert driver.find_element('id','siteAuto').is_selected()
    driver.switch_to.window(reader)
    assert not root()
    driver.refresh()
    assert len(finish()[1])==3
    print('PASS temporary pause preserves site preference',flush=True)
    driver.switch_to.window(popup)
    driver.find_element('css selector','#siteRow .slider').click()
    wait.until(lambda d:not d.find_element('id','auto').is_selected())
    driver.switch_to.window(reader)
    assert not root()
    driver.refresh()
    time.sleep(1)
    assert not root()
    print('PASS disabled immediately and after reload',flush=True)
    driver.switch_to.window(extension)
    driver.execute_async_script("""browser.storage.sync.set({autoTranslate:true}).then(arguments[0])""")
    driver.switch_to.window(reader)
    wait.until(lambda d:root())
    driver.switch_to.window(extension)
    driver.execute_async_script("""const done=arguments[1];browser.storage.local.set({[MangaCore.siteKey(arguments[0])]:false}).then(done)""",url)
    driver.switch_to.window(reader)
    wait.until(lambda d:not root())
    driver.refresh()
    time.sleep(1)
    assert not root()
    driver.switch_to.window(extension)
    driver.find_element('id','reset').click()
    wait.until(lambda d:d.find_element('id','status').text=='Defaults restored.')
    assert driver.execute_async_script("""const done=arguments[0];browser.storage.local.get().then(s=>done(!Object.keys(s).some(k=>k.startsWith('autoSite:'))))""")
    print('PASS global default, exclusion, reset',flush=True)
finally:
    driver.quit()
    server.shutdown()
