import base64,io,json,os,shutil,sqlite3,struct,subprocess,tempfile,unittest,zipfile,zlib
from pathlib import Path
from unittest.mock import patch
from reusable import tan_archive as t
from install_tan import plan

def rar_bytes(name,data):
    name=name.encode();h=lambda b:struct.pack('<H',zlib.crc32(b)&65535)+b
    return b'Rar!\x1a\x07\x00'+h(struct.pack('<BHHHI',0x73,0,13,0,0))+h(struct.pack('<BHHIIBIIBBHI',0x74,0x8000,32+len(name),len(data),len(data),2,zlib.crc32(data),0,20,0x30,len(name),0x20)+name)+data+h(struct.pack('<BHH',0x7b,0,7))
class MemoryGit:
    def __init__(self,root=None,name=t.REPO):self.root=root or self;self.name=name;self.objects={} if root is None else root.objects;self.idx={'schema':t.SCHEMA,'collections':[]} if root is None else root.idx
    def volume(self,name):return MemoryGit(self.root,name)
    def put(self,path,b):
        key=self.name+'/'+path;old=self.objects.setdefault(key,b);assert old==b
    def index(self):return self.idx,None
    def publish(self,item):
        if any(x['id']==item['id'] for x in self.idx['collections']):return False
        self.idx['collections'].append(item);return True
    def file(self,r,preview=False):
        f=r['preview'] if preview else r
        return b''.join(self.objects[p['repo']+'/packs/'+p['pack']+'.bin'][p['offset']:p['offset']+p['size']] for p in f['parts'])
class TanTests(unittest.TestCase):
    def test_recursive_and_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp);src=d/'DriveFiles';src.mkdir();(src/'outer').mkdir();(src/'outer'/'hello.json').write_bytes(b'{"x": 1}');(src/'empty').mkdir();(src/'empty.bin').write_bytes(b'')
            zbuf=io.BytesIO()
            with zipfile.ZipFile(zbuf,'w') as z:z.writestr('same.txt','one');z.writestr('level/in.rar',rar_bytes('deeper/file.adding',b'raw bytes'));z.writestr('empty/',b'')
            with zipfile.ZipFile(src/'outer'/'a.zip','w') as z:z.writestr('b.zip',zbuf.getvalue());z.writestr('same.txt','two')
            s=t.Scan(d/'work',lambda *_:None);s.walk(src);self.assertFalse(s.errors,s.errors)
            fs=[r for r in s.records if r['kind']=='file'];self.assertEqual(len(fs),5);self.assertFalse(any(r['ext'] in ('.zip','.rar') for r in fs));self.assertTrue(any(r['path']==['DriveFiles','outer','a.zip','b.zip','level','in.rar','deeper','file.adding'] for r in fs));self.assertTrue(any(r['kind']=='folder' and r['archive'] for r in s.records))
            orig={r['id']:s.sources[r['id']].read_bytes() for r in fs};g=MemoryGit();cid=s.identity()
            with patch.object(t,'PACK',32):
                self.assertEqual(t.publish_scan(s,[],src.name,g),cid)
            x=g.idx['collections'][0];self.assertEqual(x['files'],5);self.assertEqual(s.identity(),cid)
            for r in fs:self.assertEqual(g.file(r),orig[r['id']]);self.assertEqual(t.digest(g.file(r)),r['sha'])
            self.assertEqual(t.publish_scan(s,[],src.name,g),cid);self.assertEqual(len(g.idx['collections']),1)
            self.assertEqual(json.loads(g.objects[t.REPO+'/collections/'+cid+'/layouts/'+x['layout']+'.json'])['kept'],[])
            self.assertTrue(all(len(v)<=32 for k,v in g.objects.items() if '/packs/' in k))
    def test_unsafe_archive_and_corrupt_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp);src=d/'bad';src.mkdir();(src/'corrupt.zip').write_bytes(b'bad')
            with zipfile.ZipFile(src/'escape.zip','w') as z:z.writestr('../escape.txt','bad')
            s=t.Scan(d/'work',lambda *_:None);s.walk(src);self.assertEqual(len(s.errors),2);self.assertFalse((d/'escape.txt').exists());g=MemoryGit()
            with self.assertRaises(RuntimeError):t.publish_scan(s,[],'bad',g)
            self.assertFalse(g.idx['collections'])
    def test_preview_formats(self):
        from docx import Document
        from pptx import Presentation
        from openpyxl import Workbook
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp);src=d/'formats';src.mkdir();doc=Document();doc.add_paragraph('Tan DOCX preview');doc.save(src/'a.docx');prs=Presentation();prs.slides.add_slide(prs.slide_layouts[0]).shapes.title.text='Tan slides';prs.save(src/'a.pptx');wb=Workbook();wb.active['A1']='Tan worksheet';wb.active['B1']='=1+2';wb.save(src/'a.xlsx');
            with sqlite3.connect(src/'a.db') as db:db.execute('create table records (name text)');db.execute('insert into records values (?)',('Tan database',))
            Image.new('RGB',(12,12),'red').save(src/'a.jpg');Image.new('RGB',(12,12),'red').save(src/'a.png');(src/'a.exe').write_bytes(b'MZ\x00\x00');(src/'a.adding').write_bytes(b'unknown\x00');(src/'a.html').write_text('<h1>Tan HTML</h1>');(src/'a.json').write_text('{"hello": 1}');(src/'a.url').write_text('[InternetShortcut]\nURL=https://example.com/\n')
            if t.soffice():
                p=subprocess.run([t.soffice(),'-env:UserInstallation='+(d/'profile').as_uri(),'--headless','--convert-to','doc:MS Word 97','--outdir',str(src),str(src/'a.docx')],capture_output=True,timeout=60);self.assertEqual(p.returncode,0,p.stderr);self.assertTrue((src/'a.doc').exists())
            if shutil.which('ffmpeg'):
                subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=0.1','-c:a','libmp3lame',str(src/'a.mp3')],check=True,timeout=30)
                subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','color=red:size=16x16:duration=0.1','-c:v','libx264','-pix_fmt','yuv420p',str(src/'a.mp4')],check=True,timeout=30)
            s=t.Scan(d/'work',lambda *_:None);s.walk(src);self.assertFalse(s.errors);t.create_previews(s);rows={r['ext']:r for r in s.records if r['kind']=='file'}
            for ext in ('.docx','.pptx','.doc'):
                if ext in rows and t.soffice():self.assertEqual(rows[ext]['preview']['mime'],'application/pdf');self.assertTrue(s.sources[rows[ext]['id']+':preview'].read_bytes().startswith(b'%PDF'))
            for ext,text in [('.xlsx','Tan worksheet'),('.db','Tan database'),('.html','Tan HTML'),('.json','hello'),('.url','example.com'),('.exe','binary inspection'),('.adding','binary inspection')]:
                self.assertIn(text,s.sources[rows[ext]['id']+':preview'].read_text(encoding='utf-8'))
            self.assertEqual(rows['.url']['link'],'https://example.com/');self.assertIsNone(rows['.jpg']['preview']);self.assertIsNone(rows['.png']['preview']);
            for ext in ('.mp3','.mp4'):
                if ext in rows:self.assertNotIn('previewError',rows[ext])
    def test_volume_partition(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Path(tmp)/'bytes';f.write_bytes(bytes(range(256))*3);g=MemoryGit();cid='a'*64
            with patch.object(t,'PACK',8):
                p=t.Packer(g,cid,lambda *_:None);refs=p.add(f);p.flush()
            self.assertEqual(len({x['repo'] for x in refs}),2);self.assertEqual(g.file({'parts':refs}),f.read_bytes());self.assertEqual(len(refs),96)
    def test_install_plan(self):
        # Optional reconstructed project source for non-destructive installer test.
        base=os.environ.get('TAN_TEST_BASE')
        if not base:self.skipTest('TAN_TEST_BASE not provided')
        base=Path(base)
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            for p in ('reusable/open_reader.py','reusable/worker_addon/panel_replacement_worker.mjs','reusable/tiers/style.css','reusable/open_reader_route_loading.py'):
                x=d/p;x.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(base/p,x)
            updates=plan(d);self.assertEqual(len(updates),4);self.assertIn('stage_tan(root, stage)',updates[d/'reusable/open_reader.py']);self.assertIn('tanRoute(req,env',updates[d/'reusable/worker_addon/panel_replacement_worker.mjs']);self.assertTrue(updates[d/'reusable/tiers/style.css'].startswith((base/'reusable/tiers/style.css').read_text()))
            for p,s in updates.items():p.write_text(s,encoding='utf-8')
            self.assertEqual(plan(d),updates)
if __name__=='__main__':unittest.main()
