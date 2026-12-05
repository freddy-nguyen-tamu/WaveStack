import json,re,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
import live_migrate_tiermaker as l
import migrate_tiermaker as m
from test_direct_ranking_migration import FakeBrowser,Git,profile,R,board

class Recovery(unittest.TestCase):
    def test_real_failure_html(self):
        f=Path('/mnt/data/Pasted text(20261204-083512).txt')
        if not f.exists(): self.skipTest('Original HTML not present')
        html=f.read_text(encoding='utf-8');url=m.ORIGIN+'/list/al/lgdr-ai-19461486/6389439'
        data,e=l.direct_editor(html,url)
        self.assertEqual(data['title'],'legmybygenpok')
        self.assertEqual(data['orientation'],'native')
        self.assertEqual([r['items'] for r in data['rows']],[[],['3'],['6','1','5','2','4'],['7'],['9','8']])
        self.assertEqual(data['bank'],[])
        code=re.search(r'const templateCode = "([^"]+)"',html)[1].split('==')[1:]
        self.assertEqual([(r['label'],r['items']) for r in data['rows']],[(x.split('|')[0].strip(),x.split('|')[2:]) for x in code])
    def test_edited_existing_missing_receipt(self):
        old=board({'url':R[0]});old.update(title='renamed',revision='edited-revision',updatedAt='changed')
        copy=board({'url':R[1]});copy.update(id='arbitrary-other-id',title='edited')
        g=Git([old,copy]);b=FakeBrowser()
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)),patch.object(m,'build_board',board):
            self.assertEqual(l.migrate(b,g,profile([R[0]],2)),0)
            self.assertEqual(b.ranks,[R[2]]);self.assertEqual(len(g.boards),1)
            report=json.loads((Path(d)/'live_migration_report.json').read_text())
            self.assertEqual(report['skipped'],R[:2]);self.assertEqual(report['published'],R[2:])
    def test_audit_only(self):
        g=Git([board({'url':R[0]})]);b=FakeBrowser()
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            self.assertEqual(l.migrate(b,g,profile([R[0]],2),audit_only=True),0)
            self.assertEqual(b.ranks,[]);self.assertEqual(g.boards,[])
            self.assertEqual(json.loads((Path(d)/'live_migration_report.json').read_text())['missing'],R[1:])
    def test_optional_preview_vs_required(self):
        class Browser:
            def asset(self,url):raise l.SourceAssetMissing('404 '+url)
        warnings=[];p=l.RecoveryPacks(Browser(),None,['required'],warnings.append)
        self.assertIsNone(p.add('preview'));self.assertEqual(len(warnings),1)
        with self.assertRaises(l.SourceAssetMissing):p.add('required')
    def test_incomplete_existing_not_overwritten(self):
        old=board({'url':R[0]});old['migration']='preview-only';g=Git([old]);b=FakeBrowser()
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            self.assertEqual(l.migrate(b,g,profile([R[0]])),2)
            self.assertEqual(b.ranks,[]);self.assertEqual(g.boards,[])
    def test_report_archived(self):
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            (Path(d)/'live_migration_report.json').write_text('{"old":true}')
            l.migrate(FakeBrowser(),None,profile([R[0]]),catalog_only=True)
            self.assertEqual(json.loads(next((Path(d)/'migration-reports').glob('*.json')).read_text()),{'old':True})
if __name__=='__main__':unittest.main()
