"""Journaled capacity repair for dedicated native archive volumes.

Copy verified complete chapter groups to private volumes first. Publish the
new catalog, verify it and the private registry, update local checkpoints,
then prune the original volume under a compare-and-swap lease. No storage
encoding changes are made by this operation.
"""
from __future__ import annotations
import copy, json, os, re, sqlite3, tempfile, time
from pathlib import Path
from .repository_maintenance import git_call, require, refs, VOLUME, transient_git

MIB=1024**2

def inventory(work, env, revision):
    out={}
    for line in git_call(work,env,'ls-tree','-r','-l','-z',revision).split(b'\0'):
        if not line: continue
        meta, raw=line.split(b'\t',1)
        mode,kind,oid,size=meta.decode('ascii').split()
        path=raw.decode('utf-8')
        require(kind=='blob' and mode=='100644' and all(x not in ('','.','..') for x in path.split('/')), 'Nonstandard volume entry: '+path)
        out[path]={'oid':oid,'size':int(size),'mode':mode}
    return out

def metrics(entries):
    dirs={}
    for path in entries:
        parts=path.split('/')
        for i in range(len(parts)):
            dirs.setdefault('/'.join(parts[:i]),set()).add(parts[i])
    return sum(v['size'] for v in entries.values()),len(entries),max(map(len,dirs.values()),default=0),max((p.count('/') for p in entries),default=0)

def fits(entries,cap,files,width=3000):
    b,n,w,d=metrics(entries)
    return b<=cap and n<=files and w<=width and d<=50

def choose_groups(entries, groups, cap, files):
    """Move only enough complete chapter groups to satisfy the live budget.
    Prefer a single minimally sufficient chapter over moving an entire volume.
    """
    keep=dict(entries); available=dict(groups); selected=[]
    while not fits(keep,cap,files):
        require(available,'No complete, independently indexed chapter group can satisfy the remaining capacity issue')
        excess=max(0,metrics(keep)[0]-cap)
        weights={k:sum(keep[p]['size'] for p in paths) for k,paths in available.items()}
        b,n,w,d=metrics(keep)
        if w<=3000 and d<=50:
            sufficient=[k for k,paths in available.items() if b-weights[k]<=cap and n-len(paths)<=files]
        else:
            sufficient=[k for k,paths in available.items() if fits({p:v for p,v in keep.items() if p not in paths},cap,files)]
        if sufficient: key=min(sufficient,key=lambda k:(weights[k],k))
        else: key=max(available,key=lambda k:(weights[k] if excess else len(available[k]),k))
        selected.append(key)
        for p in available.pop(key): del keep[p]
    return selected,keep

def apply_locations(comic, moves, source):
    result=copy.deepcopy(comic)
    seen=set()
    for ch in result['chapters']:
        for im in ch['images']:
            gh=im.get('github') or {}; path=gh.get('path')
            if path not in moves: continue
            dest=moves[path]
            require(gh.get('repo') in (source,dest),'Catalog location changed for '+path)
            gh['repo']=dest;seen.add(path)
        if any((im.get('github') or {}).get('path') in moves for im in ch['images']):
            ch['archive_location_revision']=int(ch.get('archive_location_revision',0))+1
    require(seen==set(moves),'Catalog no longer contains every moved panel')
    return result

def tree_for(work,env,entries):
    git_call(work,env,'read-tree','--empty')
    data=b''.join((v['mode']+' '+v['oid']+'\t'+p).encode()+b'\0' for p,v in sorted(entries.items()))
    if data:git_call(work,env,'update-index','-z','--index-info',data=data)
    return git_call(work,env,'write-tree').decode().strip()

def remote_refs(work,env,url):
    lines=git_call(work,env,'ls-remote','--refs',url).decode().splitlines()
    return {ref:oid for oid,ref in (s.split('\t',1) for s in lines)}

def verify_tree(work,env,url,ref,head,tree):
    with tempfile.TemporaryDirectory(prefix='or-rebalance-verify-') as check:
        git_call(check,env,'init','--bare','-q')
        git_call(check,env,'fetch','--depth=1','--no-tags','--filter=blob:none',url,ref)
        require(git_call(check,env,'rev-parse','FETCH_HEAD').decode().strip()==head,'Remote verification head changed')
        require(git_call(check,env,'rev-parse','FETCH_HEAD^{tree}').decode().strip()==tree,'Remote verification tree mismatch')
        require(remote_refs(work,env,url)=={ref:head},'Remote changed after verification')

def push_snapshot(work,env,url,branch,expected,tree):
    from .github_cooldown import wait,backoff,git_throttled
    import subprocess
    ref='refs/heads/'+branch; old={ref:expected} if expected else {}
    observed=remote_refs(work,env,url)
    if observed!=old:
        require(set(observed)=={ref},'Unexpected branch/tag set; refusing overwrite')
        head=observed[ref]
        git_call(work,env,'fetch','--depth=1','--no-tags',url,ref)
        require(git_call(work,env,'rev-parse','FETCH_HEAD^{tree}').decode().strip()==tree,'Remote tree differs from the saved transaction')
        verify_tree(work,env,url,ref,head,tree)
        return head
    head=git_call(work,env,'commit-tree',tree,data=b'Archive volume capacity maintenance\n').decode().strip()
    for i in range(9):
        try:
            git_call(work,env,'push','--force-with-lease='+ref+':'+(expected or ''),url,head+':'+ref)
            break
        except (RuntimeError,subprocess.TimeoutExpired) as e:
            observed=remote_refs(work,env,url)
            if observed=={ref:head}:break
            require(observed==old,'Concurrent ref change; source retained')
            if i==8 or not (isinstance(e,subprocess.TimeoutExpired) or transient_git(str(e)) or git_throttled(str(e))):raise
            wait(backoff(i),'Git transfer interrupted; checking saved transaction')
    verify_tree(work,env,url,ref,head,tree)
    return head

def _same(reader,a,b):return reader.canonical(a)==reader.canonical(b)

def _registry(reader,origin):
    live=reader._public_json(origin+'/registry.json')
    require(live.get('version')==reader.SCHEMA and isinstance(live.get('comics'),dict),'Invalid live registry')
    reg={'version':reader.SCHEMA,'worker_url':origin,'comics':{}}
    reader.combine(reg,live['comics'])
    return reg

def _checkpoint_dbs(engine,reader,slug,source,anchors,receipts,manifests,retained=None):
    for path in reader.list_local_state_dbs(engine.ROOT):
        with sqlite3.connect(path) as db:
            if engine.get_option(db,'series_slug')!=slug:continue
            with db:
                for ident,target in anchors.items():
                    row=db.execute('SELECT repository,pages_json FROM chapters WHERE chapter_id=?',(ident,)).fetchone()
                    if not row:continue
                    require(row[0] in (source,target),'Local chapter changed during maintenance: '+ident)
                    previous=json.loads(row[1] or '{}');desired=manifests[ident]['manifest']
                    require(previous.get('remote_files')==desired.get('remote_files') and previous.get('images')==desired.get('images'),'Local chapter contents changed: '+ident)
                    db.execute('UPDATE chapters SET repository=?,commit_sha=?,pages_json=?,updated_at=? WHERE chapter_id=?',(target,receipts[target]['head'],json.dumps(manifests[ident]['manifest']),engine.utc(),ident))
                for repo,receipt in receipts.items():
                    db.execute('INSERT OR REPLACE INTO repositories(name,logical_bytes,file_count,last_sha,updated_at) VALUES(?,?,?,?,?)',(repo,receipt['bytes'],receipt['files'],receipt['head'],engine.utc()))
                if retained:
                    db.execute('UPDATE repositories SET logical_bytes=?,file_count=?,last_sha=?,updated_at=? WHERE name=?',(retained['bytes'],retained['files'],retained['head'],engine.utc(),source))
                    db.execute('UPDATE chapters SET commit_sha=? WHERE repository=?',(retained['head'],source))

def redistribute(gh,origin,repo,branch,head,tree):
    from . import engine, open_reader as reader, open_reader_focused as focused, github_streaming
    require(VOLUME.fullmatch(repo) and not repo.startswith('import-'),'Native dedicated volumes only')
    slug=repo.rsplit('-vol-',1)[0]
    require(github_streaming.load_mode(engine.ROOT),'GitHub streaming required')
    require(origin==reader.load_state(engine.ROOT)['worker_url'].rstrip('/'),'Reader origin does not match verified state')
    journal=engine.ROOT/'.archiver_state'/'repository-rebalance'/f'{repo}.json'
    cap=min(700,int(engine.CONFIG['github_repo_target_mib']))*MIB-4*MIB
    limit=min(18000,int(engine.CONFIG['cloudflare_file_target']))-4
    url=f'https://github.com/{gh.owner}/{repo}.git'
    ref='refs/heads/'+branch
    job=json.loads(journal.read_text()) if journal.exists() else None
    if job and job.get('done'):
        if head in (job.get('pruned_head'),job.get('head')):
            require(remote_refs(engine.ROOT,gh.env,url)=={ref:job['pruned_head']},'Completed repair source changed; run a fresh audit')
            return job['result']
        job=None
    live=_registry(reader,origin)
    require(slug in live['comics'],'Comic not in live registry')
    saved,version=reader._remote_shared_registry(engine,gh.owner,gh.token,{reader.WORKER_NAME})
    require(saved and version and set(saved['comics'])==set(live['comics']),'Private and live catalog membership differs')
    require(all(_same(reader,saved['comics'][s],live['comics'][s]) for s in live['comics'] if s!=slug),'Unrelated catalog changes require reconciliation first')
    if job is None:
        require(_same(reader,saved['comics'][slug],live['comics'][slug]),'Live/private comic indexes differ')
        require(remote_refs(engine.ROOT,gh.env,url)=={ref:head},'Source refs changed or additional refs exist')
        job={'source':repo,'branch':branch,'head':head,'tree':tree,'old_comic':live['comics'][slug]}
    require(job['branch']==branch,'Saved repair branch differs')
    with tempfile.TemporaryDirectory(prefix='or-volume-rebalance-') as work:
        git_call(work,gh.env,'init','--bare','-q')
        observed=remote_refs(work,gh.env,url)
        require(set(observed)=={ref},'Source has other refs or is missing')
        current=observed[ref]
        git_call(work,gh.env,'fetch','--depth=1','--no-tags',url,ref)
        actual_tree=git_call(work,gh.env,'rev-parse','FETCH_HEAD^{tree}').decode().strip()
        if job.get('keep_tree')==actual_tree and job.get('receipts') and current!=job['head']:
            require(_same(reader,live['comics'][slug],job['new_comic']) and _same(reader,saved['comics'][slug],job['new_comic']),'Source pruned but catalog not verified')
            b,n,_,_=metrics(inventory(work,gh.env,current));_checkpoint_dbs(engine,reader,slug,repo,job['anchors'],job['receipts'],job['manifests'],{'head':current,'bytes':b,'files':n})
            job.update(done=True,pruned_head=current);engine.atomic_json(journal,job);return job['result']
        require(current==job['head'] and actual_tree==job['tree'],'Source changed since repair was planned')
        entries=inventory(work,gh.env,current)
        if 'destinations' not in job:
            comic=job['old_comic'];chapters={str(c['id']):c for c in comic['chapters']};groups={};identities={};panel_paths={};metadata={}
            for p in sorted(entries):
                if not re.fullmatch(r'chapters/[A-Za-z0-9_.-]+/manifest\.json',p):continue
                m=json.loads(git_call(work,gh.env,'show',current+':'+p));ident=str(m.get('chapter_id',''));ch=chapters.get(ident)
                paths=m.get('remote_files') or []; images=m.get('images') or []
                if not ch or not paths or len(paths)!=len(images) or len(paths)!=len(ch['images']):continue
                if any(r!=repo for r in m.get('remote_repositories',[repo]*len(paths))):continue
                if len(set(paths))!=len(paths) or any(not q.startswith(p.rsplit('/',1)[0]+'/') or q not in entries for q in paths):continue
                if any(im.get('github')!={'repo':repo,'path':q} or im.get('sha256')!=raw.get('sha256') for im,q,raw in zip(ch['images'],paths,images)):continue
                # Only relocate precisely indexed chapter directories, no unrelated data.
                group=set(paths+[p]);prefix=p.rsplit('/',1)[0]+'/'
                if group!={q for q in entries if q.startswith(prefix)}:continue
                if any(entries[q]['size']>=int(engine.CONFIG['github_max_file_bytes']) for q in group) or not fits({q:entries[q] for q in group},cap-MIB,limit):continue
                groups[p]=group;identities[p]=ident;panel_paths[p]=paths;metadata[p]=m
            selected,keep=choose_groups(entries,groups,cap,limit)
            require(selected,'Source volume no longer requires capacity repair')
            names=reader._owned_repos(engine,gh.owner,gh.token);prefix=slug+'-vol-';suffix=max([int(n[len(prefix):]) for n in names if n.startswith(prefix) and n[len(prefix):].isdigit()] or [0])+1
            destinations={};moves={};anchors={};manifests={}
            for k in selected:
                g=groups[k];dest=next((n for n,paths in destinations.items() if fits({q:entries[q] for q in set(paths)|g},cap-MIB,limit)),None)
                if dest is None:
                    dest=f'{prefix}{suffix:03d}';suffix+=1;require(VOLUME.fullmatch(dest) and github_streaming.REPO.fullmatch(dest),'Volume name exhausted');destinations[dest]=[]
                destinations[dest].extend(sorted(g));anchors[identities[k]]=dest
                moves.update({p:dest for p in panel_paths[k]})
                m=copy.deepcopy(metadata[k]);m['remote_repositories']=[dest]*len(panel_paths[k]);m['archive_location_revision']=int(chapters[identities[k]].get('archive_location_revision',0))+1
                manifests[identities[k]]={'path':k,'manifest':m}
            job.update(destinations=destinations,moves=moves,anchors=anchors,manifests=manifests,keep_tree=tree_for(work,gh.env,keep),new_comic=apply_locations(comic,moves,repo),receipts={},marker='Authorized comic image archive; capacity repair '+job['head'][:12])
            job['result']={'source':repo,'moves':moves,'destinations':list(destinations),'relocated':len(moves)}
            engine.atomic_json(journal,job)
        require(all(_same(reader,x,job['old_comic']) or _same(reader,x,job['new_comic']) for x in (live['comics'][slug],saved['comics'][slug])),'Catalog changed during repair')
        moved_files={p for paths in job['destinations'].values() for p in paths}
        keep={p:v for p,v in entries.items() if p not in moved_files}
        require(tree_for(work,gh.env,keep)==job['keep_tree'] and fits(keep,cap,limit),'Retained tree does not match saved plan')
        from .comic_storage_codec import restore_storage
        for dest,paths in job['destinations'].items():
            subset={p:dict(entries[p]) for p in paths}
            for ident,anchor in job['anchors'].items():
                if anchor!=dest:continue
                record=job['manifests'][ident];m=record['manifest']
                for path,im in zip(m['remote_files'],m['images']):
                    raw=git_call(work,gh.env,'cat-file','blob',subset[path]['oid']);restore_storage(raw,im['sha256'])
                data=json.dumps(m,ensure_ascii=False,separators=(',',':')).encode('utf-8')
                subset[record['path']]={'mode':'100644','size':len(data),'oid':git_call(work,gh.env,'hash-object','-w','--stdin',data=data).decode().strip()}
            require(fits(subset,cap,limit),'Destination exceeds rotation target')
            dest_tree=tree_for(work,gh.env,subset)
            gh.ensure_repo(dest,job['marker'])
            dest_url=f'https://github.com/{gh.owner}/{dest}.git'
            dest_head=push_snapshot(work,gh.env,dest_url,'main',None,dest_tree)
            b,n,_,_=metrics(subset);job['receipts'][dest]={'head':dest_head,'tree':dest_tree,'bytes':b,'files':n};engine.atomic_json(journal,job)
        # Both copies are available throughout the registry deployment.
        live=_registry(reader,origin);saved,version=reader._remote_shared_registry(engine,gh.owner,gh.token,{reader.WORKER_NAME})
        require(set(live['comics'])==set(saved['comics']) and all(_same(reader,live['comics'][s],saved['comics'][s]) for s in live['comics'] if s!=slug),'Unrelated registry changed; retain both copies')
        require(all(_same(reader,x,job['old_comic']) or _same(reader,x,job['new_comic']) for x in (live['comics'][slug],saved['comics'][slug])),'Comic changed; retain both copies')
        reg=copy.deepcopy(live);reg['comics'][slug]=job['new_comic']
        if not _same(reader,live['comics'][slug],job['new_comic']):
            engine.select_cloudflare_account()
            with tempfile.TemporaryDirectory(prefix='or-rebalance-site-') as temp:
                stage=Path(temp);partials=focused._preserve_live_partials(engine.ROOT,origin,reg)
                payload=reader.stage_worker_assets(engine.ROOT,reg,stage,partial_records=partials)
                engine_receipt=focused._asset_inventory(stage)
                require(_same(reader,_registry(reader,origin),live),'Concurrent live registry update; source retained')
                reader._assert_no_unowned_existing_worker(engine,reg)
                require(reader._deploy(engine,stage,reg)==origin,'Unexpected deployment origin')
                reader._verify_published(origin,stage,reg,verify_slugs={slug},verify_image_slugs={slug})
                reg['verified_frontend_hash']=payload['frontend_hash']
                engine.atomic_json(focused._receipt_path(engine.ROOT),{'url':origin,'registry':reader.sha(reader.canonical(payload)),'assets':engine_receipt,'worker':focused._worker_signature(engine.ROOT,stage)})
        require(_same(reader,_registry(reader,origin)['comics'][slug],job['new_comic']),'New live catalog not verified')
        if not _same(reader,saved['comics'][slug],job['new_comic']):
            reader._checkpoint_shared_registry(engine,None,gh.owner,gh.token,reg,version,{reader.WORKER_NAME})
        final,_=reader._remote_shared_registry(engine,gh.owner,gh.token,{reader.WORKER_NAME})
        require(_same(reader,final['comics'][slug],job['new_comic']),'Private catalog not verified')
        reader.save_state(engine,reg)
        _checkpoint_dbs(engine,reader,slug,repo,job['anchors'],job['receipts'],job['manifests'])
        # Check again immediately before pruning; never prune a source used by a changed index.
        require(_same(reader,_registry(reader,origin)['comics'][slug],job['new_comic']),'Live catalog changed before source cleanup')
        for dest,r in job['receipts'].items():require(remote_refs(work,gh.env,f'https://github.com/{gh.owner}/{dest}.git')=={'refs/heads/main':r['head']},'Destination changed before cleanup')
        pruned=push_snapshot(work,gh.env,url,branch,job['head'],job['keep_tree'])
        keep=inventory(work,gh.env,job['keep_tree']);b,n,_,_=metrics(keep);require(fits(keep,cap,limit),'Retained volume exceeds budget')
        _checkpoint_dbs(engine,reader,slug,repo,job['anchors'],job['receipts'],job['manifests'],{'head':pruned,'bytes':b,'files':n})
        job.update(done=True,pruned_head=pruned);engine.atomic_json(journal,job)
        return job['result']
