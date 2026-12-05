"""Offline browser checks for shared loading state and default tools pin."""
from pathlib import Path
import re, shutil, unittest, tempfile, subprocess, importlib.util
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Loading(unittest.TestCase):
    def test_reader_excluded_from_stage_and_departure(self):
        src=ROOT/'reusable'
        spec=importlib.util.spec_from_file_location('route_loading',src/'open_reader_route_loading.py');mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        with tempfile.TemporaryDirectory() as temp:
            stage=Path(temp)
            shell='<html><head><meta charset="utf-8"></head><body>Reader</body></html>'
            old='<style id="or-route-loading-css">old</style><script id="or-route-loading-script">old</script>'
            for rel in ('index.html','comics/example/overview/index.html','comics/example/settings.html','comics/example/index.html','manual-reader-template/index.html'):
                path=stage/rel;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(shell.replace('</head>',old+'</head>') if rel.endswith('example/index.html') or rel.startswith('manual-reader-template') else shell)
            for rel in ('comics/example/app.js','manual-reader-template/app.js'):
                (stage/rel).write_text("window.ORNavigation.assign('./settings.html');window.ORNavigation.run(()=>render(),'Comic chapter').catch(err=>{console.error('Reader initialization error:',err);settings.auto=false;write();const p=document.createElement('p');p.textContent='Could not load chapter: '+err.message;document.getElementById('pages')?.append(p);});")
            mod.stage_assets(ROOT,stage);mod.stage_assets(ROOT,stage)
            for rel in ('comics/example/index.html','manual-reader-template/index.html'):
                self.assertEqual((stage/rel).read_text(),shell)
            for rel in ('comics/example/app.js','manual-reader-template/app.js'):
                text=(stage/rel).read_text();self.assertNotIn('ORNavigation',text);self.assertIn('render().catch(',text)
            for rel in ('index.html','comics/example/overview/index.html','comics/example/settings.html'):
                text=(stage/rel).read_text();self.assertEqual(text.count('id="or-route-loading-script"'),1);self.assertIn('isChapterReader',text)
        if shutil.which('node'):
            # Test navigation event filtering with real URL parsing, no network.
            harness=r"""
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const listeners={},classes=new Set(),root={classList:{toggle(k,v){v?classes.add(k):classes.delete(k)}}};
const location={href:'https://open-reader.example/tiers/',origin:'https://open-reader.example',pathname:'/tiers/',search:'',assign(){},replace(){}};
const document={documentElement:root,body:null,readyState:'complete',addEventListener(){}};
const navigation={addEventListener(k,f){listeners[k]=f}};
const window={navigation,addEventListener(){}};
vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),{window,document,navigation,location,URL,console,setTimeout,clearTimeout,Map});
const active=()=>classes.has('or-route-loading');
for(const path of ['/comics/example/?chapter=1','/comics/example/index.html?chapter=2','/manual-reader-template/?chapter=1']){listeners.navigate({destination:{url:location.origin+path,sameDocument:false}});assert.equal(active(),false);window.ORNavigation.assign(path);assert.equal(active(),false);}
for(const path of ['/comics/example/overview/','/comics/example/settings.html','/tribute/']){listeners.navigate({destination:{url:location.origin+path,sameDocument:false}});assert.equal(active(),true);listeners.navigateerror();assert.equal(active(),false);}
"""
            subprocess.run(['node','-e',harness,str(src/'route_loading.js')],check=True)
    def test_editor_and_loading(self):
        src=ROOT/'reusable'; html=(src/'tiers/index.html').read_text()
        html=re.sub(r'<script\b[^>]*>.*?</script>', '',html,flags=re.S)
        html=html.replace('<link rel="stylesheet" href="/tiers/style.css">','<style>'+ (src/'tiers/style.css').read_text()+'</style>')
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=shutil.which('chromium') or None,headless=True,args=['--no-sandbox']);page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(html)
            page.add_style_tag(content=(src/'route_loading.css').read_text())
            page.add_script_tag(content=(src/'route_loading.js').read_text())
            page.evaluate('''()=>{window.ORSave={subscribe(){},pending(){return false},async enqueue(){window.saves=(window.saves||0)+1;}};if(!crypto.randomUUID)crypto.randomUUID=()=>Math.random().toString(36);window.fetch=async u=>{await new Promise(r=>setTimeout(r,400));if(u.endsWith('/fail'))return new Response(JSON.stringify({error:'Test failure'}),{status:500});if(u.endsWith('/board'))return new Response(JSON.stringify({id:'board',revision:'r',title:'Saved board',description:'',category:'',visibility:'private',rows:[{id:'r',label:'S',color:'#ff7f7f',items:[]}],bank:[],images:{},background:'#242424',fit:'cover',orientation:'square',tileSize:80,pin:true,pinBank:true}));return new Response(JSON.stringify({boards:[{id:'fail',title:'Broken board',updatedAt:'2025-01-01T00:00:00Z'},{id:'board',title:'Saved board',updatedAt:'2026-01-01T00:00:00Z'}]}));};}''')
            app=(src/'tiers/app.mjs').read_text().replace("import {sha256,PACK_MAX_BYTES} from '/manual-direct-upload.js';","const PACK_MAX_BYTES=12582912;const sha256=async()=>'';")
            page.add_script_tag(content=app)
            active="document.documentElement.classList.contains('or-route-loading')"
            self.assertTrue(page.evaluate(active));self.assertEqual(page.evaluate("getComputedStyle(document.documentElement,'::before').backgroundColor"),'rgb(255, 255, 255)');self.assertEqual(page.evaluate("getComputedStyle(document.documentElement,'::after').animationName"),'or-route-spinner')
            page.wait_for_function('!'+active)
            self.assertEqual(page.locator('.tl-card strong').all_text_contents(),['Saved board','Broken board']);page.locator('.tl-card').nth(1).click();self.assertTrue(page.evaluate(active));page.wait_for_function('!'+active);self.assertIn('Test failure',page.locator('#status').inner_text())
            page.locator('.tl-card').first.click();self.assertTrue(page.evaluate(active));page.wait_for_function('!'+active)
            self.assertTrue(page.locator('#editor').is_visible());self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'false');self.assertEqual(page.locator('#pinbank').get_attribute('aria-pressed'),'true');self.assertEqual(page.locator('#tools').evaluate('e=>getComputedStyle(e).position'),'static')
            self.assertTrue(page.locator('#focus-back').is_visible());self.assertFalse(page.locator('#tools').is_visible())
            page.locator('#restore-controls').click();page.wait_for_function("document.getElementById('focus-navigation').hidden")
            page.locator('#pin').click();self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'true')
            page.locator('#pinbank').click();self.assertEqual(page.locator('#pinbank').get_attribute('aria-pressed'),'false')
            self.assertFalse(page.evaluate('dirty'));self.assertEqual(page.evaluate('history.length'),0)
            self.assertTrue(page.evaluate('board.pin && board.pinBank'));dialogs=[]
            page.on('dialog',lambda d:(dialogs.append(d.message),d.accept()))
            page.locator('#back').click();self.assertTrue(page.locator('#library').is_visible());self.assertEqual(dialogs,[])
            self.assertEqual(page.evaluate('window.saves||0'),0)
            page.locator('.tl-card').first.click();page.wait_for_function('!'+active)
            self.assertEqual(page.locator('#pin').get_attribute('aria-pressed'),'false');self.assertTrue(page.locator('#focus-back').is_visible())
            page.locator('#restore-controls').click();page.wait_for_function("document.getElementById('focus-navigation').hidden")
            page.locator('#addrow').click();self.assertTrue(page.evaluate('dirty'))
            page.locator('#back').click();self.assertEqual(len(dialogs),1);self.assertFalse(page.evaluate('dirty'))
            page.locator('#new').click();page.wait_for_function("document.body.classList.contains('sorting-focus')");self.assertTrue(page.locator('#focus-back').is_visible());self.assertFalse(page.evaluate('dirty'))
            page.locator('#focus-back').click();self.assertEqual(len(dialogs),1)
            page.evaluate("window.testEnd=ORNavigation.begin();window.testEnd2=ORNavigation.begin();testEnd()")
            self.assertTrue(page.evaluate(active));page.evaluate('testEnd2()');self.assertFalse(page.evaluate(active))
            page.evaluate("void fetch('/save')");self.assertFalse(page.evaluate(active));self.assertEqual(errors,[]);browser.close()
if __name__=='__main__':unittest.main()
