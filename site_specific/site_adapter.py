"""MangaDex native UUID catalog and browser-rendered ordered images."""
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

import base64
import threading
from pathlib import Path
import requests
import re
import time
from decimal import Decimal
from urllib.parse import urlsplit
from bs4 import BeautifulSoup

TITLE = 'Onanie Master Kurosawa'
SERIES_SLUG_HINT = 'onani-master-kurosawa'
SOURCE_NAME = 'mangadex-onani-master-kurosawa'
TITLE_ADAPTER_VERSION = 'mangadex-native-catalog-api-blob-v2'
BASE = 'https://mangadex.org'
MANGA_ID = '7b88e8d3-d2a9-4fe8-be55-44ccfbd8f700'
DEFAULT_START_URL = BASE + '/chapter/2edfaf65-6dde-4066-a766-6af0c98d2bd3'
SOURCE_BROWSER_TRANSPORT = 'extension'
STATE_STORAGE_MODE = 'scoped'
ALLOWED_HOSTS = ('mangadex.org',)
EXTENSION_MATCHES = (BASE + '/chapter/*',)
BRIDGE_IMAGE_HOSTS = ('api.mangadex.org', 'uploads.mangadex.org', '*.mangadex.network')
ROOT = '.md--reader-pages'
READER_SELECTORS = (ROOT,)
TITLE_SELECTORS = ('.reader--header-manga',)
PAGE_TOTAL_SELECTORS = ('.reader--meta.page',)
CHAPTER_LIST_SELECTORS = CHAPTER_MENU_SELECTORS = ()
NEXT_NAV_SELECTORS = PREV_NAV_SELECTORS = ()
IMAGE_ATTRIBUTES = ('src',)
IMAGE_PLACEHOLDER_URL_MARKERS = ('data:image/',)
SOURCE_CONFIRMED_MISSING_PANELS = {}
# Restore the previously working MangaDex API-manifest/decoded-blob path.
# Do not use the ordered DOM plan as a UI action; no layout switch required.
CHAPTER_DOWNLOAD_JS = None
# Verified UUIDs from the supplied native dropdown; baseline only, never
# derive UUIDs from chapter numbers. The current native menu must prove them.
_CAPTURED = {'1': '2edfaf65-6dde-4066-a766-6af0c98d2bd3', '2': '2decfae7-0445-4b05-8d0c-37ba12e59247', '3': 'c0e4353b-e45a-4083-af91-e56cb88c8e79', '4': '1af5c54e-12c6-4420-b461-f153e7b2effe', '5': 'ddfe64de-d8c3-4db6-b8c5-dc4c5ba9b53f', '6': '88d779e8-79a1-40cc-b08b-99f5da38f6c5', '7': 'eced8b28-347b-4801-9e88-10956f862074', '8': '501519b6-110b-46c8-8f4c-fd11b9546027', '9': '61c7b339-0955-47c0-b657-9951a8d7ac49', '10': '6d4bdb6b-eb46-4119-b4c2-9f9517e34695', '11': '822d55f2-77a0-49db-8bb5-7240d3cfc6d8', '12': '525aae44-66f7-4415-964b-9e844356ba00', '13': '34e162f7-2f20-4d0b-a51a-27de5ee717e7', '14': '6eab44bd-f22e-4887-a8ca-8cc00ff2cfe0', '15': 'c1c4e1e3-a818-4641-af68-d337d10194a5', '16': '1eb2690f-5642-43c2-87dc-b6727fb5954c', '17': '0bfe060f-65f8-44e1-ac6f-46fadf7f36a4', '18': 'd2555e58-a0f5-4c48-950a-11818a762b58', '19': '90a6acff-c4c9-4113-ab86-319f51ae01f9', '20': '8f8f3531-9bee-4660-8d43-4a75c2ce434a', '21': '6e9a2ce9-9f4d-4359-bc3e-be06d31744a2', '22': 'cace368f-5160-47c2-82c5-010e83fe4ec9', '23': 'b605b390-9eb3-4c07-9922-b979d509cdb6', '24': 'e526719e-5dd1-4487-98a7-19a48ed61b4b', '25': 'b4335c15-cb1e-4ab4-a4f3-9c5a28d3fb05', '26': '2fef1ba3-507e-48a6-8ac5-5501b970071b', '27': 'dc58b990-3d84-4060-81c9-d0303a67a293', '28': '856bf7eb-e6b6-4a5c-99dc-818b6d9c3b9d', '29': '25cd6c7f-005b-4950-ba9e-2a98a45222e2', '30': 'cece459d-871a-4ec5-acfd-d954afea2615', '31': 'f95b6e30-00d0-4895-91a3-18fca1eb90be', '31.5': 'e0d6db13-51fe-4f10-8070-55fe46d2137b', '31.6': 'b58f8633-0cb8-4088-905f-1217ff77c298'}
_KNOWN = {v:k for k,v in _CAPTURED.items()}
_UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
_CHAPTER = re.compile(r'/chapter/('+_UUID+r')(?:/[1-9]\d*)?/?')
_NUMBER = re.compile(r'Chapter\s+(\d+(?:\.\d+)?)', re.I)
_MODES = {'Single Page','Double Page','Long Strip','Wide Strip'}
_MODE_SELECTOR = '.md--reader-menu button'

def _number(n):
    return format(Decimal(n).normalize(),'f')

def _chapter_url(raw):
    u=urlsplit(str(raw or ''))
    m=_CHAPTER.fullmatch(u.path)
    if u.scheme!='https' or u.netloc!='mangadex.org' or not m or u.query or u.fragment:
        return None
    return BASE+'/chapter/'+m[1]

def chapter_identity(anchor,url,label):
    u=_chapter_url(url)
    if u and u.rsplit('/',1)[-1] in _KNOWN:
        return _KNOWN[u.rsplit('/',1)[-1]]
    raise RuntimeError('Unverified MangaDex chapter UUID: '+str(url))

def series_slug_from_url(url):
    u=_chapter_url(url)
    return SERIES_SLUG_HINT if u and u.rsplit('/',1)[-1] in _KNOWN else None

def _soup(raw):
    return BeautifulSoup(raw,'html.parser') if isinstance(raw,str) else raw

def title_from_html(s):
    s=_soup(s)
    a=s.select_one('.reader--header-manga[href]')
    if not a or not re.fullmatch(r'/title/'+MANGA_ID+r'(?:/[^/]+)?/?',a['href']):
        return None
    return a.get_text(' ',strip=True) or None

def _document(raw,url,expected=None):
    s=_soup(raw); u=_chapter_url(url)
    if not u or (expected and u!=_chapter_url(expected)) or title_from_html(s)!=TITLE:
        raise RuntimeError('MangaDex series/chapter document not ready')
    og=s.select_one('meta[property="og:url"]')
    if og and _chapter_url(og.get('content'))!=u:
        raise RuntimeError('MangaDex OpenGraph chapter identity mismatch')
    hdr=s.select_one('.reader--meta.chapter')
    m=re.search(r'\bCh\.\s*(\d+(?:\.\d+)?)\b',hdr.get_text(' ',strip=True)) if hdr else None
    if not m: raise RuntimeError('MangaDex native chapter number missing')
    n=_number(m[1]); known=_KNOWN.get(u.rsplit('/',1)[-1])
    if known is not None and known!=n: raise RuntimeError('MangaDex native chapter number/UUID mismatch')
    roots=s.select(ROOT)
    if len(roots)!=1: raise RuntimeError('MangaDex reader root not ready')
    return s,u,n,roots[0]

def _catalog(s,u,n):
    rows={}
    for el in s.select('.md--reader-menu li[data-value]'):
        text=el.get_text(' ',strip=True)
        m=_NUMBER.fullmatch(text)
        ident=str(el.get('data-value',''))
        if not m: continue  # page numbers and other unrelated menus
        if not re.fullmatch(_UUID,ident): raise RuntimeError('Malformed MangaDex chapter option: '+repr((text,ident)))
        num=_number(m[1])
        if num in rows and rows[num]!=ident: raise RuntimeError('Conflicting MangaDex chapter releases: '+num)
        if ident in rows.values() and rows.get(num)!=ident: raise RuntimeError('Duplicate MangaDex UUID')
        rows[num]=ident
    if not rows or rows.get(n)!=u.rsplit('/',1)[-1]:
        raise RuntimeError('Native MangaDex chapter dropdown incomplete/current chapter absent')
    # Do not silently finish a subset or mix alternate releases. Extras are
    # allowed, provided all original selected-release IDs remain present.
    missing=[k for k,v in _CAPTURED.items() if rows.get(k)!=v]
    if missing: raise RuntimeError('MangaDex native catalog differs from attached release: '+','.join(missing))
    _KNOWN.update({v:k for k,v in rows.items()})
    return sorted(rows.items(),key=lambda x:Decimal(x[0]))

def chapter_title_from_html(s,fallback):
    s=_soup(s)
    if title_from_html(s)!=TITLE: return fallback
    h=s.select_one('.reader--header-title')
    title=h.get_text(' ',strip=True) if h else ''
    return title or fallback

def custom_chapters(raw_html,page_url,chapter_class):
    s,u,n,_=_document(raw_html,page_url)
    return [chapter_class(num,chapter_title_from_html(s,'Chapter '+num) if num==n else 'Chapter '+num,BASE+'/chapter/'+ident)
            for num,ident in _catalog(s,u,n)]

def _quiet(fn,page):
    try: return fn(page.content(),page.url)
    except (RuntimeError,ValueError): pass
    time.sleep(2)
    try: return fn(page.content(),page.url)
    except (RuntimeError,ValueError) as exc:
        from reusable.browser_bridge import _quiet_reader_image_wait
        _quiet_reader_image_wait('MangaDex native reader not ready: '+str(exc))
    return fn(page.content(),page.url)

def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    try: rows=custom_chapters(seed_html,seed_url,chapter_class)
    except (RuntimeError,ValueError):
        page=context.pages[0] if context.pages else context.new_page()
        rows=_quiet(lambda raw,url:custom_chapters(raw,url,chapter_class),page)
    print(f'NATIVE_MANGADEX_DROPDOWN_COMPLETE chapters={len(rows)} first={rows[0].chapter_id} last={rows[-1].chapter_id}',flush=True)
    return rows

def title_catalog_url(saved_url): return DEFAULT_START_URL

def native_chapter_titles_from_catalog(raw_html,page_url):
    s,u,n,_=_document(raw_html,page_url)
    title=chapter_title_from_html(s,'')
    return {n:title} if title else {}

def accept_catalog_title(chapter_id,title):
    return bool(title and not _NUMBER.fullmatch(title))

def _state(raw,url,expected=None):
    s,u,n,root=_document(raw,url,expected)
    counter=s.select_one('.reader--meta.page')
    m=re.fullmatch(r'Pg\.\s*(\d+)\s*/\s*(\d+)',counter.get_text(' ',strip=True)) if counter else None
    if not m: raise RuntimeError('MangaDex native page counter missing')
    current,total=map(int,m.groups())
    if not 1<=current<=total<=2000: raise RuntimeError('Invalid MangaDex page counter')
    dividers=s.select('.md--reader-progress .prog-divider-label')
    if dividers and [x.get_text(' ',strip=True) for x in dividers]!=[str(i) for i in range(1,total+1)]:
        raise RuntimeError('MangaDex progress disagrees with native page count')
    modes={x.get_text(' ',strip=True) for x in s.select(_MODE_SELECTOR)} & _MODES
    return s,u,n,root,current,total,next(iter(modes)) if len(modes)==1 else 'unknown'

# Public provider metadata and exact delivered image identities. No guessed CDN
# paths. Keep the numeric chapter IDs of the current catalog for SQLite resume.
_API = 'https://api.mangadex.org'
_PANEL_FILE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,240}\.(?:png|jpe?g|webp|avif|gif)$', re.I)
_SESSION = requests.Session()
_SESSION.headers.update({'Accept':'application/json','User-Agent':'ComicArchiver/1.5.17 (MangaDex public API; integrity verification)'})
_LOCK = threading.RLock()
_AT_HOME = {}
_ALT_NAMES = {}
_IMAGE_URLS = set()
_API_GUARD = None

def _uuid_from_url(url):
    u=_chapter_url(url)
    if not u or u.rsplit('/',1)[-1] not in _KNOWN:
        raise RuntimeError('Unverified MangaDex chapter UUID: '+str(url))
    return u.rsplit('/',1)[-1]

def _api_json(path, *, params=None):
    global _API_GUARD
    if not re.fullmatch(r'/at-home/server/'+_UUID,path) or path.rsplit('/',1)[-1] not in _KNOWN:
        raise ValueError('Unexpected MangaDex API path')
    from reusable.source_session import SourceRequestGuard
    with _LOCK:
        if _API_GUARD is None:
            # Separate file avoids overwriting the engine's own source cooldown map.
            state=Path(__file__).resolve().parents[1]/'.archiver_state'/'sites'/SOURCE_NAME/'public-api'
            _API_GUARD=SourceRequestGuard(state,min_interval_seconds=1.5)
        url=_API+path
        _API_GUARD.before(url,operation='mangadex-public-manifest')
        response=_SESSION.get(url,params=params,timeout=(10,35),allow_redirects=False)
        _API_GUARD.response(url,response.status_code,dict(response.headers))
    if response.status_code!=200:
        raise RuntimeError(f'MangaDex public manifest returned HTTP {response.status_code}')
    data=response.json()
    if not isinstance(data,dict) or data.get('result')!='ok':
        raise RuntimeError('Invalid MangaDex public manifest response')
    return data

def _at_home(chapter_uuid):
    with _LOCK:
        if chapter_uuid in _AT_HOME: return _AT_HOME[chapter_uuid]
        data=_api_json('/at-home/server/'+chapter_uuid)
        node=data.get('chapter') or {}; hash_value=str(node.get('hash') or '')
        files=node.get('data')
        base=str(data.get('baseUrl') or '').rstrip('/')
        parsed=urlsplit(base)
        host=parsed.hostname or ''
        if not (parsed.scheme=='https' and not parsed.username and not parsed.password and not parsed.query and not parsed.fragment and parsed.port is None and parsed.path in ('','/')
                and (host=='uploads.mangadex.org' or host=='mangadex.org' or host.endswith('.mangadex.network'))):
            raise RuntimeError('Unrecognized/untrusted MangaDex image delivery host: '+host)
        if not re.fullmatch(r'[A-Za-z0-9]{20,128}',hash_value) or not isinstance(files,list) or not files or len(files)>500:
            raise RuntimeError('MangaDex chapter image manifest missing hash/page list')
        if any(not isinstance(name,str) or not _PANEL_FILE.fullmatch(name) or '/' in name or '..' in name for name in files):
            raise RuntimeError('MangaDex returned an unsafe image filename')
        if len(set(files))!=len(files):raise RuntimeError('Duplicate MangaDex panel names; refusing reorder')
        saver=node.get('dataSaver') or []
        if saver and (not isinstance(saver,list) or len(saver)!=len(files) or
                      len(set(saver))!=len(saver) or
                      any(not isinstance(n,str) or not _PANEL_FILE.fullmatch(n) for n in saver)):
            raise RuntimeError('MangaDex saver-quality panel order is invalid')
        indices={name:i for i,name in enumerate(files)}
        for i,name in enumerate(saver):
            if name in indices and indices[name]!=i:
                raise RuntimeError('Conflicting MangaDex data/saver panel identity')
            indices[name]=i
        _ALT_NAMES[chapter_uuid]=indices
        urls=tuple(base+'/data/'+hash_value+'/'+name for name in files)
        _AT_HOME[chapter_uuid]=(tuple(files),urls)
        _IMAGE_URLS.update(urls)
        return _AT_HOME[chapter_uuid]


def _http_image_get(url,headers=None,timeout=45000):
    # Ordinary public @Home image delivery; never retry access denial using
    # another origin, identity, CDN, or bypass. Generic guard handles status.
    with _LOCK:
        if url not in _IMAGE_URLS:
            raise RuntimeError('Image URL not present in verified MangaDex manifest')
    from reusable.browser_bridge import BrowserResponse
    with requests.Session() as session:
        with session.get(url,headers={'Accept':'image/*','Referer':'https://mangadex.org/'},
                         timeout=(10,max(10,float(timeout)/1000)),allow_redirects=False,stream=True) as response:
            raw=bytearray()
            if response.status_code==200:
                for chunk in response.iter_content(256*1024):
                    raw.extend(chunk)
                    if len(raw)>100*1024*1024:
                        raise RuntimeError('IMAGE_EXCEEDS_GITHUB_FILE_LIMIT')
            return BrowserResponse(url,response.status_code,dict(response.headers),bytes(raw),'api-at-home')

def _verified_manifest(page, chapter_url):
    state=_quiet(lambda raw,url:_state(raw,url,chapter_url),page)
    uid=_uuid_from_url(chapter_url)
    names,urls=_at_home(uid)
    if len(names)!=state[5]:
        raise RuntimeError(f'MangaDex API/native page count mismatch chapter={state[2]} api={len(names)} reader={state[5]}')
    return state,names,urls

def after_chapter_visit(page,page_url):
    from reusable.source_session import SourceAccessPaused
    state,names,urls=_verified_manifest(page,page_url)
    chapter=_uuid_from_url(page_url)
    ctx=page.context
    req=ctx.request
    # On every chapter entry create a fresh per-document blob map. No stale
    # blob URLs cross navigation or a recovery reload. No mode-switch click.
    blobs={}
    page._mangadex_blob_map=blobs
    page._mangadex_chapter_uuid=chapter
    def get_exact_image(url,headers=None,timeout=45000):
        if url not in urls or _uuid_from_url(page.url)!=chapter:
            raise RuntimeError('Image not in current MangaDex chapter manifest')
        name=names[urls.index(url)]
        blob=blobs.get(name)
        if blob and getattr(ctx,'bridge',None):
            from reusable.browser_bridge import BrowserResponse
            # A blob can expire naturally; only explicit unavailable receipts
            # fall back to its exact public manifest URL. Denials stay denials.
            response=ctx.bridge.rpc('read_loaded_blob',{'url':blob,'reader_selectors':list(READER_SELECTORS)},timeout=45)
            status=response.get('status')
            if status in (401,403,429):
                raise SourceAccessPaused('MangaDex browser image access denied: HTTP '+str(status))
            if status==200 and response.get('base64'):
                return BrowserResponse(url,200,response.get('headers') or {},base64.b64decode(response['base64'],validate=True),response.get('via') or 'decoded-source-tab-blob')
            if status not in (413,424):
                raise RuntimeError('Unexpected browser blob receipt: '+str(status))
        return _http_image_get(url,headers=headers,timeout=timeout)
    req.get=get_exact_image
    req.reuses_loaded_page_images=False  # real HTTP fallback retains engine pacing
    print(f'NATIVE_MANGADEX_API_MANIFEST_READY chapter={state[2]} pages={len(names)} mode={state[-1]} title={chapter_title_from_html(state[0],"")!r}',flush=True)

def custom_page_snapshot(page):
    chapter=_uuid_from_url(page.url)
    if getattr(page,'_mangadex_chapter_uuid',None)!=chapter:
        # Recovery navigation may reuse the wrapper but not the previous plan.
        after_chapter_visit(page,page.url)
    names,urls=_at_home(chapter)
    # Read the normal DOM snapshot, then cross-check exact current src+alt.
    # Never pair a new DOM filename with an older blob by list position.
    info=page.evaluate('''() => { /* MutationObserver */ const root=document.querySelector('.md--reader-pages'); const imgs=[...(root?.querySelectorAll('img')||[])].map((im,i)=>({key:String(i+1),url:im.currentSrc||im.src||'',loaded:!!(im.complete&&im.naturalWidth&&im.naturalHeight),width:im.naturalWidth||0,height:im.naturalHeight||0,pageY:im.getBoundingClientRect().top+scrollY}));const height=Math.max(document.documentElement.scrollHeight,document.body.scrollHeight);return {imgs,scrollY:scrollY||0,bottom:Math.max(0,height-innerHeight),height,viewportHeight:innerHeight,revision:0}; }''')
    if not isinstance(info,dict): raise RuntimeError('MangaDex browser returned no snapshot')
    state=_state(page.content(),page.url,BASE+'/chapter/'+chapter)
    if state[5]!=len(names): raise RuntimeError('MangaDex native page count changed')
    indices=_ALT_NAMES.get(chapter) or {n:i for i,n in enumerate(names)}
    root=state[3]
    nodes=root.select('img')
    observed=[]; by_name={}; blobs=page._mangadex_blob_map
    blobs.clear()
    raw_by_src={}
    for row in info.get('imgs') or []:
        src=str(row.get('url') or '')
        if src: raw_by_src.setdefault(src,[]).append(row)
    for node in nodes:
        alt=str(node.get('alt') or '').strip()
        if alt not in indices:
            raise RuntimeError('MangaDex DOM filename absent from verified manifest: '+repr(alt[:120]))
        pos=indices[alt]
        observed.append(pos)
        src=str(node.get('src') or '')
        hits=raw_by_src.get(src,[])
        if len(hits)!=1: continue
        row=hits[0]
        if row.get('loaded') and int(row.get('width') or 0)>0 and int(row.get('height') or 0)>0:
            by_name[names[pos]]=row
            if src.startswith('blob:https://mangadex.org/'):
                blobs[names[pos]]=src
    if observed!=sorted(set(observed)):
        raise RuntimeError('MangaDex DOM image order differs from verified manifest')
    if not by_name:
        # API metadata alone does not prove this chapter rendered. Allow normal
        # reader initialization; never archive the wrong chapter or login page.
        return {**info,'imgs':[],'total':len(names),'readerCount':len(nodes),'missingSlots':len(names),'unloadedSlots':len(names)}
    # The official manifest declares ALL pages, including virtualized pages
    # that are not mounted. "loaded" here means an authorized exact delivery
    # URL is available, not that every image is decoded. Engine checks bytes.
    rows=[]
    for i,(name,url) in enumerate(zip(names,urls),1):
        row=by_name.get(name,{})
        rows.append({'key':str(i),'url':url,'loaded':True,'width':row.get('width',0),'height':row.get('height',0),'pageY':0})
    return {**info,'imgs':rows,'total':len(rows),'readerCount':len(nodes),'missingSlots':0,'unloadedSlots':0}
