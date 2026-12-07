"""Ordered native chapter locations, independent of volume numbering.

A chapter has exactly one canonical manifest. Other volumes contain only
verified image blobs. The manifest is committed last; partial writes never
become a published chapter. The journal preserves reservations across retries.
"""
from __future__ import annotations
import hashlib, json, re

# Reserve room for README, manifest, Git trees and ordinary metadata growth.
HEADROOM = 4 * 1024**2
FILE_HEADROOM = 4

def locations(manifest, anchor, slug=None):
    paths = manifest.get('remote_files')
    images = manifest.get('images')
    repos = manifest.get('remote_repositories', [anchor] * len(paths or []))
    if not isinstance(paths, list) or not isinstance(images, list) or not isinstance(repos, list) or not paths or len(paths) != len(images) or len(paths) != len(repos):
        raise ValueError('Invalid chapter location catalog')
    if slug is None:
        slug = anchor.rsplit('-vol-', 1)[0]
    allowed = re.compile(re.escape(slug) + r'-vol-\d{3,16}\Z')
    if 'remote_repositories' in manifest and (anchor not in repos or any(not isinstance(r,str) or not allowed.fullmatch(r) for r in repos)):
        raise ValueError('Cross-volume manifest refers outside its own comic')
    if 'remote_repositories' in manifest and any(not isinstance(p,str) or not re.fullmatch(r'chapters/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',p) or any(x in ('.','..') for x in p.split('/')) for p in paths):
        raise ValueError('Unsafe chapter path')
    if any(not isinstance(p,str) for p in paths) or len(set(paths)) != len(paths):
        raise ValueError('Duplicate panel path')
    return list(zip(repos, paths, images))

def partition(sizes, target, max_files=18000, max_object=100*1024**2):
    cap = target - HEADROOM
    if cap <= 0 or max_files <= FILE_HEADROOM: raise ValueError('Archive volume budget too small')
    result=[]; start=0; used=0
    for i, size in enumerate(sizes):
        if type(size) is not int or not 0 < size < max_object or size > cap:
            raise ValueError('Single panel exceeds safe Git object or volume capacity')
        if i>start and (used+size>cap or i-start>=max_files-FILE_HEADROOM):
            result.append((start,i));start=i;used=0
        used+=size
    if len(sizes)>start:result.append((start,len(sizes)))
    if not result:raise ValueError('No panels to archive')
    return result

def archive_spanning(engine, db, slug, ch, files, manifest, folder, token, remote_usage, remote_sizes):
    from .github_streaming import load_mode
    if not load_mode(engine.ROOT):
        raise RuntimeError('Cross-volume chapters require the shared GitHub-streaming reader')
    sizes=[p.stat().st_size for p in files]
    ranges=partition(sizes,engine.CONFIG['github_repo_target_mib']*1024**2,max_object=engine.CONFIG['github_max_file_bytes'])
    prefix='chapters/'+engine.safe_slug(ch.chapter_id,45)+'/'
    paths=[prefix+p.name for p in files]
    identity=hashlib.sha256(json.dumps([ch.chapter_id,paths,manifest['images'],ranges],sort_keys=True,separators=(',',':')).encode()).hexdigest()
    key='volume_spanning_v1:'+ch.chapter_id
    plan=engine.get_option(db,key)
    if plan is None:
        known={r[0] for r in db.execute('SELECT name FROM repositories')}
        volprefix=slug+'-vol-'
        suffix=max([int(r[len(volprefix):]) for r in known if r.startswith(volprefix) and r[len(volprefix):].isdigit()] or [0])+1
        repos=[]
        for _ in ranges:
            while True:
                if suffix>=10**16:raise RuntimeError('Repository suffix namespace exhausted')
                name=f'{slug}-vol-{suffix:03d}';suffix+=1
                if name not in known and remote_usage(name) is None:break
            repos.append(name);known.add(name)
        plan={'identity':identity,'repos':repos,'ranges':[list(r) for r in ranges]}
        with db:
            db.executemany('INSERT INTO repositories(name,logical_bytes,file_count,updated_at) VALUES(?,?,?,?)',[(r,0,0,engine.utc()) for r in repos])
            db.execute('REPLACE INTO options(key,value) VALUES(?,?)',(key,json.dumps(plan)))
    if plan.get('identity')!=identity or plan.get('ranges')!=[list(r) for r in ranges] or len(plan.get('repos',[]))!=len(ranges):
        raise RuntimeError('Saved cross-volume reservation does not match validated chapter; files retained')
    repos=plan['repos'];anchor=repos[-1]
    final=dict(manifest,remote_files=paths,remote_repositories=[r for r,(a,b) in zip(repos,ranges) for _ in range(a,b)],storage_at_upload='encoded-v1')
    locations(final,anchor,slug)
    commits=[]
    for i,(r,(a,b)) in enumerate(zip(repos,ranges)):
        # Earlier shards cannot advertise a partial chapter as complete.
        fragment=dict(manifest,images=manifest['images'][a:b])
        commit,actual=engine.stage_one_chapter(db,r,ch,files[a:b],fragment,token,fragment=i!=len(repos)-1,canonical_manifest=final if i==len(repos)-1 else None)
        if actual!=paths[a:b]:raise RuntimeError('Unexpected panel order after staging')
        commits.append(commit)
        with db:
            db.execute('UPDATE repositories SET logical_bytes=?,file_count=?,last_sha=?,updated_at=? WHERE name=?',(sum(sizes[a:b]),b-a+1,commit,engine.utc(),r))
        remote_sizes[r]=max(remote_sizes.get(r) or 0,sum(sizes[a:b]))
    with db:
        db.execute("UPDATE chapters SET repository=?,commit_sha=?,bytes=?,pages_json=?,label=?,status='ARCHIVED_VERIFIED',updated_at=? WHERE chapter_id=?",(anchor,commits[-1],sum(sizes),json.dumps(final),manifest.get('chapter_title') or ch.label,engine.utc(),ch.chapter_id))
        db.execute('DELETE FROM options WHERE key=?',(key,))
    engine.ensure_cleanup(folder)
    with db:db.execute("UPDATE chapters SET status='ARCHIVED_PENDING_DEPLOYMENT',updated_at=? WHERE chapter_id=?",(engine.utc(),ch.chapter_id))
    from .reader_issue_feed import write_issue_feed
    write_issue_feed(engine.ROOT,engine.ROOT/'.archiver_state'/'source-issues.json')
    engine.event('CHAPTER_SPANNING_COMPLETE',chapter=ch.chapter_id,repositories=repos,images=len(files))
    return final
