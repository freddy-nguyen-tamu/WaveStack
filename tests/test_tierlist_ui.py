"""Offline UI regression: run with Python + Playwright and installed Chromium.
Requires the existing Open Reader project, or TIER_UI_BASE pointing to it.
"""
import importlib.util
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
BASE=Path(os.environ.get('TIER_UI_BASE',str(ROOT)))

def module(path):
    spec=importlib.util.spec_from_file_location('tier_ui_stage',path)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod

class TierListUI(unittest.TestCase):
    def test_staged_ui(self):
        # Extract actual generated homepage HTML from the existing project.
        import ast
        tree=ast.parse((BASE/'reusable/open_reader.py').read_text(encoding='utf-8'))
        func=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_index_html')
        home=ast.literal_eval(func.body[0].value)
        with tempfile.TemporaryDirectory() as temp:
            stage=Path(temp);(stage/'index.html').write_text(home,encoding='utf-8')
            src=stage/'source';target=src/'reusable/tiers';target.mkdir(parents=True)
            for name in ('index.html','app.mjs','style.css'):shutil.copy2(ROOT/'reusable/tiers'/name,target/name)
            shutil.copy2(BASE/'reusable/tiers/pack_upload.mjs',target/'pack_upload.mjs')
            shutil.copy2(BASE/'reusable/manual_direct_upload.js',src/'reusable/manual_direct_upload.js')
            module(ROOT/'reusable/open_reader_tierlists.py').stage_assets(src,stage)
            html=(stage/'tiers/index.html').read_text()
            self.assertIn('--or-header: #131921',html)
            self.assertNotIn('grid-template-areas: "brand search"',html)
            self.assertNotIn('Browse your collection',html)
            self.assertIn('href="/tiers/"',(stage/'index.html').read_text())
            with sync_playwright() as pw:
                browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium') or None,headless=True,args=['--no-sandbox'])
                page=browser.new_page(viewport={'width':1649,'height':928})
                errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                summary=[{'id':str(i),'title':f'Example tier list {i}','kind':'ranking','migration':'complete','thumbnail':{'pack':'x','sha':'y','offset':0,'size':1,'ext':'png'}} for i in range(20)]
                # Use the staged HTML/CSS in a local document and mock remote storage.
                # This test makes no real GitHub or Cloudflare requests.
                import re
                html=re.sub(r'<script\b[^>]*>.*?</script>', '',html,flags=re.S)
                html=html.replace('<link rel="stylesheet" href="/tiers/style.css">','<style>'+ (stage/'tiers/style.css').read_text() +'</style>')
                page.set_content(html)
                svg='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="220"><rect width="400" height="220" fill="#202020"/><rect width="70" height="55" fill="#ff7f7f"/><rect y="55" width="70" height="55" fill="#ffbf7f"/><rect y="110" width="70" height="55" fill="#ffff7f"/><rect y="165" width="70" height="55" fill="#7fff7f"/></svg>'
                from urllib.parse import quote
                for record in summary:record['thumbnail']['local']='data:image/svg+xml,'+quote(svg)
                page.evaluate("""boards=>{window.ORSave={subscribe(){},pending(){return false},async enqueue(){}};window.fetch=async()=>new Response(JSON.stringify({boards}),{status:200});if(!crypto.randomUUID)crypto.randomUUID=()=>String(Math.random())+String(Math.random());}""",summary)
                app=(stage/'tiers/app.mjs').read_text()
                app=app.replace("import {sha256,PACK_MAX_BYTES} from '/manual-direct-upload.js';","const PACK_MAX_BYTES=12*1024*1024;async function sha256(){return 'x'};")
                page.add_script_tag(content=app)
                page.wait_for_selector('.tl-card')
                self.assertEqual(page.locator('.tl-card').count(),20)
                self.assertEqual(page.locator('.tl-card small').count(),0)
                self.assertEqual(page.locator('body').evaluate('(el)=>getComputedStyle(el).display'),'block')
                self.assertEqual(page.locator('.tl-header').bounding_box()['width'],1649)
                self.assertGreater(page.locator('#cards').bounding_box()['width'],1500)
                self.assertGreaterEqual(page.locator('#cards').evaluate('el=>getComputedStyle(el).gridTemplateColumns.split(" ").length'),6)
                page.screenshot(path=str(stage/'tier-ui-desktop.png'))
                page.locator('#search').fill('Example tier list 17');self.assertEqual(page.locator('.tl-card').count(),1)
                page.locator('#search').fill('');page.locator('#new').click()
                self.assertTrue(page.locator('#editor').is_visible());self.assertEqual(page.locator('.tl-row').count(),6)
                page.locator('#addrow').click();self.assertEqual(page.locator('.tl-row').count(),7)
                self.assertTrue(page.locator('#pin').is_visible());self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'false');self.assertEqual(page.locator('#tools').evaluate('el=>getComputedStyle(el).position'),'static');page.locator('#pin').click();page.locator('#settings summary').click();self.assertEqual(page.locator('#tools').evaluate('el=>getComputedStyle(el).position'),'sticky')
                page.locator('#settings summary').click();
                # Real pointer events: live visual gap but no premature data mutation.
                page.evaluate('''() => {for(const id of ['a','b','c','d','e','f'])board.images[id]={local:'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2280%22 height=%2280%22%3E%3Crect width=%2280%22 height=%2280%22 fill=%22red%22/%3E%3C/svg%3E',name:id,notes:'',fit:'inherit',x:50,y:50,rotation:0,zoom:1};board.rows[0].items=['a','b'];board.rows[1].items=['c','d'];board.bank=['e','f'];render();}''')
                page.locator('#pinbank').click();self.assertEqual(page.locator('#pinbank').get_attribute('aria-pressed'),'false');self.assertEqual(page.locator('#bank').evaluate('el=>getComputedStyle(el).position'),'static')
                page.locator('#pinbank').click();self.assertEqual(page.locator('#pinbank').get_attribute('aria-pressed'),'true')
                page.locator('#pin').click();self.assertEqual(page.locator('#tools').evaluate('el=>getComputedStyle(el).position'),'static');page.locator('#pin').click()
                a=page.locator('[data-id="a"]').bounding_box();d=page.locator('[data-id="d"]').bounding_box()
                page.mouse.move(a['x']+a['width']/2,a['y']+a['height']/2);page.mouse.down();page.mouse.move(d['x']+5,d['y']+d['height']/2,steps=12)
                page.wait_for_function("document.querySelectorAll('.tl-row')[1].querySelector('.tl-insertion')!==null")
                self.assertEqual(page.locator('.tl-row').nth(0).locator('.tl-tile').count(),1)
                self.assertEqual(page.evaluate('board.rows[0].items'),['a','b']);self.assertEqual(page.evaluate('board.rows[1].items'),['c','d'])
                page.wait_for_timeout(200);page.mouse.up();self.assertEqual(page.evaluate('board.rows[1].items'),['c','a','d']);self.assertEqual(page.evaluate('board.rows[0].items'),['b'])
                self.assertEqual(page.locator('.tl-drag-mirror').count(),0)
                a=page.locator('[data-id="a"]').bounding_box();b=page.locator('[data-id="b"]').bounding_box()
                page.mouse.move(a['x']+20,a['y']+20);page.mouse.down();page.mouse.move(b['x']+5,b['y']+20,steps=8);page.wait_for_selector('.tl-insertion');page.keyboard.press('Escape');page.mouse.up();self.assertEqual(page.evaluate('board.rows[1].items'),['c','a','d'])
                self.assertEqual(page.locator('.tl-insertion').count(),0);self.assertEqual(page.locator('.tl-tile').count(),6)
                # Reorder within a single row and from/to the unsorted bank.
                page.wait_for_timeout(450)
                a=page.locator('[data-id="a"]').bounding_box();c=page.locator('[data-id="c"]').bounding_box()
                page.mouse.move(a['x']+40,a['y']+40);page.mouse.down();page.mouse.move(c['x']+4,c['y']+40,steps=10);page.wait_for_selector('.tl-insertion');page.mouse.up();self.assertEqual(page.evaluate('board.rows[1].items'),['a','c','d'])
                a=page.locator('[data-id="a"]').bounding_box();f=page.locator('[data-id="f"]').bounding_box()
                page.mouse.move(a['x']+40,a['y']+40);page.mouse.down();page.mouse.move(f['x']+4,f['y']+40,steps=12);page.wait_for_function("document.querySelector('#bankitems .tl-insertion')!==null");page.mouse.up();self.assertEqual(page.evaluate('board.bank'),['e','a','f']);self.assertEqual(page.evaluate('board.rows[1].items'),['c','d'])
                a=page.locator('[data-id="a"]').bounding_box();d=page.locator('[data-id="d"]').bounding_box()
                page.mouse.move(a['x']+40,a['y']+40);page.mouse.down();page.mouse.move(d['x']+4,d['y']+40,steps=12);page.wait_for_function("document.querySelectorAll('.tl-row')[1].querySelector('.tl-insertion')!==null");page.mouse.up();self.assertEqual(page.evaluate('board.bank'),['e','f']);self.assertEqual(page.evaluate('board.rows[1].items'),['c','a','d'])
                page.locator('#present').click();self.assertTrue(page.locator('#present').is_visible());self.assertFalse(page.locator('#addrow').is_visible());page.locator('#present').click();self.assertTrue(page.locator('#addrow').is_visible())
                # Start animates navigation and tools out, preserving every row.
                self.assertEqual(page.locator('#back').get_attribute('href'),'/tiers/')
                page.locator('#start-sort').click()
                page.wait_for_function("document.body.classList.contains('sorting-focus')")
                self.assertFalse(page.locator('#top-chrome').is_visible());self.assertFalse(page.locator('#tools').is_visible())
                self.assertTrue(page.locator('#focus-back').is_visible());self.assertEqual(page.locator('#focus-back').get_attribute('href'),'/tiers/')
                self.assertEqual(page.locator('#focus-home').get_attribute('href'),'/')
                self.assertLess(page.locator('#focus-back').bounding_box()['x'],20);self.assertLess(page.locator('#focus-back').bounding_box()['y'],20)
                self.assertEqual(page.locator('.tl-row').count(),7);self.assertTrue(page.locator('#bank').is_visible())
                page.locator('#restore-controls').click();page.wait_for_function("!document.body.classList.contains('sorting-focus') && document.getElementById('focus-navigation').hidden")
                self.assertTrue(page.locator('#top-chrome').is_visible());self.assertTrue(page.locator('#tools').is_visible());self.assertEqual(page.locator('.tl-row').count(),7)
                page.screenshot(path=str(stage/'tier-ui-editor.png'))
                page.set_viewport_size({'width':390,'height':844});page.screenshot(path=str(stage/'tier-ui-mobile-editor.png'));self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
                page.locator('#start-sort').click();page.wait_for_function("document.body.classList.contains('sorting-focus')");self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
                page.locator('#pinbank').click();self.assertEqual(page.locator('#bank').evaluate('el=>getComputedStyle(el).position'),'static');page.locator('#pinbank').click()
                page.evaluate('window.scrollTo(0,0)');page.wait_for_timeout(450)
                # Touch drag using Chromium's actual touch event dispatch, not DOM mocks.
                cdp=page.context.new_cdp_session(page);cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':1})
                a=page.locator('[data-id="b"]').bounding_box();d=page.locator('[data-id="c"]').bounding_box();sx,sy=a['x']+a['width']/2,a['y']+a['height']/2;dx,dy=d['x']+5,d['y']+d['height']/2
                cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':sx,'y':sy,'id':1}]})
                for i in range(1,11):
                    cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':sx+(dx-sx)*i/10,'y':sy+(dy-sy)*i/10,'id':1}]})
                page.wait_for_function("document.querySelectorAll('.tl-row')[1].querySelector('.tl-insertion')!==null")
                cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});self.assertEqual(page.evaluate('board.rows[1].items'),['b','c','a','d']);self.assertEqual(page.evaluate('board.rows[0].items'),[])
                self.assertEqual(page.locator('.tl-drag-mirror').count(),0)
                cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':False});page.on('dialog',lambda d:d.accept());page.locator('#focus-back').click();self.assertTrue(page.locator('#library').is_visible());self.assertTrue(page.locator('#top-chrome').is_visible());self.assertFalse(page.locator('#back').is_visible());self.assertEqual(page.locator('#cards').evaluate('el=>getComputedStyle(el).gridTemplateColumns.split(" ").length'),2);self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
                page.screenshot(path=str(stage/'tier-ui-mobile.png'));self.assertFalse(errors,errors)
                browser.close()

if __name__=='__main__':unittest.main()
