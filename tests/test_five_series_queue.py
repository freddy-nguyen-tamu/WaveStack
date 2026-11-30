"""Offline contract tests for the active five-series queue."""
import importlib.util, os, json, unittest
from pathlib import Path
from unittest.mock import patch
from bs4 import BeautifulSoup
from reusable.bridge_manifest import generate_installed_manifests
ROOT=Path(__file__).resolve().parents[1]
KEYS=('bulmaxoolong','chainsaw-man-colored','duty-after-school','hive','sirens-lament')

def adapter(key):
    sp=importlib.util.spec_from_file_location('fixture_five_adapter',ROOT/'site_specific/site_adapter.py')
    a=importlib.util.module_from_spec(sp)
    with patch.dict(os.environ,{'COMIC_ARCHIVER_QUEUE_ITEM':key}):sp.loader.exec_module(a)
    return a

@unittest.skipUnless("'bulmaxoolong':" in (ROOT/'site_specific/site_adapter.py').read_text(encoding='utf-8'),'five-series queue inactive')
class FiveSeriesTests(unittest.TestCase):
    def test_shared_extension_and_isolation(self):
        aa=[adapter(k) for k in KEYS]
        self.assertEqual(tuple(k for k,_ in aa[0].SERIES_QUEUE),KEYS)
        self.assertEqual(len({a.CHAPTER_DOWNLOAD_JS for a in aa}),1)
        self.assertEqual(len({a.EXTENSION_MATCHES for a in aa}),1)
        self.assertEqual(len({a.SOURCE_NAME for a in aa}),5)
        for a in aa:
            self.assertEqual(a.CHAPTER_DOWNLOAD_TRANSPORT,'ordered-dom')
            for b in aa:self.assertEqual(bool(a.series_slug_from_url(b.DEFAULT_START_URL)),a is b)
    def comix_doc(self,a,group='WebToon'):
        ident,num=a._route(a.DEFAULT_START_URL)
        data={'read':{'mangaHid':a._HID,'chapterId':ident,'chapterNumber':int(num)},'queries':{json.dumps(['manga','detail',a._HID],separators=(',',':')):{'hid':a._HID,'title':a._SOURCE_TITLE}}}
        sync={'manga_id':a._HID,'number':int(num)}
        return f'<script id="initial-data" type="application/json">{json.dumps(data)}</script><script id="syncData" type="application/json">{json.dumps(sync)}</script><main class="rpage-main"><div class="rpage-main__inner"><div class="rpage-page" data-page="1"><img class="rpage-page__img" alt="Page 1"></div><div class="rpage-page" data-page="2"></div></div><div>Translated by <strong>{group}</strong></div></main><div class="rpage-progress"><button class="rpage-progress__seg" aria-label="Go to page 1"></button><button class="rpage-progress__seg" aria-label="Go to page 2"></button></div>'
    def test_comix_editions_and_unmounted_slots(self):
        for k in KEYS[2:]:
            a=adapter(k); raw=self.comix_doc(a)
            self.assertEqual(len(a.script_download_expected(raw,a.DEFAULT_START_URL)),2)
            with self.assertRaises(RuntimeError):a.script_download_expected(self.comix_doc(a,'Other'),a.DEFAULT_START_URL)
        a=adapter('duty-after-school');self.assertEqual(a.title_from_html(BeautifulSoup(self.comix_doc(a),'html.parser')),'Duty After School')
    def test_official_menu_ignores_duplicate_untitled_editions(self):
        a=adapter('sirens-lament')
        raw='<div class="rpage-modal--chaplist"><button class="rpage-chaplist__item"><span class="rpage-chaplist__num">Ch.5.1</span><span class="rpage-chaplist__title">Falling for Siren</span><span class="rpage-chaplist__group">WebToon<span aria-label="Official"></span></span></button><button class="rpage-chaplist__item"><span class="rpage-chaplist__num">Ch.5.1</span></button><div class="npager"><button class="npager__num" aria-current="page">1</button></div></div>'
        self.assertEqual(a._menu(BeautifulSoup(raw,'html.parser'))[0],{'5.1':'Ch.5.1 · Falling for Siren'})
    def test_single_volume_native_count(self):
        a=adapter('bulmaxoolong');u=a.DEFAULT_START_URL
        raw=f'<title>Page 1 of 2</title><link rel="canonical" href="{u}"><div id="readingNavTop"><span class="detail-name">BulmaXOolong</span></div><span id="totalPage">2</span><div id="readingImages"><div class="reading-page" data-page="1"><img data-page="1"></div><div class="reading-page" data-page="2"><img data-page="2"></div></div>'
        self.assertEqual(a.custom_chapters(raw,u,lambda *x:x),[('1','BulmaXOolong',u)])
        self.assertEqual(len(a.script_download_expected(raw,u)),2)
        with self.assertRaises(RuntimeError):a.script_download_expected(raw.replace('id="totalPage">2','id="totalPage">3'),u)
        self.assertEqual(len(a.script_download_expected(raw.replace('Page 1 of 2','BulmaXOolong'),u)),2)
    def test_hentai_mode_switch_before_full_plan(self):
        a=adapter('bulmaxoolong');u=a.DEFAULT_START_URL
        base=f'<title>BulmaXOolong</title><link rel="canonical" href="{u}"><div id="readingNavTop"><span class="detail-name">BulmaXOolong</span></div><span id="totalPage">2</span><div id="pagesList"><div data-paged="1">1</div><div data-paged="2">2</div></div>'
        partial=base+'<body class="reading-mode-single-page"><div id="readingImages"><div class="reading-page" data-page="1"><img data-page="1"></div></div></body>'
        full=base+'<body><div id="readingImages"><div class="reading-page" data-page="1"><img data-page="1"></div><div class="reading-page" data-page="2"></div></div></body>'
        self.assertEqual(a.custom_chapters(partial,u,lambda *x:x),[('1','BulmaXOolong',u)])
        with self.assertRaisesRegex(RuntimeError,'wrappers=1 expected=2'):a.script_download_expected(partial,u)
        from types import SimpleNamespace
        from unittest.mock import Mock
        bridge=Mock(); page=SimpleNamespace(url=u,context=SimpleNamespace(bridge=bridge))
        page.content=Mock(side_effect=[partial,full])
        a.after_chapter_visit(page,u)
        self.assertEqual([c.args[1]['selector'] for c in bridge.rpc.call_args_list],['label#pageModeSettingToggleBtn','label[for="all-pages-mode"]'])
        self.assertEqual(len(a.script_download_expected(full,u)),2)
        with self.assertRaisesRegex(RuntimeError,'menu/counter disagree'):a.script_download_expected(full.replace('id="totalPage">2','id="totalPage">3'),u)
        with self.assertRaisesRegex(RuntimeError,'ordering mismatch'):a.script_download_expected(full.replace('data-page="2"','data-page="3"'),u)
        # Native menu alone can prove total if the title and counter have no number.
        self.assertEqual(len(a.script_download_expected(full.replace('id="totalPage">2','id="totalPage">'),u)),2)
    def test_colored_catalog_and_exact_pages(self):
        a=adapter('chainsaw-man-colored');u=a.DEFAULT_START_URL
        options=''.join(f'<option value="{u.replace("chapter-1/",f"chapter-{i}/")}">CH# {i}</option>' for i in range(97,0,-1))
        menus=f'<select aria-label="Select Chapter">{options}</select>'*2
        raw=f'<title>Chainsaw Man Colored Chapter 1</title><meta property="og:url" content="{u}">{menus}<div class="js-pages-container"><div class="text-center"><img class="js-page" alt="Chainsaw Man Colored Chapter 1 - Page 1"><noscript><img class="js-page"></noscript></div></div>'
        cat=a.custom_chapters(raw,u,lambda *x:x);self.assertEqual(len(cat),97);self.assertEqual(cat[0][0],'1');self.assertEqual(cat[-1][0],'97');self.assertEqual(len(a.script_download_expected(raw,u)),1)
        with self.assertRaises(RuntimeError):a.custom_chapters(raw.replace('CH# 97','Different',1),u,lambda *x:x)
if __name__=='__main__':unittest.main()
