"""Lossless staging partitions. Logical reader URLs remain stable."""
import hashlib
import json
from pathlib import Path

PART_BYTES = 8 * 1024**2
ASSET_BYTES = 25 * 1024**2
ASSET_COUNT = 20_000
LOOKUP_BYTES = 2 * 1024**2
ALIASES = 'reader-shared-assets/index.json'
SHARED_NAMES = frozenset(('app.js','style.css','reader-issues.css','reader-issues.js',
    'source-issue-bell.css','source-issue-bell.js','favicon.ico','favicon-16.png',
    'favicon-32.png','favicon-48.png','favicon-180.png','favicon-192.png','favicon-512.png'))

class DeploymentCapacityBlocked(RuntimeError):
    """A deterministic provider capacity failure; retries cannot fix it."""


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def partition(stage, relative, *, threshold=ASSET_BYTES):
    source = Path(stage)/relative
    if not source.is_file() or source.stat().st_size <= threshold:
        return False
    raw = source.read_bytes()
    folder = Path(str(source)+'.parts')
    folder.mkdir(parents=True, exist_ok=True)
    parts=[]
    for start in range(0,len(raw),PART_BYTES):
        data=raw[start:start+PART_BYTES]
        name=f'part-{len(parts):06d}.bin'
        (folder/name).write_bytes(data)
        parts.append({'name':name,'bytes':len(data),'sha256':digest(data)})
    (folder/'index.json').write_bytes(canonical({'schema':'open-reader-json-parts-v1',
        'bytes':len(raw),'sha256':digest(raw),'parts':parts}))
    source.unlink()
    return True


def exists(stage, relative):
    source=Path(stage)/relative
    return source.is_file() or (Path(str(source)+'.parts')/'index.json').is_file()


def logical_bytes(stage, relative):
    source=Path(stage)/relative
    if source.is_file(): return source.read_bytes()
    folder=Path(str(source)+'.parts')
    meta=json.loads((folder/'index.json').read_bytes())
    chunks=[]
    for i,part in enumerate(meta['parts']):
        if part['name']!=f'part-{i:06d}.bin': raise ValueError('Invalid staged part path')
        data=(folder/part['name']).read_bytes()
        if len(data)!=part['bytes'] or digest(data)!=part['sha256']: raise ValueError('Corrupted staged JSON part')
        chunks.append(data)
    raw=b''.join(chunks)
    if len(raw)!=meta['bytes'] or digest(raw)!=meta['sha256']: raise ValueError('Corrupted staged JSON document')
    return raw


def stage_chapter_lookup(stage, relative):
    """Bound the hot image lookup by a single chapter rather than a whole comic.

    Group chapters by measured encoded bytes; index maps exact IDs to a group.
    Old deployments and small manifests use their existing lookup path.
    """
    source=Path(stage)/relative
    if source.stat().st_size <= LOOKUP_BYTES: return
    manifest=json.loads(source.read_bytes())
    folder=source.parent/'chapter-lookup';folder.mkdir(exist_ok=True)
    groups={}; mapping={}; size=2; group=0; order=[]; seen=set()
    def flush():
        nonlocal groups,size,group
        if not groups: return
        (folder/f'{group:06d}.json').write_bytes(canonical(groups))
        groups={};size=2;group+=1
    for chapter in manifest['chapters']:
        key=str(chapter['id'])
        if key in seen: raise ValueError('Duplicate chapter identity: '+key)
        seen.add(key); order.append(key)
        entry=len(canonical(key))+1+len(canonical(chapter))+1
        if entry>LOOKUP_BYTES: # legacy fallback for exceptional individual chapters
            continue
        if groups and size+entry>LOOKUP_BYTES: flush()
        mapping[key]=group;groups[key]=chapter;size+=entry
    flush()
    (folder/'index.json').write_bytes(canonical({'schema':'open-reader-chapter-lookup-v1','chapters':mapping,'order':order,
        'metadata':{k:v for k,v in manifest.items() if k!='chapters'},
        'complete':len(mapping)==len(order)}))


def consolidate(stage):
    """Deduplicate only known, byte-identical reader assets. No HTML or data."""
    stage=Path(stage); groups={}; aliases={}
    for source in sorted((stage/'comics').glob('*/*')):
        if source.is_file() and source.name in SHARED_NAMES:
            raw=source.read_bytes(); groups.setdefault((source.name,digest(raw)),[]).append(source)
    for (name,sha),paths in sorted(groups.items()):
        if len(paths)<2: continue
        target=stage/'reader-shared-assets'/sha/name
        target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(paths[0].read_bytes())
        for source in paths:
            aliases[source.relative_to(stage).as_posix()]=target.relative_to(stage).as_posix()
            source.unlink()
    if aliases:
        (stage/ALIASES).write_bytes(canonical(aliases))
    return aliases


def stage_metadata(stage):
    stage=Path(stage)
    manifests=sorted(stage.glob('comics/*/manifest.json'))
    for path in manifests: stage_chapter_lookup(stage,path.relative_to(stage).as_posix())
    for path in [*manifests,*(stage/p for p in ('library.json','source-issues.json','upload-catalog.json'))]:
        partition(stage,path.relative_to(stage).as_posix())
    aliases=consolidate(stage)
    if aliases: print(f'open-reader: consolidated {len(aliases)} duplicate reader asset routes',flush=True)


def logical_inventory(stage):
    """Logical digests plus physical indexes; keep independent shard verification."""
    stage=Path(stage)
    for index in sorted(stage.rglob('*.json.parts/index.json')):
        relative=index.parent.relative_to(stage).as_posix().removesuffix('.parts')
        yield relative,json.loads(index.read_bytes())['sha256']
    alias=stage/ALIASES
    if alias.is_file():
        for path,target in sorted(json.loads(alias.read_bytes()).items()):
            yield path,digest((stage/target).read_bytes())
