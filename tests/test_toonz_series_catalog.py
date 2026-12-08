"""Catalog-first Toonz regression. The list fixture models the observed live
12/123 layout; its unobserved chapter IDs are deliberately synthetic."""
import importlib.util, os, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from decimal import Decimal
from reusable.bridge_manifest import generate_installed_manifests

ROOT=Path(__file__).resolve().parents[1]

def adapter():
    spec=importlib.util.spec_from_file_location('test_toonz_adapter',ROOT/'site_specific/site_adapter.py')
    a=importlib.util.module_from_spec(spec)
    with patch.dict(os.environ,{'COMIC_ARCHIVER_QUEUE_ITEM':'sweat-and-soap'}):spec.loader.exec_module(a)
    return a

class ToonzCatalog(unittest.TestCase):
    series='https://toonz.to/manga/sweat-and-soap-3ol8w'
    seed='https://toonz.to/manga/sweat-and-soap/chapter/1-n4cu4'
    # Current reader captures verify this actual catalog link and aliases.
    reader='<title>Chapter 1 – Sweat and Soap | Toonz</title><link rel="canonical" href="'+seed+'"><h1>Sweat and Soap Chapter 1</h1><a href="/manga/sweat-and-soap-3ol8w" aria-label="Back to Sweat and Soap"></a><main><div class="fixed inset-0 overflow-y-auto bg-black"><div data-page-index="0"></div></div></main><a aria-label="Next chapter" href="/manga/sweat-and-soap-3ol8w/chapter/2-zdvdk">Next</a>'
    def setUp(self):self.a=adapter()
    def catalog(self,phase):
        nums=sorted([str(i) for i in range(1,112)]+[str(i)+'.5' for i in range(1,13)],key=Decimal,reverse=True)
        if phase!='full':nums=nums[:12]
        def row(n):
            opaque={'1':'n4cu4','2':'zdvdk','111':'gx7fm'}.get(n,'fixture')
            return f'<a href="{self.series}/chapter/{n}-{opaque}"><span>Ch. {n}</span><span>48p</span></a>'
        control='<button type="button"><span>Show all 123 chapters</span><span>· 111 hidden</span></button>' if phase!='full' else ''
        loading=' · loading all…' if phase=='loading' else ''
        return '<title>Sweat and Soap Manga – Read Online Free | Toonz</title><h1>Sweat and Soap</h1><p>109 chapters</p><a href="'+self.seed+'">Start reading</a><section><h2>Chapters</h2><button>Newest First</button>'+''.join(map(row,nums))+control+'<p>123 chapters total'+loading+'</p></section><a href="/manga/different/chapter/999-other">Ch. 999</a>'
    def test_catalog_first_and_normal_expand(self):
        a=self.a; visits=[]; calls=[]; reads=iter([self.catalog('loading'),self.catalog('collapsed'),self.catalog('full')])
        page=SimpleNamespace(url=self.seed,content=lambda:next(reads))
        def rpc(action,payload,timeout):
            calls.append((action,payload));self.assertEqual(payload['url'],self.series);return {'clicked':True}
        page.context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc))
        def visit(p,u):visits.append(u);p.url=u
        with patch.object(a.time,'sleep'):
            rows=a.custom_browser_chapters(SimpleNamespace(pages=[page]),self.seed,self.reader,lambda *x:x,visit)
        self.assertEqual(visits,[self.series]);self.assertEqual(len(calls),1);self.assertEqual(calls[0][0],'catalog_button')
        self.assertEqual(len(rows),123);self.assertEqual([Decimal(r[0]) for r in rows],sorted(Decimal(r[0]) for r in rows));self.assertEqual(rows[0][0],'1');self.assertEqual(rows[-1][0],'111')
        self.assertTrue(rows[0][2].endswith('/1-n4cu4'));self.assertTrue(rows[-1][2].endswith('/111-gx7fm'))
    def test_already_expanded_does_not_click(self):
        a=self.a;page=SimpleNamespace(url=self.series,content=lambda:self.catalog('full'))
        rows=a.custom_browser_chapters(SimpleNamespace(pages=[page]),self.seed,self.reader,lambda *x:x,lambda p,u:None)
        self.assertEqual(len(rows),123)
    def test_partial_cannot_be_complete(self):
        a=self.a;total,rows,control=a._toonz_catalog_snapshot(self.catalog('collapsed'),self.series,self.seed)
        self.assertEqual((total,len(rows)),(123,12));self.assertTrue(control.startswith('Show all'))
        with self.assertRaisesRegex(RuntimeError,'starting release'):
            a._toonz_catalog_snapshot(self.catalog('full').replace('1-n4cu4','1-wrong'),self.series,self.seed)
        with self.assertRaisesRegex(RuntimeError,'route/label disagree'):
            a._toonz_catalog_snapshot(self.catalog('full').replace('Ch. 111','Ch. 112'),self.series,self.seed)
    def test_same_chapter_alias_and_wrong_release(self):
        a=self.a;alias=self.series+'/chapter/1-n4cu4'
        self.assertEqual(a.script_download_expected(self.reader,alias),[('1',alias+'#reader-page-1')])
        self.assertEqual(a.ORDERED_DOM_DOCUMENT_IDENTITY,'location')
        with self.assertRaisesRegex(RuntimeError,'Canonical chapter mismatch'):
            a.script_download_expected(self.reader,self.series+'/chapter/1-wrong')
    def test_manifest_scope(self):
        a=self.a
        self.assertTrue(any(self.series.startswith(p.split('*')[0]) for p in a.EXTENSION_MATCHES))
        self.assertFalse(any('https://toonz.to/manga/other'.startswith(p.split('*')[0]) for p in a.EXTENSION_MATCHES))

if __name__=='__main__':unittest.main()
