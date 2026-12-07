import os, tempfile, unittest, subprocess
from pathlib import Path
from reusable.volume_redistribution import choose_groups,apply_locations,inventory,tree_for,push_snapshot,metrics, fits
from reusable.repository_maintenance import git_call
from reusable.github_streaming import preferred_chapter

class RebalanceTest(unittest.TestCase):
    def test_smallest_sufficient_group(self):
        entries={k:{'size':s} for k,s in [('a',55),('b',10),('c',6),('d',40)]}
        selected,keep=choose_groups(entries,{'a':{'a'},'b':{'b'},'c':{'c'},'d':{'d'}},105,100)
        self.assertEqual(selected,['c']);self.assertTrue(fits(keep,105,100))
    def test_order_and_version(self):
        old={'chapters':[{'id':'1','images':[{'url':'u1','sha256':'a','github':{'repo':'s-vol-001','path':'a'}},{'url':'u2','sha256':'b','github':{'repo':'s-vol-001','path':'b'}}]},{'id':'2','images':[{'url':'u3','sha256':'c','github':{'repo':'s-vol-002','path':'c'}}]}]}
        new=apply_locations(old,{'b':'s-vol-004'},'s-vol-001')
        self.assertEqual([c['id'] for c in new['chapters']],['1','2']);self.assertEqual([i['url'] for i in new['chapters'][0]['images']],['u1','u2']);self.assertEqual(new['chapters'][0]['images'][1]['github']['repo'],'s-vol-004');self.assertEqual(old['chapters'][0]['images'][1]['github']['repo'],'s-vol-001')
        self.assertEqual(preferred_chapter(old['chapters'][0],new['chapters'][0]),new['chapters'][0])
        self.assertEqual(preferred_chapter(new['chapters'][0],old['chapters'][0]),new['chapters'][0])
    def test_no_unsafe_group(self):
        with self.assertRaisesRegex(RuntimeError,'No complete'):choose_groups({'x':{'size':101}},{},100,100)
    def test_real_git_relocation_and_resume(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);env=os.environ.copy();source=root/'source.git';dest=root/'dest.git';work=root/'work';work.mkdir()
            for target in (source,dest):git_call(root,env,'init','--bare',str(target))
            git_call(work,env,'init','--bare')
            entries={}
            for p,b in [('chapters/1/a.png',b'page1'),('chapters/1/manifest.json',b'{}'),('chapters/2/a.png',b'page2'),('chapters/2/manifest.json',b'{}')]:
                oid=git_call(work,env,'hash-object','-w','--stdin',data=b).decode().strip();entries[p]={'mode':'100644','oid':oid,'size':len(b)}
            full=tree_for(work,env,entries);old=push_snapshot(work,env,str(source),'main',None,full)
            selected={p:v for p,v in entries.items() if p.startswith('chapters/2/')};retained={p:v for p,v in entries.items() if p not in selected}
            target_tree=tree_for(work,env,selected);target=push_snapshot(work,env,str(dest),'main',None,target_tree)
            self.assertEqual(push_snapshot(work,env,str(dest),'main',None,target_tree),target)
            self.assertEqual(inventory(source,env,'main'),entries)
            retained_tree=tree_for(work,env,retained);after=push_snapshot(work,env,str(source),'main',old,retained_tree)
            self.assertEqual(inventory(source,env,'main'),retained);self.assertEqual(inventory(dest,env,'main'),selected)
            self.assertEqual(push_snapshot(work,env,str(source),'main',old,retained_tree),after)
            self.assertEqual(git_call(source,env,'rev-list','--count','main').strip(),b'1')
            self.assertEqual(git_call(dest,env,'show','main:chapters/2/a.png'),b'page2')

if __name__=='__main__':unittest.main()
