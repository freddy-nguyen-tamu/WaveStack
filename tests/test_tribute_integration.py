from pathlib import Path
import shutil
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import install_tribute
from reusable.open_reader_tribute import stage_assets,hash_inputs

class TributeIntegration(unittest.TestCase):
    def test_install_and_stage_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for name in ('reusable/open_reader.py','reusable/worker_addon/panel_replacement_worker.mjs', 'reusable/open_reader_tribute.py','reusable/tribute/index.html','reusable/tribute/style.css','reusable/tribute/app.js','reusable/worker_addon/tribute_worker.mjs'):
                dest=root/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(ROOT/name,dest)
            plan=install_tribute.plan(root)
            install_tribute.install(root)
            self.assertEqual(plan,install_tribute.plan(root))
            reader=(root/'reusable/open_reader.py').read_text()
            worker=(root/'reusable/worker_addon/panel_replacement_worker.mjs').read_text()
            self.assertEqual(reader.count('stage_tribute(root, stage)'),1)
            self.assertLess(worker.index('if(!await validSession(req,env))return unauthenticated(req);'),worker.index('const tribute=await tributeRoute(req,env,'))
            stage=root/'stage';stage.mkdir();(stage/'index.html').write_text('<p class="subtitle">Your comic library <a href="/fable/">Fable</a></p>')
            stage_assets(root,stage);stage_assets(root,stage)
            html=(stage/'index.html').read_text();self.assertEqual(html.count('href="/tribute/"'),1);self.assertIn('href="/fable/"',html)
            self.assertTrue((stage/'tribute/index.html').is_file());self.assertEqual(len(hash_inputs(root)),5)

if __name__=='__main__':unittest.main()
