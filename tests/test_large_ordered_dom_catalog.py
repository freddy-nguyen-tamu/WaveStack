"""Regression for the 1711-slot reader: no artificial ordered catalog count cap."""
import base64
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from PIL import Image
from reusable import chapter_script as cs

URL = 'https://reader.example.test/chapter/1/'

def plan_for(n):
    return {'url': URL, 'total': n, 'loaded': 1, 'items': [
        {'key': str(i), 'order': i, 'url': URL+'#reader-page-'+str(i),
         'filename': f'{i:04d}.png', 'selector': f'img[data-page="{i}"]'}
        for i in range(1, n+1)]}

class LargeOrderedCatalog(unittest.TestCase):
    def test_count_does_not_override_native_catalog_proof(self):
        for n in (500, 501, 1711, 2001, 10001):
            plan = plan_for(n)
            self.assertEqual(len(cs._ordered_dom_plan(plan, URL, 500)), n)
        plan = plan_for(1711)
        plan['total'] += 1
        with self.assertRaisesRegex(RuntimeError, 'incomplete native catalog'):
            cs._ordered_dom_plan(plan, URL)
        plan['total'] -= 1
        plan['items'][-1]['selector'] = plan['items'][0]['selector']
        with self.assertRaisesRegex(RuntimeError, 'invalid ordered slot'):
            cs._ordered_dom_plan(plan, URL)

    def test_full_1711_image_run_and_resume(self):
        plan = plan_for(1711)
        items = plan['items']
        expected = [(x['key'], x['url']) for x in items]
        adapter = SimpleNamespace(CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom',
            CHAPTER_DOWNLOAD_JS='test', READER_SELECTORS=['.reader'],
            script_download_expected=lambda *_: expected)
        calls = []
        stop = [True]
        def image(i):
            b = io.BytesIO()
            Image.new('RGB', (8, 8), (i % 256, i // 256, 0)).save(b, format='PNG')
            return b.getvalue()
        def rpc(action, payload, timeout):
            if action == 'script_dom_plan': return plan
            self.assertEqual(action, 'script_dom_read')
            x = payload['item']; i = x['order']; calls.append(i)
            if i == 502 and stop[0]: raise RuntimeError('simulated interruption')
            return dict(key=x['key'], url=x['url'], state='complete',
                        via='reader-https-original', width=8, height=8,
                        base64=base64.b64encode(image(i)).decode())
        page = SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)), content=lambda: 'fixture')
        chapter = SimpleNamespace(url=URL, chapter_id='1')
        config = {'max_pages_per_chapter':500, 'github_max_file_bytes':1000000}
        def acquire(folder):
            return cs.acquire(page,chapter,folder,adapter,config,None,lambda *a,**kw:None,lambda:'now','Chapter 1')
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            # A matching browser count alone is insufficient; HTML proof still required.
            adapter.script_download_expected=lambda *_: expected[:-1]
            with self.assertRaisesRegex(RuntimeError,'HTML catalog differs'): acquire(folder)
            self.assertEqual(calls,[])
            adapter.script_download_expected=lambda *_: expected
            with self.assertRaisesRegex(RuntimeError,'simulated interruption'): acquire(folder)
            self.assertEqual(calls,list(range(1,503)))
            self.assertFalse((folder/'chapter-complete.zip').exists())
            stop[0]=False; calls.clear()
            files, manifest=acquire(folder)
            self.assertEqual(calls,list(range(502,1712)))
            self.assertEqual([f.name for f in files],[f'{i:04d}.png' for i in range(1,1712)])
            self.assertEqual(manifest['total_images'],1711)
            with zipfile.ZipFile(folder/'chapter-complete.zip') as z:
                self.assertIsNone(z.testzip())
                self.assertEqual(json.loads(z.read('_report.json'))['total'],1711)
                for i, meta in enumerate(manifest['images'],1):
                    self.assertEqual(meta['sha256'],hashlib.sha256(image(i)).hexdigest())
                    self.assertEqual(z.read(f'{i:04d}.png'),image(i))
            calls.clear(); acquire(folder); self.assertEqual(calls,[])

if __name__=='__main__': unittest.main()
