"""A source reset must isolate old repositories, survive lost acknowledgements,
and never touch a second comic. All network calls use an offline fake."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from reusable import source_replacement as reset, engine
def adapter(key):
    cfg=({'id':'ajeossi-toonily-20261129-v1','slug':key,'old_scope':'mangadna-can-i-help-you-ajeossi','old_url_prefix':'https://mangadna.com/manga/can-i-help-you-ajeossi/'} if key=='can-i-help-you-ajeossi' else None)
    return SimpleNamespace(ARCHIVE_SOURCE_RESET=cfg,SOURCE_NAME='toonily-'+key,DEFAULT_START_URL='https://toonily.com/serie/can-i-help-you-7638c564/chapter-1/',SERIES_SLUG_HINT=key,series_slug_from_url=lambda url:key if str(url).startswith("https://toonily.com/serie/can-i-help-you-7638c564/") else None)
import run

class Fake:
    GITHUB_API='https://api.github.test'
    def __init__(self,root,a):
        self.ROOT=Path(root); self.DATA=self.ROOT/'.archiver_state/sites'/a.SOURCE_NAME
        self.DATA.mkdir(parents=True)
        self.a=a;self.cfg=a.ARCHIVE_SOURCE_RESET; self.name=self.cfg['slug']+'-vol-001'
        self.repos={self.name:self.info(self.name,10),'red-light-vol-001':self.info('red-light-vol-001',20)}
        self.redirect={};self.writes=[];self.lost=False;self.published=False;self.foreign=False
        self.state={'version':reset.reader.SCHEMA,'worker_url':'https://open-reader.test.workers.dev','comics':{}}
        self.old=self.ROOT/'.archiver_state/sites'/self.cfg['old_scope'];self.old.mkdir(parents=True)
        with sqlite3.connect(self.old/'state.sqlite') as d:
            d.execute('CREATE TABLE options(key TEXT,value TEXT)');d.execute('CREATE TABLE chapters(url TEXT,repository TEXT)')
            d.executemany('INSERT INTO options VALUES(?,?)', [('series_slug',json.dumps(self.cfg['slug'])),('github_owner',json.dumps('owner'))])
            d.execute('INSERT INTO chapters VALUES(?,?)',(self.cfg['old_url_prefix']+'chapter-1',self.name))
        self.db=sqlite3.connect(self.DATA/'state.sqlite');self.db.execute('CREATE TABLE chapters(id TEXT)');self.db.execute('CREATE TABLE repositories(name TEXT)')
    @staticmethod
    def info(n,i):return {'name':n,'id':i,'private':True,'owner':{'login':'owner'},'default_branch':'main'}
    @staticmethod
    def response(code,data=None):return SimpleNamespace(status_code=code,json=lambda:data)
    def github_http(self,method,url,token,**kwargs):
        assert token=='secret';p=url.split(self.GITHUB_API,1)[1]
        if p=='/user/repos' and method=='GET':return self.response(200,list(self.repos.values()))
        if '/contents/partial/' in p:return self.response(404)
        if '/git/trees/' in p:
            return self.response(200,{'tree':[{'type':'blob','mode':'100644','path':f'chapters/1/{f}'} for f in ('manifest.json','0001.png')]})
        n=p.rsplit('/',1)[-1]
        if method=='GET':
            val=self.repos.get(n) or self.repos.get(self.redirect.get(n));return self.response(200,val) if val else self.response(404)
        if method=='PATCH':
            new=kwargs['json']['name'];self.writes.append((n,new));info=self.repos.pop(n);info['name']=new;self.repos[new]=info;self.redirect[n]=new
            if self.lost:self.lost=False;raise RuntimeError('lost acknowledgement')
            return self.response(200,info)
        raise AssertionError((method,p))
    get_option=staticmethod(engine.get_option)
    atomic_json=staticmethod(engine.atomic_json)
    def event(self,*a,**kw):pass
    def manifest(self,*args,**kwargs):
        return json.dumps({'original_url':('https://other.example/chapter-1' if self.foreign else self.cfg['old_url_prefix']+'chapter-1'),'remote_files':['chapters/1/0001.png']}).encode()
    def perform(self):
        live={**self.state,'comics':{self.cfg['slug']:{'chapters':[]}} if self.published else {}}
        with patch.object(reset.reader,'load_state',return_value=self.state),patch.object(reset.reader,'_public_json',return_value=live),patch.object(reset.reader,'_remote_shared_registry',return_value=(self.state,'sha')),patch.object(reset.reader,'_repo_contents',side_effect=self.manifest):
            reset.prepare(self,self.db,self.a,'owner','secret',self.a.DEFAULT_START_URL)

class ResetTests(unittest.TestCase):
    def test_restart_is_idempotent_after_lost_rename_ack(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fake(tmp,adapter('can-i-help-you-ajeossi'));f.lost=True
            try:
                with self.assertRaisesRegex(RuntimeError,'lost acknowledgement'): f.perform()
                self.assertTrue(f.old.exists());self.assertEqual(len(f.writes),1)
                f.perform();self.assertFalse(f.old.exists());self.assertEqual(len(f.writes),1)
                self.assertEqual(f.repos['red-light-vol-001']['id'],20)
                retired=f.repos[f.redirect[f.name]]
                self.assertTrue(reset.is_retired_redirect(f,f.a,'owner',f.name,retired))
                f.repos[f.name]=f.info(f.name,99);f.db.execute('INSERT INTO chapters VALUES(?)',('1',));f.db.commit()
                f.perform();self.assertEqual(f.repos[f.name]['id'],99);self.assertEqual(len(f.writes),1)
            finally:f.db.close()
    def test_published_or_wrong_source_blocks_before_mutation(self):
        for condition in ('published','foreign'):
            with self.subTest(condition=condition),tempfile.TemporaryDirectory() as tmp:
                f=Fake(tmp,adapter('can-i-help-you-ajeossi'));setattr(f,condition,True)
                try:
                    with self.assertRaises(reset.SourceReplacementBlocked):f.perform()
                    self.assertEqual(f.writes,[]);self.assertTrue(f.old.exists());self.assertTrue(f.name in f.repos)
                finally:f.db.close()
    def test_other_comics_no_reset(self):
        for key in ('red-light','cohabitation','loser-team-201'):
            self.assertIsNone(adapter(key).ARCHIVE_SOURCE_RESET)
    def test_reset_safety_conflict_stops_supervisor(self):
        with self.assertRaises(SystemExit) as e:
            run._run_archive_retry_loop(['--resume'],call=lambda *a,**kw:78,sleep=lambda _:self.fail('unexpected restart'))
        self.assertEqual(e.exception.code,78)

if __name__=='__main__':unittest.main()
