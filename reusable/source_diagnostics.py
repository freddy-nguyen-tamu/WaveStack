"""ComicArchiver extension-only source diagnostics (no publication)."""
from __future__ import annotations
import argparse, hashlib, inspect, json, os, re, subprocess, sys, time, traceback, zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
ROOT=Path(__file__).resolve().parents[1]
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
DOM = r'''() => {
 const attrs = e => Object.fromEntries([...e.attributes].map(a=>[a.name,a.value]));
 const selector = e => {
   if(!e || e.nodeType!==1) return '';
   const parts=[];
   while(e && e.nodeType===1 && parts.length<12){
     if(e.id){parts.unshift('#'+CSS.escape(e.id));break;}
     const tag=e.localName; let n=1,p=e;
     while((p=p.previousElementSibling)) if(p.localName===tag)n++;
     parts.unshift(tag+':nth-of-type('+n+')');e=e.parentElement;
   }
   return parts.join(' > ');
 };
 const text = e => (e.innerText || e.textContent || '').trim().slice(0,500);
 const row = e => ({selector:selector(e),tag:e.localName,text:text(e),attrs:attrs(e)});
 const nodes = s => [...document.querySelectorAll(s)];
 const scrolling = document.scrollingElement;
 return {
   url:location.href,title:document.title,base:document.baseURI,lang:document.documentElement.lang,
   metadata:nodes('meta,link[rel],h1,h2,h3,[itemprop],script[type="application/ld+json"]').map(row),
   links:nodes('a[href],area[href]').map(e=>({...row(e),url:e.href})),
   controls:nodes('button,select,[role="button"],[role="option"],[role="menuitem"],summary,input[type="radio"],input[type="checkbox"]').map(e=>({...row(e),options:e.options?[...e.options].map(o=>({value:o.value,text:o.text,selected:o.selected,attrs:attrs(o)})):undefined})),
   images:nodes('img,picture source,canvas,svg image,[data-src],[data-original],[data-lazy-src],[data-image],[data-url]').map(e=>({...row(e),currentSrc:e.currentSrc||null,src:e.src||null,loaded:e.complete??null,naturalWidth:e.naturalWidth??null,naturalHeight:e.naturalHeight??null,rect:{x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height}})),
   frames:nodes('iframe').map(row),
   scripts:nodes('script[src]').map(e=>({src:e.src,attrs:attrs(e)})),
   scroll:{top:scrolling?.scrollTop,height:scrolling?.scrollHeight,view:innerHeight},
   scrollContainers:nodes('body,main,article,section,div').filter(e=>e.clientHeight>100&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/.test(getComputedStyle(e).overflowY)).map(e=>({selector:selector(e),top:e.scrollTop,height:e.scrollHeight,view:e.clientHeight})),
   resources:performance.getEntriesByType('resource').map(e=>({url:e.name,type:e.initiatorType,transferSize:e.transferSize,decodedBodySize:e.decodedBodySize,duration:e.duration}))
 };
}'''
SCROLL = r'''() => {
 const root=document.scrollingElement;
 const nested=[...document.querySelectorAll('main,article,section,div')].filter(e=>e.clientHeight>100&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/.test(getComputedStyle(e).overflowY)&&e.getBoundingClientRect().width>200&&e.getBoundingClientRect().height>200);
 const targets=[root,...nested].filter(Boolean);
 return targets.map(e=>{const before=e.scrollTop;const view=e===root?innerHeight:e.clientHeight;e.scrollTop=Math.min(e.scrollHeight-view,before+Math.max(100,Math.floor(view*.8)));return {before,after:e.scrollTop,height:e.scrollHeight,view};});
}'''

NAV_RE = re.compile(r'\b(?:next|prev(?:ious)?|chapter|chap|episode|volume|table of contents|contents|catalog|chapter list|all chapters)\b|chương|tập|tiếp|trước|mục lục|danh sách', re.I)
CHAPTER_RE = re.compile(r'(?:^|[/_-])(?:chapter|chap|ch|tap|episode|vol|volume)(?:[/_-]|\d|$)', re.I)
BLOCK_RE = re.compile(r'just a moment|attention required|verify (?:that )?you are human|access denied|request blocked|too many requests|rate limit exceeded', re.I)
SECRET_RE = re.compile(r'(?:token|secret|password|credential|authorization|session|api[_-]?key|signature|sig|jwt|auth)', re.I)

def now(): return datetime.now(timezone.utc).isoformat()
def log(s): print(s, flush=True)
def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp=path.with_suffix(path.suffix+'.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
    tmp.replace(path)
def text(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding='utf-8')
def safe_url(url):
    # Resource URLs can contain temporary signed query values. Never collect
    # request headers; redact obvious secret-bearing query params in logs.
    from urllib.parse import parse_qsl, urlencode
    try:
        p=urlsplit(str(url)); q=parse_qsl(p.query,keep_blank_values=True)
        net=p.netloc.rsplit('@',1)[-1]
        return urlunsplit((p.scheme,net,p.path,urlencode([(k,'[REDACTED]' if SECRET_RE.search(k) else v) for k,v in q]),'')) if p.scheme in ('http','https') else str(url)[:400]
    except ValueError: return '[invalid URL]'
def read_urls(path):
    result=[]
    for i,line in enumerate(path.read_text(encoding='utf-8-sig').splitlines(),1):
        s=line.strip()
        if not s or s.startswith('#'): continue
        m=re.fullmatch(r'\[[^\]]*\]\((https?://[^\s]+)\)',s)
        if m:s=m.group(1)
        p=urlsplit(s)
        if p.scheme not in ('http','https') or not p.hostname or p.username or p.password:
            raise ValueError(f'{path}:{i}: expected an HTTP(S) URL without embedded credentials')
        if s not in result:result.append(s)
    return result

def same_origin(a,b):
    x,y=urlsplit(a),urlsplit(b)
    return (x.scheme,x.hostname,x.port)==(y.scheme,y.hostname,y.port)
def canonical(u):
    p=urlsplit(u);return urlunsplit((p.scheme,p.netloc,p.path.rstrip('/'),p.query,''))
def candidates(data):
    current=data.get('url',''); out=[]; seen=set()
    for l in data.get('links',[]):
        u=l.get('url',''); a=l.get('attrs',{}); label=' '.join([l.get('text',''),a.get('aria-label',''),a.get('title',''),a.get('rel',''),a.get('class','')])
        try:
            if not same_origin(current,u) or urlsplit(u).scheme not in ('http','https') or canonical(u)==canonical(current):continue
        except ValueError:continue
        if not (NAV_RE.search(label) or CHAPTER_RE.search(urlsplit(u).path)):continue
        key=(u,l.get('text',''))
        if key in seen:continue
        seen.add(key)
        out.append({'url':u,'text':l.get('text',''),'selector':l.get('selector'),'attrs':a})
    return out

def auto_candidates(data,seed):
    # Conservative: only explicit same-origin next/previous links and a
    # likely series parent. Chapter listings remain in the diagnostic report.
    out=[]; cur=data.get('url',''); cp=urlsplit(cur).path.rstrip('/')
    for l in data.get('links',[]):
        u=l.get('url',''); a=l.get('attrs',{}); rel=a.get('rel','').lower().split()
        try:
            if not same_origin(seed,u) or canonical(u)==canonical(cur):continue
            path=urlsplit(u).path.rstrip('/')
        except ValueError:continue
        label=' '.join([l.get('text',''),a.get('aria-label',''),a.get('title','')]).strip()
        if (('next' in rel or 'prev' in rel or 'previous' in rel) or re.fullmatch(r'(?:next|previous|prev)(?:\s+(?:chapter|chap|episode|volume))?|(?:chương|tập)\s+(?:tiếp(?: theo)?|trước)',label,re.I)) and CHAPTER_RE.search(path):
            out.append(u)
        elif path and path!='/' and cp.startswith(path+'/') and re.search(r'/(?:manga|manhwa|story|series|title|comic)/[^/]+$',path,re.I):out.append(u)
    return list(dict.fromkeys(out))

# Fixed browser operations, never evaluated from a remote webpage or a URL list.
# The installed bridge executes these ONLY in its current owned reader tab.
MARK='COMICARCHIVER_SOURCE_DIAGNOSTICS_V1'
HOOK='  const {action,payload={}}=job;'
JS=r'''
  // COMICARCHIVER_SOURCE_DIAGNOSTICS_V1
  if (action === 'diagnostic_capture' || action === 'diagnostic_scroll') {
    const tab=await tabInfo();
    if (!state?.managedSite || !state.managedNonce || tab.id!==state.tabId ||
        new URL(tab.url).hostname!==state.managedSite)
      throw Error('Diagnostics require the extension-owned source tab');
    if (!chrome.scripting?.executeScript) throw Error('Diagnostics require Chrome or Edge');
    const before=tab.url;
    const func=action==='diagnostic_capture' ? DIAG_CAPTURE : DIAG_SCROLL;
    const raw=await checkedIO(chrome.scripting.executeScript({target:{tabId:tab.id},func}),
      'diagnostic managed-tab inspection',30000);
    const after=await tabInfo();
    if(after.id!==tab.id || canonicalPage(after.url)!==canonicalPage(before))
      throw Error('Diagnostic document changed during operation; capture again');
    const value=raw?.[0]?.result;
    if(value===undefined || value===null) throw Error('No diagnostic result');
    return value;
  }
'''.replace('DIAG_CAPTURE',DOM.replace('url:location.href,title:', 'html:document.documentElement.outerHTML,url:location.href,title:').replace('duration:e.duration','duration:e.duration,responseStatus:e.responseStatus||null')).replace('DIAG_SCROLL',SCROLL)

def prepare_extension(urls):
    """Add all-site host access, but restrict content injection to declared sources."""
    canonical_js=HERE/'browser_bridge_extension'/'background.js'
    installed=ROOT/'browser_bridge'/'chrome'
    if not canonical_js.is_file() or not (installed/'manifest.json').is_file():
        raise RuntimeError('Existing ComicArchiver Chrome extension missing; install it first.')
    source=canonical_js.read_text(encoding='utf-8-sig')
    if MARK not in source:
        if source.count(HOOK)!=1:raise RuntimeError('Unexpected bridge command dispatcher; no files changed.')
        source=source.replace(HOOK,HOOK+'\n'+JS,1)
    # Validate both paths before changing files. Keep original files for recovery.
    manifest_path=installed/'manifest.json'
    manifest=json.loads(manifest_path.read_text(encoding='utf-8-sig'))
    if manifest.get('manifest_version')!=3 or not manifest.get('content_scripts'):
        raise RuntimeError('Expected ComicArchiver Chrome MV3 manifest.')
    hosts=manifest.setdefault('host_permissions',[])
    if '<all_urls>' not in hosts:hosts.append('<all_urls>')
    # The existing sourceMatches implementation expects a literal HTTPS origin
    # prefix followed by *. Do not replace its source matching with a wildcard.
    patterns=[f'https://{urlsplit(u).netloc}/*' for u in urls if urlsplit(u).scheme=='https']
    matches=manifest['content_scripts'][0]['matches']
    for pattern in patterns:
        if pattern not in matches:matches.append(pattern)
    backup=ROOT/'.archiver_state'/'backups'/'source_diagnostics_bridge_v1'
    for path,new in [(canonical_js,source),(installed/'background.js',source),(manifest_path,json.dumps(manifest,indent=2,ensure_ascii=False)+'\n')]:
        old=path.read_bytes(); new=new.encode('utf-8')
        if old==new:continue
        dest=backup/path.relative_to(ROOT);dest.parent.mkdir(parents=True,exist_ok=True)
        if not dest.exists():dest.write_bytes(old)
        temp=path.with_name(path.name+'.diagnostic.tmp');temp.write_bytes(new);temp.replace(path)
    log('COMIC BRIDGE: all-website host permission enabled; managed-tab diagnostics installed.')
    log('If Chrome requests expanded site access, approve it in chrome://extensions and reload Comic Bridge.')

def access_reason(bridge):
    info=bridge.rpc('classify',{},timeout=30)
    title=str(info.get('title') or '')
    if info.get('login'):return 'sign-in required'
    if info.get('challenge') or BLOCK_RE.search(title):return title or 'verification required'
    return None

def check_access(bridge):
    while True:
        reason=access_reason(bridge)
        if not reason:return
        log('PAUSED: '+reason)
        if input('Resolve permitted verification in Chrome; ENTER to check again; s to skip: ').strip().lower()=='s':
            raise RuntimeError('Skipped by operator')
        time.sleep(1)

def capture(bridge,folder,seed,guard,scroll_steps=0,expected=None):
    """Capture the rendered DOM once; optional scroll is bounded and opt-in."""
    folder.mkdir(parents=True,exist_ok=True)
    check_access(bridge)
    for _ in range(scroll_steps):
        moves=bridge.rpc('diagnostic_scroll',{},timeout=40)
        if not any(m['after']>m['before'] for m in moves):break
        time.sleep(1)
        check_access(bridge)
    data=bridge.rpc('diagnostic_capture',{},timeout=60)
    if not same_origin(seed,data['url']):raise RuntimeError('Off-source document; capture refused')
    if expected is not None and canonical(data['url'])!=canonical(expected):
        raise DestinationMismatch(f'Expected {expected}; actual {data["url"]}; no snapshot written')
    statuses=[r for r in data.get('resources',[]) if r.get('responseStatus')==429]
    if statuses:
        dump(folder/'rate_limit.json',statuses)
        for r in statuses:
            if same_origin(seed,r['url']):guard.response(r['url'],429,{})
        raise RuntimeError('HTTP 429 observed; stop this source and respect cooldown')
    html=data.pop('html');text(folder/'page_000.html',html)
    data['navigation_candidates']=candidates(data)
    dump(folder/'dom_000.json',data)
    dump(folder/'snapshots.json',[{'snapshot':0,'url':data['url'],'images':len(data['images']),'links':len(data['links'])}])
    dump(folder/'navigation_candidates.json',data['navigation_candidates'])
    dump(folder/'image_inventory.json',data['images'])
    dump(folder/'resource_timing.json',data['resources'])
    log(f'  CAPTURED ONCE: {data["title"]} | {len(data["images"])} image elements | {len(data["links"])} links | {len(data["controls"])} controls')
    return data

class DestinationMismatch(RuntimeError):
    pass

def open_pdf_direct(url):
    # The normal archiver launcher deliberately opens a nonce-tagged blank
    # wake tab. A PDF has no bridge session to consume that wake tab. Reuse
    # the existing Chrome executable/profile selection, but replace the
    # wake argument with the actual PDF URL before spawning Chrome.
    from reusable.normal_browser_launch import launch_normal_chrome
    actual=[]
    def spawn(command, **options):
        command=list(command)
        if not command or not (command[-1].startswith('about:blank#comicarchiver-') or command[-1]==url):
            raise RuntimeError('Unexpected Chrome launch command; PDF not launched')
        command[-1]=url
        actual.extend(command)
        return subprocess.Popen(command, **options)
    launch_normal_chrome(url,popen=spawn)
    if not actual or actual[-1]!=url:
        raise RuntimeError('PDF launch was not dispatched')
    return actual

def pdf_diagnostic(url,folder):
    folder.mkdir(parents=True,exist_ok=True)
    while True:
        open_pdf_direct(url)
        log('PDF: sent the exact URL to normal Chrome (no blank wake tab).')
        log('Expected: '+url)
        choice=input('Confirm the PDF actually opened: ENTER=yes; r=reopen; s=skip: ').strip().lower()
        if choice=='r':continue
        if choice=='s':
            dump(folder/'pdf_metadata.json',{'url':url,'status':'skipped_unverified'})
            raise RuntimeError('PDF opening not confirmed; skipped by operator')
        if not choice:break
    name=input('Optional: paste the saved local PDF path; ENTER to record URL only: ').strip().strip('"')
    meta={'url':url,'transport':'normal Chrome native PDF viewer','opening_confirmation':'operator_confirmed','local_pdf_provided':bool(name)}
    if name:
        try:
            from pypdf import PdfReader
            p=Path(name);reader=PdfReader(p);meta.update(bytes=p.stat().st_size,encrypted=reader.is_encrypted)
            if not reader.is_encrypted:
                meta['page_count']=len(reader.pages);meta['document_metadata']={str(k):str(v) for k,v in (reader.metadata or {}).items()}
                meta['pages']=[{'page':i+1,'width':float(pg.mediabox.width),'height':float(pg.mediabox.height)} for i,pg in enumerate(reader.pages)]
        except Exception as exc:meta['error']=str(exc);log('PDF metadata unavailable: '+str(exc))
    dump(folder/'pdf_metadata.json',meta)

def run_site(args,seed,folder,guard):
    if urlsplit(seed).path.lower().endswith('.pdf'):
        guard.before(seed,operation='diagnostic PDF')
        pdf_diagnostic(seed,folder/'pdf');return
    if urlsplit(seed).scheme!='https':raise RuntimeError('Current ComicArchiver bridge supports HTTPS source navigation only')
    from reusable.browser_bridge import LocalBridge, BridgeContext, BRIDGE_PORT, BrowserBridgeError
    from reusable.normal_browser_launch import launch_normal_chrome
    guard.before(seed,operation='diagnostic seed')
    bridge=LocalBridge(seed,reader_selectors=(),image_attributes=('src','data-src','data-original'),port=int(os.environ.get('COMIC_ARCHIVER_BRIDGE_PORT') or BRIDGE_PORT),initial_chapter_url=seed,require_managed_tab=True)
    bridge.require_startup_refresh=True
    bridge.start();ctx=BridgeContext(bridge,(),('src','data-src','data-original'))
    try:
        kwargs={'startup_nonce':bridge.startup_nonce} if 'startup_nonce' in inspect.signature(launch_normal_chrome).parameters else {}
        launch_normal_chrome(seed,**kwargs)
        while not bridge.ready.is_set():
            try:bridge.wait_paired(timeout_seconds=45)
            except BrowserBridgeError as exc:
                log(str(exc));log('Check Chrome, approve site access and reload the existing Comic Bridge if needed.')
                if input('ENTER to continue waiting; s to skip this source: ').strip().lower()=='s':raise RuntimeError('Skipped by operator before pairing')
        log('TRANSPORT: ComicArchiver extension, managed tab '+str(bridge.tab_id))
        queue=[seed];captured=set();counter=0;automatic=0
        while queue:
            target=queue.pop(0)
            if canonical(target) in captured:continue
            if counter:
                guard.before(target,operation='diagnostic navigation')
                navigation_verified=False
                while True:
                    try:
                        receipt=bridge.rpc('navigate',{'url':target},timeout=100)
                        if receipt.get('tab_id')!=bridge.tab_id or canonical(receipt.get('url') or '')!=canonical(target):
                            raise DestinationMismatch('Navigation receipt does not identify requested document')
                        navigation_verified=True
                        break
                    except (BrowserBridgeError,DestinationMismatch) as exc:
                        log('Navigation not verified: '+str(exc))
                        if input('Inspect the managed Chrome tab; ENTER to retry; s to skip visit: ').strip().lower()=='s':break
                if not navigation_verified:continue
            time.sleep(1);counter+=1
            log(f'  VISIT {counter}: {target}')
            while True:
                try:
                    data=capture(bridge,folder/f'visit_{counter:03}',seed,guard,args.scroll_steps,expected=target)
                    break
                except DestinationMismatch as exc:
                    log('DESTINATION NOT VERIFIED: '+str(exc))
                    log('Open the exact requested URL in the SAME managed Chrome tab.')
                    if input('ENTER to check again; s to skip this visit: ').strip().lower()=='s':
                        data=None;break
            if data is None:
                if counter==1:raise RuntimeError('Seed destination not verified; skipped by operator')
                continue
            captured.add(canonical(data['url']));captured.add(canonical(target))
            for candidate in auto_candidates(data,seed):
                if automatic>=args.samples:break
                if canonical(candidate) not in captured and candidate not in queue:
                    queue.append(candidate);automatic+=1
        if args.manual_capture and not args.no_manual:
            log('Open chapter dropdown, catalog or next chapter in the SAME managed browser tab.')
            while True:
                choice=input('ENTER=capture current state; n=next URL; q=quit: ').strip().lower()
                if choice=='n':break
                if choice=='q':raise KeyboardInterrupt
                if choice:continue
                counter+=1;capture(bridge,folder/f'manual_{counter:03}',seed,guard,0)
    finally:ctx.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--urls',type=Path,default=HERE/'diagnostic_urls.txt')
    parser.add_argument('--output',type=Path,default=ROOT/'diagnostics')
    parser.add_argument('--samples',type=int,default=0,help='optional additional distinct navigation pages per seed')
    parser.add_argument('--scroll-steps',type=int,default=0,help='optional bounded scrolling before one snapshot; zero means no scrolling')
    parser.add_argument('--manual-capture',action='store_true',help='opt in to extra interactive DOM captures; verification pauses always enabled')
    parser.add_argument('--no-manual',action='store_true',help='skip optional manual snapshots (verification pauses remain)')
    args=parser.parse_args()
    if args.samples<0 or args.scroll_steps<0:parser.error('counts must be nonnegative')
    if not args.urls.exists() and args.urls==HERE/'diagnostic_urls.txt':
        args.urls.write_bytes((HERE/'diagnostic_urls.txt.example').read_bytes())
    urls=read_urls(args.urls)
    if not urls:parser.error('URL list empty')
    prepare_extension(urls)
    from reusable.source_session import SourceRequestGuard
    guard=SourceRequestGuard(args.output/'_browser_state',min_interval_seconds=2.0,emit=lambda event,**kw:log(f'{event}: {kw}'))
    run=args.output/datetime.now().strftime('source_probe_%Y%m%d_%H%M%S_%f');run.mkdir(parents=True)
    summary=[]
    try:
        for i,url in enumerate(urls,1):
            folder=run/f'{i:02}_{re.sub(r"[^a-zA-Z0-9.-]","_",urlsplit(url).hostname)}';folder.mkdir()
            log(f'\n[{i}/{len(urls)}] {url}')
            row={'seed':url,'folder':folder.name,'started':now(),'status':'running'};summary.append(row);dump(run/'summary.json',summary)
            try:run_site(args,url,folder,guard);row['status']='finished'
            except KeyboardInterrupt:row['status']='interrupted';raise
            except Exception as e:row.update(status='error_or_skipped',error=str(e));text(folder/'error.txt',traceback.format_exc());log('STOPPED THIS SOURCE: '+str(e))
            finally:row['finished']=now();dump(run/'summary.json',summary)
    except KeyboardInterrupt:log('Stopped by operator; completed snapshots retained.')
    finally:
        archive=run.with_suffix('.zip')
        with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
            for p in sorted(run.rglob('*')):
                if p.is_file():z.write(p,p.relative_to(run))
        log(f'\nZIP: {archive}\nReview HTML and DOM for personal information before sharing.')
    return 0

if __name__=='__main__':raise SystemExit(main())
