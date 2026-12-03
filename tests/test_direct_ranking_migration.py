import json, tempfile, unittest, re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import live_migrate_tiermaker as l
import migrate_tiermaker as m

P=l.PROFILE
T=m.ORIGIN+'/create/test-19461486'
R=[m.ORIGIN+f'/list/anime-and-manga/test-19461486/{i}' for i in (111,222,333)]

def profile(urls, nextpage=None, logged=True):
    nav='<div id="nav"><a href="/user/19461486">Me</a></div><a href="/logout">Logout</a>' if logged else ''
    def card(url):return f'<div class="list-item"><a href="{url}"><div class="list-meta"><div class="title">Rank<span>Template title</span></div></div></a></div>'
    nxt=f'<a class="pagination" href="?page={nextpage}">show more tier lists &gt;</a>' if nextpage else ''
    return nav+'<div id="category-page"><h3>Created Templates</h3>'+card(T)+card(R[0])+'</div><div id="category-page"><h3>Latest Tier Lists</h3>'+card(T)+''.join(map(card,urls))+nxt+'</div>'

class FakeBrowser:
    def __init__(self):self.page=SimpleNamespace(url=P);self.visits=[];self.ranks=[]
    def goto(self,url):
        self.visits.append(url);self.page.url=url
        n=l.profile_page(url);return profile([R[n-1]],n+1 if n<3 else None)
    def ranking(self,item):
        self.ranks.append(item['url']);self.page.url=item['url'];return {},{}
class Git:
    def __init__(self,old=()):self.old=list(old);self.boards=[]
    def index(self):return {'boards':self.old},None
    def publish(self,b):self.boards.append(b)
def board(item,*args):return {'id':m.uid(item['url']),'source':item['url'],'schema':m.SCHEMA,'kind':'ranking','migration':'complete','revision':'fixture','title':'test','images':{}}

class Test(unittest.TestCase):
    def test_catalog(self):
        items,nxt=l.ranking_catalog(profile([R[1]],2),P)
        self.assertEqual([x['url'] for x in items],[R[1]])
        self.assertEqual(nxt,m.ORIGIN+'/user/19461486?page=2')
        self.assertEqual(items[0]['title'],'Rank')
    def test_bad_catalog(self):
        with self.assertRaises(RuntimeError):l.ranking_catalog(profile([R[0]],3),P)
        with self.assertRaises(RuntimeError):l.ranking_catalog(profile([R[0]]).replace('Latest Tier Lists','Other'),P)
    def test_live_three_pages(self):
        b=FakeBrowser();g=Git()
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)),patch.object(m,'build_board',board):
            self.assertEqual(l.migrate(b,g,profile([R[0]],2)),0)
            self.assertEqual(b.ranks,R)
            self.assertEqual(b.visits,[m.ORIGIN+'/user/19461486?page=2',m.ORIGIN+'/user/19461486?page=3'])
            self.assertEqual([x['source'] for x in g.boards],R)
            self.assertTrue(json.loads((Path(d)/'live_migration_report.json').read_text())['traversal_complete'])
            # Rerun skips only directly verified ranking checkpoints.
            b=FakeBrowser();g2=Git(g.boards)
            self.assertEqual(l.migrate(b,g2,profile([R[0]],2)),0);self.assertEqual(b.ranks,[])
    def test_old_complete_board_not_trusted(self):
        b=FakeBrowser();g=Git([board({'url':R[0]})])
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)),patch.object(m,'build_board',board):
            self.assertEqual(l.migrate(b,g,profile([R[0]])),0)
            self.assertEqual(g.boards[0]['id'],m.uid(R[0]+':direct-ranking-v2'))
    def test_no_template_navigation(self):
        b=l.Browser(SimpleNamespace(bridge=None,pages=[SimpleNamespace(url=P)]))
        with self.assertRaises(RuntimeError):b.goto(T)
        with self.assertRaises(RuntimeError):b.goto(m.ORIGIN+'/remix/test')
    def test_no_template_fallback_or_prompt(self):
        b=l.Browser(SimpleNamespace(bridge=None,pages=[SimpleNamespace(url=R[0])]))
        with patch.object(b,'goto',return_value=''),patch.object(b,'stable_editor',side_effect=RuntimeError('no editor')) as read,patch('builtins.input',side_effect=AssertionError('Unexpected per-list input')),patch.object(l.time,'sleep'):
            with self.assertRaisesRegex(RuntimeError,'Automatic retries exhausted'):b.ranking({'url':R[0],'title':'x'})
            b.goto.assert_called_once_with(R[0]);self.assertEqual(read.call_count,2)
    def test_missing_bank_is_optional(self):
        html='<div id="tier-container"><div class="tier-row"><div class="label-holder">S</div><div class="tier"><div id="one" class="character"><img src="/images/media/one.png"></div></div></div></div>'
        d,e=l.direct_editor(html,R[0]);self.assertEqual(d['bank'],[]);self.assertEqual(d['rows'][0]['items'],['one']);self.assertIn('bank omitted',e)
        d,e=l.direct_editor(html.replace('id="tier-container"','id="tier-container" data-total-images="1"'),R[0]);self.assertEqual(d['bank'],[]);self.assertEqual(d['rows'][0]['items'],['one'])
        with self.assertRaises(RuntimeError):l.direct_editor(html.replace('id="tier-container"','id="tier-container" data-total-images="2"'),R[0])
    def test_actual_saved_ranking_without_bank(self):
        f=Path('/mnt/data/Pasted text(20261203-175215).txt')
        if not f.exists():self.skipTest('Original saved ranking HTML not installed')
        html=f.read_text(encoding='utf-8');url=m.ORIGIN+'/list/anime-and-manga/ranking-all-devils-in-chainsaw-man-by-saszada-18763736/6810301'
        parsed,e=l.direct_editor(html,url)
        self.assertEqual(parsed['title'],'cdsc');self.assertEqual(parsed['bank'],[])
        self.assertEqual(len(parsed['images']),87)
        self.assertEqual([len(r['items']) for r in parsed['rows']],[8,7,6,13,24,25,4])
        native=re.search(r'const templateCode = "([^"]+)"',html)[1].split('==')[1:]
        self.assertEqual([(r['label'],r['items']) for r in parsed['rows']],[(v.split('|')[0],v.split('|')[2:]) for v in native])
        self.assertEqual(len({im['native'] for im in parsed['images']}),87)
        self.assertIn('bank omitted',e)
        b=l.Browser(SimpleNamespace(bridge=None,pages=[SimpleNamespace(url=url)]))
        with patch.object(b,'content',return_value=html),patch.object(l.time,'sleep'),patch.object(l.time,'monotonic',side_effect=range(100)),patch('builtins.input',side_effect=AssertionError('Unexpected per-list input')):
            self.assertEqual(b.stable_editor(expected=url),parsed)
    def test_explicit_empty_bank(self):
        html='<div id="tier-container"><div class="tier-row"><div class="label-holder">S</div><div class="tier"><div id="one" class="character"><img src="/images/media/one.png"></div></div></div></div><div id="create-image-carousel"></div>'
        d,e=l.direct_editor(html,R[0]);self.assertEqual(d['bank'],[]);self.assertEqual(e,'#create-image-carousel')
    def test_alternative_bank_preserves_order(self):
        html='<div id="tier-container"><div class="tier-row"><div class="label-holder">S</div><div class="tier"><div id="one" class="character"><img src="/images/media/one.png"></div></div></div></div><div id="char-tier-container-scroll"><div class="sort"><div id="three" class="character"><img src="/images/media/three.png"></div><div id="two" class="character"><img src="/images/media/two.png"></div></div></div>'
        d,e=l.direct_editor(html,R[0]);self.assertEqual(d['bank'],['three','two']);self.assertEqual(d['rows'][0]['items'],['one'])
        with self.assertRaises(RuntimeError):l.direct_editor(html+'<div class="character" id="four"></div>',R[0])
    def test_failure_continues_pages(self):
        b=FakeBrowser();g=Git();original=b.ranking
        def fail_first(item):
            if item['url']==R[0]:raise RuntimeError('missing bank')
            return original(item)
        b.ranking=fail_first
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)),patch.object(m,'build_board',board),patch('builtins.input',side_effect=AssertionError('Unexpected prompt')):
            self.assertEqual(l.migrate(b,g,profile([R[0]],2)),2)
            self.assertEqual([x['source'] for x in g.boards],R[1:])
            report=json.loads((Path(d)/'live_migration_report.json').read_text());self.assertTrue(report['traversal_complete']);self.assertEqual(report['failures'][0]['url'],R[0])
    def test_login(self):
        self.assertTrue(l.authenticated_profile(profile(R)))
        self.assertFalse(l.authenticated_profile(profile(R,logged=False)))
    def test_actual_profile(self):
        f=Path('/mnt/data/Pasted text(20261203-163703).txt')
        if not f.exists():self.skipTest('Original HTML not installed')
        items,nxt=l.ranking_catalog(f.read_text(encoding='utf-8'),P)
        self.assertEqual(len(items),28)
        self.assertEqual(items[0]['url'],m.ORIGIN+'/list/anime-and-manga/ranking-all-devils-in-chainsaw-man-by-saszada-18763736/6810301')
        self.assertEqual(nxt,m.ORIGIN+'/user/19461486?page=2')
    def test_editor_order(self):
        f=Path('/mnt/data/Pasted text (2)(20261203-163913).txt')
        if not f.exists():self.skipTest('Original HTML not installed')
        html=f.read_text(encoding='utf-8')
        b=l.Browser(SimpleNamespace(bridge=None,pages=[SimpleNamespace(url=R[0])]))
        # Fixture models a direct page exposing the same native editor DOM.
        with patch.object(b,'content',return_value=html),patch.object(l.time,'sleep'),patch.object(l.time,'monotonic',side_effect=range(100)):
            d=b.stable_editor(expected=R[0])
        self.assertEqual(len(d['rows']),7);self.assertEqual(len(d['images']),11);self.assertEqual(d['rows'][0]['items'][0],'2')
if __name__=='__main__':unittest.main()
