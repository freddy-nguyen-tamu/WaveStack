
"""Offline regression for named native reader entries (no website requests)."""
import html
import importlib.util
import os
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]

def adapter(key):
    with patch.dict(os.environ,{'COMIC_ARCHIVER_QUEUE_ITEM':key}):
        spec=importlib.util.spec_from_file_location('toonily_catalog_fixture',ROOT/'site_specific/site_adapter.py')
        a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a);return a


def fixture(a,rows,current='chapter-0',reverse_footer=False):
    def menu(nav,items):
        return '<div id="'+nav+'"><div class="breadcrumb"><a href="'+a._BASE+'">'+a._SERIES_TITLE+'</a></div><div class="chapter-options">'+''.join(
            '<div class="chapter-option'+(' selected' if route==current else '')+'" data-value="'+html.escape(value,quote=True)+'" data-redirect="'+html.escape(url,quote=True)+'">'+html.escape(label)+'</div>'
            for route,value,url,label in items)+'</div></div>'
    return ('<link rel="canonical" href="'+a._BASE+current+'/"><h1 id="chapter-heading">'+a._SERIES_TITLE+' '+current+'</h1>'+menu('manga-reading-nav-head',rows)+menu('manga-reading-nav-foot',list(reversed(rows)) if reverse_footer else rows)+
            '<div class="reading-content"><div class="page-break"><img id="image-0" class="wp-manga-chapter-img"></div></div>')


@unittest.skipUnless("'sweet-guy':" in (ROOT/'site_specific/site_adapter.py').read_text(encoding='utf-8'), 'active adapter is not the Toonily queue')
class NamedCatalogTests(unittest.TestCase):
    def setUp(self):
        self.a=adapter('sweet-guy')
    def row(self,route,label):return (route,route,self.a._BASE+route+'/',label)
    def parse(self,rows,**kw):return self.a._native_catalog(fixture(self.a,rows,**kw),self.a._BASE+kw.get('current','chapter-0')+'/')
    def test_full_catalog_with_named_entry(self):
        rows=[self.row('creators-note',"Creator's Note")]+[self.row('chapter-'+str(i),'Chapter '+str(i)) for i in range(75,-1,-1)]
        self.assertEqual([r[0] for r in self.parse(rows)],list(map(str,range(76)))+['creators-note'])
    def test_native_order_retains_named_middle_and_fraction(self):
        rows=[self.row('chapter-2','Chapter 2'),self.row('interlude','Interlude'),self.row('chapter-1-5','Chapter 1.5'),self.row('chapter-0','Chapter 0')]
        for candidate in (rows,list(reversed(rows))):
            self.assertEqual([r[0] for r in self.parse(candidate,reverse_footer=True)],['0','1.5','interlude','2'])
    def test_named_reader_plan_and_title(self):
        rows=[self.row('creators-note',"Creator's Note"),self.row('chapter-0','Chapter 0')]
        raw=fixture(self.a,rows,current='creators-note');u=self.a._BASE+'creators-note/'
        self.assertEqual(self.a.script_download_expected(raw,u),[('1',u+'#reader-page-1')])
        self.assertEqual(self.a.native_chapter_titles_from_catalog(raw,u)['creators-note'],"Creator's Note")
        self.assertTrue(self.a.accept_catalog_title('creators-note',"Creator's Note"))
        self.assertFalse(self.a.accept_catalog_title('creators-note','Chapter 76'))
        class Page:
            url=u
            def content(self):return raw
        self.a.after_chapter_visit(Page(),u)
    def test_invalid_rows_not_silently_dropped(self):
        good=self.row('chapter-0','Chapter 0')
        cases=[('other','other','https://toonily.com/serie/another/other/','Other'),('creators-note','mismatch',self.a._BASE+'creators-note/','Note'),self.row('chapter-1','Chapter 2'),self.row('chapter-oops','Oops'),self.row('interlude','Chapter 2'),self.row('interlude',''),('interlude','interlude','','Interlude')]
        for bad in cases:
            with self.subTest(row=bad),self.assertRaises(RuntimeError):self.parse([bad,good])
    def test_conflicting_named_order_rejected(self):
        rows=[self.row('chapter-2','Chapter 2'),self.row('interlude','Interlude'),self.row('chapter-0','Chapter 0'),self.row('chapter-1','Chapter 1')]
        with self.assertRaisesRegex(RuntimeError,'inconsistent native menu'):self.parse(rows)
    def test_extension_config_stays_identical(self):
        other=adapter('love-parameter')
        self.assertEqual(other.CHAPTER_DOWNLOAD_JS,self.a.CHAPTER_DOWNLOAD_JS)
        self.assertEqual(other.EXTENSION_MATCHES,self.a.EXTENSION_MATCHES)
        self.assertEqual(other.BRIDGE_IMAGE_HOSTS,self.a.BRIDGE_IMAGE_HOSTS)
        self.assertNotEqual(other.SOURCE_NAME,self.a.SOURCE_NAME)

if __name__=='__main__':unittest.main()


