
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from bs4 import BeautifulSoup
from site_specific import site_adapter as a
from reusable import bridge_manifest
from reusable.browser_bridge import LocalBridge
from reusable import engine

@unittest.skipUnless(a.SOURCE_NAME=='mangafire-mato-seihei-no-slave','active adapter is another site')
class MangaFireNativeMenuTests(unittest.TestCase):
    def test_native_progress_uses_all_slots_not_only_mounted_images(self):
        s=BeautifulSoup('<div class="reader-progress" role="progressbar" aria-valuemax="34">'+''.join(f'<button class="reader-progress__seg" aria-label="Page {i}"></button>' for i in range(1,35))+'</div><div class="reader__paged"><img alt="page 1"></div>','html.parser')
        self.assertEqual(len(a.script_download_expected(str(s),a.DEFAULT_START_URL)),34)
        s.select('button')[-1].decompose()
        with self.assertRaises(RuntimeError): a._slots(s)
    def test_pagination_clicks_official_variants_and_uses_actual_urls(self):
        # Fake native reader with two menu pages and duplicate release.
        rows={1:[('2','Final',False,'9002'),('1.5','Extra',False,'9015')],2:[('1','Wrong title',False,'9011'),('1','Official title',True,'9001'),('0','Prologue',True,'9000')]}
        class Page:
            def __init__(self):
                self.url=a.DEFAULT_START_URL; self.number='2';self.menu=False;self.p=2;self.active=1
                self.context=SimpleNamespace(bridge=SimpleNamespace(rpc=self.rpc))
            def content(self):
                s=f'<title>Mato Seihei no Slave - Chapter {self.number}</title><button class="reader__pill-ch">Ch. {self.number} / 2</button><button aria-label="Chapters"></button><div class="reader-progress" role="progressbar" aria-valuemax="3">'+''.join(f'<button class="reader-progress__seg" aria-label="Page {i}"></button>' for i in range(1,4))+'</div><div class="reader__paged"><div class="swiper-slide-active"><img class="reader-img" alt="page '+str(self.active)+'"></div></div>'
                if self.menu:
                    s+='<div class="reader-modal__panel reader-chapters"><button class="reader-chapters__tab is-active">Chapters</button><button class="select"><span class="select__label">Lang</span><span class="select__value">🇬🇧 English</span></button><button class="select"><span class="select__label">Type</span><span class="select__value">All</span></button><button class="segment__btn--active">Chapter ↓</button><div class="reader-chapters__list">'
                    for n,t,o,_ in rows[self.p]:
                        s+='<button class="reader-chapters__item"><span class="reader-chapters__flag">🇬🇧</span><span class="reader-chapters__num">Ch. '+n+'</span><span class="reader-chapters__name">'+t+'</span>'+('<span class="reader-chapters__badge" title="Official"></span>' if o else '')+'</button>'
                    s+='</div>'+''.join(f'<button class="npager__num" {"aria-current=page" if i==self.p else ""}>{i}</button>' for i in (1,2))+'</div>'
                return s
            def rpc(self,action,payload,timeout):
                selector=payload['selector']
                if action=='catalog_navigate_button':
                    import re
                    n,t,o,uid=rows[self.p][int(re.search(r'nth-child\((\d+)\)',selector).group(1))-1]
                    self.url=a._SITE+a._PATH+uid;self.number=n;self.menu=False;self.active=1
                elif 'npager__num' in selector: self.p=int(payload['text'])
                elif 'reader-progress__seg' in selector:
                    import re
                    self.active=int(re.search(r'Page (\d+)',selector).group(1))
                else: self.menu=True;self.p=1
                return {'clicked':True}
        page=Page();ctx=SimpleNamespace(new_page=lambda:page)
        result=a.custom_browser_chapters(ctx,page.url,page.content(),engine.Chapter,lambda *x:None)
        self.assertEqual([c.chapter_id for c in result],['0','1','1.5','2'])
        self.assertEqual([c.url.rsplit('/',1)[1] for c in result],['9000','9001','9015','9002'])
        self.assertEqual(result[1].label,'Chapter 1 - Official title')
        a.prepare_ordered_dom_slot(page,page.url,3)
        self.assertEqual(page.active,3)
    def test_scoped_cdn_families(self):
        hosts=bridge_manifest._hosts(a)
        self.assertIn('https://*.mfcdn1.xyz/*',hosts)
        b=LocalBridge(a.DEFAULT_START_URL,image_hosts=a.BRIDGE_IMAGE_HOSTS)
        self.assertTrue(b.image_host_allowed('pw6.mfcdn1.xyz'))
        self.assertTrue(b.image_host_allowed('o48.mfcdn3.xyz'))
        self.assertFalse(b.image_host_allowed('evil-mfcdn1.xyz'))
        self.assertFalse(b.image_host_allowed('mfcdn1.xyz.evil.test'))
