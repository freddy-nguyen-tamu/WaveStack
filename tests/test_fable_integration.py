from pathlib import Path
import copy, json, os, tempfile, unittest, zipfile
from unittest.mock import patch
from reusable import open_reader, open_reader_fable
from fable_transfer import pack, unlock, load_saves, chunks, NAMES
ROOT=Path(__file__).resolve().parents[1]
class FableIntegration(unittest.TestCase):
    def test_stage_and_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'root';root.mkdir()
            import shutil
            shutil.copytree(ROOT/'reusable',root/'reusable',ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
            shutil.copytree(ROOT/'reader',root/'reader')
            state=root/'.archiver_state';state.mkdir();dbid='12345678-1234-1234-1234-123456789abc'
            (state/'open_reader_fable.json').write_text(json.dumps({'database_id':dbid,'settings':{'FABLE_CHAT_PROVIDER':'groq'}}))
            image={'url':'https://fixture.pages.dev/1.png','width':10,'height':10,'sha256':'a'*64}
            reg={'comics':{'old':{'slug':'old','title':'Old','chapters':[{'id':'1','title':'Chapter 1','label':'Chapter 1','number':'1','images':[image]}]}}}
            stage=Path(tmp)/'stage'
            # Existing disc binaries are intentionally not distributed with source fixtures.
            with patch('reusable.open_reader_arcade.stage_assets'):
                open_reader.stage_worker_assets(root,copy.deepcopy(reg),stage)
            self.assertIn('href="/fable/"',(stage/'index.html').read_text())
            self.assertEqual((stage/'fable/index.html').read_bytes(),(ROOT/'reusable/fable/index.html').read_bytes())
            self.assertEqual(json.loads((stage/'registry.json').read_text())['comics'],reg['comics'])
            with patch('reusable.open_reader_arcade.bind_database'):
                cfg=json.loads(open_reader._worker_config(stage,Path(tmp),root).read_text())
            self.assertIn({'binding':'FABLE_DB','database_name':'open-reader-fable','database_id':dbid},cfg['d1_databases'])
            self.assertNotIn('FABLE_GROQ_KEYS',json.dumps(cfg))
            self.assertIn('reusable/fable/index.html',open_reader_fable.hash_inputs(root))
    def test_encrypted_transfer_and_stable_history_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/'source';source.mkdir();(source/'fable.py').write_text('# existing source')
            for sub in ('characters','memories','histories'):(source/'data'/sub).mkdir(parents=True)
            (source/'data/characters/demo.json').write_text(json.dumps({'id':'demo','name':'Demo','intro':'Example','greeting':'Hello','created_at':'2025-01-01T00:00:00Z'}))
            (source/'data/memories/demo.json').write_text(json.dumps({'character_id':'demo','messages':[],'summary':'Existing summary','facts':['Existing fact']}))
            (source/'data/histories/demo.jsonl').write_text('\n'.join(json.dumps(r) for r in [{'role':'assistant','content':'Saved private conversation'},{'id':'user-msg','role':'user','content':'Saved message'}]))
            out=Path(tmp)/'transfer.zip';values={k:'synthetic-secret-'+str(i) for i,k in enumerate(NAMES)};values['GROK_API_KEY']='unrelated-key'
            with patch.dict(os.environ,values,clear=True):pack(source,out,'a test passphrase 123')
            self.assertNotIn(b'synthetic-secret',out.read_bytes());self.assertNotIn(b'Saved private conversation',out.read_bytes())
            with zipfile.ZipFile(out) as z:self.assertEqual(z.namelist(),['fable.encrypted'])
            with self.assertRaisesRegex(RuntimeError,'Wrong transfer password'):unlock(out,'wrong passphrase 123')
            z,key=unlock(out,'a test passphrase 123')
            with z:
                v=json.loads(z.read('provider.json'));saves=load_saves(z);self.assertEqual(saves,load_saves(z));self.assertEqual(set(v),set(NAMES));self.assertEqual(saves[0][1]['summary'],'Existing summary');self.assertEqual(saves[0][2][1]['id'],'user-msg')
                self.assertEqual(list(chunks(saves[0][2],0))[0][1],saves[0][2])
            z2,key2=unlock(out,'a test passphrase 123');z2.close();self.assertEqual(key,key2)
if __name__=='__main__':unittest.main()
