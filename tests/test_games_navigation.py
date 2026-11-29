import json
import shutil
import tempfile
import unittest
from pathlib import Path
from reusable import open_reader_arcade as arcade, open_reader_fable as fable

ROOT = Path(__file__).resolve().parents[1]
HOME = '<html><head></head><body><p class="subtitle"><a href="/add-comic/">Add Comic</a> <a href="/arcade/chaos-faction-2/">Chaos Faction 2</a> <a href="/arcade/bloody-roar-2/">Bloody Roar II</a> <a href="/your-journey/">Your Journey</a></p></body></html>'

class GamesNavigationTests(unittest.TestCase):
    def test_stage_and_keep_other_routes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'source';stage=Path(tmp)/'stage';stage.mkdir()
            shutil.copytree(ROOT/'reusable/arcade',root/'reusable/arcade')
            # Fixture has no ROM cache. Exercise normal staging without requiring
            # proprietary game files. Production readiness checks remain intact.
            catalog={'games':[{'id':'chaos-faction-2','title':'Chaos Faction 2','engine':'ruffle','ready':False},{'id':'future-game','title':'Future game','engine':'psx','ready':False}]}
            (root/'reusable/arcade/games.json').write_text(json.dumps(catalog))
            home=stage/'index.html';home.write_text(HOME)
            arcade.stage_assets(root,stage)
            self.assertEqual((stage/'games/index.html').read_bytes(),(stage/'arcade/index.html').read_bytes())
            self.assertEqual((stage/'games/index.html').read_bytes(),(stage/'arcade/future-game/index.html').read_bytes())
            self.assertIn('href="/games/">Other games', (stage/'arcade/bloody-roar-2/index.html').read_text())
            self.assertEqual(json.loads((stage/'arcade/games.json').read_text()),catalog)
            self.assertIn("location.assign('/games/');",(stage/'arcade/arcade.js').read_text())
            html=home.read_text(); self.assertEqual(html.count('href="/games/">Games'),1)
            self.assertNotIn('href="/arcade/chaos-faction-2/"',html)
            self.assertNotIn('href="/arcade/bloody-roar-2/"',html)
            self.assertIn('href="/your-journey/"',html)
            # Re-stage identical nav without accumulating extra anchors or CSS.
            arcade.add_game_navigation(stage); self.assertEqual(home.read_text(),html)
            (root/'.archiver_state').mkdir();(root/fable.CONFIG).write_text('{}')
            (root/'reusable/fable').mkdir();(root/'reusable/fable/index.html').write_text('Fable fixture')
            fable.stage_assets(root,stage)
            html=home.read_text(); self.assertEqual(html.count('href="/fable/"'),1)
            self.assertLess(html.index('href="/add-comic/"'),html.index('href="/games/"'))
            self.assertLess(html.index('href="/games/"'),html.index('href="/fable/"'))
            arcade.add_game_navigation(stage);self.assertEqual(home.read_text(),html)

if __name__=='__main__': unittest.main()
