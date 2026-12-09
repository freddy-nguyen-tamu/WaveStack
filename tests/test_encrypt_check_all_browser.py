"""Exercise the real Encrypt UI in Chromium with simulated library responses.
No provider traffic, mutations, or credentials are used.
"""
import re
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright
import os
import shutil

ROOT = Path(__file__).resolve().parents[1]

class CheckAllBrowserTest(unittest.TestCase):
    def test_check_all_is_local_and_additive(self):
        html = (ROOT/'reusable/encrypt/index.html').read_text()
        html = re.sub(r'<script type="module"[^>]*></script>', '', html)
        html = re.sub(r'<link[^>]*>', '', html)
        source = (ROOT/'reusable/encrypt/app.mjs').read_text()
        source = re.sub(r'^import .*?;\n', '', source, flags=re.M)
        # Keep real initialization/rendering/handlers; substitute only network transport.
        stub = '''
        window.calls=[];
        const data={
          '/library.json':{comics:[{slug:'already',title:'Already checked',chapters:2,storage_default:true},{slug:'new',title:'New comic',chapters:5},{slug:'mixed',title:'Mixed comic',chapters:3},{slug:'pending',title:'Pending comic',chapters:7}]},
          '/api/manual-library':{comics:[{slug:'import-a',title:'Imported comic',chapters:4},{slug:'already',title:'Duplicate',chapters:2}]},
          '/api/encrypt/config':{owner:'fixture'},
          '/api/encrypt/state':{states:[{slug:'already',desired:true,status:'verified'},{slug:'mixed',desired:true,status:'mixed'},{slug:'pending',desired:true,status:'pending'}]},
          '/api/comic-artwork':{covers:[]}
        };
        const quotaFetch=async (url,options)=>{calls.push([url,options?.method||'GET']);if(!(url in data))throw Error('Unexpected request: '+url);return new Response(JSON.stringify(data[url]),{status:200});};
        const limited=async fn=>fn();
        '''
        probe='''\nwindow.inspectSelection=()=>({dirty:[...dirty].sort(),desired:[...desired],busy});window.setTestBusy=v=>{busy=v;render();};'''
        with sync_playwright() as p:
            exe=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium')
            browser=p.chromium.launch(executable_path=exe,headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            page=browser.new_page()
            page.set_content(html)
            page.add_script_tag(content=stub+source+probe)
            page.wait_for_function("calls.length===5 && document.querySelectorAll('.selection').length===5")
            self.assertTrue(page.get_by_role('checkbox',name='Encode Already checked').is_checked())
            self.assertTrue(page.get_by_role('checkbox',name='Encode Mixed comic').evaluate('(e)=>e.indeterminate'))
            self.assertEqual(page.evaluate('inspectSelection().dirty'),['pending'])
            page.locator('#search').fill('New comic')
            self.assertEqual(page.locator('.selection').count(),1)
            page.locator('#check-all').click()
            self.assertTrue(page.get_by_role('checkbox',name='Encode New comic').is_checked())
            self.assertTrue(page.locator('#save').is_enabled())
            self.assertTrue(page.locator('#check-all').is_disabled())
            page.locator('#search').fill('')
            self.assertEqual(page.locator('.selection:checked').count(),5)
            self.assertEqual(page.locator('.selection:indeterminate').count(),0)
            self.assertEqual(page.locator('.comic.selected').count(),5)
            self.assertEqual(page.evaluate('inspectSelection().dirty'),['import-a','mixed','new','pending'])
            self.assertEqual(page.evaluate('calls.length'),5)
            # Explicit manual uncheck remains available; the next bulk click selects it again.
            page.get_by_role('checkbox',name='Encode Imported comic').uncheck()
            self.assertTrue(page.locator('#check-all').is_enabled())
            page.evaluate('setTestBusy(true)')
            self.assertTrue(page.locator('#check-all').is_disabled())
            page.evaluate('setTestBusy(false)')
            page.locator('#check-all').click()
            self.assertEqual(page.locator('.selection:checked').count(),5)
            self.assertEqual(page.evaluate('calls.length'),5)
            browser.close()

if __name__ == '__main__': unittest.main()
