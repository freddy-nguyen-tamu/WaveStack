"""Explicit, one-time source reset. No provider names or URLs in reusable code.

Retire private image volumes instead of deleting them irreversibly. A reset is
allowed only before the old comic is referenced by the shared reader; otherwise
stop before any mutation. Never edit shared registry/partial storage to hide a
source conflict. The normal publisher will publish the fresh source afterwards.
"""
from __future__ import annotations
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from urllib.parse import quote, urlsplit
from . import open_reader as reader

class SourceReplacementBlocked(RuntimeError):
    """A deterministic safety conflict needs operator attention, not retries."""


def _block(reason):
    raise SourceReplacementBlocked('SOURCE_REPLACEMENT_BLOCKED: '+reason)


def _config(adapter):
    cfg=getattr(adapter,'ARCHIVE_SOURCE_RESET',None)
    if cfg is None: return None
    if not isinstance(cfg,dict) or set(cfg)!={'id','slug','old_scope','old_url_prefix'}:
        _block('invalid adapter reset declaration')
    if any(not isinstance(cfg[k],str) or not re.fullmatch(r'[a-z0-9-]{1,100}',cfg[k]) for k in ('id','slug','old_scope')):
        _block('unsafe reset identifiers')
    u=urlsplit(cfg['old_url_prefix'])
    if u.scheme!='https' or not u.hostname or u.username or u.password or u.query or u.fragment or not u.path.endswith('/'):
        _block('invalid old source prefix')
    if cfg['slug']!=getattr(adapter,'SERIES_SLUG_HINT',None) or cfg['old_scope']==adapter.SOURCE_NAME:
        _block('reset does not match the selected comic and a distinct old scope')
    return cfg


def _marker(engine,cfg):
    return Path(engine.ROOT)/'.archiver_state'/'source_replacements'/(cfg['id']+'.json')


def _matches(cfg,name):
    return bool(re.fullmatch(re.escape(cfg['slug'])+r'-vol-\d{3,16}',name))


def _lookup(engine,owner,token,name):
    r=engine.github_http('GET',f'{engine.GITHUB_API}/repos/{owner}/{name}',token)
    if r.status_code==404: return None
    if r.status_code!=200: raise RuntimeError(f'Repository lookup {name}: HTTP {r.status_code}')
    j=r.json()
    if not isinstance(j,dict) or j.get('private') is not True or str(j.get('owner',{}).get('login','')).lower()!=owner.lower() or type(j.get('id')) is not int:
        _block('private repository identity not verified: '+name)
    return j


def _inventory(engine,owner,token,cfg):
    result={}
    for page in range(1,21):
        r=engine.github_http('GET',engine.GITHUB_API+'/user/repos',token,params={'affiliation':'owner','per_page':100,'page':page})
        if r.status_code!=200: raise RuntimeError('Repository inventory unavailable: HTTP '+str(r.status_code))
        batch=r.json()
        if not isinstance(batch,list): _block('invalid repository inventory')
        for j in batch:
            name=j.get('name','')
            if not _matches(cfg,name): continue
            if j.get('private') is not True or str(j.get('owner',{}).get('login','')).lower()!=owner.lower() or type(j.get('id')) is not int:
                _block('unexpected repository ownership: '+name)
            result[name]=j
        if len(batch)<100: return result
    _block('repository inventory incomplete')


def _validate_old_scope(engine,cfg,owner,old):
    if not old.exists(): return set()
    if old.is_symlink() or not (old/'state.sqlite').is_file(): _block('old state scope is not a verified archive directory')
    with closing(sqlite3.connect((old/'state.sqlite').resolve().as_uri()+'?mode=ro',uri=True)) as db:
        if engine.get_option(db,'series_slug')!=cfg['slug'] or str(engine.get_option(db,'github_owner','')).lower()!=owner.lower():
            _block('old state ownership or comic identity differs')
        rows=db.execute('SELECT url,repository FROM chapters').fetchall()
        if not rows or any(not str(url).startswith(cfg['old_url_prefix']) or (repo and not _matches(cfg,repo)) for url,repo in rows):
            _block('old state contains unexpected chapter sources or repositories')
        return {repo for _,repo in rows if repo}


def _verify_repo(engine,owner,token,cfg,name,info):
    # Inspect every manifest, not a sample. Only recognized comic archive files
    # can be retired. No image bytes are fetched here.
    if info.get('name')!=name: _block('repository name redirect during initial inventory: '+name)
    branch=info.get('default_branch') or 'main'
    if branch!='main': _block('unexpected archive branch: '+name)
    r=engine.github_http('GET',f'{engine.GITHUB_API}/repos/{owner}/{name}/git/trees/'+quote(branch,safe='')+'?recursive=1',token)
    if r.status_code!=200: raise RuntimeError(f'Cannot verify archive tree {name}: HTTP {r.status_code}')
    tree=r.json()
    if tree.get('truncated') or not isinstance(tree.get('tree'),list): _block('incomplete archive tree: '+name)
    files=[x for x in tree['tree'] if x.get('type')!='tree']
    if any(x.get('type')!='blob' or x.get('mode') not in ('100644','100755') for x in files): _block('unexpected archive tree entry: '+name)
    paths={x.get('path','') for x in files}
    if any(p!='README.md' and not re.fullmatch(r'chapters/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',p) for p in paths):
        _block('non-comic files found in '+name)
    manifests={p for p in paths if p.endswith('/manifest.json')}
    if not manifests or any(p!='README.md' and p.rsplit('/',1)[0]+'/manifest.json' not in manifests for p in paths):
        _block('unrecognized archive layout: '+name)
    for path in sorted(manifests):
        raw=reader._repo_contents(engine,owner,token,name,path,ref=branch)
        if raw is None: _block('manifest disappeared: '+name+'/'+path)
        obj=json.loads(raw)
        if not str(obj.get('original_url','')).startswith(cfg['old_url_prefix']):
            _block('archive contains a different source: '+name+'/'+path)
        remote=obj.get('remote_files')
        if not isinstance(remote,list) or not remote or any(not isinstance(p,str) or p not in paths or p.rsplit('/',1)[0]!=path.rsplit('/',1)[0] for p in remote):
            _block('archive manifest files do not match tree: '+name+'/'+path)


def _assert_not_published(engine,owner,token,cfg,names):
    # Do not break a live reader or a private registry reference. The supplied
    # run has only archived-pending chapters; verify that assumption at runtime.
    local=reader.load_state(engine.ROOT)
    url=local.get('worker_url','').rstrip('/')
    if not url or not re.fullmatch(r'https://open-reader\.[a-z0-9-]+\.workers\.dev',url):
        _block('verified shared reader URL required before retiring old archives')
    live=reader._public_json(url+'/registry.json')
    remote,_=reader._remote_shared_registry(engine,owner,token,{reader.WORKER_NAME})
    for state in (local,live,remote):
        if not isinstance(state,dict) or state.get('version')!=reader.SCHEMA or not isinstance(state.get('comics'),dict):
            _block('shared registry could not be verified')
        if cfg['slug'] in state['comics']:
            _block('old comic already exists in a shared registry; refusing to break its live links. A published-source migration is required instead.')
        for comic in state['comics'].values():
            for ch in comic.get('chapters',[]):
                for im in ch.get('images',[]):
                    if (im.get('github') or {}).get('repo') in names or (urlsplit(str(im.get('url',''))).hostname or '').removesuffix('.pages.dev') in names:
                        _block('another registered comic references a target repository')
    # Old partial pixels in the shared repository must not be mixed with a new
    # edition. Do not alter shared storage in this narrowly scoped reset.
    partial=engine.github_http('GET',f'{engine.GITHUB_API}/repos/{owner}/{reader.WORKER_NAME}/contents/partial/{cfg["slug"]}',token)
    if partial.status_code==200: _block('old partial pixels already exist in shared GitHub storage')
    if partial.status_code!=404: raise RuntimeError('Cannot check old shared partial storage: HTTP '+str(partial.status_code))


def prepare(engine,db,adapter,owner,token,source_url):
    cfg=_config(adapter)
    if cfg is None: return
    if not callable(getattr(adapter,'series_slug_from_url',None)) or adapter.series_slug_from_url(source_url or adapter.DEFAULT_START_URL)!=cfg['slug']:
        _block('requested archive URL is not the configured replacement source')
    marker=_marker(engine,cfg)
    base=Path(engine.ROOT)/'.archiver_state'
    old=base/'sites'/cfg['old_scope']; retired=base/'retired_sources'/cfg['id']/cfg['old_scope']
    resumed=marker.exists()
    if resumed:
        plan=json.loads(marker.read_text(encoding='utf-8'))
        if plan.get('config')!=cfg or plan.get('owner','').lower()!=owner.lower(): _block('reset receipt belongs to another configuration/account')
        if plan.get('phase')=='complete':
            if old.exists(): _block('old active source state reappeared after completed reset')
            return
        if plan.get('phase')!='prepared': _block('invalid reset receipt phase')
    else:
        if retired.exists(): _block('retired state exists without a reset receipt')
        if db.execute('SELECT COUNT(*) FROM chapters').fetchone()[0] or db.execute('SELECT COUNT(*) FROM repositories').fetchone()[0]:
            _block('replacement already contains archive data without a reset receipt')
        known=_validate_old_scope(engine,cfg,owner,old)
        for path in reader.list_local_state_dbs(engine.ROOT):
            if path.parent.resolve() in (old.resolve(),Path(engine.DATA).resolve()):
                continue
            with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as other:
                if engine.get_option(other,'series_slug')==cfg['slug'] or any(_matches(cfg,str(row[0])) for row in other.execute('SELECT DISTINCT repository FROM chapters WHERE repository IS NOT NULL')):
                    _block('another active local archive references this comic: '+str(path))
        inventory=_inventory(engine,owner,token,cfg)
        if not known.issubset(inventory): _block('old state refers to a repository not present in verified inventory')
        _assert_not_published(engine,owner,token,cfg,set(inventory))
        records=[]
        for name,info in sorted(inventory.items()):
            _verify_repo(engine,owner,token,cfg,name,info)
            backup=f'retired-{cfg["slug"]}-{cfg["id"][-16:]}-{name.rsplit("-",1)[-1]}'
            if len(backup)>100 or _lookup(engine,owner,token,backup) is not None: _block('backup name already exists or is invalid: '+backup)
            records.append({'name':name,'backup':backup,'id':info['id']})
        plan={'config':cfg,'owner':owner,'phase':'prepared','repositories':records,'had_old_state':old.exists()}
        engine.atomic_json(marker,plan)
    # A crash before completion rechecks the same repository IDs, never a new
    # repo created later with the same name. No writes are blindly replayed.
    if resumed:
        _assert_not_published(engine,owner,token,cfg,{r['name'] for r in plan['repositories']})
    for rec in plan['repositories']:
        name,backup,ident=rec['name'],rec['backup'],rec['id']
        if not _matches(cfg,name) or not backup.startswith('retired-'+cfg['slug']+'-') or type(ident) is not int: _block('invalid reset receipt repository')
        existing=_lookup(engine,owner,token,backup)
        if existing is not None:
            if existing['id']!=ident or existing.get('name')!=backup: _block('backup name belongs to a different repository')
            continue
        current=_lookup(engine,owner,token,name)
        if current is None or current['id']!=ident or current.get('name')!=name: _block('original repository identity changed: '+name)
        _verify_repo(engine,owner,token,cfg,name,current)
        r=engine.github_http('PATCH',f'{engine.GITHUB_API}/repos/{owner}/{name}',token,json={'name':backup})
        if r.status_code!=200:
            if r.status_code in (401,403,404,422): _block(f'GitHub refused repository retirement {name}: HTTP {r.status_code}')
            raise RuntimeError(f'GitHub repository retirement uncertain: HTTP {r.status_code}')
        check=_lookup(engine,owner,token,backup)
        if not check or check['id']!=ident or check.get('name')!=backup: raise RuntimeError('Repository retirement not yet verified: '+name)
        engine.event('SOURCE_REPLACEMENT_REPOSITORY_RETIRED',repo=name,backup=backup)
    if old.exists():
        if retired.exists(): _block('both original and retired local state exist')
        _validate_old_scope(engine,cfg,owner,old)
        retired.parent.mkdir(parents=True,exist_ok=True)
        old.rename(retired)
    if plan['had_old_state'] and not retired.is_dir(): _block('retired local state missing')
    plan['phase']='complete';engine.atomic_json(marker,plan)
    engine.event('SOURCE_REPLACEMENT_READY',slug=cfg['slug'],source=adapter.DEFAULT_START_URL,retired_repos=len(plan['repositories']),retired_state=str(retired),fresh=True)
    print('SOURCE_REPLACEMENT_READY: old source retired; starting fresh from '+adapter.DEFAULT_START_URL,flush=True)


def completed(engine,adapter):
    """Read-only status/maintenance must never recover old-source manifests."""
    cfg=_config(adapter)
    if cfg is None: return True
    p=_marker(engine,cfg)
    if not p.is_file(): return False
    plan=json.loads(p.read_text(encoding='utf-8'))
    return plan.get('config')==cfg and plan.get('phase')=='complete'


def is_retired_redirect(engine,adapter,owner,name,info):
    """Old GitHub names redirect to renamed repos until explicitly recreated."""
    cfg=_config(adapter)
    if cfg is None or not _matches(cfg,name): return False
    p=_marker(engine,cfg)
    if not p.is_file(): return False
    plan=json.loads(p.read_text(encoding='utf-8'))
    if plan.get('config')!=cfg or plan.get('phase')!='complete' or plan.get('owner','').lower()!=owner.lower(): return False
    return any(r['name']==name and r['backup']==info.get('name') and r['id']==info.get('id') for r in plan['repositories'])

