"""Local immutable game cache; staged into the existing authenticated Worker."""
import hashlib, json, os, re, shutil, struct
from pathlib import Path
PART=8*1024**2
ASSET=25*1024**2
MAX_FILE=4*1024**3
FORMATS={'.gba':('gba','mgba'),'.nds':('nds','melonds'),'.smc':('snes','snes9x'),'.sfc':('snes','snes9x'),'.gb':('gb','gambatte'),'.gbc':('gbc','gambatte'),'.nes':('nes','fceumm'),'.swf':('flash',None),'.cso':('psp','ppsspp'),'.iso':('disc',None),'.apk':('android',None),'.xapk':('android-split',None),'.chd':('disc',None)}
RUNTIMES={'emulatorjs':'loader.js','play':'index.html','android':'index.html','pc':'index.html'}
def cache(root):return Path(root)/'.archiver_tools'/'open_reader_arcade'/'bulk_static_v3'
def sha(b):return hashlib.sha256(b).hexdigest()
def atomic(p,b):
    p.parent.mkdir(parents=True,exist_ok=True);tmp=p.with_name(p.name+'.tmp');tmp.write_bytes(b);os.replace(tmp,p)
def json_bytes(o):return (json.dumps(o,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()
def load(root):
    p=cache(root)/'catalog.json'
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else {'games':[],'runtimes':{}}
def save(root,data):atomic(cache(root)/'catalog.json',json_bytes(data))
def iso_platform(path):
    # ISO9660 primary volume descriptor and root directory records. Unknown/UDF stays unknown.
    try:
        with open(path,'rb') as f:
            for i in range(16,64):
                f.seek(i*2048);p=f.read(2048)
                if len(p)!=2048 or p[1:6]!=b'CD001':break
                if p[0]==255:break
                if p[0]!=1:continue
                extent,size=struct.unpack_from('<I',p,158)[0],struct.unpack_from('<I',p,166)[0]
                if not 0<size<=4*1024**2:break
                f.seek(extent*2048);d=f.read(size);entries={};j=0
                while j<len(d):
                    n=d[j]
                    if not n:j=(j//2048+1)*2048;continue
                    r=d[j:j+n];j+=n
                    if len(r)<34 or len(r)<33+r[32]:continue
                    name=r[33:33+r[32]].decode('ascii','ignore').split(';')[0].upper()
                    entries[name]=(struct.unpack_from('<I',r,2)[0],struct.unpack_from('<I',r,10)[0])
                if 'PSP_GAME' in entries:return 'psp'
                if 'SYSTEM.CNF' in entries:
                    pos,n=entries['SYSTEM.CNF'];f.seek(pos*2048);cnf=f.read(min(n,8192)).upper()
                    if re.search(rb'\bBOOT2\s*=',cnf):return 'ps2'
                    if re.search(rb'\bBOOT\s*=',cnf):return 'ps1'
                if any(x in entries for x in ('SETUP.EXE','AUTORUN.INF','INSTALL.EXE')):return 'pc'
                break
    except (OSError,ValueError,struct.error):pass
    return 'disc'
def import_game(root,path,report=lambda x:None,stop=lambda:False,iso_override='auto'):
    path=Path(path);ext=path.suffix.lower();size=path.stat().st_size
    if ext not in FORMATS:raise ValueError('Unsupported extension: '+ext)
    if not 0<size<=MAX_FILE:raise ValueError('File must be 1 byte–4 GiB: '+path.name)
    platform,core=FORMATS[ext]
    if ext=='.iso':
        platform=iso_platform(path) if iso_override=='auto' else iso_override
        if platform not in ('psp','ps1','ps2','pc','disc'):raise ValueError('Invalid ISO platform')
        core={'psp':'ppsspp','ps1':'pcsx_rearmed'}.get(platform)
    engine='ruffle' if platform=='flash' and size<=PART else 'import-ejs' if core else 'import-native'
    data=load(root);whole=hashlib.sha256();parts=[];read=0
    # Content-addressed chunks persist even when interrupted. Reselect the file to reuse verified chunks.
    before=path.stat()
    with path.open('rb') as f:
        while True:
            if stop():raise InterruptedError('Import paused; verified local chunks retained.')
            b=f.read(PART)
            if not b:break
            h=sha(b);whole.update(b);p=cache(root)/'chunks'/h
            if not p.exists() or p.stat().st_size!=len(b) or sha(p.read_bytes())!=h:atomic(p,b)
            parts.append({'sha':h,'size':len(b)});read+=len(b)
            report(f'{path.name}: local preparation {read}/{size} bytes ({read*100//size}%)')
    after=path.stat()
    if read!=size or (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns):raise RuntimeError('Source changed during preparation; reselect it.')
    h=whole.hexdigest();gid='upload-'+h[:48]
    if any(g['version']==h for g in data['games']):report('Already imported: '+path.name);return False
    filename='game'+ext
    game={'id':gid,'title':path.stem,'platform':platform,'core':core,'engine':engine,'imported':True,'ready':True,'version':h,'original':path.name,'size':size,'parts':parts,'files':[{'name':filename,'sha':h,'size':size}]}
    data['games'].append(game);save(root,data);report('Prepared '+path.name+' ('+platform+')');return True

def install_runtime(root,kind,source,report=lambda x:None):
    if kind not in RUNTIMES:raise ValueError('Unknown runtime')
    source=Path(source).resolve();entry=RUNTIMES[kind]
    if not (source/entry).is_file():raise ValueError('Select compiled web distribution containing '+entry)
    files=[]
    for p in sorted(source.rglob('*')):
        if p.is_symlink():raise ValueError('Symlinks not allowed in runtime')
        if not p.is_file():continue
        rel=p.relative_to(source).as_posix()
        if any(not re.fullmatch(r'[A-Za-z0-9_.@+-]+',x) or x.startswith('.') for x in rel.split('/')):raise ValueError('Unsupported runtime path: '+rel)
        if p.stat().st_size>ASSET:raise ValueError('Runtime asset exceeds 25 MiB: '+rel+'; use a web build with split assets')
        files.append((p,rel,sha(p.read_bytes())))
    if not files or len(files)>10000:raise ValueError('Invalid runtime file count')
    version=sha(json_bytes([(r,h) for _,r,h in files]));folder=cache(root)/'runtimes'/kind/version
    for p,rel,h in files:
        dest=folder/rel;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,dest)
        if sha(dest.read_bytes())!=h:raise RuntimeError('Runtime changed during import')
    data=load(root);data['runtimes'][kind]={'version':version,'entry':entry,'files':{r:h for _,r,h in files}};save(root,data);report('Prepared runtime '+kind)

def hash_inputs(root,hasher):
    p=cache(root)/'catalog.json';src=Path(__file__)
    out={'reusable/game_static.py':hasher(src.read_bytes())}
    if p.exists():out['bulk-static-catalog']=hasher(p.read_bytes())
    return out

def stage(root,stage_path,games):
    stage_path=Path(stage_path);data=load(root);base=cache(root);seen=set();ids={g['id'] for g in games}
    for g in data['games']:
        if g['id'] in ids:raise RuntimeError('Duplicate arcade id')
        ids.add(g['id']);whole=hashlib.sha256();total=0
        for part in g['parts']:
            h=part['sha'];n=part['size']
            if not re.fullmatch('[a-f0-9]{64}',h) or not 0<n<=PART:raise RuntimeError('Invalid game chunk')
            src=base/'chunks'/h;b=src.read_bytes()
            if len(b)!=n or sha(b)!=h:raise RuntimeError('Missing/corrupt game chunk '+h)
            whole.update(b);total+=n
            if h not in seen:
                dest=stage_path/'game-static'/'chunks'/(h+'.part');dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src,dest);seen.add(h)
        if whole.hexdigest()!=g['version'] or total!=g['size']:raise RuntimeError('Game integrity failed: '+g['title'])
        games.append(g)
    for kind,r in data['runtimes'].items():
        if kind not in RUNTIMES or not re.fullmatch('[a-f0-9]{64}',r['version']):raise RuntimeError('Invalid runtime')
        src=base/'runtimes'/kind/r['version']
        for rel,h in r['files'].items():
            if any(not re.fullmatch(r'[A-Za-z0-9_.@+-]+',x) or x.startswith('.') for x in rel.split('/')):raise RuntimeError('Invalid runtime path')
            p=src/rel
            if p.stat().st_size>ASSET or sha(p.read_bytes())!=h:raise RuntimeError('Invalid runtime file '+rel)
            dest=stage_path/'game-static'/'runtime'/kind/r['version']/rel;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,dest)
    catalog={'games':games,'runtimes':{k:{'base':'/game-static/runtime/'+k+'/'+v['version']+'/', 'entry':v['entry']} for k,v in data['runtimes'].items()}}
    atomic(stage_path/'arcade'/'games.json',json_bytes(catalog))
    print(f'Games Static Assets: {len(data["games"])} imported games, {len(seen)} unique verified chunks, {len(data["runtimes"])} runtime bundles',flush=True)
    return games
