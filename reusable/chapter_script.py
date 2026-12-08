"""Opt-in chapter-level browser downloads. Existing capture strategy is untouched."""
from __future__ import annotations

# === PERMANENT ADAPTER CONTRACT: KEEP THIS COMMENT IN EVERY FUTURE ADAPTER ===
# When adapting a new website, change only site_specific/site_adapter.py.
# Keep this complete contract comment in every replacement, even if the new
# website uses the legacy acquisition mode. Do not put site-specific selectors,
# URLs, chapter ordering, or filename rules into reusable/ or run.py.
#
# To enable native script-driven chapter acquisition, set
# SOURCE_BROWSER_TRANSPORT = 'extension' and define CHAPTER_DOWNLOAD_JS as a
# nonempty JavaScript expression (usually an immediately invoked function).
# Omit it or set it to None to retain the existing legacy acquisition mode.
# The reusable launcher auto-detects this setting; no CLI mode switch needed.
# Reusable navigates each adapter-discovered chapter, scrolls to a stable bottom,
# then injects this script into the managed tab. The script must return a plain
# synchronous object: {url: location.href, items: [...], loaded: count}.
# Each item must have {key: '1', order: 1, url: 'https://...',
# filename: '0001.jpg', width: 0, height: 0}, with consecutive 1-based keys/order
# and filenames 0001, 0002, ... plus an allowed image extension. Width/height
# are optional decoded natural dimensions (0 if unknown). Discover the exact
# reader pages in reading order from the real attached HTML/runtime capture;
# exclude ads, banners, placeholders, and duplicate non-reader DOM elements.
# Never guess missing URLs, chapter counts, or page order. Use native chapter
# discovery functions for the actual chapter list, canonical URL and labels.
# Declare ALLOWED_HOSTS, EXTENSION_MATCHES and READER_SELECTORS accurately.
# Declare BRIDGE_IMAGE_HOSTS for independent/native requests (see scoped modes below). Use ordinary authorized HTTPS image URLs, not data/blob/canvas,
# login bypasses, or hidden content. Use legacy mode if this contract does not
# fit. Optional script_download_expected(html, url) independently returns
# [(key, url), ...] in exact order for cross-checking the injected plan.
# The injected script specifies the ordered filenames and download commands;
# the reusable native Chrome download manager performs the transfers, checks
# receipts, validates bytes and actual format, and commits durable checkpoints.
# Do not click download anchors or run a second download loop in the adapter.
# Optional CHAPTER_DOWNLOAD_TRANSPORT = 'loaded-resource' reads original image
# bytes already received by the normal managed chapter (Chrome debugger
# permission). Use when ordinary native downloads fail but the page loads the
# images. No alternate CDN request or access-control bypass is attempted.
# Default 'native' retains Chrome's downloads API. Both preserve the same
# ordered plan and validation; neither accepts HTML or an interrupted receipt.
# PERMANENT CORS WARNING: an <img> may render normally and return HTTP 200
# while page-context fetch() fails because the CDN does not allow the reader
# origin (no Access-Control-Allow-Origin). Inspect actual browser network and
# console evidence before selecting a transport; do not infer byte access from
# DOM URLs, decoded dimensions, HTTP 200, or .jpg suffixes. A native download
# may also fail or return HTML even if the reader itself displays the image.
# For an authorized normally loaded image, choose 'loaded-resource' when
# native downloads fail; Chrome must expose the original loaded bytes. Do not
# disable web security, use fetch(mode='no-cors') to obtain opaque bytes,
# forge headers, or retry an actual access denial through another transport.
# Keep this CORS warning in every future adapter and reusable contract.
# Reusable handles GitHub batching, resume, publication and shutdown. Preserve
# existing series identity/checkpoints when changing a source for the same comic.
# Regenerate/reload the extension after a script or host change. Test against
# supplied captures before returning a patch. Never delete this comment block.
# ADDITIVE ORDERED-DOM MODE (not a change to the HTTPS-only modes above):
# CHAPTER_DOWNLOAD_TRANSPORT = 'ordered-dom' supports normal DOM images whose
# blob URLs may expire or whose HTTPS responses cannot be fetched under CORS.
# The synchronous adapter plan returns {url: canonical chapter URL, items,
# loaded, total}; items use the same key/order/filename contract, but url is
# chapter URL + '#reader-page-N' (stable slot identity, NEVER a fetch URL),
# and selector is a unique CSS selector for the exact img within READER_SELECTORS.
# script_download_expected is REQUIRED and independently validates the complete
# native slot count/order from HTML. No guessed slots, ad images or hidden pages.
# Generic code positions each declared image, validates the live document, reads
# same-origin live blobs or authorized already-delivered HTTPS bytes, otherwise
# exports origin-clean decoded pixels (PNG, never represented as original bytes).
# CORS/tainted canvas, unsupported sources and explicit access denial fail closed;
# do not intercept revocation, disable CORS, forge headers or bypass protections.
# Python receives bounded individual receipts, checkpoints each validated image,
# creates one verified chapter ZIP locally and passes the existing ordered files
# to the unchanged GitHub publisher. No browser download prompts or external CDN.
# All selectors, chapter URLs, and native catalog proof remain in the adapter.
# Optional prepare_ordered_dom_slot(page, chapter_url, ordinal) may operate
# only the site's normal reader controls to mount a virtualized image before
# the generic ordered-DOM transport runs. Its declared total must be proven by
# the native progress/catalog DOM; the adapter must never guess image URLs.
# Native button-driven catalogs may use catalog_button (same document) or
# catalog_navigate_button (same source scope; verify destination in adapter).
# catalog_label activates only a visible native checkbox/radio label in the
# same managed document (e.g. a reading-mode toggle), not arbitrary scripts.
# BRIDGE_IMAGE_HOSTS is optional for ordered-dom and loaded-resource reads of
# already-delivered HTTPS bytes. No predeclared CDN is required for a decoded
# image proven by the exact scoped reader slot and managed document. Unknown
# hosts use top-frame resource evidence or matching completed network response
# metadata, never an independent request. Keep explicit bounded host grants for
# native/legacy downloads and optional eager capture of known hosts. Do not use
# all-sites grants, broaden source navigation, disable CORS or fetch unknown URLs.
# === END PERMANENT ADAPTER CONTRACT ===
import base64, hashlib, io, json, os, re, time, uuid, zipfile
from pathlib import Path
from urllib.parse import urlsplit
from PIL import Image
from .image_checkpoint import ChapterImageCheckpoint, _atomic_write
from .source_session import SourceAccessPaused


def enabled(adapter):
    return isinstance(getattr(adapter, 'CHAPTER_DOWNLOAD_JS', None), str) and bool(adapter.CHAPTER_DOWNLOAD_JS.strip())


def _validate_plan(plan, chapter_url, bridge, limit, *, transport="native"):
    if not isinstance(plan, dict) or plan.get('url') != chapter_url:
        raise RuntimeError('SCRIPT_DOWNLOAD: wrong chapter document')
    items=plan.get('items')
    if not isinstance(items,list) or not 0 < len(items) <= limit:
        raise RuntimeError('SCRIPT_DOWNLOAD: missing or excessive reader images')
    for i,item in enumerate(items,1):
        if (not isinstance(item,dict) or item.get('order') != i or item.get('key') != str(i)
            or not re.fullmatch(rf'{i:04d}\.(?:jpg|jpeg|png|webp|avif|gif|bmp)', str(item.get('filename','')))):
            raise RuntimeError('SCRIPT_DOWNLOAD: invalid ordered filename or ordinal')
        url=item.get('url',''); u=urlsplit(url)
        if u.scheme!='https' or not u.hostname or u.username or u.password or u.port:
            raise RuntimeError('SCRIPT_DOWNLOAD: invalid reader HTTPS URL')
        if transport!='loaded-resource':
            allowed=getattr(bridge,'image_host_allowed',None)
            if not (allowed(u.hostname) if callable(allowed) else u.hostname==bridge.allowed_site or any(u.hostname==h or (h.startswith('*.') and (u.hostname==h[2:] or u.hostname.endswith('.'+h[2:]))) for h in bridge.allowed_cdn)):
                raise RuntimeError('SCRIPT_DOWNLOAD: image URL not explicitly authorized by adapter')
            bridge.validate_image(url)
        # Loaded-resource receives bytes only after the extension proves the
        # exact URL in the current decoded reader DOM; this is NOT fetch permission.
    return items


def _token(directory, chapter_url, items, *, refresh_urls=False):
    path=directory/'.script-download.json'
    digest=hashlib.sha256(json.dumps([(x['key'],x['url'],x['filename']) for x in items],ensure_ascii=False).encode()).hexdigest()
    if path.exists():
        old=json.loads(path.read_text(encoding='utf-8'))
        if old.get('url')!=chapter_url or not re.fullmatch(r'[a-f0-9]{32}',str(old.get('token',''))):
            raise RuntimeError('SCRIPT_DOWNLOAD: saved source catalog identity invalid; retain checkpoint and investigate')
        if old.get('digest')==digest:
            return old['token']
        if not refresh_urls:
            raise RuntimeError('SCRIPT_DOWNLOAD: saved source catalog changed; retain checkpoint and investigate')
        # A newly verified URL catalog may contain rotated signed URLs or CDN
        # hosts. Use a fresh native staging generation. Per-image checkpoint
        # reuse still requires identical ordinal, URL, bytes and dimensions.
        # Old staging files/ledger are not deleted or relabeled.
    token=uuid.uuid4().hex
    _atomic_write(path,{'url':chapter_url,'digest':digest,'token':token})
    return token


def _receipt_path(receipt, item, token):
    if receipt.get('url')!=item['url'] or receipt.get('filename')!=item['filename'] or receipt.get('state')!='complete':
        raise RuntimeError('SCRIPT_DOWNLOAD: mismatched native download receipt')
    path=Path(receipt['path'])
    managed=tuple(path.parts[-3:-1])==('ComicArchiver-script',token)
    exact=managed and path.name==item['filename']
    # An exact staging path is sufficient for legacy receipts. For any renamed
    # file require the extension's persisted ID binding to this exact URL/key.
    if not exact and (receipt.get('idBound') is not True or type(receipt.get('id')) is not int
                      or (not managed and receipt.get('extensionOwned') is not True)):
        raise RuntimeError('SCRIPT_DOWNLOAD: renamed file has no trusted native download ID')
    if (not path.is_absolute() or '..' in path.parts or not path.is_file()
        or any(p.is_symlink() or getattr(p,'is_junction',lambda:False)() for p in (path,*path.parents))):
        raise RuntimeError('SCRIPT_DOWNLOAD: native download path missing or unsafe')
    size=receipt.get('fileSize',-1)
    if isinstance(size,int) and size>=0 and path.stat().st_size!=size:
        raise RuntimeError('SCRIPT_DOWNLOAD: completed file size differs from browser receipt')
    return path


def _import(receipt,item,token,directory,checkpoint,limit):
    path=_receipt_path(receipt,item,token)
    if not 0 < path.stat().st_size <= limit:
        raise RuntimeError('SCRIPT_DOWNLOAD: downloaded image exceeds file limit or is empty')
    raw=path.read_bytes()
    result=_save_bytes(raw,item,directory,checkpoint,limit)
    # Only remove files inside the dedicated native staging area.
    if tuple(path.parts[-3:-1])==('ComicArchiver-script',token):
        try: path.unlink()
        except OSError: pass
    return result


def _save_bytes(raw,item,directory,checkpoint,limit,*,via=None):
    if not 0 < len(raw) <= limit:
        raise RuntimeError('SCRIPT_DOWNLOAD: image is empty or exceeds file limit')
    with Image.open(io.BytesIO(raw)) as im:
        fmt=im.format; width,height=im.size; im.verify()
    # verify() checks container integrity but does not decode all formats
    # (notably JPEG). Never commit a truncated image that merely has a header.
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
    ext={'JPEG':'jpg','PNG':'png','WEBP':'webp','GIF':'gif','AVIF':'avif','BMP':'bmp'}.get(fmt)
    if not ext or min(width,height)<=0:
        raise RuntimeError('SCRIPT_DOWNLOAD: invalid downloaded image')
    if item.get('width') and item.get('height') and (width,height)!=(item['width'],item['height']):
        raise RuntimeError('SCRIPT_DOWNLOAD: image dimensions differ from decoded reader')
    target=directory/f"{item['order']:04d}.{ext}"
    tmp=target.with_suffix(target.suffix+'.part')
    with tmp.open('wb') as f:
        f.write(raw); f.flush(); os.fsync(f.fileno())
    os.replace(tmp,target)
    result=checkpoint.record_image(item['key'],item['order'],item['url'],target,{
        'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw),'width':width,'height':height,
        'format':ext,'source_url':item['url'],**({'acquisition_method':via} if via else {})})
    return result


def _ordered_dom_plan(plan, chapter_url, limit=None):
    # Ordered DOM is a finite, independently cross-checked native catalog.
    # Do not impose the legacy scanner's arbitrary page count ceiling.
    # Keep the optional argument for existing callers/tests; it is not a limit.
    if not isinstance(plan,dict) or plan.get('url')!=chapter_url:
        raise RuntimeError('ORDERED_DOM: wrong chapter document')
    items=plan.get('items')
    if not isinstance(items,list) or not items or plan.get('total')!=len(items):
        raise RuntimeError('ORDERED_DOM: incomplete native catalog')
    selectors=set()
    for i,x in enumerate(items,1):
        if (not isinstance(x,dict) or x.get('key')!=str(i) or x.get('order')!=i or
            x.get('url')!=chapter_url+'#reader-page-'+str(i) or x.get('filename')!=f'{i:04d}.png' or
            not isinstance(x.get('selector'),str) or not 0<len(x['selector'])<=512 or x['selector'] in selectors):
            raise RuntimeError('ORDERED_DOM: invalid ordered slot')
        selectors.add(x['selector'])
    return items


def _ordered_dom_zip(directory, files, manifest):
    # Local transport artifact, never a GitHub image or a Cloudflare asset.
    # It survives until existing verified post-push chapter cleanup removes it.
    target=directory/'chapter-complete.zip'; tmp=target.with_suffix('.zip.part')
    with zipfile.ZipFile(tmp,'w',compression=zipfile.ZIP_STORED,allowZip64=True) as z:
        for path in files: z.write(path,path.name)
        z.writestr('_report.json',json.dumps({'total':len(files),'images':manifest},ensure_ascii=False))
    with zipfile.ZipFile(tmp) as z:
        if z.namelist()!=[p.name for p in files]+['_report.json'] or z.testzip() is not None:
            raise RuntimeError('ORDERED_DOM: invalid chapter ZIP')
        for path,meta in zip(files,manifest):
            with z.open(path.name) as stream:
                digest=hashlib.sha256()
                for chunk in iter(lambda:stream.read(1024*1024),b''): digest.update(chunk)
            if digest.hexdigest()!=meta['sha256']:
                raise RuntimeError('ORDERED_DOM: ZIP image hash mismatch')
    os.replace(tmp,target)
    return target


def _acquire_ordered_dom(page,chapter,directory,adapter,config,bridge,event,utc,source_title,guard=None,prior_server=None,reloads=0,prior_confirmed=None):
    url=chapter.url
    # Discover the whole declared native slot list BEFORE scrolling. Blob URLs
    # change across navigation; only stable page identity belongs in checkpoints.
    payload={'url':url,'digest':hashlib.sha256(adapter.CHAPTER_DOWNLOAD_JS.strip().encode()).hexdigest(),
        'reader_selectors':list(adapter.READER_SELECTORS)}
    identity=getattr(adapter,'ORDERED_DOM_DOCUMENT_IDENTITY','canonical')
    if identity not in ('canonical','location'):
        raise RuntimeError('ORDERED_DOM: unsupported document identity policy')
    if identity!='canonical': payload['document_identity']=identity
    plan=bridge.rpc('script_dom_plan',payload,timeout=40)
    items=_ordered_dom_plan(plan,url)
    if plan.get('loaded')==0:
        # Ordered-DOM previously skipped the legacy probe's quiet grace. Give
        # a normally loading reader the same quiet interval before positioning.
        # No reload, scroll, network request or polling during this interval.
        from .browser_bridge import _quiet_reader_image_wait
        _quiet_reader_image_wait('ordered-DOM reader has no decoded pages yet')
        if guard is not None:
            from .source_session import classify_browser_page, wait_for_manual_source_access
            if classify_browser_page(page) in ('challenge','login'):
                wait_for_manual_source_access(page,url,guard,reason='reader access check during ordered-DOM preparation')
        plan=bridge.rpc('script_dom_plan',payload,timeout=40)
        items=_ordered_dom_plan(plan,url)
    expected=getattr(adapter,'script_download_expected',None)
    if not callable(expected) or expected(page.content(),url)!=[(x['key'],x['url']) for x in items]:
        raise RuntimeError('ORDERED_DOM: native HTML catalog differs from plan')
    # Include selector mapping in durable catalog identity, not ephemeral src.
    token=_token(directory,url,[{**x,'filename':x['filename']+'|'+x['selector']} for x in items])
    cp=ChapterImageCheckpoint(directory,chapter.chapter_id,url)
    cp.record_catalog([x['key'] for x in items],{x['key']:{'url':x['url']} for x in items})
    saved={}
    for x in items:
        r=cp.reuse(x['key'],x['order'],x['url'])
        if r:
            saved[x['key']]=r
            event('IMAGE_REUSED_FROM_CHECKPOINT',chapter=chapter.chapter_id,image=x['order'],total=len(items),bytes=r[1]['bytes'])
    event('SCRIPT_DOWNLOAD_PLAN',chapter=chapter.chapter_id,total=len(items),reused=len(saved),missing=len(items)-len(saved),loaded=plan.get('loaded'),transport='ordered-dom')
    # Share the existing legacy classifier and deferral exception; no adapter
    # may invent missing panels from an ordinary timeout or capture failure.
    # Keep affirmative evidence across an in-process guarded reload, but never
    # reuse a disk report as evidence in a later run. A verified checkpoint wins.
    server_failures={k:v for k,v in (prior_confirmed or {}).items() if k not in saved}; retry_server={}; unresolved={}
    def confirm(key, classification):
        server_failures[key]=classification
        _atomic_write(directory/'confirmed_server_failures.json',{'chapter_id':chapter.chapter_id,'chapter_url':url,'recorded_at':utc(),'failures':server_failures})
        event('SOURCE_IMAGE_SERVER_FAILURE_TOLERATED',image_key=key,status=classification['status'],reason=classification['reason'],chapter_will_remain_unpublished=True,continue_later_images=True)
    for x in items:
        if x['key'] in saved or x['key'] in server_failures: continue
        deadline=time.monotonic()+60; next_position=0.0; last_reason=None
        while True:
            position=time.monotonic()>=next_position
            if position:
                next_position=time.monotonic()+5
                prepare=getattr(adapter,'prepare_ordered_dom_slot',None)
                if callable(prepare):
                    prepare(page,url,x['order'])
            r=bridge.rpc('script_dom_read',{'url':url,'token':token,'item':x,'position':position},timeout=120)
            if r.get('key')!=x['key'] or r.get('url')!=x['url']:
                raise RuntimeError('ORDERED_DOM: mismatched page receipt')
            state=r.get('state')
            if state=='complete':
                via=r.get('via')
                if via not in ('reader-blob-original','reader-https-original','reader-decoded-png') or any(type(r.get(k)) is not int or r[k]<=0 for k in ('width','height')):
                    raise RuntimeError('ORDERED_DOM: invalid image receipt')
                raw=base64.b64decode(r['base64'],validate=True)
                if via=='reader-decoded-png' and not raw.startswith(b'\x89PNG\r\n\x1a\n'):
                    raise RuntimeError('ORDERED_DOM: decoded receipt is not PNG')
                saved[x['key']]=_save_bytes(raw,{**x,'width':r['width'],'height':r['height']},directory,cp,int(config['github_max_file_bytes']),via=via)
                event('IMAGE_VALIDATED',chapter=chapter.chapter_id,image=x['order'],total=len(items),bytes=saved[x['key']][1]['bytes'],during_scroll=False,via=via)
                break
            if state=='denied':
                if guard is not None and r.get('status')==429:
                    # A new chapter visit can trigger the same CDN indirectly.
                    # Apply the durable cooldown to the reader navigation host.
                    guard.response(url,429,{})
                raise SourceAccessPaused('ORDERED_DOM: access denied at page '+x['key']+': '+str(r.get('reason','')))
            if state!='pending':
                raise RuntimeError('ORDERED_DOM: page '+x['key']+' unavailable: '+str(r.get('reason','unknown'))+'; checkpoints retained')
            reason=str(r.get('reason') or 'waiting for decoded reader image')
            if reason!=last_reason:
                event('ORDERED_DOM_PAGE_PENDING',chapter=chapter.chapter_id,image=x['order'],total=len(items),reason=reason)
                last_reason=reason
            # A completed, document-bound HTTP response is stronger than a
            # spinner or timeout. Reuse the existing provider-independent policy.
            evidence=r.get('serverEvidence')
            if isinstance(evidence,dict):
                from .engine import classify_source_image_server_error
                image_url=evidence.get('url'); net=evidence.get('network') or {}; status=net.get('status')
                prior=(prior_server or {}).get(x['key'],{})
                previous=prior.get('status') if prior.get('url')==image_url and not net.get('fromDiskCache') else None
                classification=classify_source_image_server_error(image_url,evidence,prior_status=previous) if isinstance(image_url,str) and image_url.startswith('https://') else None
                if classification:
                    confirm(x['key'],classification)
                    break
                if reloads<2 and prior.get('status') is None and type(status) is int and 500<=status<=599 and not net.get('fromDiskCache') and classify_source_image_server_error(image_url,evidence,prior_status=status):
                    retry_server[x['key']]={'url':image_url,'status':status}
                    break
            # Legacy's explicit, independently human-confirmed gap mechanism is
            # also available in this transport. Never treat an ordinary timeout,
            # decoded error-free image or transfer failure as such a confirmation.
            broken=r.get('brokenImage')
            if isinstance(broken,dict) and broken.get('decoded') is False:
                from .engine import adapter_confirmed_source_missing
                classification=adapter_confirmed_source_missing(url,chapter.chapter_id,x['key'],{'loaded':False},broken.get('url'),getattr(adapter,'SOURCE_CONFIRMED_MISSING_PANELS',{}))
                # Reuse the legacy report schema/exception for a source-specific
                # malformed URL proven by a completed, broken native DOM slot.
                # Never convert missing receipts or decoded transfer errors.
                source_rule=getattr(adapter,'confirmed_broken_source_reference',None)
                if not classification and broken.get('complete') is True and callable(source_rule) and source_rule(url,x['key'],broken):
                    classification=adapter_confirmed_source_missing(url,chapter.chapter_id,x['key'],{'loaded':False},broken.get('url'),{url:[x['key']]})
                    if classification:
                        classification['reason']='adapter_confirmed_malformed_source_reference'
                        classification['confirmation']='adapter_matched_malformed_source_reference_in_completed_broken_dom'
                if classification:
                    confirm(x['key'],classification)
                    break
            if time.monotonic()>deadline:
                # Late debugger attachment may have missed an already broken
                # image's first response. One normal guarded reload can recover
                # evidence. An unobserved timeout is NEVER a server failure.
                if reloads==0 and isinstance(broken,dict) and isinstance(broken.get('url'),str) and broken['url'].startswith('https://'):
                    retry_server[x['key']]={'url':broken['url'],'status':None}
                    break
                unresolved[x['key']]=reason
                event('ORDERED_DOM_UNCONFIRMED_IMAGE',chapter=chapter.chapter_id,image=x['order'],reason=reason,continue_later_images=True)
                break
            time.sleep(.5)
    if retry_server:
        # All reachable later slots were checkpointed first. Reload normally
        # once, respecting the source guard, then revalidate the entire plan.
        event('SOURCE_IMAGE_FINAL_CHAPTER_RELOAD',chapter=chapter.chapter_id,verified_before=len(saved),strategy='bounded-guarded-reload',attempt=reloads+1)
        if guard is not None:
            from .source_session import visit_source_page
            visit_source_page(page,url,guard)
        else:page.goto(url,wait_until='domcontentloaded',timeout=50000)
        after=getattr(adapter,'after_chapter_visit',None)
        if callable(after):after(page,url)
        return _acquire_ordered_dom(page,chapter,directory,adapter,config,bridge,event,utc,source_title,guard=guard,prior_server=retry_server,reloads=reloads+1,prior_confirmed=server_failures)
    if unresolved:
        raise RuntimeError('ORDERED_DOM: unconfirmed image failures '+','.join(unresolved)+'; later images checkpointed; no server failure inferred: '+next(iter(unresolved.values())))
    if server_failures:
        # Rewrite the complete evidence set after reloads before deferral.
        _atomic_write(directory/'confirmed_server_failures.json',{'chapter_id':chapter.chapter_id,'chapter_url':url,'recorded_at':utc(),'failures':server_failures})
        from .engine import SourceImageServerUnavailable
        event('CHAPTER_SERVER_IMAGES_DEFERRED',chapter=chapter.chapter_id,confirmed_missing=list(server_failures),verified_images=len(saved),expected=len(items),no_incomplete_publication=True)
        raise SourceImageServerUnavailable(chapter.chapter_id,server_failures)
    files=[saved[x['key']][0] for x in items]; manifest=[saved[x['key']][1] for x in items]
    archive=_ordered_dom_zip(directory,files,manifest)
    event('CHAPTER_ZIP_VERIFIED',chapter=chapter.chapter_id,images=len(files),bytes=archive.stat().st_size)
    event('SCRIPT_DOWNLOAD_COMPLETE',chapter=chapter.chapter_id,images=len(files))
    return files,{'chapter_id':chapter.chapter_id,'label':source_title,'chapter_title':source_title,'original_url':url,'images':manifest,'total_images':len(files),'created_at':utc()}


def acquire(page, chapter, directory, adapter, config, guard, event, utc, source_title):
    bridge=getattr(getattr(page,'context',None),'bridge',None)
    if bridge is None:
        raise RuntimeError('SCRIPT_DOWNLOAD requires the installed Chrome/Edge Comic Bridge')
    chapter_url=chapter.url
    transport=getattr(adapter,'CHAPTER_DOWNLOAD_TRANSPORT','native')
    if transport=='ordered-dom':
        return _acquire_ordered_dom(page,chapter,directory,adapter,config,bridge,event,utc,source_title,guard=guard)
    if transport not in ('native','loaded-resource'):
        raise RuntimeError('SCRIPT_DOWNLOAD: unknown adapter transport')
    if transport=='loaded-resource':
        ready=bridge.rpc('script_resource_prepare',{'url':chapter_url},timeout=35)
        if ready.get('ready') is not True: raise RuntimeError('SCRIPT_RESOURCE: response observer not ready')
    # One ordinary forward scroll, without per-image recovery or screenshot RPCs.
    stable=0; previous=None
    for step in range(int(config['page_scan_steps'])):
        info=bridge.rpc('script_scroll',{'url':chapter_url,'reset':step==0,'reader_selectors':list(adapter.READER_SELECTORS)},timeout=30)
        if info.get('url')!=chapter_url:
            raise RuntimeError('SCRIPT_DOWNLOAD: scroll document changed')
        signature=(info.get('height'),info.get('count'),info.get('loaded'))
        stable=stable+1 if info.get('atBottom') and signature==previous else 0
        previous=signature
        if stable>=int(config['page_scan_stability_steps']): break
        time.sleep(.25 if not info.get('atBottom') else .6)
    else: raise RuntimeError('SCRIPT_DOWNLOAD: reader bottom did not stabilize')
    plan=bridge.rpc('script_plan',{'url':chapter_url,'digest':hashlib.sha256(adapter.CHAPTER_DOWNLOAD_JS.strip().encode('utf-8')).hexdigest()},timeout=35)
    items=_validate_plan(plan,chapter_url,bridge,int(config['max_pages_per_chapter']),transport=transport)
    # Independently reconcile with the adapter's native HTML image catalog when supplied.
    expected=getattr(adapter,'script_download_expected',None)
    if callable(expected) and expected(page.content(),chapter_url)!=[(x['key'],x['url']) for x in items]:
        raise RuntimeError('SCRIPT_DOWNLOAD: injected script differs from native reader HTML')
    token=_token(directory,chapter_url,items,refresh_urls=True)
    checkpoint=ChapterImageCheckpoint(directory,chapter.chapter_id,chapter_url)
    checkpoint.record_catalog([x['key'] for x in items],{x['key']:{'url':x['url']} for x in items})
    saved={}; pending=[]
    for item in items:
        reused=checkpoint.reuse(item['key'],item['order'],item['url'])
        if reused and item.get('width') and item.get('height') and (reused[1]['width'],reused[1]['height'])!=(item['width'],item['height']):
            reused=None
        if reused:
            saved[item['key']]=reused
            event('IMAGE_REUSED_FROM_CHECKPOINT',chapter=chapter.chapter_id,image=item['order'],total=len(items),bytes=reused[1]['bytes'])
        else: pending.append(item)
    event('SCRIPT_DOWNLOAD_PLAN',chapter=chapter.chapter_id,total=len(items),reused=len(saved),missing=len(pending),loaded=plan.get('loaded'))
    # The loaded-resource transport reads only bytes already received by the
    # managed chapter. If normal forward scrolling missed a lazy image, move
    # to its declared DOM element once and poll independently. No fresh CDN
    # download, screenshot, spoofed headers, or use of failed native receipts.
    if transport=='loaded-resource':
        for item in pending:
            payload={'url':chapter_url,'token':token,'items':[item],
                     'reader_selectors':list(adapter.READER_SELECTORS),
                     'image_attributes':list(getattr(adapter,'IMAGE_ATTRIBUTES',()))}
            next_position=0.0; deadline=time.monotonic()+45
            while True:
                receipt=bridge.rpc('script_resource_read',payload,timeout=65)
                if receipt.get('key')!=item['key'] or receipt.get('url')!=item['url']:
                    raise RuntimeError('SCRIPT_RESOURCE: wrong image receipt')
                state=receipt.get('state')
                if state=='complete':
                    raw=base64.b64decode(receipt['base64'],validate=True)
                    check=dict(item)
                    if receipt.get('width') and receipt.get('height'):
                        if item.get('width') and (item['width'],item['height'])!=(receipt['width'],receipt['height']):
                            raise RuntimeError('SCRIPT_RESOURCE: decoded dimensions changed')
                        check.update(width=receipt['width'],height=receipt['height'])
                    saved[item['key']]=_save_bytes(raw,check,directory,checkpoint,int(config['github_max_file_bytes']))
                    event('IMAGE_VALIDATED',chapter=chapter.chapter_id,image=item['order'],total=len(items),bytes=saved[item['key']][1]['bytes'],during_scroll=False,via='managed-reader-original-response')
                    break
                if state=='denied':
                    if guard is not None and receipt.get('status')==429:
                        guard.response(chapter_url,429,{})
                    raise SourceAccessPaused(f"Reader image request failed: HTTP {receipt.get('status')} at ordinal {item['order']}; no alternate request attempted")
                if state not in ('pending','unavailable'):
                    raise RuntimeError('SCRIPT_RESOURCE: unknown resource receipt state')
                if time.monotonic()>deadline:
                    raise RuntimeError(f"SCRIPT_RESOURCE: original reader bytes unavailable for image {item['order']}; checkpoints retained")
                if state=='pending' and time.monotonic()>=next_position:
                    r=bridge.rpc('script_resource_position',payload,timeout=35)
                    if r.get('positioned') is not True and r.get('pending') is not True:
                        raise RuntimeError('SCRIPT_RESOURCE: positioning not acknowledged')
                    next_position=time.monotonic()+5
                time.sleep(.75)
        pending=[]
    # A small source download window; separate from GitHub's adaptive batching.
    # Each start is paced; status polling does not perform a network image GET.
    for offset in range(0,len(pending),6):
        group=pending[offset:offset+6]
        payload={'url':chapter_url,'token':token,'items':group}
        if guard:
            for host in dict.fromkeys(urlsplit(x['url']).hostname for x in group):
                guard.before(next(x['url'] for x in group if urlsplit(x['url']).hostname==host),operation='native-chapter-download')
        payload['interval_ms']=round(1000*max(1.0,getattr(guard,'min_interval_seconds',1.5)))
        # Browser operations are sequential and paced per item; the RPC must
        # allow the requested interval plus bounded browser I/O for every item.
        start_timeout=max(120, int(len(group)*(payload['interval_ms']/1000+40)+15))
        bridge.rpc('script_download_start',payload,timeout=start_timeout)
        deadline=time.monotonic()+300
        left={x['key']:x for x in group}
        while left:
            receipts=bridge.rpc('script_download_status',{**payload,'items':list(left.values())},timeout=45).get('receipts',[])
            if len(receipts)!=len(left) or {r.get('key') for r in receipts}!=set(left):
                raise RuntimeError('SCRIPT_DOWNLOAD: incomplete native download status receipt')
            # Reject aliased files before importing or deleting either receipt.
            completed=[r for r in receipts if r.get('state')=='complete']
            paths=[os.path.normcase(os.path.abspath(r.get('path',''))) for r in completed]
            ids=[r.get('id') for r in completed if r.get('id') is not None]
            if len(paths)!=len(set(paths)) or len(ids)!=len(set(ids)):
                raise RuntimeError('SCRIPT_DOWNLOAD: multiple pages share a native file or download ID')
            # Save every completed download before surfacing any failed sibling.
            failures=[]
            for receipt in receipts:
                key=receipt['key']; item=left[key]
                if receipt.get('state')=='complete':
                    actual=Path(receipt['path'])
                    if actual.name!=item['filename'] or tuple(actual.parts[-3:-1])!=('ComicArchiver-script',token):
                        event('SCRIPT_DOWNLOAD_FILENAME_RECONCILED',chapter=chapter.chapter_id,image=item['order'],requested=item['filename'],actual=actual.name,download_id=receipt.get('id'),outside_staging=tuple(actual.parts[-3:-1])!=('ComicArchiver-script',token))
                    saved[key]=_import(receipt,item,token,directory,checkpoint,int(config['github_max_file_bytes']))
                    event('IMAGE_VALIDATED',chapter=chapter.chapter_id,image=item['order'],total=len(items),bytes=saved[key][1]['bytes'],during_scroll=False)
                    del left[key]
                elif receipt.get('state')=='interrupted':
                    error=str(receipt.get('error','unknown'))
                    failures.append(error)
                    del left[key]
                elif receipt.get('state') not in ('in_progress','pending'):
                    raise RuntimeError('SCRIPT_DOWNLOAD: unknown native download state')
            if failures:
                if any(e in ('SERVER_FORBIDDEN','SERVER_UNAUTHORIZED') for e in failures):
                    raise SourceAccessPaused('Native browser download denied: '+', '.join(failures))
                raise RuntimeError('SCRIPT_DOWNLOAD: native download interrupted: '+', '.join(failures))
            if left:
                if time.monotonic()>deadline: raise RuntimeError('SCRIPT_DOWNLOAD: download manager did not complete; files retained for resume')
                time.sleep(.75)
    if len(saved)!=len(items): raise RuntimeError('SCRIPT_DOWNLOAD: incomplete chapter')
    files=[saved[x['key']][0] for x in items]; manifest=[saved[x['key']][1] for x in items]
    if [x['order'] for x in manifest]!=list(range(1,len(items)+1)) or any(Path(x['filename']).stem!=f'{i:04d}' for i,x in enumerate(manifest,1)):
        raise RuntimeError('SCRIPT_DOWNLOAD: invalid final manifest order')
    event('SCRIPT_DOWNLOAD_COMPLETE',chapter=chapter.chapter_id,images=len(files))
    return files,{'chapter_id':chapter.chapter_id,'label':source_title,'chapter_title':source_title,'original_url':chapter_url,'images':manifest,'total_images':len(files),'created_at':utc()}
