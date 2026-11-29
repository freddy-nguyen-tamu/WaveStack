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
    def test_404(self):self.exercise([404])
    def test_repeated_5xx(self):self.exercise([503,502],1)

if __name__=='__main__':unittest.main()
