"""Exercise real UI startup plus quota code in Chromium with mocked HTTP.
No GitHub requests, real account access, or checkpoint changes.
"""
from pathlib import Path
import re, shutil, tempfile, unittest
from playwright.sync_api import sync_playwright
from reusable import open_reader_encrypt
ROOT=Path(__file__).resolve().parents[1]
class StartupRecovery(unittest.TestCase):
    def test_boot_and_retry_during_cooldowns(self):
        html=(ROOT/'reusable/encrypt/index.html').read_text()
        html=re.sub(r'<script type="module"[^>]*></script>','',html)
        html=re.sub(r'<link[^>]*>','',html)
        app=re.sub(r'^import .*?;\n','',(ROOT/'reusable/encrypt/app.mjs').read_text(),flags=re.M)
        gate=re.sub(r'\bexport (?=(?:async )?(?:const|function|class)\b)','',(ROOT/'reusable/manual_direct_upload.js').read_text())
        # set_content uses an opaque document; use a fixture URL base.
        gate=gate.replace("globalThis.location?.href||'https://open-reader.invalid/'","'https://open-reader.invalid/'").replace("globalThis.location?.origin && u.origin!==globalThis.location.origin","u.origin!=='https://open-reader.invalid'")
        # the production IDB gate is
        # exercised via its built-in in-memory fallback on this test origin.
        setup='''
        Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});
        Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true});
        window.calls=[];window.failState=false;window.hangState=false;
        window.fetch=async (url,options)=>{
          calls.push(url);
          if(url==='/api/encrypt/state'&&hangState)return new Promise(()=>{});
          if(url==='/api/encrypt/state'&&failState)return new Response('daily row read limit exceeded D1',{status:503});
          const d={'/library.json':{comics:[{slug:'native',title:'Native',chapters:2}]},'/api/manual-library':{comics:[{slug:'import-a',title:'Imported',chapters:1}]},'/api/encrypt/config':{owner:'owner'},'/api/encrypt/state':{states:[{slug:'native',desired:true,status:'pending'}]},'/api/comic-artwork':{covers:[]}};
          if(!(url in d))throw Error('Unexpected request '+url);
          return new Response(JSON.stringify(d[url]),{status:200});
        };
        '''
        # The same module scope is used for the fallback ledger and actual API.
        seed="fallbackQuota={writes:[],until:Date.now()+3600000,requests:Array(4500).fill(Date.now()-1000)};"
        probe='''\nwindow.bootProbe={load,quotaFetch,ledger:()=>fallbackQuota,clearD1:()=>{fallbackQuota.d1Until=0;}};'''
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=shutil.which('chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            page=browser.new_page(); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(html);page.add_script_tag(content=setup+gate+seed+app+probe)
            page.wait_for_function("document.querySelectorAll('.selection').length===2 && calls.length===5",timeout=5000)
            self.assertTrue(page.get_by_role('checkbox',name='Encode Native').is_checked())
            self.assertTrue(page.locator('#save').is_enabled())
            self.assertTrue(page.locator('#retry-load').is_hidden())
            # GitHub is still blocked, and no remote request was issued.
            self.assertEqual(page.evaluate("async()=> (await bootProbe.quotaFetch('https://api.github.com/repos/o/r')).status"),429)
            self.assertEqual(page.evaluate('calls.length'),5)
            self.assertEqual(page.evaluate('bootProbe.ledger().requests.length'),4500)
            # D1 cooldown is real; do not send a second provider request while active.
            page.evaluate('failState=true;void bootProbe.load()')
            page.wait_for_function("!document.getElementById('retry-load').hidden")
            self.assertIn('HTTP 429',page.locator('#detail').inner_text())
            self.assertIn('retry after',page.locator('#detail').inner_text())
            self.assertTrue(page.get_by_role('checkbox',name='Encode Native').is_checked())
            # Simulate the end of the cooldown, not a real provider workaround.
            page.evaluate('failState=false;bootProbe.clearD1()')
            page.locator('#retry-load').click()
            page.wait_for_function("document.getElementById('status').textContent==='2 comics loaded.'")
            self.assertTrue(page.locator('#retry-load').is_hidden())
            self.assertFalse(errors,errors)
            browser.close()
    def test_deadline_and_module_fallback(self):
        html=(ROOT/'reusable/encrypt/index.html').read_text()
        html=re.sub(r'<script type="module"[^>]*></script>','',html)
        html=re.sub(r'<link[^>]*>','',html)
        app=re.sub(r'^import .*?;\n','',(ROOT/'reusable/encrypt/app.mjs').read_text(),flags=re.M)
        # Shorten test clock only; production deadline remains 15 seconds.
        html=html.replace('},15000);','},100);')
        app=app.replace('},15000);','},100);')
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=shutil.which('chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            page=browser.new_page();page.set_content(html)
            page.wait_for_function("!document.getElementById('reload-module').hidden")
            self.assertIn('did not start',page.locator('#status').inner_text())
            page=browser.new_page();page.set_content(html)
            page.add_script_tag(content='const quotaFetch=()=>new Promise(()=>{});'+app)
            page.wait_for_function("!document.getElementById('retry-load').hidden")
            self.assertIn('timed out',page.locator('#detail').inner_text())
            self.assertTrue(page.locator('#save').is_disabled())
            browser.close()
    def test_staged_dependency_is_current(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage=Path(tmp)
            (stage/'index.html').write_text('<style>:root{--or-header:#111;--or-canvas:#fff;--or-accent:#ffd814}</style><p class="subtitle">Test</p>')
            (stage/'manual-direct-upload.js').write_text('old module')
            open_reader_encrypt.stage_assets(ROOT,stage)
            self.assertEqual((stage/'manual-direct-upload.js').read_bytes(),(ROOT/'reusable/manual_direct_upload.js').read_bytes())
            version=re.search(r'app\.mjs\?v=([a-f0-9]+)',(stage/'encrypt/index.html').read_text())[1]
            self.assertIn('manual-direct-upload.js?v='+version,(stage/'encrypt/app.mjs').read_text())
if __name__=='__main__': unittest.main()
