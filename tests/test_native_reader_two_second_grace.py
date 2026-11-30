"""Offline regression for the active five-series adapter's readiness gate."""
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from reusable import browser_bridge

ROOT = Path(__file__).resolve().parents[1]

class NativeReaderGrace(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('test_hive_adapter', ROOT/'site_specific/site_adapter.py')
        self.a=importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {'COMIC_ARCHIVER_QUEUE_ITEM':'hive'}):
            spec.loader.exec_module(self.a)
        self.url='https://comix.to/title/221k2-hive/6557321-chapter-6'

    def html(self, ident, number):
        data={'read':{'mangaHid':'221k2','chapterId':ident,'chapterNumber':number},'queries':{'["manga","detail","221k2"]':{'hid':'221k2','title':'Hive'}}}
        sync={'manga_id':'221k2','number':number}
        return ('<script type="application/json" id="initial-data">'+json.dumps(data)+'</script>'
                +'<script type="application/json" id="syncData">'+json.dumps(sync)+'</script>'
                +'<main class="rpage-main"><div>Translated by <strong>WebToon</strong></div></main>')

    def check(self, snapshots, expected, fails=False):
        trace=[]
        raw=iter(snapshots)
        def content():
            trace.append('read')
            return next(raw)
        page=SimpleNamespace(url=self.url,content=content)
        # Both adapter and bridge reference the stdlib time module. Record
        # exact sleeps without touching a browser or actually waiting.
        with patch.object(self.a.time,'sleep',side_effect=lambda n:trace.append(n)):
            if fails:
                with self.assertRaisesRegex(RuntimeError,'Native chapter identity mismatch'):
                    self.a._quiet(self.a._comix_document,page)
            else:
                _,url=self.a._quiet(self.a._comix_document,page)
                self.assertEqual(url,self.url)
        self.assertEqual(trace,expected)

    def test_ready_no_wait(self):
        self.check([self.html(6557321,6)],['read'])

    def test_hydration_recovers_in_two_seconds(self):
        self.check([self.html(123,5),self.html(6557321,6)],['read',2,'read'])

    def test_slow_reader_preserves_ten_second_fallback(self):
        stale=self.html(123,5)
        self.check([stale,stale,self.html(6557321,6)],['read',2,'read',10,'read'])

    def test_persistent_mismatch_fails_closed(self):
        stale=self.html(123,5)
        self.check([stale,stale,stale],['read',2,'read',10,'read'],fails=True)

if __name__=='__main__':
    unittest.main()
