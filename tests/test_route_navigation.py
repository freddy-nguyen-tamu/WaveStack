"""Regression check against the native route shell sources already in the project."""
from pathlib import Path
from tempfile import TemporaryDirectory
import ast, importlib.util, os, unittest
from html.parser import HTMLParser
ROOT=Path(__file__).resolve().parents[1]
BASE=Path(os.environ.get('TIER_UI_BASE',ROOT))
spec=importlib.util.spec_from_file_location('tier_stage',ROOT/'reusable/open_reader_tierlists.py')
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
def constant(file,name):
    tree=ast.parse(file.read_text(encoding='utf-8'))
    for n in tree.body:
        if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id==name for t in n.targets):
            return ast.literal_eval(n.value)
    raise AssertionError(name)
class Links(HTMLParser):
    def __init__(self,text):
        super().__init__();self.links=[];self.feed(text)
    def handle_starttag(self,tag,attrs):
        if tag=='a':self.links.append(dict(attrs))
class Navigation(unittest.TestCase):
    def test_native_shells(self):
        r=BASE/'reusable'
        with TemporaryDirectory() as d:
            stage=Path(d)
            def write(name,text):
                p=stage/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text,encoding='utf-8')
            tree=ast.parse((r/'open_reader.py').read_text(encoding='utf-8'));fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_index_html');write('index.html',ast.literal_eval(fn.body[0].value))
            for route in ('courses','tribute','fable','arcade','games','arcade/bloody-roar-2','arcade/chaos-faction-2'):
                folder=route.split('/')[0];folder='arcade' if folder=='games' else folder
                write(route+'/index.html',(r/folder/'index.html').read_text(encoding='utf-8'))
            write('add-comic/index.html',(r/'manual_import_browser.html').read_text(encoding='utf-8'))
            write('comics/test/overview/index.html',constant(r/'comic_landing.py','HTML'))
            write('comics/test/index.html',(BASE/'reader/index.html').read_text(encoding='utf-8'))
            write('comics/test/settings.html',(BASE/'reader/settings.html').read_text(encoding='utf-8'))
            write('privacy/index.html',constant(r/'open_reader_journey.py','PRIVACY_HTML'))
            # Use actual equivalent Journey heading; its generated page includes an interpolated script.
            write('your-journey/index.html','<!doctype html><head></head><body><header><a href="/">← Open Reader</a><h1>Your Journey</h1></header></body>')
            write('courses/imported/index.html','<html><a href="/">Original content</a></html>')
            mod.stage_parent_navigation(stage)
            for path in ['index.html','courses/index.html','tribute/index.html','fable/index.html','arcade/index.html','games/index.html','arcade/bloody-roar-2/index.html','arcade/chaos-faction-2/index.html','add-comic/index.html','comics/test/overview/index.html','comics/test/settings.html','privacy/index.html','your-journey/index.html']:
                text=(stage/path).read_text(encoding='utf-8');links=Links(text).links;homes=[a for a in links if a.get('href')=='/']
                self.assertEqual(len(homes),1,path);self.assertEqual(homes[0].get('aria-label'),'Open Reader homepage',path);self.assertIn('src="/favicon.svg"',text,path)
                if path.startswith('arcade/') and path!='arcade/index.html':
                    self.assertEqual(homes[0]['id'],'home-return');self.assertTrue(any(a.get('href')=='/games/' and a.get('id')=='or-arcade-back' for a in links))
            reader=(stage/'comics/test/index.html').read_text();self.assertIn('href="./overview/">‹ Back</a>',reader)
            self.assertEqual((stage/'courses/imported/index.html').read_text(),'<html><a href="/">Original content</a></html>')
            before={str(p):p.read_bytes() for p in stage.rglob('*.html')};mod.stage_parent_navigation(stage);self.assertEqual(before,{str(p):p.read_bytes() for p in stage.rglob('*.html')})
if __name__=='__main__':unittest.main()
