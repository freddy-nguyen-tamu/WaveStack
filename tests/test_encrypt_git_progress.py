import subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from reusable import encrypt_native as native

class ProgressTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.repo=object.__new__(native.NativeRepo)
        self.repo.repo='test-vol-001';self.repo.git=sys.executable
        self.repo.cache=Path(self.tmp.name);self.repo.env=native.clean_env()
    def test_progress_and_isolated_input(self):
        logs=[]
        script="import sys,time; assert sys.stdin.read()==''; print('Receiving objects: 42% (42/100), 8.0 MiB',file=sys.stderr,flush=True); time.sleep(5.4); print('done')"
        with patch.object(native,'note',logs.append):
            result=self.repo.visible_git(('-c',script),None,False,15)
        self.assertEqual(result.returncode,0);self.assertEqual(result.stdout.strip(),b'done')
        self.assertTrue(any('Receiving objects: 42%' in s for s in logs),logs)
        self.assertTrue(any('finished' in s for s in logs),logs)
    def test_timeout(self):
        with patch.object(native,'note',lambda _:None):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.repo.visible_git(('-c','import time;time.sleep(10)'),None,False,.2)
    def test_stop_read(self):
        with patch.object(native,'note',lambda _:None),patch.object(native,'stop_check',side_effect=native.Paused('Stopped')):
            with self.assertRaises(native.Paused):
                self.repo.visible_git(('-c','import time;time.sleep(10)'),None,False,15)

if __name__=='__main__':unittest.main()
