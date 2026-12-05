"""Tan: local-only ingestion. No archive extraction or file upload through Workers."""
from __future__ import annotations
import base64, bz2, gzip, hashlib, html, io, json, lzma, os, re, shutil, sqlite3, subprocess, tarfile, tempfile, time, zipfile
from pathlib import Path, PurePosixPath
from contextlib import closing
from urllib.parse import quote, urlsplit

SCHEMA='open-reader-tan-v1'; REPO='open-reader-tan'; PACK=8*1024*1024; META=800*1024; SHARD=480*1024
MAX_ENTRIES=20000; MAX_DEPTH=40; MAX_FILE=16*1024**3; MAX_TOTAL=100*1024**3
ROOT=Path(__file__).resolve().parents[1]
def encode(x):return json.dumps(x,ensure_ascii=False,separators=(',',':'),sort_keys=True).encode('utf-8')
def digest(b):return hashlib.sha256(b).hexdigest()
def rid(*x):return digest(encode(x))[:24]
def find_tool(name,extra=()):
    return shutil.which(name) or next((str(p) for p in extra if Path(p).is_file()),None)
def sevenzip():return find_tool('7z',[Path(os.environ.get('ProgramFiles','C:/Program Files'))/'7-Zip/7z.exe']) or find_tool('7zz')
def soffice():return find_tool('soffice',[Path(os.environ.get('ProgramFiles','C:/Program Files'))/'LibreOffice/program/soffice.exe'])
def archive_kind(name):
    n=name.lower()
    if n.endswith('.zip'):return 'zip'
    if n.endswith('.rar'):return 'rar'
    if n.endswith('.7z'):return '7z'
    if n.endswith(('.tar','.tar.gz','.tgz','.tar.bz2','.tbz2','.tar.xz','.txz')):return 'tar'
    if n.endswith('.gz'):return 'gz'
    if n.endswith('.bz2'):return 'bz2'
    if n.endswith('.xz'):return 'xz'
    return None

def folder_name(name):
    for s in ('.tar.gz','.tar.bz2','.tar.xz','.tgz','.tbz2','.txz','.zip','.rar','.7z','.tar','.gz','.bz2','.xz'):
        if name.lower().endswith(s):return name[:-len(s)] or name
    return name

def safe_parts(name):
    name=name.replace('\\','/').rstrip('/')
    parts=name.split('/')
    if not name or len(name)>4096 or any(not p or p in ('.','..') or ':' in p or any(ord(c)<32 for c in p) for p in parts):raise ValueError('Unsafe archive member: '+name[:200])
    return parts

class Scan:
    def __init__(self,work,log=print):
        self.work=Path(work);self.work.mkdir(parents=True,exist_ok=True);self.log=log;self.records=[];self.byid={};self.sources={};self.total=0;self.errors=[];self.tempseq=0;self.preview_ready=set()
    def add(self,kind,parent,name,path,**extra):
        i=rid(kind,parent,name,extra.get('archive',False) if kind=='folder' else False)
        if i in self.byid:
            if kind=='folder':return self.byid[i]
            # ZIPs may contain duplicate names: keep both original paths with distinct IDs.
            n=2
            while rid(kind,parent,name,n) in self.byid:n+=1
            i=rid(kind,parent,name,n)
        if len(self.records)>=MAX_ENTRIES:raise ValueError('Collection entry limit exceeded (20,000)')
        r={'id':i,'kind':kind,'parent':parent,'name':name,'path':path,**extra};self.records.append(r);self.byid[i]=r;return r
    def folder(self,parent,name,path,archive=False):return self.add('folder',parent,name,path,display=folder_name(name) if archive else name,archive=archive)
    def temp(self):self.tempseq+=1;return self.work/f'input-{self.tempseq:08d}'
    def spool(self,stream,expected=None):
        if expected is not None and (expected<0 or expected>MAX_FILE):raise ValueError('Member exceeds local 16 GiB limit')
        dest=self.temp();n=0
        try:
            with dest.open('wb') as out:
                while True:
                    b=stream.read(1024*1024)
                    if not b:break
                    n+=len(b)
                    if n>MAX_FILE or self.total+n>MAX_TOTAL or expected is not None and n>expected:raise ValueError('Expanded size limit or member size mismatch')
                    out.write(b)
            if expected is not None and n!=expected:raise ValueError('Truncated member')
            return dest
        except BaseException:dest.unlink(missing_ok=True);raise
    def member_parent(self,folder,parts):
        p=folder
        for name in parts:p=self.folder(p['id'],name,p['path']+[name])
        return p
    def file(self,src,parent,name,path,depth,temporary=False):
        if depth>MAX_DEPTH:raise ValueError('Archive nesting exceeds 40 levels')
        k=archive_kind(name)
        if k:
            folder=self.folder(parent,name,path,True);self.log('EXPAND '+' / '.join(path));self.archive(src,folder,k,depth+1)
            if temporary:src.unlink(missing_ok=True)
            return
        size=src.stat().st_size
        if size>MAX_FILE or self.total+size>MAX_TOTAL:raise ValueError('File/collection size limit exceeded')
        # Copy regular originals into local staging too, so edits during review cannot change upload bytes.
        if not temporary:
            with src.open('rb') as f:src=self.spool(f,size)
        with src.open('rb') as f:sha=hashlib.file_digest(f,'sha256').hexdigest() if hasattr(hashlib,'file_digest') else hash_stream(f)
        self.total+=size;r=self.add('file',parent,name,path,size=size,sha=sha,ext=Path(name).suffix.lower(),preview=None);self.sources[r['id']]=src
    def archive(self,src,folder,k,depth):
        def member(name,isdir,opener=None,size=None):
            parts=safe_parts(name);p=self.member_parent(folder,parts if isdir else parts[:-1])
            if not isdir:
                with opener() as f:dest=self.spool(f,size)
                self.file(dest,p['id'],parts[-1],p['path']+[parts[-1]],depth,True)
        if k=='zip':
            with zipfile.ZipFile(src) as z:
                for e in z.infolist():
                    if (e.external_attr>>16)&0o170000==0o120000:raise ValueError('ZIP symlink rejected: '+e.filename)
                    member(e.filename,e.is_dir(),lambda e=e:z.open(e),e.file_size)
        elif k=='tar':
            with tarfile.open(src,'r:*') as z:
                for e in z:
                    if not(e.isfile() or e.isdir()):raise ValueError('Nonregular TAR member: '+e.name)
                    member(e.name,e.isdir(),lambda e=e:z.extractfile(e),e.size)
        elif k=='rar':
            import rarfile
            exe=sevenzip()
            if exe:rarfile.SEVENZIP_TOOL=exe
            with rarfile.RarFile(src,errors='strict',crc_check=True) as z:
                if z.needs_password():raise ValueError('Encrypted RAR needs a password; no files skipped silently')
                if len(z.volumelist())>1:raise ValueError('Split RAR must be assembled first; no partial archive imported')
                for e in z.infolist():
                    if e.is_symlink() or e.file_redir or e.needs_password():raise ValueError('Linked or encrypted RAR member: '+e.filename)
                    if not(e.is_file() or e.is_dir()):raise ValueError('Nonregular RAR member: '+e.filename)
                    member(e.filename,e.is_dir(),lambda e=e:z.open(e),e.file_size)
        elif k=='7z':
            exe=sevenzip()
            if not exe:raise RuntimeError('Install 7-Zip to expand RAR/7z archives')
            # Technical listing + exact member stdout, never extract untrusted paths to filesystem.
            args=[exe,'l','-slt','-ba','-sccUTF-8','--',str(src)]
            p=subprocess.run(args,capture_output=True,stdin=subprocess.DEVNULL,timeout=180)
            if p.returncode:raise RuntimeError('7-Zip cannot list archive (encrypted, corrupt or unsupported)')
            entries=[]
            for block in re.split(r'\r?\n\s*\r?\n',p.stdout.decode('utf-8','strict')):
                d=dict(line.split(' = ',1) for line in block.splitlines() if ' = ' in line)
                if 'Path' in d:entries.append(d)
            if not entries:raise RuntimeError('7-Zip did not return a readable member listing')
            seen=set()
            for e in entries:
                n=e['Path'];safe_parts(n)
                if n in seen:raise ValueError('Ambiguous duplicate RAR/7z member: '+n)
                seen.add(n)
                if e.get('Encrypted')=='+' or any(e.get(v) for v in ('Symbolic Link','Hard Link','Reparse Point')):raise ValueError('Encrypted or linked archive member: '+n)
                if e.get('Folder')=='+' or e.get('Attributes','').startswith('D'):member(n,True);continue
                size=int(e['Size']);proc=subprocess.Popen([exe,'x','-so','-spd','-y','-sccUTF-8','-i!'+n,'--',str(src)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL)
                try:
                    dest=self.spool(proc.stdout,size)
                    if proc.wait(timeout=180):raise RuntimeError('7-Zip extraction failed: '+n)
                finally:
                    if proc.poll() is None:proc.kill();proc.wait()
                    proc.stdout.close()
                parts=safe_parts(n);p=self.member_parent(folder,parts[:-1]);self.file(dest,p['id'],parts[-1],p['path']+[parts[-1]],depth,True)
        else:
            op={'gz':gzip.open,'bz2':bz2.open,'xz':lzma.open}[k]
            with op(src,'rb') as f:dest=self.spool(f)
            n=folder_name(folder['name']);self.file(dest,folder['id'],n,folder['path']+[n],depth,True)
    def walk(self,src,parent=None,path=None):
        src=Path(src);path=path or [src.name]
        if src.is_symlink() or (hasattr(src,'is_junction') and src.is_junction()):raise ValueError('Symbolic links/junctions are not followed: '+str(src))
        if src.is_dir():
            f=self.folder(parent,src.name,path)
            for p in sorted(src.iterdir(),key=lambda p:(p.name.casefold(),p.name)):
                try:self.walk(p,f['id'],path+[p.name])
                except Exception as e:self.errors.append({'path':str(p),'error':str(e)});self.log('SCAN ERROR '+str(p)+': '+str(e))
        elif src.is_file():self.file(src,parent,src.name,path,0)
        else:raise ValueError('Not a regular file or folder: '+str(src))
    def identity(self):return digest(encode([{k:v for k,v in r.items() if k in ('id','kind','parent','name','path','display','archive','size','sha','ext')} for r in self.records]))

def hash_stream(f):
    h=hashlib.sha256()
    for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()

def preview_html(body):return ('<!doctype html><meta charset="utf-8"><style>body{font:15px system-ui;padding:16px;overflow-wrap:anywhere}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:5px;text-align:left;vertical-align:top}pre{white-space:pre-wrap}</style>'+body).encode()
def esc(x):return html.escape(str(x),quote=True)
def table(rows):return '<table>'+''.join('<tr>'+''.join('<td>'+esc(v if v is not None else '')+'</td>' for v in row)+'</tr>' for row in rows)+'</table>'
def sqlite_preview(src):
    uri=src.resolve().as_uri()+'?mode=ro&immutable=1';out=['<h2>SQLite database</h2>']
    with closing(sqlite3.connect(uri,uri=True)) as db:
        db.execute('PRAGMA query_only=ON');db.execute('PRAGMA trusted_schema=OFF')
        tables=db.execute("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 200").fetchall()
        for name,sql in tables:
            if sql and re.match(r'\s*CREATE\s+VIRTUAL\s+TABLE',sql,re.I):continue
            ident='"'+name.replace('"','""')+'"';cur=db.execute('SELECT * FROM '+ident+' LIMIT 201');rows=cur.fetchmany(201);out.append('<details><summary>'+esc(name)+'</summary>'+table([[c[0] for c in cur.description]]+[[str(v)[:2000] if not isinstance(v,bytes) else '[BLOB '+str(len(v))+' bytes]' for v in row] for row in rows[:200]])+('<p>First 200 rows shown.</p>' if len(rows)>200 else '')+'</details>')
    return preview_html(''.join(out))

def binary_preview(src,r):
    with src.open('rb') as f:b=f.read(4096)
    return preview_html('<h2>'+esc(r['name'])+'</h2><p>Size: '+str(r['size'])+' bytes · SHA-256: '+r['sha']+'</p><p>Read-only binary inspection. Original file available for download. No executable code is run.</p><pre>'+esc('\n'.join(f'{i:08x}  '+b[i:i+16].hex(' ')+'  '+''.join(chr(x) if 32<=x<127 else '.' for x in b[i:i+16]) for i in range(0,len(b),16)))+'</pre>')

def create_previews(scan):
    office={'.doc','.docx','.ppt','.pptx','.xls','.xlsx','.odt','.ods','.odp','.rtf'}
    for r in scan.records:
        if r['kind']!='file':continue
        if r['id'] in scan.preview_ready and (not r.get('preview') or scan.sources.get(r['id']+':preview',Path()).is_file()):continue
        r.pop('previewError',None);r.pop('link',None);r['preview']=None;src=scan.sources[r['id']];ext=r['ext'];out=None;mime='text/html';scan.log('PREVIEW '+r['name'])
        try:
            if ext=='.xlsx':
                from openpyxl import load_workbook
                with src.open('rb') as f:
                    wb=load_workbook(f,read_only=True,data_only=False,keep_links=False);body=['<h2>Workbook</h2>'];cells=0
                    try:
                        for sheet in wb:
                            rows=[];truncated=False
                            for i,row in enumerate(sheet.iter_rows(values_only=True)):
                                if i>=2000 or cells>=100000:truncated=True;break
                                rows.append([str(v)[:2000] if v is not None else '' for v in row[:100]]);cells+=len(rows[-1])
                                if len(row)>100:truncated=True
                            body.append('<details open><summary>'+esc(sheet.title)+'</summary>'+table(rows)+('<p>Large sheet: preview limited to 2,000 rows, 100 columns and 100,000 cells total; download full workbook.</p>' if truncated else '')+'</details>')
                    finally:wb.close()
                out=scan.temp();out.write_bytes(preview_html(''.join(body)))
            elif ext in office:
                exe=soffice()
                if not exe:raise RuntimeError('LibreOffice is required for Office previews')
                with tempfile.TemporaryDirectory(dir=scan.work) as d:
                    d=Path(d);inp=d/('input'+ext);shutil.copyfile(src,inp);prof=d/'profile';dest=d/'input.pdf'
                    # Separate profile; macro execution disabled. Never invoke Office or uploaded executables.
                    user=prof/'user';user.mkdir(parents=True);(user/'registrymodifications.xcu').write_text('<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>',encoding='utf-8')
                    p=subprocess.run([exe,'-env:UserInstallation='+prof.resolve().as_uri(),'--headless','--nologo','--nodefault','--norestore','--convert-to','pdf','--outdir',str(d),str(inp)],capture_output=True,timeout=240)
                    if p.returncode or not dest.is_file():raise RuntimeError('Office PDF conversion failed')
                    out=scan.temp();shutil.copyfile(dest,out);mime='application/pdf'
            elif ext=='.db':
                try:data=sqlite_preview(src)
                except sqlite3.Error:
                    r['previewNote']='Non-SQLite database: read-only binary inspection.';data=binary_preview(src,r)
                out=scan.temp();out.write_bytes(data)
            elif ext in ('.mp4','.mp3'):
                ffprobe=find_tool('ffprobe');ffmpeg=find_tool('ffmpeg')
                if ffprobe:
                    proc=subprocess.run([ffprobe,'-v','error','-show_streams','-of','json',str(src)],capture_output=True,timeout=90)
                    if proc.returncode:raise RuntimeError('Unreadable media file')
                    streams=json.loads(proc.stdout).get('streams',[]);video=next((v for v in streams if v.get('codec_type')=='video' and not v.get('disposition',{}).get('attached_pic')),None);audio=next((v for v in streams if v.get('codec_type')=='audio'),None)
                    if ext=='.mp4' and not video and not audio or ext=='.mp3' and not audio:raise RuntimeError('Media stream missing')
                    bad=(ext=='.mp4' and ((video and (video.get('codec_name')!='h264' or video.get('pix_fmt')!='yuv420p')) or (audio and audio.get('codec_name')!='aac'))) or (ext=='.mp3' and audio.get('codec_name')!='mp3')
                    if bad:
                        if not ffmpeg:raise RuntimeError('Install FFmpeg to create a compatible media preview')
                        out=scan.temp();mime='video/mp4' if ext=='.mp4' else 'audio/mpeg';args=['-map','0:v:0?','-map','0:a:0?','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','-f','mp4'] if ext=='.mp4' else ['-map','0:a:0','-c:a','libmp3lame','-f','mp3']
                        proc=subprocess.run([ffmpeg,'-nostdin','-hide_banner','-loglevel','error','-i',str(src),*args,'-y',str(out)],capture_output=True,timeout=7200)
                        if proc.returncode or not out.is_file():raise RuntimeError('Media preview conversion failed')
            elif ext in ('.html','.htm'):
                # Browser sandbox and CSP prevent all source scripts, forms and network access.
                out=src;mime='text/html'
            elif ext in ('.url',):
                with src.open('rb') as f:b=f.read(65536)
                txt=b.decode('utf-16' if b.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig','replace');m=re.search(r'^URL=(.*)$',txt,re.M|re.I)
                if m and urlsplit(m[1].strip()).scheme in ('http','https'):
                    r['link']=m[1].strip()[:4096]
                out=scan.temp();out.write_bytes(preview_html('<pre>'+esc(txt)+'</pre>'))
            elif ext in ('.json','.txt','.csv','.md','.xml','.log'):
                with src.open('rb') as f:b=f.read(1024*1024)
                txt=b.decode('utf-8-sig','replace');out=scan.temp();out.write_bytes(preview_html('<pre>'+esc(txt)+'</pre>'+('<p>Preview limited to 1 MiB; download for full contents.</p>' if r['size']>len(b) else '')))
            elif ext not in ('.pdf','.jpg','.jpeg','.png','.gif','.webp','.avif','.mp3','.mp4','.wav','.ogg','.webm'):
                out=scan.temp();out.write_bytes(binary_preview(src,r))
            if out is not None:
                if out.stat().st_size>MAX_FILE:raise RuntimeError('Preview exceeds 16 GiB file limit')
                r['preview']={'mime':mime,'size':out.stat().st_size};scan.sources[r['id']+':preview']=out
            scan.preview_ready.add(r['id'])
        except Exception as e:
            r['previewError']=str(e)[:500];scan.log('PREVIEW ERROR '+r['name']+': '+str(e))
            out=scan.temp();out.write_bytes(binary_preview(src,r));r['preview']={'mime':'text/html','size':out.stat().st_size};scan.sources[r['id']+':preview']=out

class GitHub:
    def __init__(self,create=False,repo=REPO,credential=None):
        from reusable import engine,github_streaming
        self.engine=engine;self.repo=repo
        if credential:self.owner,self.token=credential
        else:
            mode=github_streaming.load_mode(ROOT)
            with sqlite3.connect(':memory:') as db:
                db.execute('CREATE TABLE options(key TEXT PRIMARY KEY,value TEXT NOT NULL)');self.owner,self.token=engine.credential_for_selected(db)
            if not mode or mode['owner'].lower()!=self.owner.lower():raise RuntimeError('Selected GitHub owner must match the Open Reader streaming account')
        self.base=f'{engine.GITHUB_API}/repos/{self.owner}/{repo}';self.last=0;r=self.call('GET')
        if create and r.status_code==404:
            x=engine.github_http('POST',engine.GITHUB_API+'/user/repos',self.token,json={'name':repo,'private':True,'auto_init':True,'description':'Private Open Reader Tan archive','has_issues':False,'has_wiki':False,'has_projects':False})
            if x.status_code not in (201,422):raise RuntimeError('Create private Tan repo HTTP '+str(x.status_code))
            r=self.call('GET')
        if r.status_code!=200:raise RuntimeError('Private Tan repository lookup HTTP '+str(r.status_code))
        info=r.json()
        if info.get('private') is not True or info.get('archived') or info.get('name')!=repo or info.get('owner',{}).get('login','').lower()!=self.owner.lower() or not info.get('default_branch'):raise RuntimeError('Unexpected GitHub repository; refusing publication')
        self.branch=info['default_branch'];self.ref='?ref='+quote(self.branch,safe='');print('TAN_REPOSITORY_KIB',info.get('size'),flush=True)
    def volume(self,name):
        return GitHub(create=True,repo=name,credential=(self.owner,self.token))
    def call(self,method,path='',**kw):return self.engine.github_http(method,self.base+path,self.token,**kw)
    def get(self,path,raw=False):return self.call('GET','/contents/'+quote(path,safe='/')+self.ref,headers={'Accept':'application/vnd.github.raw+json' if raw else 'application/vnd.github+json'})
    def read(self,path):
        r=self.get(path,True)
        if r.status_code==404:return None
        if r.status_code!=200:raise RuntimeError('GitHub read HTTP '+str(r.status_code)+' '+path)
        return r.content
    def write(self,path,b,sha=None):
        time.sleep(max(0,self.last+1.15-time.monotonic()));self.last=time.monotonic()
        return self.call('PUT','/contents/'+quote(path,safe='/'),json={'branch':self.branch,'message':'Open Reader Tan archive','content':base64.b64encode(b).decode(),**({'sha':sha} if sha else {})})
    def put(self,path,b):
        for attempt in range(3):
            old=self.read(path)
            if old is not None:
                if digest(old)!=digest(b):raise RuntimeError('Immutable content conflict: '+path)
                return
            try:r=self.write(path,b)
            except Exception:r=None
            if r is not None and r.status_code not in (200,201,409,422,408,500,502,503,504):raise RuntimeError('GitHub write HTTP '+str(r.status_code)+' '+path)
            # An ambiguous write is never replayed until readback checks remote bytes.
            for n in range(3):
                old=self.read(path)
                if old is not None:
                    if digest(old)!=digest(b):raise RuntimeError('Immutable content conflict: '+path)
                    return
                time.sleep(.5*2**n)
        raise RuntimeError('GitHub immutable write not verified: '+path)
    def index(self):
        r=self.get('index.json')
        if r.status_code==404:return {'schema':SCHEMA,'collections':[]},None
        if r.status_code!=200:raise RuntimeError('Tan catalogue read HTTP '+str(r.status_code))
        x=r.json();data=json.loads(base64.b64decode(x['content']));
        if data.get('schema')!=SCHEMA or not isinstance(data.get('collections'),list):raise RuntimeError('Unexpected Tan catalogue')
        return data,x['sha']
    def publish(self,item):
        for attempt in range(4):
            idx,sha=self.index();old=next((x for x in idx['collections'] if x['id']==item['id']),None)
            if old:return False
            idx['collections'].insert(0,item);raw=encode(idx)
            if len(raw)>META:raise RuntimeError('Catalogue exceeds 800 KiB; no data overwritten')
            try:r=self.write('index.json',raw,sha)
            except Exception:r=None
            new,_=self.index()
            if any(x['id']==item['id'] for x in new['collections']):return True
            if r is not None and r.status_code not in (200,201,409,422,408,500,502,503,504):raise RuntimeError('Catalogue write HTTP '+str(r.status_code))
        raise RuntimeError('Catalogue publication not verified; uploaded packs retained')

class Packer:
    def __init__(self,git,cid,log=print):self.git=git;self.cid=cid;self.log=log;self.buf=bytearray();self.refs=[];self.n=0;self.volumes={}
    def add(self,src):
        refs=[]
        with src.open('rb') as f:
            while True:
                b=f.read(PACK-len(self.buf))
                if not b:break
                r={'pack':'','offset':len(self.buf),'size':len(b)};self.refs.append(r);refs.append(r);self.buf.extend(b)
                if len(self.buf)==PACK:self.flush()
        return refs
    def flush(self):
        if not self.buf:return
        b=bytes(self.buf);sha=digest(b);self.n+=1;vol=(self.n-1)//64+1;repo=f'open-reader-tan-vol-{self.cid[:24]}-{vol:03d}';self.log(f'UPLOAD / VERIFY volume {vol}, pack {self.n} ({len(b):,} bytes)')
        if repo not in self.volumes:self.volumes[repo]=self.git.volume(repo)
        self.volumes[repo].put('packs/'+sha+'.bin',b)
        for r in self.refs:r.update(pack=sha,repo=repo)
        self.buf.clear();self.refs=[]

def shards(records):
    buf=[];n=2
    for r in records:
        size=len(encode(r))+1
        if size>SHARD:raise ValueError('Individual metadata record exceeds shard budget: '+r['name'])
        if buf and n+size>SHARD:yield buf;buf=[];n=2
        buf.append(r);n+=size
    if buf:yield buf

def publish_scan(scan,kept,title,git=None,allow_preview_errors=False):
    if scan.errors:raise RuntimeError('Resolve scan errors before publishing. No incomplete collection will be indexed.')
    folders={r['id'] for r in scan.records if r['kind']=='folder'}
    if set(kept)-folders:raise RuntimeError('Invalid folder decision')
    cid=scan.identity();git=git or GitHub();idx,_=git.index()
    if any(x['id']==cid for x in idx['collections']):scan.log('ALREADY PUBLISHED — existing layout and deletions preserved');return cid
    create_previews(scan)
    if not allow_preview_errors and any(r.get('previewError') for r in scan.records):raise RuntimeError('Some Office/format previews failed. Install required viewer tools or explicitly allow binary-only fallbacks and retry.')
    pack=Packer(git,cid,scan.log)
    for r in scan.records:
        if r['kind']!='file':continue
        r['parts']=pack.add(scan.sources[r['id']])
    pack.flush() # Original pack boundaries do not depend on preview generation.
    for r in scan.records:
        p=r.get('preview')
        if p:p['parts']=r['parts'] if scan.sources[r['id']+':preview']==scan.sources[r['id']] else pack.add(scan.sources[r['id']+':preview'])
    pack.flush();base='collections/'+cid+'/';pages=[]
    for i,rs in enumerate(shards(scan.records)):
        b=encode(rs);sha=digest(b);git.put(base+'shards/'+sha+'.json',b);pages.append(sha)
    manifest={'schema':SCHEMA,'id':cid,'pages':pages,'files':sum(r['kind']=='file' for r in scan.records),'folders':len(folders),'bytes':scan.total}
    # Manifest root is content addressed: retry after preview changes can safely publish a different root.
    raw=encode(manifest);sha=digest(raw);git.put(base+'manifests/'+sha+'.json',raw)
    layout={'kept':sorted(kept),'deleted':[],'revision':rid(cid,'initial')};lb=encode(layout)
    if len(lb)>META:raise RuntimeError('Folder preferences exceed metadata budget')
    # Initial layout is versioned by manifest; never overwrite an existing collection's later edits.
    lp=base+'layouts/'+digest(lb)+'.json';git.put(lp,lb)
    git.publish({'id':cid,'title':title[:250],'manifest':sha,'layout':digest(lb),'files':manifest['files'],'folders':manifest['folders'],'bytes':scan.total,'createdAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())});scan.log('TAN_VERIFIED '+cid);return cid
