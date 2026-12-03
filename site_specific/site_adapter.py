"""Four Toonz manhwa, independent resumable jobs and native reader slots."""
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
import contextlib
import json
import os
import re
import sqlite3
import sys
import time
from decimal import Decimal
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit
from bs4 import BeautifulSoup

_SERIES = {
    'where-tangents-meet': ('Where Tangents Meet', '1'),
    'spirit-fingers': ('Spirit Fingers', '1'),
    'dead-days': ('Dead Days', '1'),
    'super-secret': ('Super Secret', '0'),
}
_QUEUE_ENV = 'COMIC_ARCHIVER_QUEUE_ITEM'
_ROOT_PATH = Path(__file__).resolve().parents[1]
_SELECTED = os.environ.get(_QUEUE_ENV) or next(iter(_SERIES))
TITLE, _START = _SERIES[_SELECTED]
SERIES_SLUG_HINT = _SELECTED
SOURCE_NAME = 'toonz-' + _SELECTED
BASE = 'https://toonz.to/manhwa/' + _SELECTED
DEFAULT_START_URL = BASE + '/chapter/' + _START
SOURCE_BROWSER_TRANSPORT = 'extension'
STATE_STORAGE_MODE = 'scoped'
TITLE_ADAPTER_VERSION = 'toonz-four-native-reader-v1'
ALLOWED_HOSTS = ('toonz.to',)
BRIDGE_IMAGE_HOSTS = ()
EXTENSION_MATCHES = tuple('https://toonz.to/manhwa/'+k+'/chapter/*' for k in _SERIES)
ROOT = 'main div.fixed.inset-0.overflow-y-auto.bg-black'
READER_SELECTORS = (ROOT,)
TITLE_SELECTORS = ('main h1','title')
CHAPTER_LIST_SELECTORS = CHAPTER_MENU_SELECTORS = ()
NEXT_NAV_SELECTORS = ('a[aria-label="Next chapter"]',)
PREV_NAV_SELECTORS = ('a[aria-label="Previous chapter"]',)
PAGE_TOTAL_SELECTORS = (ROOT+' [data-page-index]', ROOT+' span.tabular-nums')
IMAGE_ATTRIBUTES = ('src',)
IMAGE_PLACEHOLDER_URL_MARKERS = ('data:image/',)
SOURCE_CONFIRMED_MISSING_PANELS = {}
CHAPTER_DOWNLOAD_TRANSPORT = 'ordered-dom'

# Scoped local completion trust: no GitHub/Cloudflare/browser requests, no
# writes or global run.py changes. Only the parent of this exact four-comic
# queue filters entries. Child, explicit maintenance and future adapters do not.
def _last_completion(path):
    with path.open('rb') as f:
        f.seek(0,2); end=f.tell(); f.seek(max(0,end-512*1024)); raw=f.read()
    for line in reversed(raw.splitlines()):
        try: obj=json.loads(line)
        except (ValueError,UnicodeError): continue
        if not isinstance(obj,dict): continue
        if obj.get('event') in ('RUN_COMPLETE','RUN_PAUSED','QUEUE_SOURCE_GAPS_DEFERRED','SOURCE_BROWSER_UNEXPECTEDLY_CLOSED'):
            return obj if obj.get('event')=='RUN_COMPLETE' else {}
    return {}


def _local_verified(key, registry, root=_ROOT_PATH):
    try:
        origin=registry['worker_url'].rstrip('/')
        if not re.fullmatch(r'https://open-reader\.[A-Za-z0-9-]+\.workers\.dev',origin): return False
        comic=registry['comics'][key]
        if not isinstance(comic,dict): return False
        ids={str(c['id']) for c in comic['chapters']}
        d=root/'.archiver_state'/'sites'/('toonz-'+key)
        event=_last_completion(d/'events.jsonl')
        if not (event.get('all_published') is True and event.get('reader_mode')=='shared-worker' and str(event.get('reader_url','')).rstrip('/')==origin): return False
        dbpath=d/'state.sqlite'
        if not dbpath.is_file(): return False
        with contextlib.closing(sqlite3.connect(dbpath.resolve().as_uri()+'?mode=ro',uri=True,timeout=1)) as db:
            opts=dict(db.execute("SELECT key,value FROM options WHERE key IN ('series_slug','chapter_catalog_complete','chapter_catalog_total')"))
            opts={k:json.loads(v) for k,v in opts.items()}
            rows=db.execute('SELECT chapter_id,url,status,published_url,repository,commit_sha FROM chapters').fetchall()
        if (not rows or opts.get('series_slug')!=key or opts.get('chapter_catalog_complete') is not True or
            opts.get('chapter_catalog_total')!=len(rows) or event.get('chapters')!=len(rows) or ids!={str(r[0]) for r in rows}): return False
        prefix='https://toonz.to/manhwa/'+key+'/chapter/'
        return all(status=='PUBLISHED_VERIFIED' and repo and sha and
                   str(url).startswith(prefix) and re.fullmatch(r'\d+(?:\.\d+)?/?',str(url)[len(prefix):]) and
                   published==origin+'/comics/'+key+'/?chapter='+quote(str(cid),safe='')
                   for cid,url,status,published,repo,sha in rows)
    except (OSError,sqlite3.Error,ValueError,TypeError,KeyError,AttributeError): return False


def _pending_queue(root=_ROOT_PATH):
    try: registry=json.loads((root/'.archiver_state'/'open_reader_registry.json').read_text(encoding='utf-8'))
    except (OSError,ValueError): registry={}
    pending=[]
    for key,(title,_) in _SERIES.items():
        if _local_verified(key,registry,root):
            print(f'TOONZ_FOUR_QUEUE_SKIP_VERIFIED {title}: trusted local final publication receipt; zero remote rechecks',flush=True)
        else: pending.append((key,title))
    return tuple(pending)


SERIES_QUEUE = tuple((key,title) for key,(title,_) in _SERIES.items())
if (not os.environ.get(_QUEUE_ENV) and Path(sys.argv[0]).name.lower()=='run.py' and
        set(sys.argv[1:]).issubset({'--queue','--authorized','--no-shutdown','--shutdown-on-complete'})):
    SERIES_QUEUE=_pending_queue()
    if not SERIES_QUEUE:
        # run.py otherwise treats an empty queue as a single-comic run.
        print('TOONZ_FOUR_QUEUE_COMPLETE: all four locally verified; no browser, API calls, deployment or shutdown.',flush=True)
        raise SystemExit(0)


def _number(value):
    text=str(value or '0') if value==0 else str(value or '')
    if not re.fullmatch(r'\d+(?:\.\d+)?',text): return None
    return format(Decimal(text).normalize(),'f')


def _chapter_url(raw):
    try: u=urlsplit(urljoin(BASE+'/',str(raw or '')))
    except ValueError: return None
    if (u.scheme,u.netloc)!=('https','toonz.to') or u.query: return None
    m=re.fullmatch(re.escape(urlsplit(BASE).path)+r'/chapter/(\d+(?:\.\d+)?)/?',u.path)
    return BASE+'/chapter/'+m[1] if m else None


def chapter_identity(anchor,url,label):
    u=_chapter_url(url)
    return _number(u.rsplit('/',1)[-1]) if u else None


def series_slug_from_url(url): return SERIES_SLUG_HINT if _chapter_url(url) else None


def _text(v):
    return ' '.join(str(v or '').translate(dict.fromkeys(map(ord,'\u200b\u200c\u200d\u200e\u200f\ufeff'))).split())


def _label(n,title=None):
    t=_text(title)
    return 'Ch. '+n+(': '+t if t else '')


def _parse_label(t):
    m=re.match(r'^(?:ch(?:apter)?\.?\s*)?(\d+(?:\.\d+)?)(?=$|[\s:–—-])\s*[:–—-]?\s*(.*)$',_text(t),re.I)
    return (_number(m[1]),_text(m[2])) if m else (None,'')


def _canonical(s):
    el=s.select_one('link[rel="canonical"]')
    return _chapter_url(el.get('href')) if el else None


def title_from_html(s):
    if s.select_one(ROOT) and (_canonical(s) or s.select_one(ROOT+' a[href="'+urlsplit(BASE).path+'"]')): return TITLE
    return None


def _document(raw,url):
    s=BeautifulSoup(raw,'html.parser') if isinstance(raw,str) else raw
    u=_chapter_url(url)
    roots=s.select(ROOT)
    canonical=s.select_one('link[rel="canonical"]')
    if not u or len(roots)!=1 or (canonical and canonical.get('href') and _canonical(s)!=u):
        raise RuntimeError('Toonz reader route/root not ready: '+str(url))
    # Do not depend on an exact spelling of the optional reader heading.
    return s,u,roots[0]


def _walk(x):
    if isinstance(x,dict):
        yield x
        for v in x.values(): yield from _walk(v)
    elif isinstance(x,list):
        for v in x: yield from _walk(v)


def _flight(s):
    chunks=[]
    for script in s.select('script'):
        raw=(script.string or '').strip().rstrip(';').strip()
        if not raw.startswith('self.__next_f.push(') or not raw.endswith(')'): continue
        try:
            packet=json.loads(raw[len('self.__next_f.push('):-1])
            if packet[0]==1 and isinstance(packet[1],str): chunks.append(packet[1])
        except (ValueError,TypeError,IndexError): continue
    for line in ''.join(chunks).splitlines():
        _,sep,data=line.partition(':')
        if not sep: continue
        try: yield from _walk(json.loads(data))
        except (ValueError,TypeError): continue


def _reader_records(s,u):
    n=chapter_identity(None,u,'')
    objects=list(_flight(s)); parents=[]
    for x in objects:
        c=x.get('comic'); ch=x.get('chapter')
        if isinstance(c,dict) and c.get('slug')==_SELECTED and isinstance(ch,dict) and _number(ch.get('chapterNumber'))==n:
            parents.append(x)
    return objects,parents


def _row_url(rec):
    n=_number(rec.get('chapterNumber'))
    if n is None: return None,None
    slug=str(rec.get('slug') or '')
    m=re.fullmatch(r'chapter-(\d+(?:\.\d+)?)',slug)
    return n,BASE+'/chapter/'+(m[1] if m and _number(m[1])==n else n)


def _chapter_info(raw,url):
    s,u,root=_document(raw,url); n=chapter_identity(None,u,'')
    objects,parents=_reader_records(s,u)
    rows={}; by_id={}; counts=[]; subtitle=''; neighbors={}
    def add(rec):
        if not isinstance(rec,dict): return
        k,route=_row_url(rec)
        if k is None: return
        t=_text(rec.get('title'))
        if k not in rows or (t and rows[k][0]==_label(k)):
            rows[k]=(_label(k,t),route)
        if rec.get('id') is not None: by_id[str(rec['id'])]=k
    for p in parents:
        ch=p['chapter']; add(ch)
        subtitle=subtitle or _text(ch.get('title'))
        for rec in p.get('allChapters') or []: add(rec)
        for direction,field in [('Previous','prevChapter'),('Next','nextChapter')]:
            if field not in p: continue
            rec=p[field]
            if rec is None: neighbors.setdefault(direction,None)
            elif isinstance(rec,dict):
                add(rec); _,route=_row_url(rec)
                if route: neighbors[direction]=route
    for obj in objects:
        if obj.get('comicSlug')!=_SELECTED: continue
        if type(obj.get('chapterCount')) is int and obj['chapterCount']>0: counts.append(obj['chapterCount'])
        for rec in obj.get('initialChapters') or []: add(rec)
    # Some Flight catalogs refer to their first/latest record rather than
    # embedding it. Resolve only same-series native objects, when available.
    for obj in objects:
        if obj.get('slug')==_SELECTED and isinstance(obj.get('first'),dict): add(obj['first'])
        if obj.get('slug')==_SELECTED and isinstance(obj.get('latest'),dict): add(obj['latest'])
    menus=[]
    for menu in root.select('select[aria-label="Chapter"]'):
        keys=set()
        for opt in menu.select('option'):
            value=_text(opt.get('value')); shown=_text(opt.get_text(' ',strip=True))
            parsed,t=_parse_label(shown)
            k=by_id.get(value) or parsed
            route=_chapter_url(value) if '/chapter/' in value else None
            if route: k=chapter_identity(None,route,'')
            if k is None: continue # metadata placeholders/unknown labels are optional
            if k in rows: route=rows[k][1]
            route=route or BASE+'/chapter/'+k
            if k not in rows or (t and parsed==k and rows[k][0]==_label(k)):
                rows[k]=(_label(k,t if parsed==k else ''),route)
            if k==n and parsed==n and t: subtitle=subtitle or t
            keys.add(k)
        if keys: menus.append(keys)
    # Native chapter header or OG title is a best-effort subtitle, not a gate.
    if not subtitle:
        og=s.select_one('meta[property="og:title"]')
        if og:
            k,t=_parse_label(re.split(r'\s+[–—]\s+',og.get('content',''),maxsplit=1)[0])
            if k==n: subtitle=t
    if not subtitle and n in rows and rows[n][0]!=_label(n):
        subtitle=rows[n][0].partition(': ')[2]
    rows[n]=(_label(n,subtitle),u)
    # Native Next/Previous links outrank optional serialized metadata.
    for direction in ('Previous','Next'):
        label=direction+' chapter'
        links={v for a in root.select(f'a[aria-label="{label}"]') if (v:=_chapter_url(a.get('href')))}
        if len(links)>1: raise RuntimeError('Conflicting native '+label+' links')
        if links: neighbors[direction]=next(iter(links))
        elif root.select_one(f'button[aria-label="{label}"][disabled]'):
            neighbors.setdefault(direction,None)
    seo=s.select_one('meta[name="description"]')
    m=re.search(r'\b(\d+)\s+chapters\b',seo.get('content','') if seo else '',re.I)
    advertised=max(counts) if counts else int(m[1]) if m else None
    # Native list can be partial even when fully hydrated; no subtitle or
    # duplicate-menu formatting requirement. Fast path requires count and
    # agreement with adjacent native links; otherwise walk actual neighbors.
    ordered=sorted(rows,key=Decimal)
    full=bool(advertised and len(ordered)>=advertised and len(ordered)>1 and
              (any(set(ordered).issubset(menu) for menu in menus) or any(c==len(ordered) for c in counts)))
    if full:
        i=ordered.index(n)
        for direction,expected in [('Previous',ordered[i-1] if i else None),('Next',ordered[i+1] if i+1<len(ordered) else None)]:
            if direction in neighbors:
                observed=chapter_identity(None,neighbors[direction],'') if neighbors[direction] else None
                if observed!=expected: full=False
    return {'url':u,'number':n,'label':rows[n][0],'rows':rows,'neighbors':neighbors,'advertised':advertised,'full':full}


def _quiet(fn,page):
    last=None
    for delay in (0,2,10):
        if delay: time.sleep(delay)
        try:
            raw=page.content(); return fn(raw,page.url)
        except (RuntimeError,ValueError,ArithmeticError) as e: last=e
    raise last


def custom_chapters(raw_html,page_url,chapter_class):
    info=_chapter_info(raw_html,page_url)
    # Only return an independently credible full list, never the single
    # provisional dropdown. Browser fallback proves native endpoints.
    if not info['full']: return None
    return [chapter_class(k,*info['rows'][k]) for k in sorted(info['rows'],key=Decimal)]


def _info_ready(raw,url):
    info=_chapter_info(raw,url)
    if not info['full'] and any(d not in info['neighbors'] for d in ('Previous','Next')):
        raise RuntimeError('Native Toonz chapter navigation not ready')
    return info


def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    page=context.pages[0] if context.pages else context.new_page()
    try: initial=_info_ready(seed_html,seed_url)
    except (RuntimeError,ValueError,ArithmeticError): initial=_quiet(_info_ready,page)
    if not initial['full']:
        # Give client hydration a short quiet opportunity to populate the
        # dropdown; an actually partial menu is not a metadata failure.
        time.sleep(2)
        try:
            newer=_info_ready(page.content(),page.url)
            if newer['url']==initial['url']: initial=newer
        except (RuntimeError,ValueError,ArithmeticError): pass
    # Fast path if the complete native menu is already present; validate
    # first/last boundaries via their actual routes, not guessed counts.
    if initial['full']:
        ordered=sorted(initial['rows'],key=Decimal); rows=dict(initial['rows']); valid=True
        for k,direction in ((ordered[0],'Previous'),(ordered[-1],'Next')):
            route=rows[k][1]
            if _chapter_url(page.url)!=route: visit(page,route)
            info=_quiet(_info_ready,page)
            if info['url']!=route or direction not in info['neighbors'] or info['neighbors'][direction] is not None:
                valid=False; break
            if info['label']!=_label(k): rows[k]=(info['label'],route)
        if valid:
            print(f'NATIVE_TOONZ_MENU_COMPLETE series={_SELECTED} chapters={len(rows)}',flush=True)
            return [chapter_class(k,*rows[k]) for k in ordered]
        if _chapter_url(page.url)!=initial['url']: visit(page,initial['url'])
        initial=_quiet(_info_ready,page)
    print(f'NATIVE_TOONZ_PARTIAL_MENU series={_SELECTED} advertised={initial["advertised"]}; following native chapter links, no image acquisition',flush=True)
    known={initial['number']:(initial['label'],initial['url'])}
    for direction,sign in (('Previous',-1),('Next',1)):
        cur=initial
        while True:
            if direction not in cur['neighbors']: raise RuntimeError('Native '+direction+' chapter control not ready')
            nxt=cur['neighbors'][direction]
            if nxt is None: break
            k=chapter_identity(None,nxt,'')
            if k in known or (Decimal(k)-Decimal(cur['number']))*sign<=0:
                raise RuntimeError('Native Toonz navigation loop or order conflict: '+str(nxt))
            if len(known)>=1000: raise RuntimeError('Native Toonz catalog exceeds existing 1000-chapter discovery limit')
            visit(page,nxt); info=_quiet(_info_ready,page)
            if info['url']!=nxt or info['number']!=k: raise RuntimeError('Native chapter navigation redirected')
            label=info['label']
            if label==_label(k) and k in initial['rows']: label=initial['rows'][k][0]
            known[k]=(label,nxt);cur=info
            print(f'NATIVE_TOONZ_DISCOVERED series={_SELECTED} chapter={k} discovered={len(known)} title={label}',flush=True)
        # The next traversal uses the saved original seed's native next URL.
    if initial['advertised'] and len(known)!=initial['advertised']:
        print(f'NATIVE_TOONZ_CATALOG_COUNT_NOTE native_chain={len(known)} advertised={initial["advertised"]}; trusted explicit native endpoints',flush=True)
    return [chapter_class(k,*known[k]) for k in sorted(known,key=Decimal)]


def title_catalog_url(saved_url):
    # Actual chapter titles are acquired from each visited reader. Do not
    # issue a separate metadata GET to a known-partial chapter menu.
    return ''


def chapter_title_from_html(s,fallback):
    try:
        u=_canonical(s)
        if not u: return fallback
        info=_chapter_info(s,u)
        return info['label'] if info['label']!=_label(info['number']) else fallback
    except Exception: return fallback # optional subtitle never interrupts acquisition


def _state(raw,url,expected=None):
    s,u,root=_document(raw,url)
    if expected and u!=_chapter_url(expected): raise RuntimeError('Wrong Toonz chapter')
    # Scroll mode: the supplied Super Secret snapshot has seven stable
    # data-page-index wrappers, although only five IMG nodes are mounted.
    wrappers=root.select('[data-page-index]')
    if wrappers:
        indices=[w.get('data-page-index') for w in wrappers]
        if indices!=[str(i) for i in range(len(wrappers))] or len(wrappers)>2000:
            raise RuntimeError('Native scroll-page slots are incomplete or unordered')
        for i,w in enumerate(wrappers,1):
            imgs=w.select(':scope > img[data-dimmable]')
            if len(imgs)>1 or (imgs and re.fullmatch(r'Page \d+',str(imgs[0].get('alt',''))) and imgs[0]['alt']!=f'Page {i}'):
                raise RuntimeError('Native scroll-page image identity mismatch')
        # Cross-check explicit image array length when the reader has it.
        _,parents=_reader_records(s,u)
        totals={len(p['chapter']['images']) for p in parents if isinstance(p['chapter'].get('images'),list) and p['chapter']['images']}
        if totals and totals!={len(wrappers)}: raise RuntimeError('Native reader wrappers disagree with image count')
        return 'strip',None,len(wrappers)
    counters=set()
    for span in root.select('span.tabular-nums'):
        m=re.fullmatch(r'(\d+)\s*/\s*(\d+)',_text(span.get_text(' ',strip=True)))
        if m: counters.add(tuple(map(int,m.groups())))
    if len(counters)!=1: raise RuntimeError('Native reader page slots or counters not ready')
    current,total=next(iter(counters))
    if not 1<=current<=total<=2000: raise RuntimeError('Invalid native page counter')
    return 'page',current,total


_MODES={}

def after_chapter_visit(page,page_url):
    mode,_,total=_quiet(lambda raw,url:_state(raw,url,page_url),page)
    _MODES[page_url]=mode
    print(f'NATIVE_TOONZ_READER_READY series={_SELECTED} mode={mode} pages={total}',flush=True)


def script_download_expected(raw_html,page_url):
    _,_,total=_state(raw_html,page_url)
    u=_chapter_url(page_url)
    return [(str(i),u+'#reader-page-'+str(i)) for i in range(1,total+1)]


def _click_page(page,direction):
    label=direction+' page'
    selectors=[ROOT+f' button.fixed[aria-label="{label}"]',
               ROOT+f' .cursor-pointer button:not(.fixed)[aria-label="{label}"]',
               ROOT+f' footer button[aria-label="{label}"]']
    for selector in selectors:
        try: return page.context.bridge.rpc('catalog_button',{'url':page.url,'selector':selector},timeout=35)
        except RuntimeError as e:
            if 'Expected exactly one enabled catalog button; found 0' not in str(e): raise
    raise RuntimeError('Native '+label+' button is not visible/enabled')


def prepare_ordered_dom_slot(page,chapter_url,ordinal):
    # Generic ordered-DOM positioning already scrolls the exact native slot
    # wrapper into view, even before its child IMG mounts. No extra polls for
    # every strip page. Paginated mode uses the native page buttons instead.
    if _MODES.get(chapter_url)=='strip': return
    mode,current,total=_state(page.content(),page.url,chapter_url)
    if mode=='strip': return
    if not 1<=ordinal<=total: raise RuntimeError('Page ordinal outside native count')
    while current!=ordinal:
        step=1 if ordinal>current else -1; want=current+step
        _click_page(page,'Next' if step==1 else 'Previous')
        deadline=time.monotonic()+20
        while True:
            try: newmode,index,count=_state(page.content(),page.url,chapter_url)
            except RuntimeError: newmode,index,count=None,None,None
            if newmode=='page' and count==total and index==want: current=index; break
            if newmode and (newmode!='page' or count!=total): raise RuntimeError('Native reader mode/count changed')
            if time.monotonic()>=deadline: raise RuntimeError('Native page control did not reach '+str(want))
            time.sleep(.25)


# Identical script and reader scope for all four queue children. No source
# title or chapter count is hardcoded in the plan; wrapper/counter identity
# is separately proven by Python before any image transfer.
CHAPTER_DOWNLOAD_JS=r"""(() => {
 const url=document.querySelector('link[rel="canonical"]')?.href||location.href;
 const empty=()=>({url,items:[],loaded:0,total:0});
 if(!/^https:\/\/toonz\.to\/manhwa\/(where-tangents-meet|spirit-fingers|dead-days|super-secret)\/chapter\/\d+(?:\.\d+)?$/.test(url)) return empty();
 const roots=document.querySelectorAll('main div.fixed.inset-0.overflow-y-auto.bg-black');
 if(roots.length!==1) return empty();
 const root=roots[0], wrappers=[...root.querySelectorAll('[data-page-index]')];
 let total=0,strip=wrappers.length>0;
 if(strip){
   if(wrappers.some((w,i)=>w.getAttribute('data-page-index')!==String(i))) return empty();
   total=wrappers.length;
 } else {
   const counters=new Set([...root.querySelectorAll('span.tabular-nums')].map(el=>el.textContent.trim().match(/^(\d+)\s*\/\s*(\d+)$/)).filter(Boolean).map(m=>Number(m[1])+'/'+Number(m[2])));
   if(counters.size!==1) return empty();
   const [cur,count]=[...counters][0].split('/').map(Number);
   if(!Number.isInteger(cur)||cur<1||cur>count) return empty();
   total=count;
 }
 if(!Number.isInteger(total)||total<1||total>2000) return empty();
 const items=Array.from({length:total},(_,i)=>{const key=String(i+1);return {key,order:i+1,url:url+'#reader-page-'+key,filename:key.padStart(4,'0')+'.png',selector:strip?'[data-page-index="'+i+'"] > img[data-dimmable]':'img[data-dimmable][alt="Page '+key+'"]'};});
 const loaded=items.filter(x=>{const im=root.querySelector(x.selector);return im?.complete&&im.naturalWidth>0&&im.naturalHeight>0&&!im.currentSrc.startsWith('data:');}).length;
 return {url,items,loaded,total};
})()"""
