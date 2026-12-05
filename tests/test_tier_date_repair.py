import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
import reverse_migrated_tier_dates_once as r
m=r.m

class FakeGit:
    def __init__(self):
        self.files={};self.writes=0;self.index_writes=0;self.conflict=False;self.lost=False
        self.idx={'schema':m.SCHEMA,'boards':[]}
        for name,kind,created,updated in [('old','ranking','2026-12-03T10:00:00Z','2026-12-03T10:00:00Z'),('middle','ranking','2026-12-03T11:00:00Z','2026-12-03T11:00:00Z'),('new','ranking','2026-12-03T12:00:00Z','2026-12-03T12:00:00Z'),('edited','ranking','2026-12-03T09:00:00Z','2026-12-03T15:00:00Z'),('custom','custom','2026-12-03T13:00:00Z','2026-12-03T13:00:00Z')]:
            source='https://tiermaker.com/list/anime/example/'+str(len(self.idx['boards'])+1) if kind=='ranking' else ''
            b=dict(schema=m.SCHEMA,id=m.uid(name),revision=m.uid(name+'rev'),title=name,source=source,kind=kind,createdAt=created,updatedAt=updated,rows=[{'label':'S','items':['a','b']}],bank=['c'],images={'a':{},'b':{},'c':{}},migration='complete')
            if name=='new': b['description']='x'*(950*1024) # exercise partitioned metadata path
            raw=m.encode(b); path=f'boards/{b["id"]}/{b["revision"]}.json'
            if len(raw)>r.META_LIMIT:
                parts=[]
                for i,off in enumerate(range(0,len(raw),r.PART)):
                    data=raw[off:off+r.PART];sha=m.digest(data);self.files[f'{path}.parts/{i:03d}-{sha}.bin']=data;parts.append({'sha':sha,'size':len(data)})
                self.files[path]=m.encode({'format':'tier-board-parts-v1','size':len(raw),'sha':m.digest(raw),'parts':parts})
            else:self.files[path]=raw
            s={k:b[k] for k in ('id','revision','title','source','kind','updatedAt','migration')};s['digest']=m.digest(raw);self.idx['boards'].append(s)
        self.idx['boards'].reverse();self.sha='original'
    def index(self):return copy.deepcopy(self.idx),self.sha
    def get(self,path,raw=False):return SimpleNamespace(status_code=200 if path in self.files else 404,content=self.files.get(path,b''))
    def put(self,path,b):
        if path in self.files:assert self.files[path]==b
        else:self.writes+=1;self.files[path]=b
        if self.conflict:self.sha='concurrent'
    def write(self,path,b,sha=None):
        assert path=='index.json';assert sha==self.sha;self.idx=json.loads(b);self.sha='next';self.index_writes+=1
        if self.lost:raise TimeoutError('response lost')
        return SimpleNamespace(status_code=200)

class RepairTest(unittest.TestCase):
    def test_preview_apply_repeat_and_partition(self):
        g=FakeGit();old=copy.deepcopy(g.idx);before=dict(g.files)
        self.assertEqual(r.repair(g),'preview');self.assertEqual(g.idx,old);self.assertEqual(g.files,before)
        with TemporaryDirectory() as d:
            self.assertEqual(r.repair(g,True,Path(d)),'applied');self.assertEqual(json.loads((Path(d)/'index-before-original.json').read_text()),old)
            self.assertEqual(r.repair(g,True,Path(d)),'already');self.assertEqual(g.index_writes,1)
        a={s['title']:s for s in old['boards']};b={s['title']:s for s in g.idx['boards']}
        self.assertEqual(b['old']['updatedAt'],a['new']['updatedAt']);self.assertEqual(b['new']['updatedAt'],a['old']['updatedAt'])
        for name in ('middle','edited','custom'):self.assertEqual(a[name],b[name])
        for name in ('old','new'):
            x=r.load_board(g,b[name]);y=r.load_board(g,a[name]);self.assertEqual(x['rows'],y['rows']);self.assertEqual(x['bank'],y['bank']);self.assertEqual(x['images'],y['images']);self.assertEqual(x['createdAt'],x['updatedAt'])
        self.assertTrue(all(g.files[p]==v for p,v in before.items()))
    def test_conflict(self):
        g=FakeGit();old=copy.deepcopy(g.idx);g.conflict=True
        with TemporaryDirectory() as d:
            with self.assertRaisesRegex(RuntimeError,'Catalogue changed'):r.repair(g,True,Path(d))
        self.assertEqual(g.idx,old);self.assertEqual(g.index_writes,0)
    def test_lost_response(self):
        g=FakeGit();g.lost=True
        with TemporaryDirectory() as d:self.assertEqual(r.repair(g,True,Path(d)),'applied')
        self.assertEqual(g.index_writes,1)
if __name__=='__main__':unittest.main()
