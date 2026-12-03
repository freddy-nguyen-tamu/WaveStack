from pathlib import Path
import tempfile,sys,shutil,unittest
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
import install_courses
from reusable.open_reader_courses import stage_assets
from reusable.open_reader import _index_html

class CoursesIntegration(unittest.TestCase):
    def test_stage(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage=Path(tmp);(stage/'index.html').write_text(_index_html(),encoding='utf-8')
            stage_assets(ROOT,stage);stage_assets(ROOT,stage)
            html=(stage/'index.html').read_text(encoding='utf-8');self.assertEqual(html.count('href="/courses/"'),1)
            page=(stage/'courses/index.html').read_text(encoding='utf-8');self.assertIn('--or-header:',page);self.assertIn('app.mjs',page)
    def test_hooks_idempotent(self):
        updates=install_courses.plan(ROOT)
        for path,source in updates.items():self.assertEqual(source,path.read_text(encoding='utf-8'))
        w=(ROOT/'reusable/worker_addon/panel_replacement_worker.mjs').read_text(encoding='utf-8');self.assertLess(w.index('if(!await validSession(req,env))return unauthenticated(req);'),w.index('const courseArchive=await courseArchiveRoute'))
        a=(ROOT/'reusable/arcade/arcade.js').read_text(encoding='utf-8');self.assertIn("['bloody-roar-2','chaos-faction-2'].includes(game.id)",a);self.assertIn('EJS_volume:0',a);self.assertIn('gain.gain.value=0',a)
if __name__=='__main__':unittest.main()
