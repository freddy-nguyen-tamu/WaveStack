import tempfile,unittest,json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from reusable import chapter_script as cs
from reusable.engine import SourceImageServerUnavailable
from reusable.image_checkpoint import ChapterImageCheckpoint
from test_ordered_dom_transport import OrderedDomTransportTests

class Faults(unittest.TestCase):
    def exercise(self,statuses,expected_reload=0):
        f=OrderedDomTransportTests();f.setUp();base=f.rpc;attempt=[0];clock=[0.];reloads=[]
        def rpc(action,payload,timeout):
            if action=='script_dom_read' and payload['item']['order']==2:
                status=statuses[min(attempt[0],len(statuses)-1)]
                return dict(key='2',url=f.items[1]['url'],state='pending',reason='broken',serverEvidence={'url':'https://cdn.example.test/b.jpg','debuggerReady':True,'capturedOriginal':False,'network':{'status':status,'failed':False},'dom':{'found':True,'loaded':False,'dimensions':[0,0]}})
            return base(action,payload,timeout)
        def goto(*a,**k):attempt[0]+=1;reloads.append(a)
        def monotonic():clock[0]+=31;return clock[0]
        p=SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)),content=lambda:'HTML',goto=goto)
        with tempfile.TemporaryDirectory() as tmp,patch.object(cs.time,'monotonic',side_effect=monotonic),patch.object(cs.time,'sleep'):
            d=Path(tmp)
            with self.assertRaises(SourceImageServerUnavailable) as e:cs.acquire(p,f.chapter,d,f.adapter,f.config,None,lambda *a,**k:None,lambda:'now','Chapter 2')
            self.assertEqual(set(e.exception.missing),{'2'});self.assertEqual(len(reloads),expected_reload)
            self.assertEqual(set(ChapterImageCheckpoint(d,'2',f.url).data['images']),{'1','3'})
            self.assertEqual(json.loads((d/'confirmed_server_failures.json').read_text())['failures']['2']['status'],statuses[-1])
            self.assertFalse((d/'chapter-complete.zip').exists())
    def test_missing_observer_then_fresh_404(self):
        f=OrderedDomTransportTests();f.setUp();base=f.rpc;reloads=[];clock=[0.]
        def rpc(action,payload,timeout):
            if action=='script_dom_read' and payload['item']['order']==2:
                result=dict(key='2',url=f.items[1]['url'],state='pending',reason='native image undecoded',brokenImage={'url':'https://cdn.example.test/b.jpg','complete':False})
                if reloads:result['serverEvidence']={'url':'https://cdn.example.test/b.jpg','debuggerReady':True,'capturedOriginal':False,'network':{'status':404,'failed':False},'dom':{'found':True,'loaded':False,'dimensions':[0,0]}}
                return result
            return base(action,payload,timeout)
        def monotonic():clock[0]+=31;return clock[0]
        p=SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)),content=lambda:'HTML',goto=lambda *a,**k:reloads.append(1))
        with tempfile.TemporaryDirectory() as tmp,patch.object(cs.time,'monotonic',side_effect=monotonic),patch.object(cs.time,'sleep'):
            d=Path(tmp)
            with self.assertRaises(SourceImageServerUnavailable):cs.acquire(p,f.chapter,d,f.adapter,f.config,None,lambda *a,**k:None,lambda:'now','Chapter 2')
            self.assertEqual(reloads,[1]);self.assertEqual(set(ChapterImageCheckpoint(d,'2',f.url).data['images']),{'1','3'})
    def test_unknown_failure_checkpoints_later_slots_without_deferral(self):
        f=OrderedDomTransportTests();f.setUp();f.fail='pending';clock=[0.]
        def monotonic():clock[0]+=31;return clock[0]
        with tempfile.TemporaryDirectory() as tmp,patch.object(cs.time,'monotonic',side_effect=monotonic),patch.object(cs.time,'sleep'):
            d=Path(tmp)
            with self.assertRaisesRegex(RuntimeError,'unconfirmed image failures'):f.acquire(d)
            self.assertFalse((d/'confirmed_server_failures.json').exists());self.assertEqual(set(ChapterImageCheckpoint(d,'2',f.url).data['images']),{'1','3'})
    def test_chainsaw_malformed_source_reaches_homepage_feed_without_reload(self):
        import sqlite3
        from contextlib import closing
        from site_specific import site_adapter as adapter
        from reusable.reader_issue_feed import build_issue_feed
        f=OrderedDomTransportTests();f.setUp()
        url='https://ww6.readchainsawman.com/chapter/chainsaw-man-colored-chapter-10/'
        bad='https://cdn.readchainsawman.com/file/mangap/https://coloredmanga.com/wp-content/uploads/WP-manga/data/manga_6180c234222b0/99a7c6a519914850f1f460e823bb8b78/055.jpg'
        f.url=url;f.chapter.url=url;f.chapter.chapter_id='10'
        f.items=[dict(key=str(i),order=i,url=url+'#reader-page-'+str(i),filename=f'{i:04d}.png',selector=f'img[data-index="{i}"]') for i in range(1,21)]
        f.adapter.confirmed_broken_source_reference=adapter.confirmed_broken_source_reference
        reads=[];events=[]
        def rpc(action,payload,timeout):
            if action=='script_dom_plan':return dict(url=url,items=f.items,total=20,loaded=19)
            x=payload['item'];reads.append(x['order'])
            receipt=dict(key=x['key'],url=x['url'])
            if x['order']==12:return dict(receipt,state='pending',reason='broken',brokenImage={'url':bad,'complete':True,'decoded':False})
            import base64
            return dict(receipt,state='complete',via='reader-decoded-png',base64=base64.b64encode(f.raw).decode(),width=10,height=20)
        page=SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)),content=lambda:'HTML',goto=lambda *a,**kw:self.fail('must not reload'))
        with tempfile.TemporaryDirectory() as tmp,patch.object(adapter,'_SELECTED','chainsaw-man-colored'):
            root=Path(tmp);state=root/'.archiver_state/sites/chainsaw-man-colored';d=state/'temporary_downloads/10';d.mkdir(parents=True)
            with closing(sqlite3.connect(state/'state.sqlite')) as con, con:
                con.execute('CREATE TABLE options(key TEXT,value TEXT)')
                con.executemany('INSERT INTO options VALUES(?,?)',[('series_title',json.dumps('Chainsaw Man Colored')),('series_slug',json.dumps('chainsaw-man-colored'))])
                con.execute('CREATE TABLE chapters(chapter_id,label,url,status)')
                con.execute('INSERT INTO chapters VALUES(?,?,?,?)',('10','Chapter 10',url,'SOURCE_SERVER_DEFERRED'))
            with self.assertRaises(SourceImageServerUnavailable) as exc:
                cs.acquire(page,f.chapter,d,f.adapter,f.config,None,lambda k,**v:events.append((k,v)),lambda:'now','Chapter 10')
            self.assertEqual(reads,list(range(1,21)))
            self.assertEqual(set(exc.exception.missing),{'12'})
            self.assertEqual(set(ChapterImageCheckpoint(d,'10',url).data['images']),{str(i) for i in range(1,21) if i!=12})
            self.assertFalse((d/'chapter-complete.zip').exists())
            self.assertTrue(any(k=='SOURCE_IMAGE_SERVER_FAILURE_TOLERATED' for k,v in events))
            feed=build_issue_feed(root)
            self.assertEqual(feed['count'],1);case=feed['cases'][0]
            self.assertEqual((case['work_slug'],case['episode_id'],case['panel']),('chainsaw-man-colored','10',12))
            self.assertIsNone(case['http_status']);self.assertEqual(case['source_chapter_url'],url)
            self.assertEqual(case['reason'],'adapter_confirmed_malformed_source_reference')
            for changes in ({'complete':False},{'decoded':True},{'url':'https://cdn.readchainsawman.com/file/mangap/5866/10010000/12.jpeg'}):
                self.assertFalse(adapter.confirmed_broken_source_reference(url,'12',{'url':bad,'complete':True,'decoded':False,**changes}))
            self.assertTrue(adapter.confirmed_broken_source_reference(url.replace('chapter-10/','chapter-11/'),'5',{'url':bad,'complete':True,'decoded':False}))
            self.assertFalse(adapter.confirmed_broken_source_reference('https://other.test/chapter/10/','12',{'url':bad,'complete':True,'decoded':False}))
    def test_404(self):self.exercise([404])
    def test_repeated_5xx(self):self.exercise([503,502],1)

if __name__=='__main__':unittest.main()
