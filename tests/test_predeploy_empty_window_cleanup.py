
import unittest
from unittest.mock import patch, Mock
from types import SimpleNamespace
from reusable import browser_bridge as bridge, engine
from site_specific import site_adapter as adapter

class PredeployCleanupTests(unittest.TestCase):
    def test_last_window_disappears_before_extension_receipt(self):
        fake=Mock()
        fake.ready.wait.return_value=False
        with patch.object(bridge,'LocalBridge',return_value=fake), patch.object(bridge,'_windows_no_visible_browser_windows',side_effect=[False,True]):
            result=bridge.request_retry_window_cleanup('https://example.com/',confirm_last_window=True)
        self.assertEqual(result,{'closed':None,'remaining':0,'verified_by':'no-visible-browser-windows'})
        fake.start.assert_called_once();fake.close.assert_called_once()
    def test_no_windows_does_not_start_bridge(self):
        with patch.object(bridge,'LocalBridge') as factory,patch.object(bridge,'_windows_no_visible_browser_windows',return_value=True):
            result=bridge.request_retry_window_cleanup('https://example.com/',confirm_last_window=True)
        self.assertEqual(result['remaining'],0);factory.assert_not_called()
    def test_verified_cleanup_before_focused_publication(self):
        from reusable import open_reader_focused
        calls=[]
        with patch.object(bridge,'cleanup_before_deployment',side_effect=lambda url:calls.append(('cleanup',url))),patch.object(open_reader_focused,'publish',side_effect=lambda *a,**kw:calls.append(('publish',kw['scope'])) or 'https://example.com'):
            self.assertEqual(engine.deploy_run(None,update_scope='site'),'https://example.com')
        self.assertEqual(calls,[('cleanup',adapter.DEFAULT_START_URL),('publish','site')])
    def test_remaining_windows_trigger_second_request(self):
        with patch.object(bridge,'os',SimpleNamespace(name='nt')),patch.object(bridge,'request_retry_window_cleanup',side_effect=[{'closed':1,'remaining':1},{'closed':1,'remaining':0}]) as cleanup,patch('builtins.print') as out:
            bridge.cleanup_before_deployment('https://example.com/')
        self.assertEqual(cleanup.call_count,2);self.assertIn('BROWSER_PREDEPLOY_EMPTY_WINDOW_CLEANUP:',out.call_args.args[0])
    def test_missing_receipt_not_claimed_success(self):
        with patch.object(bridge,'os',SimpleNamespace(name='nt')),patch.object(bridge,'request_retry_window_cleanup',return_value=None),patch('builtins.print') as out:
            bridge.cleanup_before_deployment('https://example.com/')
        self.assertIn('UNCONFIRMED',out.call_args.args[0])

@unittest.skipUnless(adapter.SOURCE_NAME=='hentairead-omodume-box-53','active adapter is another site')
class NewAdapterTests(unittest.TestCase):
    def test_single_chapter_catalog_and_separate_identity(self):
        url=adapter.DEFAULT_START_URL
        self.assertEqual(url,'https://hentairead.com/hentai/omodume-box-53/english/')
        self.assertEqual(adapter.SERIES_SLUG_HINT,'mato-seihei-no-slave-omodume-box-53')
        self.assertEqual(adapter.CHAPTER_DOWNLOAD_TRANSPORT,'ordered-dom')
        # Synthetic native structure, NOT an assertion about the live page count.
        html=f'<title>Reading example Page 1 of 2</title><link rel="canonical" href="{url}"><div id="readingImages"><div class="reading-page" data-page="1"><img data-page="1"></div><div class="reading-page" data-page="2"><img data-page="2"></div></div>'
        self.assertEqual(adapter.custom_chapters(html,url,lambda *a:a),[('1','Chapter 1',url)])
        self.assertEqual(adapter.script_download_expected(html,url+'p/2/'),[('1',url+'#reader-page-1'),('2',url+'#reader-page-2')])
        self.assertIsNone(adapter._chapter_url('https://hentairead.com/hentai/dekaketsu-powerhara-tenchou-ni-shiboraretai/english/'))
        self.assertEqual(adapter.ARCHIVED_SOURCE_CHAPTER_COUNT,1)
        self.assertEqual(adapter._SERIES_TITLE,'Mato Seihei no Slave Omodume Box 53')

