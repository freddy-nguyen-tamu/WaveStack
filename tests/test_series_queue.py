
"""Offline regression coverage for the opt-in sequential series launcher."""
import contextlib
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
import run


class SeriesQueueTests(unittest.TestCase):
    queue=(('a','First'),('b','Second'),('c','Third'))

    def execute(self, codes=(0,0,0), argv=('--authorized','--no-shutdown')):
        calls=[]
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            registry=root/'.archiver_state/open_reader_registry.json'
            def call(cmd,cwd,env):
                calls.append((cmd,cwd,env[run._QUEUE_ENV]))
                code=codes[len(calls)-1]
                if code==0 and not registry.exists():
                    registry.parent.mkdir(parents=True,exist_ok=True)
                    registry.write_text('{}')
                return code
            with mock.patch.object(run,'ROOT',root), contextlib.redirect_stdout(io.StringIO()):
                try:
                    run._run_series_queue(self.queue,list(argv),call=call)
                except SystemExit as exc:
                    return calls,exc.code
        return calls,0

    def test_runs_in_order_and_preserves_state_selection(self):
        calls,code=self.execute()
        self.assertEqual(code,0)
        self.assertEqual([x[2] for x in calls],['a','b','c'])
        for cmd,_,_ in calls:
            self.assertIn('--require-complete',cmd)
            self.assertIn('--authorized',cmd)
            self.assertIn('--resume',cmd)
            self.assertIn('--no-shutdown',cmd)
        self.assertIn('full',calls[0][0]);self.assertIn('comic',calls[1][0])
        self.assertIn('--skip-initial-github-check',calls[1][0])

    def test_failure_and_interrupt_never_advance_queue(self):
        for failed in (3,130,-2,3221225786):
            with self.subTest(failed=failed):
                calls,code=self.execute((0,failed,0))
                self.assertEqual([x[2] for x in calls],['a','b'])
                self.assertEqual(code,130 if failed in run._RETRY_INTERRUPT_CODES else failed)

    def test_shutdown_only_on_final_verified_comic(self):
        calls,code=self.execute(argv=('--authorized','--shutdown-on-complete'))
        self.assertEqual(code,0)
        self.assertNotIn('--shutdown-on-complete',calls[0][0])
        self.assertNotIn('--shutdown-on-complete',calls[1][0])
        self.assertIn('--shutdown-on-complete',calls[2][0])

    def test_confirmed_deferred_proceeds_but_suppresses_shutdown(self):
        calls,code=self.execute((0,77,0),argv=('--authorized','--shutdown-on-complete'))
        self.assertEqual(code,0)
        self.assertEqual([x[2] for x in calls],['a','b','c'])
        self.assertIn('--no-shutdown',calls[2][0])

    def test_rights_refusal_stops_before_any_child(self):
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
            run._run_series_queue(self.queue,['--no-shutdown'],call=lambda *a,**k:self.fail('launched without rights'),prompt=lambda _: 'NO')

    def test_maintenance_is_not_a_queue(self):
        with mock.patch.dict(os.environ,{run._QUEUE_ENV:'a'}):
            self.assertEqual(run._configured_series_queue([]),())
        self.assertEqual(run._configured_series_queue(['--status']),())
        self.assertEqual(run._configured_series_queue(['--resume','--authorized']),())

    def test_gap_gate_requires_real_reports_and_complete_catalog(self):
        import sqlite3,json
        from reusable import engine
        db=sqlite3.connect(':memory:');db.execute('CREATE TABLE chapters(chapter_id,url,status,published_url)')
        url='https://example.test/chapter/2';db.executemany('INSERT INTO chapters VALUES(?,?,?,?)',[('1','https://example.test/chapter/1','PUBLISHED_VERIFIED','https://reader.test/chapter/1'),('2',url,'SOURCE_SERVER_DEFERRED',None)])
        with tempfile.TemporaryDirectory() as tmp,mock.patch.object(engine,'DATA',Path(tmp)),mock.patch.object(engine,'_catalog_complete',return_value=True):
            self.assertFalse(engine._only_confirmed_source_gaps(db))
            folder=Path(tmp)/'temporary_downloads'/'2';folder.mkdir(parents=True)
            report={'chapter_id':'2','chapter_url':url,'failures':{'5':{'url':'https://cdn.test/page.jpg','status':404,'reason':'confirmed_image_http_404','debugger_confirmed':True}}}
            (folder/'confirmed_server_failures.json').write_text(json.dumps(report))
            self.assertTrue(engine._only_confirmed_source_gaps(db))
            db.execute("UPDATE chapters SET status='DISCOVERED' WHERE chapter_id='1'");self.assertFalse(engine._only_confirmed_source_gaps(db))
        db.close()

    def test_engine_incomplete_publication_is_not_success(self):
        from reusable import engine, title_reconcile
        for completed in (False,True):
            with self.subTest(completed=completed), contextlib.ExitStack() as stack:
                db=mock.MagicMock()
                stack.enter_context(mock.patch.object(engine,'DATA',engine.DATA))
                stack.enter_context(mock.patch.object(engine,'init_db',return_value=db))
                for name in ('_inherit_shared_github_auth','archive_run','event','status'):
                    stack.enter_context(mock.patch.object(engine,name))
                stack.enter_context(mock.patch.object(engine,'get_option',return_value=None))
                stack.enter_context(mock.patch.object(engine,'deploy_run',return_value='https://open-reader.example.workers.dev'))
                stack.enter_context(mock.patch.object(engine,'all_work_completed',return_value=completed))
                stack.enter_context(mock.patch.object(engine,'_only_confirmed_source_gaps',return_value=False))
                stack.enter_context(mock.patch.object(title_reconcile,'reconcile_native_titles'))
                shutdown=stack.enter_context(mock.patch.object(engine,'request_windows_shutdown_after_completion'))
                stack.enter_context(mock.patch.object(sys,'argv',['comic_archiver.py','--resume','--authorized','--require-complete','--shutdown-on-complete']))
                stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                if completed:
                    engine.main();shutdown.assert_called_once()
                else:
                    with self.assertRaisesRegex(RuntimeError,'QUEUE_COMPLETION_PENDING'):
                        engine.main()
                    shutdown.assert_not_called()

if __name__=='__main__':unittest.main()

