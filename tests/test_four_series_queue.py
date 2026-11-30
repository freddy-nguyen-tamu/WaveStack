"""Offline adapter fixtures for four native readers; no source traffic."""
import importlib.util
import os
import unittest
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from bs4 import BeautifulSoup
from reusable.bridge_manifest import generate_installed_manifests

ROOT=Path(__file__).resolve().parents[1]

def adapter(key):
    spec=importlib.util.spec_from_file_location('fixture_adapter',ROOT/'site_specific/site_adapter.py')
    a=importlib.util.module_from_spec(spec)
    with patch.dict(os.environ,{'COMIC_ARCHIVER_QUEUE_ITEM':key}): spec.loader.exec_module(a)
    return a


def doc(a,body,url=None):
    title = "Can I Help You?" if a._SELECTED=="can-i-help-you-ajeossi" else a._SERIES_TITLE
    return f'<html><head><link rel="canonical" href="{url or a.DEFAULT_START_URL}"></head><body><h1 id="chapter-heading">{title} Chapter {a._route_number(url or a.DEFAULT_START_URL)}</h1>{body}</body></html>'


@unittest.skipUnless("'red-light':" in (ROOT/'site_specific/site_adapter.py').read_text(encoding='utf-8'), 'historical four-series adapter not active')
class FourSeriesTests(unittest.TestCase):
    def test_queue_and_shared_script(self):
        a=adapter('red-light'); keys=[k for k,_ in a.SERIES_QUEUE]
        self.assertEqual(keys,['red-light','cohabitation','can-i-help-you-ajeossi','loser-team-201'])
        aa=[adapter(k) for k in keys]
        self.assertEqual(len({x.SOURCE_NAME for x in aa}),4)
        self.assertEqual(len({x.CHAPTER_DOWNLOAD_JS for x in aa}),1)
        self.assertEqual(len({x.EXTENSION_MATCHES for x in aa}),1)
        for x in aa:
            self.assertEqual(x.CHAPTER_DOWNLOAD_TRANSPORT,'ordered-dom')
            for y in aa:
                self.assertEqual(bool(x.series_slug_from_url(y.DEFAULT_START_URL)),x is y)

    def test_complete_catalogs_and_titles(self):
        for k,count in [('red-light',66),('cohabitation',54),('can-i-help-you-ajeossi',64)]:
            with self.subTest(k=k):
                a=adapter(k); rows=[]
                for n in range(1,count+1):
                    route=f'chapter-{n:02d}' if k=='red-light' else f'chapter-{n}'
                    if n==count and k!='can-i-help-you-ajeossi':route+='-the-end'
                    url=a._BASE+route+'/'
                    title=f'Chapter {n}'+(' - The End' if n==count else '')
                    if k=='red-light':rows.append(f'<a class="chapter-item" href="{url}">{title}</a>')
                    elif k=='cohabitation':rows.append(f'<option data-redirect="{url}">{title}</option>')
                    else:rows.append(f'<div class="chapter-option" data-value="{route}" data-redirect="{url}">{title}</div>')
                wrap=lambda x: ''.join(f'<div id="{region}"><div class="chapter-options">{x}</div></div>' for region in ('manga-reading-nav-head','manga-reading-nav-foot')) if k=='can-i-help-you-ajeossi' else x if k=='red-light' else '<select class="'+('single-chapter-select' if k=='cohabitation' else 'navi-change-chapter')+'">'+x+'</select>'
                raw=doc(a,wrap(''.join(reversed(rows))))
                cat=a._native_catalog(raw,a.DEFAULT_START_URL)
                self.assertEqual(len(cat),count);self.assertEqual(cat[0][0],'1');self.assertEqual(cat[-1][0],str(count))
                self.assertEqual(cat[-1][2],f'Chapter {count}'+' - The End')
                with self.assertRaisesRegex(RuntimeError,'incomplete'):a._native_catalog(doc(a,wrap(rows[0])),a.DEFAULT_START_URL)

    def test_all_native_slots_including_unmounted(self):
        for k,body,expected in [
            ('red-light','<div id="imagesList"><div class="image-page" data-page="1"><img class="reading-image" alt="Page 1"></div><div class="image-page" data-page="2"><img class="reading-image" alt="Page 2"></div></div>',2),
            ('cohabitation','<div class="reading-content"><div class="page-break"><img class="wp-manga-chapter-img" id="image-0"></div></div>',1),
            ('can-i-help-you-ajeossi','<div class="reading-content"><div class="page-break"><img class="wp-manga-chapter-img" id="image-0"></div></div>',1),
            ('loser-team-201','<main><div><div data-page-index="0"><img data-dimmable alt="Page 1"></div><div data-page-index="1"><div></div></div></div></main>',2),
        ]:
            with self.subTest(k=k):
                a=adapter(k);raw=doc(a,body);plan=a.script_download_expected(raw,a.DEFAULT_START_URL)
                self.assertEqual(len(plan),expected)
                self.assertEqual(plan[-1],(str(expected),a.DEFAULT_START_URL+'#reader-page-'+str(expected)))

    def test_toonz_native_next_preserves_urls_and_titles(self):
        a=adapter('loser-team-201');u=a.DEFAULT_START_URL;v=a._BASE+'chapter/1.5'
        first=doc(a,f'<a aria-label="Next chapter" href="{v}"></a>',u)
        second=doc(a,'',v).replace('Chapter 1.5</h1>','Chapter 1.5 - Native subtitle</h1>')
        page=SimpleNamespace(url=u,content=lambda:second)
        visits=[]
        def visit(page,url):visits.append(url);page.url=url
        chapter=lambda k,t,url:SimpleNamespace(chapter_id=k,label=t,url=url)
        result=a.custom_browser_chapters(SimpleNamespace(pages=[page]),u,first,chapter,visit)
        self.assertEqual(visits,[v]);self.assertEqual([x.chapter_id for x in result],['0','1.5']);self.assertEqual(result[-1].label,'Chapter 1.5 - Native subtitle')

    def test_quiet_grace_does_not_navigate(self):
        a=adapter('red-light');calls=[]
        page=SimpleNamespace(url=a.DEFAULT_START_URL,content=lambda:(calls.append('read') or ('ready' if len(calls)>1 else 'not ready')))
        def parse(raw,url):
            if raw!='ready':raise RuntimeError('missing')
            return raw
        with patch('reusable.browser_bridge._quiet_reader_image_wait',side_effect=lambda _:calls.append('quiet')):
            self.assertEqual(a._quiet_retry(parse,page),'ready')
        self.assertEqual(calls,['read','quiet','read'])

if __name__=='__main__':unittest.main()
