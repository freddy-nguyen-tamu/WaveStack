"""Exercise the real ordered-DOM acquisition, with offline browser receipts."""
import base64, io, json, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from PIL import Image
from reusable import chapter_script as cs
from reusable.engine import SourceImageServerUnavailable, classify_source_image_server_error
from reusable.image_checkpoint import ChapterImageCheckpoint
from reusable.source_session import SourceAccessPaused

class RecoveryTests(unittest.TestCase):
    def run_case(self,failures,explicit=None):
        url='https://reader.example.test/chapter/1'; items=[dict(key=str(i),order=i,url=url+'#reader-page-'+str(i),filename=f'{i:04d}.png',selector=f'img[data-page="{i}"]') for i in range(1,5)]
        stream=io.BytesIO();Image.new('RGB',(10,20)).save(stream,format='PNG'); raw=base64.b64encode(stream.getvalue()).decode();calls=[]; reloads=[0]
        a=SimpleNamespace(CHAPTER_DOWNLOAD_JS='fixture',CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom',READER_SELECTORS=['main'],script_download_expected=lambda *_:[(x['key'],x['url']) for x in items],SOURCE_CONFIRMED_MISSING_PANELS=explicit or {})
        def rpc(action,payload,timeout):
            if action=='script_dom_plan':return dict(url=url,items=items,total=4,loaded=1)
            x=payload['item'];k=x['order'];calls.append((reloads[0],k));r=dict(key=x['key'],url=x['url']);status=failures.get(k)
            if status=='explicit':return dict(r,state='pending',brokenImage={'url':f'https://cdn.example.test/{k}.png','decoded':False})
            if status in (401,403,429):return dict(r,state='denied',status=status)
            if status:
                source=f'https://cdn.example.test/{k}.png';e=dict(url=source,debuggerReady=True,capturedOriginal=False,network={'status':status},dom={'found':True,'loaded':False})
                return dict(r,state='pending',serverEvidence=e)
            return dict(r,state='complete',via='reader-decoded-png',base64=raw,width=10,height=20)
        def goto(*a,**kw):reloads[0]+=1
        page=SimpleNamespace(context=SimpleNamespace(bridge=SimpleNamespace(rpc=rpc)),content=lambda:'HTML',goto=goto)
        with tempfile.TemporaryDirectory() as d:
            p=Path(d); error=None
            try:cs.acquire(page,SimpleNamespace(url=url,chapter_id='1'),p,a,dict(max_pages_per_chapter=100,github_max_file_bytes=1000000),None,lambda *a,**k:None,lambda:'now','Chapter 1')
            except (SourceImageServerUnavailable,SourceAccessPaused) as e:error=e
            report=p/'confirmed_server_failures.json'; return error,calls,reloads[0],json.loads(report.read_text())['failures'] if report.exists() else {},set(ChapterImageCheckpoint(p,'1',url).data['images']),(p/'chapter-complete.zip').exists()
    def test_404_continue_later_slots(self):
        e,c,n,r,keys,z=self.run_case({2:404});self.assertIsInstance(e,SourceImageServerUnavailable);self.assertEqual(keys,{'1','3','4'});self.assertEqual(r['2']['status'],404);self.assertEqual(n,0);self.assertFalse(z)
    def test_mixed_404_and_503_keeps_all_evidence(self):
        e,c,n,r,keys,z=self.run_case({1:404,2:503});self.assertIsInstance(e,SourceImageServerUnavailable);self.assertEqual(set(r),{'1','2'});self.assertEqual(keys,{'3','4'});self.assertEqual(n,1);self.assertNotIn((1,1),c);self.assertFalse(z)
    def test_legacy_explicit_gap_contract(self):
        e,c,n,r,keys,z=self.run_case({2:'explicit'},{'https://reader.example.test/chapter/1':[2]});self.assertIsInstance(e,SourceImageServerUnavailable);self.assertTrue(r['2']['adapter_confirmed']);self.assertEqual(keys,{'1','3','4'})
    def test_access_denial_not_a_gap(self):
        e,c,n,r,keys,z=self.run_case({2:403});self.assertIsInstance(e,SourceAccessPaused);self.assertEqual(r,{});self.assertEqual(keys,{'1'})
    def test_decoded_error_illustration_only_with_http_proof(self):
        u='https://cdn.example.test/error.png';e=dict(url=u,debuggerReady=True,capturedOriginal=False,network={'status':404},dom={'found':True,'loaded':True,'httpErrorBody':True});self.assertEqual(classify_source_image_server_error(u,e)['status'],404);e['network']['status']=200;self.assertIsNone(classify_source_image_server_error(u,e))
if __name__=='__main__':unittest.main()
