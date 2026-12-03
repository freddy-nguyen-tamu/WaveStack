import json, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import live_migrate_tiermaker as l
import migrate_tiermaker as m

PROFILE=l.PROFILE
T=m.ORIGIN+'/create/test-19461486'
R=m.ORIGIN+'/list/anime-and-manga/test-19461486/1234'

def profile(urls,nextpage=None,login=True):
    nav='<div id="nav"><a href="/user/19461486">Me</a></div><a href="/logout">Logout</a>' if login else ''
    cards=''.join('<div class="list-item"><a href="'+url+'"><div class="cat-header">Test</div><div class="list-meta"><div class="title">Rank</div></div></a></div>' for url in urls)
    nxt=f'<a class="pagination" href="{nextpage}">Show more tier lists</a>' if nextpage else ''
    return nav+'<div id="category-page">'+cards+nxt+'</div>'

class Tests(unittest.TestCase):
    def test_login_gate(self):
        self.assertTrue(l.authenticated_profile(profile([T])))
        self.assertFalse(l.authenticated_profile(profile([T],login=False)))
        self.assertFalse(l.authenticated_profile(profile([T]).replace('/user/19461486','/user/9999')))
    def test_scope(self):
        self.assertEqual(l.SCOPE.EXTENSION_MATCHES,('https://tiermaker.com/*',))
        with self.assertRaises(RuntimeError):l.strict_url('https://tiermaker.com.evil.invalid/')
    def test_live_pagination(self):
        second=m.ORIGIN+'/user/19461486?page=2'
        class Browser:
            page=SimpleNamespace(url=PROFILE)
            def goto(self,url):self.page.url=url;self.assert_next=url;return profile([R])
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            b=Browser();self.assertEqual(l.migrate(b,None,profile([T],second),True),0)
            data=json.loads((Path(d)/'live_catalog.json').read_text());self.assertEqual([x['url'] for x in data],[T,R]);self.assertEqual(b.assert_next,second)
    def test_unauthed_page_stops(self):
        b=SimpleNamespace(page=SimpleNamespace(url=PROFILE))
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            with self.assertRaises(RuntimeError):l.migrate(b,None,profile([T],login=False),True)
    def test_confirm_login_rechecks(self):
        b=l.Browser(SimpleNamespace(bridge=None,pages=[SimpleNamespace(url=PROFILE)]))
        with patch('builtins.input',side_effect=['LOGGED IN','LOGGED IN']),patch.object(b,'goto',side_effect=[profile([T],login=False),profile([T])]) as goto:
            self.assertTrue(l.authenticated_profile(b.confirm_login()));self.assertEqual(goto.call_count,2)
    def test_previous_incomplete_board_is_not_overwritten(self):
        class Git:
            def index(self):return {'boards':[{'id':m.uid(T),'migration':'preview-only'}]},None
            def publish(self,b):self.board=b
        b=SimpleNamespace(page=SimpleNamespace(url=PROFILE),goto=lambda u:None,stable_editor=lambda **kw:{})
        g=Git()
        def board(item,*args):return {'id':m.uid(T),'source':T,'schema':m.SCHEMA,'migration':'complete','revision':'fixture','title':'test','images':{}}
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)),patch.object(m,'build_board',board):
            self.assertEqual(l.migrate(b,g,profile([T])),0);self.assertEqual(g.board['id'],m.uid(T+':authenticated-recovery-v1'));self.assertEqual(g.board['source'],T)

if __name__=='__main__':unittest.main()
