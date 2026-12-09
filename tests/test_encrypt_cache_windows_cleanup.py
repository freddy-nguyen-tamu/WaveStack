"""Exercise Windows read-only unlink behavior without requiring Windows."""
import errno
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from reusable import encrypt_native as native

class CacheCleanupTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.state=Path(self.tmp.name);self.owner='testowner';self.repo='sample-vol-001'
        self.cache=self.state/'repos'/self.owner/self.repo
        self.obj=self.cache/'objects'/'00'/'object'
        self.obj.parent.mkdir(parents=True);self.obj.write_bytes(b'loose object')
        (self.cache/'HEAD').write_text('ref: refs/heads/main\n')
        self.obj.chmod(stat.S_IREAD)
        self.ledger=native.Ledger(self.state/'state.sqlite');self.addCleanup(self.ledger.db.close)
        self.ledger.remember_snapshot(self.owner,self.repo,True,'catalog','refs/heads/main','a'*40)

    def test_readonly_unlink_failure_recovers_and_preserves_checkpoint(self):
        real_rmtree=native.shutil.rmtree
        calls=[]
        def windows_rmtree(path,onerror=None):
            err=PermissionError(errno.EACCES,'Access is denied',str(self.obj))
            self.assertFalse(self.obj.stat().st_mode&stat.S_IWRITE)
            onerror(os.unlink,str(self.obj),(PermissionError,err,None))
            self.assertFalse(self.obj.exists());calls.append(path)
            real_rmtree(path)
        with patch.object(native.shutil,'rmtree',side_effect=windows_rmtree):
            native.release_cache(self.state,self.owner,self.repo)
        self.assertEqual(calls,[self.cache]);self.assertFalse(self.cache.exists())
        self.assertEqual(self.ledger.snapshot(self.owner,self.repo,True,'catalog'),('refs/heads/main','a'*40))

    def test_temporary_sharing_violation_retries(self):
        real_remove=native.remove_cache_tree
        with patch.object(native,'remove_cache_tree') as remove,patch.object(native.time,'sleep'):
            def attempt(path):
                if remove.call_count<3:raise PermissionError('sharing violation')
                real_remove(path)
            remove.side_effect=attempt
            native.release_cache(self.state,self.owner,self.repo)
        self.assertEqual(remove.call_count,3);self.assertFalse(self.cache.exists())

    def test_permanent_denial_preserves_checkpoint_and_stops(self):
        with patch.object(native,'remove_cache_tree',side_effect=PermissionError('locked')),patch.object(native.time,'sleep'):
            with self.assertRaisesRegex(native.Paused,'remote snapshot already verified'):
                native.release_cache(self.state,self.owner,self.repo)
        self.assertTrue(self.cache.exists());self.assertTrue(self.ledger.snapshot(self.owner,self.repo,True,'catalog'))
        self.obj.chmod(stat.S_IREAD|stat.S_IWRITE)

    def test_do_not_chmod_external_symlink(self):
        outside=self.state/'outside';outside.write_text('preserve');outside.chmod(stat.S_IREAD)
        link=self.cache/'objects'/'link'
        try:link.symlink_to(outside)
        except OSError:self.skipTest('symlinks unavailable')
        def windows_rmtree(path,onerror=None):
            error=PermissionError(errno.EACCES,'Access denied',str(link))
            onerror(os.unlink,str(link),(PermissionError,error,None))
        try:
            with patch.object(native.shutil,'rmtree',side_effect=windows_rmtree),self.assertRaises(PermissionError):native.remove_cache_tree(self.cache)
            self.assertEqual(outside.read_text(),'preserve');self.assertFalse(outside.stat().st_mode&stat.S_IWRITE)
        finally:outside.chmod(stat.S_IREAD|stat.S_IWRITE);self.obj.chmod(stat.S_IREAD|stat.S_IWRITE)

if __name__=='__main__':unittest.main()
