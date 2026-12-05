import json, tempfile, unittest, zipfile, html as markup, os
from pathlib import Path
from unittest.mock import patch
import live_migrate_tiermaker as l
import migrate_tiermaker as m

URL=m.ORIGIN+'/list/harry-potter/harry-potter-movies-92687/6628699'
OLD='/images/chart/chart/harry-potter-movies-92687/movie.png'
NEW='/images/media/template_images/2024/19461486/example/gen3.png'
def tile(i,attrs='',inner=''):
    return f'<div class="character" id="{i}" {attrs}>{inner}</div>'
def html(tiles,bank=''):
    return '<h1>Test</h1><div id="tier-container"><div class="tier-row"><div class="label-holder">S</div><div class="tier"></div></div><div class="tier-row"><div class="label-holder">A</div><div class="tier">'+tiles+'</div></div></div>'+bank
class TestNativeAssetPaths(unittest.TestCase):
    def test_legacy_background(self):
        parsed,_=l.direct_editor(html(tile(8,f'style="background-image: url(&quot;{OLD}&quot;);"')),URL)
        self.assertEqual(parsed['images'][0]['url'],m.ORIGIN+OLD)
        self.assertEqual([x['items'] for x in parsed['rows']],[[],['8']])
    def test_mixed_stores_and_bank(self):
        ranked=tile(73,inner=f'<img src="{OLD}">')+tile(6,inner=f'<img src="{NEW}">')
        bank='<div id="create-image-carousel">'+tile(40,inner='<img data-src="/images/chart/legacy/another.png" src="/images/templates/tiermaker-icon.png">')+'</div>'
        p,_=l.direct_editor(html(ranked,bank),URL)
        self.assertEqual([x['items'] for x in p['rows']],[[],['73','6']]);self.assertEqual(p['bank'],['40']);self.assertEqual([x['url'] for x in p['images']],[m.ORIGIN+OLD,m.ORIGIN+NEW,m.ORIGIN+'/images/chart/legacy/another.png'])
    def test_placeholder_does_not_mask_background(self):
        p,_=l.direct_editor(html(tile(8,f'style="background-image: url({OLD});"','<img src="/images/templates/tiermaker-icon.png">')),URL)
        self.assertEqual(p['images'][0]['url'],m.ORIGIN+OLD)
    def test_lazy_fallback(self):
        p,_=l.direct_editor(html(tile(8,inner=f'<img data-src="/images/templates/tiermaker-icon.png" src="{NEW}">')),URL)
        self.assertEqual(p['images'][0]['url'],m.ORIGIN+NEW)
    def test_srcset(self):
        p,_=l.direct_editor(html(tile(8,inner=f'<img src="/images/templates/tiermaker-icon.png" srcset="{OLD} 80w, {NEW} 160w">')),URL)
        self.assertEqual(p['images'][0]['url'],m.ORIGIN+NEW)
    def test_unknown_missing_and_external_rejected(self):
        for raw in ('','/images/templates/tiermaker-icon.png','https://example.com'+OLD,'https://tiermaker.com.evil.example'+OLD,'data:image/png;base64,abc','/images/chart/%2e%2e/icon.png'):
            with self.subTest(raw=raw),self.assertRaisesRegex(RuntimeError,'Missing native asset URL for 8'):
                l.direct_editor(html(tile(8,inner=f'<img src="{raw}">')),URL)
    def test_diagnostic_all_unresolved(self):
        h=html(tile(8,inner='<img src="/images/templates/tiermaker-icon.png?token=secret">')+tile(9,inner='<img src="data:image/png;base64,SECRET">')+tile(10,inner=f'<img src="{OLD}">'))
        with tempfile.TemporaryDirectory() as d,patch.object(l,'STATE',Path(d)):
            l.diagnostic_snapshot(h,URL,'Missing native asset URL for 8')
            f=next(Path(d).rglob('*.json'));raw=f.read_text();r=json.loads(raw)
            self.assertEqual(r['unresolved_asset_count'],2);self.assertEqual([x['id'] for x in r['unresolved_assets']],['8','9']);self.assertNotIn('secret',raw);self.assertNotIn('SECRET',raw)
    def test_standalone_template_images(self):
        path='/images/template_images/2022/5939/pokemon-battle-gimmicks-5939/terastalphenomenonpng.png'
        for raw in (path,m.ORIGIN+path,'//tiermaker.com'+path):
            with self.subTest(raw=raw):
                p,_=l.direct_editor(html(tile(6,inner=f'<img src="{raw}">')),URL)
                self.assertEqual(p['images'][0]['url'],m.ORIGIN+path)
        for raw in ('https://evil.example'+path,'/images/template_images/%2e%2e/icon.png','/images/template_images/','/images/templates/tiermaker-icon.png'):
            self.assertEqual(m.native_asset_url(URL,raw),'')
    def test_real_diagnostics_replay(self):
        # Diagnostics contain ordered slot IDs and observed URL candidates, not
        # full row markup. Replay those exact URLs in synthetic DOM tiles.
        fixture=Path(os.environ.get('TIERMAKER_DIAGNOSTICS_ZIP','/mnt/data/TierMaker_Diagnostics.zip'))
        if not fixture.exists():self.skipTest('User diagnostic archive not present; set TIERMAKER_DIAGNOSTICS_ZIP')
        expected={'6355386':149,'6274265':6,'6273534':103,'6252425':137,'6240595':146}
        seen={}
        with zipfile.ZipFile(fixture) as z:
            for name in z.namelist():
                if not name.endswith('.json'):continue
                d=json.loads(z.read(name)); rid=d['url'].rsplit('/',1)[-1]
                if rid not in expected:continue
                slots=d['unresolved_assets']; self.assertEqual(len(slots),expected[rid]); tiles=[]; ids=[]; urls=[]
                for slot in slots:
                    id=slot['id']; candidates=slot['candidates']
                    self.assertTrue(candidates)
                    raw=['https://'+c['path'] for c in candidates]
                    for u in raw:self.assertEqual(m.native_asset_url(d['url'],u),u)
                    self.assertEqual(len(set(raw)),1)
                    tiles.append(tile(markup.escape(id,quote=True),inner=f'<img src="{markup.escape(raw[0],quote=True)}">'))
                    ids.append(id);urls.append(raw[0])
                p,_=l.direct_editor(html(''.join(tiles)),d['url'])
                self.assertEqual(p['rows'][1]['items'],ids)
                self.assertEqual([x['url'] for x in p['images']],urls)
                seen[rid]=len(p['images'])
        self.assertEqual(seen,expected)
        self.assertEqual(sum(seen.values()),541)
    def test_no_false_missing_for_user_filename(self):
        self.assertEqual(m.native_asset_url(URL,'/images/chart/chart/example/blank.png'),m.ORIGIN+'/images/chart/chart/example/blank.png')
if __name__=='__main__':unittest.main()
