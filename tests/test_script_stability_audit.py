"""Regression coverage for reusable script-mode recovery, no network or site access."""
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from PIL import Image
from reusable import chapter_script as cs
from reusable.image_checkpoint import ChapterImageCheckpoint
from reusable.source_session import SourceRequestGuard, SourceAccessPaused

class StabilityTests(unittest.TestCase):
    def test_fresh_url_catalog_rotates_staging_not_chapter_identity(self):
        url='https://reader.example/chapter/1'
        old=[dict(key='1',url='https://cdn.example/old.jpg',filename='0001.jpg')]
        new=[dict(old[0],url='https://other.example/new.jpg')]
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            a=cs._token(folder,url,old)
            with self.assertRaisesRegex(RuntimeError,'catalog changed'):
                cs._token(folder,url,new)
            b=cs._token(folder,url,new,refresh_urls=True)
            self.assertNotEqual(a,b)
            self.assertEqual(cs._token(folder,url,new,refresh_urls=True),b)
            with self.assertRaisesRegex(RuntimeError,'identity invalid'):
                cs._token(folder,url+'/other',new,refresh_urls=True)
    def test_truncated_jpeg_not_checkpointed(self):
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d); url='https://reader.example/chapter/1'
            cp=ChapterImageCheckpoint(folder,'1',url)
            out=io.BytesIO();Image.new('RGB',(128,128),'red').save(out,format='JPEG')
            broken=out.getvalue()[:-30]
            with Image.open(io.BytesIO(broken)) as im: im.verify() # old check accepted it
            with self.assertRaises(OSError):
                cs._save_bytes(broken,dict(key='1',order=1,url=url),folder,cp,1000000)
            self.assertFalse(cp.data['images']);self.assertFalse((folder/'0001.jpg').exists())
    def test_rate_limit_from_ordered_receipt_persists_cooldown(self):
        url='https://reader.example/chapter/1'
        item=dict(key='1',order=1,url=url+'#reader-page-1',filename='0001.png',selector='img')
        def rpc(action,payload,timeout):
            if action=='script_dom_plan':return dict(url=url,items=[item],total=1,loaded=1)
            return dict(key='1',url=item['url'],state='denied',status=429,reason='HTTP 429')
        page=SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)),content=lambda:'html')
        adapter=SimpleNamespace(CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom',CHAPTER_DOWNLOAD_JS='test',READER_SELECTORS=['.reader'],script_download_expected=lambda *_:[('1',item['url'])])
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d);guard=SourceRequestGuard(folder)
            with self.assertRaises(SourceAccessPaused) as cm:
                cs.acquire(page,SimpleNamespace(url=url,chapter_id='1'),folder,adapter,dict(max_pages_per_chapter=100,github_max_file_bytes=1000000),guard,lambda *a,**k:None,lambda:'now','One')
            self.assertTrue(cm.exception.resume_at_utc)
            self.assertIn('reader.example',json.loads((folder/'source_cooldowns.json').read_text()))
