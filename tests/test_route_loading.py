"""Offline browser checks for shared loading state and default tools pin."""
from pathlib import Path
import re, shutil, unittest
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Loading(unittest.TestCase):
    def test_editor_and_loading(self):
        src=ROOT/'reusable'; html=(src/'tiers/index.html').read_text()
        html=re.sub(r'<script\b[^>]*>.*?</script>', '',html,flags=re.S)
        html=html.replace('<link rel="stylesheet" href="/tiers/style.css">','<style>'+ (src/'tiers/style.css').read_text()+'</style>')
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=shutil.which('chromium') or None,headless=True,args=['--no-sandbox']);page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(html)
            page.add_style_tag(content=(src/'route_loading.css').read_text())
            page.add_script_tag(content=(src/'route_loading.js').read_text())
            page.evaluate('''()=>{window.ORSave={subscribe(){},pending(){return false},async enqueue(){}};if(!crypto.randomUUID)crypto.randomUUID=()=>Math.random().toString(36);window.fetch=async u=>{await new Promise(r=>setTimeout(r,400));if(u.endsWith('/fail'))return new Response(JSON.stringify({error:'Test failure'}),{status:500});if(u.endsWith('/board'))return new Response(JSON.stringify({id:'board',revision:'r',title:'Saved board',description:'',category:'',visibility:'private',rows:[{id:'r',label:'S',color:'#ff7f7f',items:[]}],bank:[],images:{},background:'#242424',fit:'cover',orientation:'square',tileSize:80,pin:true,pinBank:true}));return new Response(JSON.stringify({boards:[{id:'board',title:'Saved board'},{id:'fail',title:'Broken board'}]}));};}''')
            app=(src/'tiers/app.mjs').read_text().replace("import {sha256,PACK_MAX_BYTES} from '/manual-direct-upload.js';","const PACK_MAX_BYTES=12582912;const sha256=async()=>'';")
            page.add_script_tag(content=app)
            active="document.documentElement.classList.contains('or-route-loading')"
            self.assertTrue(page.evaluate(active));self.assertEqual(page.evaluate("getComputedStyle(document.documentElement,'::before').backgroundColor"),'rgb(255, 255, 255)');self.assertEqual(page.evaluate("getComputedStyle(document.documentElement,'::after').animationName"),'or-route-spinner')
            page.wait_for_function('!'+active)
            page.locator('.tl-card').nth(1).click();self.assertTrue(page.evaluate(active));page.wait_for_function('!'+active);self.assertIn('Test failure',page.locator('#status').inner_text())
            page.locator('.tl-card').first.click();self.assertTrue(page.evaluate(active));page.wait_for_function('!'+active)
            self.assertTrue(page.locator('#editor').is_visible());self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'false');self.assertEqual(page.locator('#pinbank').get_attribute('aria-pressed'),'true');self.assertEqual(page.locator('#tools').evaluate('e=>getComputedStyle(e).position'),'static')
            page.locator('#pin').click();self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'true')
            page.evaluate('start({...board,pin:true},"r")');self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'false')
            page.evaluate("window.testEnd=ORNavigation.begin();window.testEnd2=ORNavigation.begin();testEnd()")
            self.assertTrue(page.evaluate(active));page.evaluate('testEnd2()');self.assertFalse(page.evaluate(active))
            page.evaluate("void fetch('/save')");self.assertFalse(page.evaluate(active));self.assertEqual(errors,[]);browser.close()
if __name__=='__main__':unittest.main()
