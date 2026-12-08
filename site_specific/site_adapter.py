"""Captured December source queue; adapter-only native catalogs and reader slots."""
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

_ROOT_PATH = Path(__file__).resolve().parents[1]
_QUEUE_ENV = 'COMIC_ARCHIVER_QUEUE_ITEM'
# (title, seed, state name, route expression, reader root, minimum captured catalog)
_SERIES = {
 'shin-cau-be-but-chi': ('Shin-cậu bé bút chì','https://truyentuoitho.com/manga/shin-cau-be-but-chi/tap-1/','truyentuoitho-shin-cau-be-but-chi',r'/manga/shin-cau-be-but-chi/tap-(\d+)/?','#comic-wrap',50),
 'ban-cung-lop-dam-dang': ('Bạn cùng lớp dâm đãng','https://www.dede.city/story/ban-cung-lop-dam-dang/01-70-649','dede-ban-cung-lop-dam-dang',r'/story/ban-cung-lop-dam-dang/(01-70)-649/?','.chapter-content',1),
 'freshman': ('Freshman','https://manga18.club/manhwa/freshman/chap-1','manga18-freshman',r'/manhwa/freshman/chap-(\d+(?:\.\d+)?)/?','#chapter_boxImages',61),
 'sweat-and-soap': ('Sweat and Soap','https://toonz.to/manga/sweat-and-soap/chapter/1-n4cu4','toonz-sweat-and-soap',r'/manga/sweat-and-soap(?:-3ol8w)?/chapter/(\d+(?:\.\d+)?)(?:-[a-z0-9]+)?/?','main div.fixed.inset-0.overflow-y-auto.bg-black',109),
 'partner-roulette': ('Partner Roulette','https://manhwaread.com/manhwa/partner-roulette/chapter-01/','manhwaread-partner-roulette',r'/manhwa/partner-roulette/chapter-(\d+(?:\.\d+)?)(?:-[a-z0-9]+)*/?','#imagesList',70),
 'fight-class-3': ('Fight Class 3','https://www.fightclass3.com/manga/fight-class-3-chapter-1/','fightclass3-fight-class-3',r'/manga/fight-class-3-chapter-(\d+(?:[-.]\d+)?)/?','.chapter-content',1),
 'magic-kaito': ('Magic Kaito','https://mangadex.org/chapter/8a949f61-cfea-4e0e-8db5-83e4f221e917','mangadex-magic-kaito',None,'.md--reader-pages',40),
 'shounen-no-abyss': ('Shounen no Abyss','https://mangadex.org/chapter/8425f08f-dbcc-43b1-bb2e-a7a4d0842108','mangadex-shounen-no-abyss',None,'.md--reader-pages',185),
}
# The publisher's supplied Hello Jadoo document is a PDF sample, not an HTML
# chapter catalog. It is intentionally NOT silently marked as complete.
PENDING_PDF_URL = 'https://bizweb.dktcdn.net/100/445/129/files/1-hello-jadoo-tap-1-doc-thu.pdf?v=1720509144050'
_SELECTED = os.environ.get(_QUEUE_ENV) or next(iter(_SERIES))
TITLE, DEFAULT_START_URL, SOURCE_NAME, _ROUTE, ROOT, _MINIMUM = _SERIES[_SELECTED]
SERIES_SLUG_HINT = _SELECTED
_HOST = urlsplit(DEFAULT_START_URL).netloc
SOURCE_BROWSER_TRANSPORT = 'extension'
STATE_STORAGE_MODE = 'scoped'
TITLE_ADAPTER_VERSION = 'december-eight-native-v1'
ALLOWED_HOSTS = tuple(dict.fromkeys(urlsplit(v[1]).netloc for v in _SERIES.values()))
EXTENSION_MATCHES = ('https://truyentuoitho.com/manga/shin-cau-be-but-chi/*','https://www.dede.city/story/ban-cung-lop-dam-dang/*','https://manga18.club/manhwa/freshman/*','https://toonz.to/manga/sweat-and-soap/*','https://toonz.to/manga/sweat-and-soap-3ol8w*','https://manhwaread.com/manhwa/partner-roulette/*','https://www.fightclass3.com/manga/fight-class-3-chapter-*','https://mangadex.org/chapter/*')
BRIDGE_IMAGE_HOSTS = ('img.truyentuoitho.com','cdn.manga18.club','scans.lastation.us','api.mangadex.org','uploads.mangadex.org','*.mangadex.network')
TITLE_SELECTORS = ('h1','.reader--header-manga')
READER_SELECTORS = (ROOT,)
CHAPTER_LIST_SELECTORS = CHAPTER_MENU_SELECTORS = NEXT_NAV_SELECTORS = PREV_NAV_SELECTORS = ()
PAGE_TOTAL_SELECTORS = (ROOT+' img',)
IMAGE_ATTRIBUTES = ('data-src','data-original','data-lazy-src','src')
IMAGE_PLACEHOLDER_URL_MARKERS = ('data:image/','/placeholder.jpg')
SOURCE_CONFIRMED_MISSING_PANELS = {}
CHAPTER_DOWNLOAD_TRANSPORT = 'ordered-dom'
# Shin declares a series-level canonical. The native heading and exact live URL
# prove the chapter; the generic bridge pins the URL and document nonce.
ORDERED_DOM_DOCUMENT_IDENTITY = 'location' if _SELECTED in ('shin-cau-be-but-chi','sweat-and-soap') else 'canonical'
# Promote only the current, authorized native lazy slot; no URL changes.
ORDERED_DOM_NATIVE_EAGER = _SELECTED=='shin-cau-be-but-chi'
_MD = _HOST == 'mangadex.org'


def _last_completion(path):
    # Read backwards in bounded chunks. Later interrupted/no-op runs do not
    # erase a successful receipt; current DB and registry must still agree.
    with path.open('rb') as f:
        f.seek(0,2)
        pos=f.tell(); carry=b''
        while pos:
            n=min(pos,64*1024); pos-=n; f.seek(pos)
            lines=(f.read(n)+carry).split(b'\n')
            carry=lines.pop(0) if pos else b''
            for line in reversed(lines):
                try: obj=json.loads(line)
                except (ValueError,UnicodeError): continue
                if isinstance(obj,dict) and obj.get('event')=='RUN_COMPLETE':
                    return obj
    return {}


def _local_completion(key, root):
    """Return a local, fully published completion candidate, or None.

    Source identity comes from the queue's scoped state directory and saved
    chapter URLs, not the queue key or display title. No engine startup,
    browser, remote API, image hashes or archive inventory are needed.
    """
    try:
        _,seed,state_name,pattern,*_ = _SERIES[key]
        state_slug=re.sub(r'[^a-z0-9]+','-',state_name.casefold()).strip('-')[:60].rstrip('-') or 'comic'
        d=root/'.archiver_state'/'sites'/state_slug
        dbpath=d/'state.sqlite'
        if not dbpath.is_file(): return None
        with contextlib.closing(sqlite3.connect(dbpath.resolve().as_uri()+'?mode=ro',uri=True,timeout=0.2)) as db:
            db.execute('BEGIN')
            opts={k:json.loads(v) for k,v in db.execute("SELECT key,value FROM options WHERE key IN ('series_slug','source_url','chapter_catalog_complete','chapter_catalog_total')")}
            rows=db.execute('SELECT chapter_id,url,status,published_url FROM chapters').fetchall()
            slug=opts.get('series_slug')
            if not isinstance(slug,str) or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*',slug): return None
            if not rows or opts.get('chapter_catalog_complete') is not True or opts.get('chapter_catalog_total')!=len(rows): return None
            if any(status!='PUBLISHED_VERIFIED' or not published for _,_,status,published in rows): return None
            deployment=db.execute('SELECT product,production_url,files FROM deployments WHERE project=?',('open-reader:'+slug,)).fetchone()
        if not deployment or deployment[0]!='shared-worker' or deployment[2]!=len(rows): return None
        route=deployment[1]
        match=re.fullmatch(r'(https://open-reader\.[A-Za-z0-9-]+\.workers\.dev)/comics/'+re.escape(slug)+r'/',route or '')
        if not match: return None
        origin=match[1]
        expected=urlsplit(seed)
        def valid_source(url):
            p=urlsplit(url)
            return (p.scheme=='https' and p.netloc==expected.netloc and
                    bool(re.fullmatch(pattern or r'/chapter/[0-9a-f-]{36}(?:/\d+)?/?',p.path)))
        if any(not valid_source(url) or published!=route+'?chapter='+quote(str(cid),safe='') for cid,url,_,published in rows): return None
        if pattern is None:
            # Shared chapter-UUID routes need the seed to disambiguate series.
            seed_path=expected.path.rstrip('/')
            def same_seed(url):
                return valid_source(url) and re.sub(r'/\d+$','',urlsplit(url).path.rstrip('/'))==seed_path
            if not (same_seed(opts.get('source_url') or '') or any(same_seed(r[1]) for r in rows)): return None
        receipt=_last_completion(d/'events.jsonl')
        if not (receipt.get('all_published') is True and receipt.get('reader_mode')=='shared-worker' and str(receipt.get('reader_url','')).rstrip('/')==origin and receipt.get('chapters')==len(rows)): return None
        return origin,slug,{str(r[0]) for r in rows}
    except (OSError,sqlite3.Error,ValueError,TypeError,KeyError,AttributeError):
        return None


def _registry_confirms(candidate, registry):
    if candidate is None: return False
    try:
        origin,slug,ids=candidate
        if registry['worker_url'].rstrip('/')!=origin: return False
        published=[str(c['id']) for c in registry['comics'][slug]['chapters']]
        return len(published)==len(ids) and set(published)==ids
    except (ValueError,TypeError,KeyError,AttributeError): return False


def _local_verified(key, registry, root=_ROOT_PATH):
    return _registry_confirms(_local_completion(key,root),registry)


def _pending_queue(root=_ROOT_PATH):
    # Cheap SQLite rejection first; load the local shared registry at most once,
    # and only when a comic has actually passed its saved completion gate.
    candidates={key:_local_completion(key,root) for key in _SERIES}
    registry={}
    if any(candidates.values()):
        try: registry=json.loads((root/'.archiver_state'/'open_reader_registry.json').read_text(encoding='utf-8'))
        except (OSError,ValueError): pass
    result=[]
    for key,row in _SERIES.items():
        if _registry_confirms(candidates[key],registry): print('QUEUE_SKIP_VERIFIED '+row[0]+': no source, GitHub or Cloudflare recheck',flush=True)
        else: result.append((key,row[0]))
    return tuple(result)

SERIES_QUEUE=tuple((key,row[0]) for key,row in _SERIES.items())
if not os.environ.get(_QUEUE_ENV) and Path(sys.argv[0]).name.lower()=='run.py' and set(sys.argv[1:]).issubset({'--queue','--authorized','--no-shutdown','--shutdown-on-complete'}):
    SERIES_QUEUE=_pending_queue()
    print('QUEUE_PENDING_PDF: Hello Jadoo (PDF sample; native HTML reader interface unavailable)',flush=True)
    if not SERIES_QUEUE:
        print('QUEUE_COMPLETE: all eight HTML jobs locally verified; PDF remains pending.',flush=True)
        raise SystemExit(0)


def _soup(raw): return BeautifulSoup(raw,'html.parser') if isinstance(raw,str) else raw

def _number(n): return format(Decimal(n).normalize(),'f')

def _chapter_url(raw,base=None):
    p=urlsplit(urljoin(base or DEFAULT_START_URL,str(raw or '')))
    if p.scheme!='https' or p.netloc!=_HOST or p.query: return None
    if _MD:
        m=re.fullmatch(r'/chapter/([0-9a-f-]{36})(?:/\d+)?/?',p.path)
        return 'https://'+_HOST+'/chapter/'+m[1] if m else None
    if not re.fullmatch(_ROUTE,p.path): return None
    if _SELECTED in ('shin-cau-be-but-chi','partner-roulette','fight-class-3'): path=p.path.rstrip('/')+'/'
    else: path=p.path.rstrip('/')
    return 'https://'+_HOST+path


def _route_number(url):
    u=_chapter_url(url)
    if not u: raise RuntimeError('Outside selected series: '+str(url))
    if _SELECTED=='ban-cung-lop-dam-dang': return '1' # native combined chapter
    return _number(re.fullmatch(_ROUTE,urlsplit(u).path)[1].replace('-','.'))


def chapter_identity(anchor,url,label): return _route_number(url)

def series_slug_from_url(url): return SERIES_SLUG_HINT if _chapter_url(url) else None

def title_from_html(soup):
    s=_soup(soup)
    if _SELECTED=='partner-roulette':
        if any(a.get_text(' ',strip=True)==TITLE for a in s.select('a[href="https://manhwaread.com/manhwa/partner-roulette/"]')): return TITLE
    if any(TITLE.casefold() in x.get_text(' ',strip=True).casefold() for x in s.select('h1,title')): return TITLE
    return None


def _canonical(s):
    c=s.select_one('link[rel="canonical"]');return str(c.get('href','')) if c else ''


def _document(raw,url,expected=None):
    s=_soup(raw); u=_chapter_url(url)
    if not u or (expected and u!=_chapter_url(expected)) or title_from_html(s)!=TITLE or len(s.select(ROOT))!=1: raise RuntimeError('Wrong/unready '+TITLE+' chapter document: '+str(url))
    canon=_canonical(s)
    if _SELECTED=='shin-cau-be-but-chi':
        if canon!='https://truyentuoitho.com/manga/shin-cau-be-but-chi/' and _chapter_url(canon)!=u: raise RuntimeError('Shin canonical mismatch')
        h=s.select_one('h1');m=re.search(r'Tập\s*(\d+)\b',h.get_text(' ',strip=True) if h else '',re.I)
        if not m or _number(m[1])!=_route_number(u): raise RuntimeError('Shin heading identifies a different volume')
    elif _chapter_url(canon)!=u:
        # Toonz can normalize its short series alias to the observed full slug.
        if _SELECTED!='sweat-and-soap' or not _chapter_url(canon) or urlsplit(_chapter_url(canon)).path.split('/chapter/',1)[-1]!=urlsplit(u).path.split('/chapter/',1)[-1]: raise RuntimeError('Canonical chapter mismatch: '+canon)
    return s,u


def _label(s,u):
    if _SELECTED=='partner-roulette':
        h=s.select_one('h1.chapter-name');return h.get_text(' ',strip=True) if h else 'Chapter '+_route_number(u)
    if _SELECTED=='ban-cung-lop-dam-dang': return 'Chương 01-70'
    h=s.select_one('h1'); label=h.get_text(' ',strip=True) if h else ''
    if label.casefold().startswith(TITLE.casefold()): label=label[len(TITLE):].strip(' -–—:')
    if _SELECTED=='shin-cau-be-but-chi': return label or 'Tập '+_route_number(u)
    if _SELECTED=='freshman' and not label:
        label=s.title.get_text(' ',strip=True).split(' - ',1)[-1] if s.title else ''
    return label or 'Chapter '+_route_number(u)


def chapter_title_from_html(s,fallback):
    if title_from_html(s)!=TITLE: return fallback
    if _SELECTED=='partner-roulette':
        h=s.select_one('h1.chapter-name');return h.get_text(' ',strip=True) if h else fallback
    if _SELECTED=='ban-cung-lop-dam-dang': return 'Chương 01-70'
    h=s.select_one('h1'); label=h.get_text(' ',strip=True) if h else ''
    if label.casefold().startswith(TITLE.casefold()): label=label[len(TITLE):].strip(' -–—:')
    if not label and _SELECTED=='freshman' and s.title: label=s.title.get_text(' ',strip=True).split(' - ',1)[-1]
    return label or fallback


def _catalog_rows(s,current):
    sel,attr={
        'shin-cau-be-but-chi':('select.single-chapter-select option[data-redirect]','data-redirect'),
        'ban-cung-lop-dam-dang':('select.chapter-list-select option[value]','value'),
        'freshman':('select.form-control option[value]','value'),
        'partner-roulette':('a.chapter-item[href]','href'),
    }[_SELECTED]
    entries={}
    for a in s.select(sel):
        u=_chapter_url(a.get(attr),current)
        if not u: continue
        k=_route_number(u);label=a.get_text(' ',strip=True)
        if not label: raise RuntimeError('Native chapter title missing')
        if k in entries and entries[k]!=(u,label): raise RuntimeError('Conflicting native chapter routes/titles: '+k)
        entries[k]=(u,label)
    if current not in {v[0] for v in entries.values()} or len(entries)<_MINIMUM: raise RuntimeError('Native chapter menu incomplete')
    return [(k,entries[k][1],entries[k][0]) for k in sorted(entries,key=Decimal)]


def custom_chapters(raw_html,page_url,chapter_class):
    s,u=_document(raw_html,page_url)
    if _SELECTED in ('sweat-and-soap','fight-class-3'): return None
    return [chapter_class(k,label,url) for k,label,url in _catalog_rows(s,u)]


def _await_document(page,fn):
    # Reuse the generic quiet 10-second grace. No input(), reload, scrolling,
    # navigation or requests while the normal site is resolving its prompt.
    from reusable.browser_bridge import _quiet_reader_image_wait
    from reusable.source_session import classify_browser_page, _operator_requested_stop, SourceAccessPaused
    waited=False
    while True:
        try:
            result=fn(page.content(),page.url)
            if waited:
                print('SOURCE_READY: existing document verified; resuming automatically.',flush=True)
            return result
        except (RuntimeError,ValueError) as error:
            if isinstance(error,SourceAccessPaused) or getattr(error,'requires_bridge_reconnect',False):
                raise
            if waited:
                # Only actual document-level challenges/login may repeat.
                if classify_browser_page(page) not in ('challenge','login'):
                    raise
            print('SOURCE_WAIT: '+str(error),flush=True)
            _quiet_reader_image_wait(str(error))
            if _operator_requested_stop():
                raise SourceAccessPaused('Operator stopped source wait; checkpoint preserved')
            waited=True


def _next_native(s,current):
    if _SELECTED=='sweat-and-soap':
        links=s.select('a[aria-label="Next chapter"][href]')
    else:
        # WordPress labels newer installments "Previous" (post order).
        links=s.select('.nav-links a[rel="prev"][href],.nav-links a[rel="next"][href]')
    out=set()
    for a in links:
        u=_chapter_url(a.get('href'),current)
        if u and Decimal(_route_number(u))>Decimal(_route_number(current)):out.add(u)
    if len(out)>1: raise RuntimeError('Conflicting next-chapter controls')
    return next(iter(out),None)


# Toonz's series page is the authoritative full list. Reader dropdowns and
# Flight allChapters currently contain just the opened chapter. Never traverse
# reader chapters to discover this catalog; native catalog hydration is cheaper.
def _toonz_series_url(raw,base=None):
    p=urlsplit(urljoin(base or DEFAULT_START_URL,str(raw or '')))
    if p.scheme!='https' or p.netloc!=_HOST or p.query or p.fragment:return None
    if p.path.rstrip('/')!='/manga/sweat-and-soap-3ol8w':return None
    return 'https://'+_HOST+p.path.rstrip('/')


def _toonz_catalog_link(raw,url):
    s,u=_document(raw,url)
    links={v for a in s.select('a[href]')
           if (a.get('aria-label')=='Back to '+TITLE or a.get_text(' ',strip=True)==TITLE)
           and (v:=_toonz_series_url(a.get('href'),u))}
    if len(links)!=1:raise RuntimeError('Toonz native series catalog link unavailable or conflicting')
    return links.pop()


def _toonz_catalog_snapshot(raw,url,seed):
    s=_soup(raw)
    if not _toonz_series_url(url) or not any(h.get_text(' ',strip=True)==TITLE for h in s.select('h1')):
        raise RuntimeError('Toonz series catalog document not ready')
    # Find the smallest native chapter section with its own explicit total.
    # The SEO description (109) is not the actual list count (123 in the
    # current catalog, including extras). Do not hardcode either as exact.
    scopes=[]
    for h in s.select('h2,h3,[role="heading"]'):
        if h.get_text(' ',strip=True).casefold()!='chapters':continue
        for parent in h.parents:
            if not getattr(parent,'name',None):continue
            text=parent.get_text(' ',strip=True)
            counts={int(m) for m in re.findall(r'\b(\d+)\s+chapters?\s+total\b',text,re.I)}
            counts.update(int(m) for m in re.findall(r'\bShow\s+all\s+(\d+)\s+chapters?\b',text,re.I))
            if counts and parent.select_one('a[href*="/chapter/"]'):
                if not any(parent is item[0] for item in scopes):scopes.append((parent,counts))
                break
    if len(scopes)!=1:raise RuntimeError('Toonz native chapter list/count not ready')
    scope,counts=scopes[0]
    if len(counts)!=1:raise RuntimeError('Conflicting Toonz native catalog totals')
    total=counts.pop()
    if total<_MINIMUM:raise RuntimeError('Toonz native chapter total below captured minimum: '+str(total))
    rows={}
    for a in scope.select('a[href]'):
        u=_chapter_url(a.get('href'),url)
        if not u:continue
        label=a.get_text(' ',strip=True)
        m=re.match(r'^Ch(?:apter)?\.?\s*(\d+(?:\.\d+)?)(?=$|[\s:–—-])',label,re.I)
        if not m:continue # e.g. Start reading / Latest / unrelated controls
        k=_route_number(u)
        if _number(m[1])!=k:raise RuntimeError('Toonz native chapter route/label disagree: '+label)
        label=re.sub(r'\s+\d+\s*p\s*$','',label,flags=re.I).strip()
        if k in rows and rows[k]!=(label,u):raise RuntimeError('Conflicting Toonz native chapter entries: '+k)
        rows[k]=(label,u)
    seed_key=_route_number(seed)
    if len(rows)>total:raise RuntimeError('Toonz catalog has more unique entries than its native total')
    if len(rows)==total:
        if seed_key not in rows or urlsplit(rows[seed_key][1]).path.split('/chapter/',1)[-1]!=urlsplit(seed).path.split('/chapter/',1)[-1]:
            raise RuntimeError('Toonz complete catalog does not contain the starting release')
        return total,rows,None
    buttons=[]
    # The live catalog advertises 'loading all…' while fetching the list.
    # Do not click its pre-hydration placeholder before React is ready.
    if re.search(r'\bloading\s+all\b',scope.get_text(' ',strip=True),re.I):
        return total,rows,None
    for b in scope.select('button'):
        text=b.get_text(' ',strip=True)
        if re.match(r'^Show\s+all\s+'+str(total)+r'\s+chapters?\b',text,re.I) and not b.has_attr('disabled') and b.get('aria-disabled')!='true':
            # Bridge compares the actual textContent, not normalized words.
            exact=b.get_text().strip()
            if len(exact)<=100:buttons.append(exact)
    if len(set(buttons))>1 or len(buttons)>1:raise RuntimeError('Ambiguous Toonz expand-catalog controls')
    return total,rows,buttons[0] if buttons else None


def _toonz_browser_catalog(page,seed_url,seed_html,chapter_class,visit):
    seed=_chapter_url(seed_url)
    if not seed:raise RuntimeError('Toonz starting chapter URL invalid')
    try:target=_toonz_catalog_link(seed_html,seed_url)
    except (RuntimeError,ValueError):target=_await_document(page,_toonz_catalog_link)
    # Exactly one navigation to the series page, never to chapter 2 for discovery.
    visit(page,target)
    deadline=time.monotonic()+45
    clicked=False;last_progress=None;last_error='catalog hydration pending'
    while True:
        try:
            total,rows,button=_toonz_catalog_snapshot(page.content(),page.url,seed)
            progress=(len(rows),total)
            if progress!=last_progress:
                print(f'NATIVE_TOONZ_SERIES_CATALOG {TITLE}: {len(rows)}/{total}',flush=True)
                last_progress=progress
            if len(rows)==total:
                print(f'NATIVE_MENU_COMPLETE {TITLE}: {total} chapters',flush=True)
                return [chapter_class(k,*rows[k]) for k in sorted(rows,key=Decimal)]
            last_error=f'{len(rows)}/{total} native chapter links'
            if button and not clicked:
                # Use the existing normal UI operation, exactly once. Never
                # replay after a potentially successful/ambiguous receipt.
                clicked=True
                try:
                    receipt=page.context.bridge.rpc('catalog_button',{'url':page.url,'selector':'button','text':button},timeout=20)
                except Exception as exc:
                    if 'Expected exactly one enabled catalog button; found 0' not in str(exc):raise
                    clicked=False # browser proved it did not click anything
                else:
                    if receipt.get('clicked') is not True:raise RuntimeError('Toonz expand-catalog click unverified')
                    clicked=True
        except (RuntimeError,ValueError) as exc:
            if getattr(exc,'requires_bridge_reconnect',False):raise
            last_error=str(exc)
        if time.monotonic()>=deadline:
            raise RuntimeError('Toonz full series catalog unavailable; no partial catalog saved: '+last_error)
        time.sleep(.75)


def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    page=context.pages[0] if context.pages else context.new_page()
    if _SELECTED=='sweat-and-soap':
        return _toonz_browser_catalog(page,seed_url,seed_html,chapter_class,visit)
    if _SELECTED!='fight-class-3':
        try: rows=custom_chapters(seed_html,seed_url,chapter_class)
        except (RuntimeError,ValueError): rows=_await_document(page,lambda raw,url:custom_chapters(raw,url,chapter_class))
        print(f'NATIVE_MENU_COMPLETE {TITLE}: {len(rows)} chapters',flush=True);return rows
    current=_chapter_url(seed_url); raw=seed_html; rows=[]; seen=set(); ids=set(); minimum=_MINIMUM; max_advertised=Decimal(0)
    while current:
        try: s,u=_document(raw,current)
        except (RuntimeError,ValueError): s,u=_await_document(page,lambda raw,url:_document(raw,url,current))
        k=_route_number(u)
        if u in seen or k in ids: raise RuntimeError('Native catalog loop/duplicate chapter')
        seen.add(u);ids.add(k);rows.append(chapter_class(k,_label(s,u),u))
        # Visible same-series latest-chapter links give a lower bound on
        # the ending number; do not stop on a transient missing navigation.
        for a in s.select('a[href]'):
            candidate=_chapter_url(a.get('href'),u)
            if candidate:max_advertised=max(max_advertised,Decimal(_route_number(candidate)))
        print(f'NATIVE_CATALOG {TITLE}: {k} ({len(rows)} found)',flush=True)
        nxt=_next_native(s,u)
        if not nxt and (len(rows)<minimum or Decimal(k)<max_advertised):
            nxt=_await_document(page,lambda raw,url:_require_next(raw,url,u))
        if not nxt:break
        visit(page,nxt);raw=page.content(); current=nxt
    if not rows or len(rows)<minimum:raise RuntimeError('Incomplete native catalog')
    return rows


def _require_next(raw,url,current):
    s,u=_document(raw,url,current);nxt=_next_native(s,u)
    if not nxt:raise RuntimeError('Native next chapter missing before advertised ending')
    return nxt


def title_catalog_url(saved_url): return DEFAULT_START_URL

def native_chapter_titles_from_catalog(raw_html,page_url):
    try:
        s,u=_document(raw_html,page_url)
        if _SELECTED in ('sweat-and-soap','fight-class-3'):return {_route_number(u):_label(s,u)}
        return {k:label for k,label,_ in _catalog_rows(s,u)}
    except (RuntimeError,ValueError):return {}


def accept_catalog_title(chapter_id,title):return bool(title)


def _slots(s):
    if _SELECTED=='shin-cau-be-but-chi':
        nodes=s.select(ROOT+' .page-box img[alt*="Trang "]')
        if not nodes or any(not re.search(r'\bTrang\s+'+str(i)+r'$',str(x.get('alt',''))) for i,x in enumerate(nodes,1)):raise RuntimeError('Shin page numbering incomplete')
    elif _SELECTED=='ban-cung-lop-dam-dang':
        nodes=[x for x in s.select(ROOT+' .chapter-content__p > img') if re.search(r'/\d+\.webp$',str(x.get('data-src') or x.get('src') or ''))]
        urls=[x.get('data-src') or x.get('src') for x in nodes]
        if len(nodes)<1711 or len(set(urls))!=len(urls):raise RuntimeError('Combined reader pages incomplete or duplicated')
    elif _SELECTED=='freshman':nodes=s.select(ROOT+' .imageChap > img.image-chapter')
    elif _SELECTED=='sweat-and-soap':
        nodes=s.select(ROOT+' [data-page-index]')
        if [x.get('data-page-index') for x in nodes]!=[str(i) for i in range(len(nodes))]:raise RuntimeError('Toonz virtual slots incomplete')
    elif _SELECTED=='partner-roulette':
        nodes=s.select(ROOT+' .image-page[data-page]')
        if [x.get('data-page') for x in nodes]!=[str(i) for i in range(1,len(nodes)+1)]:raise RuntimeError('Partner Roulette page numbering incomplete')
    else:
        nodes=s.select(ROOT+' img.chapter-img.wp-manga-chapter-img')
        if any(not re.search(r'\bImage\s+'+str(i)+r'$',str(x.get('alt',''))) for i,x in enumerate(nodes,1)):raise RuntimeError('Fight Class page numbering incomplete')
    if not nodes:raise RuntimeError('Native reader contains no page slots')
    return nodes


def script_download_expected(raw_html,page_url):
    s,u=_document(raw_html,page_url)
    return [(str(i),u+'#reader-page-'+str(i)) for i in range(1,len(_slots(s))+1)]


def after_chapter_visit(page,page_url):
    s,u=_await_document(page,lambda raw,url:_document(raw,url,page_url))
    n=len(_slots(s));print(f'NATIVE_READER_READY {TITLE}: {n} page slots',flush=True)


def prepare_ordered_dom_slot(page,chapter_url,ordinal):
    if _SELECTED!='shin-cau-be-but-chi':return
    s,u=_document(page.content(),page.url,chapter_url)
    nodes=_slots(s)
    if ordinal>len(nodes):raise RuntimeError('Shin slot disappeared')
    node=nodes[ordinal-1]
    if node.find_parent(class_='mtp-blur-wrapper') is None:return
    # The site's own close timer starts only when the wrapper enters the
    # viewport. Do not wait here: let the ordered-DOM loop revisit this slot
    # at its existing bounded cadence, while the native timer runs normally.
    # Only the site's displayed, enabled close control may be clicked.
    container='.mtp-blur-wrapper:has(> img[alt='+json.dumps(node['alt'],ensure_ascii=False)+'])'
    receipt=page.context.bridge.rpc('script_dom_dismiss',{
        'url':u,'ordinal':ordinal,'container_selector':container,
        'control_selector':'.mtp-unlock-notice.visible .mtp-close-x.show[title="Đóng"]',
    },timeout=25)
    if receipt.get('state') not in ('positioned','waiting','dismissed','absent'):
        raise RuntimeError('Unverified native close-control receipt')
    print(f'SOURCE_NATIVE_NOTICE page={ordinal} state={receipt["state"]}',flush=True)


# Per-child generated script; the reusable bridge performs all byte handling.
# Stable native attributes survive lazy loading and virtual mounts.
CHAPTER_DOWNLOAD_JS=r'''(() => {
const routes=__ROUTES__, match=routes.filter(r=>location.host===r.host&&new RegExp('^(?:'+r.path+')$').test(location.pathname));
if(match.length!==1)throw Error('Native chapter route is outside installed adapter catalog');
const {key,root:rootSel}=match[0], root=document.querySelector(rootSel), url=location.origin+location.pathname;
if(!root||document.querySelectorAll(rootSel).length!==1)throw Error('Native reader root unavailable');
let nodes=[],selectors=[];
const q=s=>JSON.stringify(s), all=s=>[...root.querySelectorAll(s)];
if(key==='shin-cau-be-but-chi'){
 nodes=all('.page-box img[alt*="Trang "]'); selectors=nodes.map((x,i)=>{if(!new RegExp('\\bTrang\\s+'+(i+1)+'$').test(x.alt))throw Error('Shin slot numbering');return '.page-box img[alt='+q(x.alt)+']:not(.mtp-blur-wrapper img)';});
}else if(key==='ban-cung-lop-dam-dang'){
 nodes=all('.chapter-content__p > img').filter(x=>/\/\d+\.webp$/.test(x.getAttribute('data-src')||x.getAttribute('src')||''));
 selectors=nodes.map(x=>{const u=x.getAttribute('data-src')||x.getAttribute('src');const p=x.parentElement;if(p.parentElement!==root||p.tagName!=='P')throw Error('Unexpected combined reader wrapper');const n=[...root.children].filter(y=>y.tagName==='P').indexOf(p)+1;return 'p.chapter-content__p:nth-of-type('+n+') > img[src='+q(u)+']';});
}else if(key==='freshman'){
 nodes=all('.imageChap > img.image-chapter'); selectors=nodes.map((x,i)=>{const u=x.getAttribute('data-src')||x.getAttribute('src');if(!u)throw Error('Freshman slot missing identity');return '.imageChap > img.image-chapter:is([data-src='+q(u)+'],[src='+q(u)+'])';});
}else if(key==='sweat-and-soap'){
 nodes=all('[data-page-index]');selectors=nodes.map((x,i)=>{if(x.getAttribute('data-page-index')!==String(i))throw Error('Toonz slot numbering');return '[data-page-index="'+i+'"] > img[data-dimmable]';});
}else if(key==='partner-roulette'){
 nodes=all('.image-page[data-page]');selectors=nodes.map((x,i)=>{if(x.getAttribute('data-page')!==String(i+1))throw Error('Partner slot numbering');return '.image-page[data-page="'+(i+1)+'"] > img.reading-image';});
}else{
 nodes=all('img.chapter-img.wp-manga-chapter-img');selectors=nodes.map((x,i)=>{if(!new RegExp('\\bImage\\s+'+(i+1)+'$').test(x.alt))throw Error('Fight slot numbering');return 'img.chapter-img.wp-manga-chapter-img[alt='+q(x.alt)+']';});
}
if(!nodes.length||new Set(selectors).size!==nodes.length)throw Error('Empty/duplicate page slots');
let loaded=0; const items=selectors.map((selector,i)=>{const im=root.querySelector(selector);if(im?.complete&&im.naturalWidth&&im.naturalHeight&&!im.currentSrc.includes('/placeholder.jpg'))loaded++;const k=String(i+1);return {key:k,order:i+1,url:url+'#reader-page-'+k,filename:k.padStart(4,'0')+'.png',selector};});
return {url,items,total:items.length,loaded};
})()'''.replace('__ROUTES__',json.dumps([{'key':key,'host':urlsplit(v[1]).netloc,'path':v[3],'root':v[4]} for key,v in _SERIES.items() if v[3] is not None],ensure_ascii=True))



_MANGADEX_CAPTURE = {'magic-kaito': ('247fe684-e74b-42f9-ae63-0c410a663408', {'39': '47fe8f2e-ecff-40ef-ab10-0a63aa1756b4', '38': 'c9dd806f-c298-47dd-8028-2a4745f8a9ba', '37': '3350d3eb-6e16-4ba5-959f-17fc2e255e69', '36.5': '53bfa659-a385-446b-9601-0230258f683c', '36': '712b5bd3-ce8e-4191-a636-cc263d5b4e85', '35': '66571d1a-034f-4caf-bc1f-10ac31a486f6', '34': '73e5b6c1-6da8-40e5-91ef-029a002cca71', '33': '37dae4f3-bae4-427a-83eb-231ad80aa467', '32': '1516df11-fd5a-4440-bc3c-e928a7d052ae', '31': '5a71b305-5e33-4455-857b-c6c18829a4ca', '30': '44490fd0-88c4-4dab-863f-cf1a86b9f128', '29': '202137dd-81ee-4fc7-8362-1d1fe56c4439', '28': '03549d2c-57eb-4e5f-bc8c-2b8812d2f71d', '27': '7742245c-4393-4e7a-9e95-6573859bc232', '26': '0da58c27-dedf-4c60-b43f-6b8f5660920a', '25': '0998f4fb-901f-4730-af58-06ad16fb8a89', '24': '1f32e2d6-8450-4ea2-9e43-b50ee2edeb93', '23': '9088570b-2545-4116-bf41-5207bb7436a2', '22': '6597749c-261e-42fc-8546-545a2faf44ef', '21': '7f8937bb-9d0d-404a-b8ae-e010b19fd7ac', '20': '8cbe34d6-62b5-4748-84dd-ac7e0d0bf083', '19': '99f2eaeb-0907-4430-8542-1834cd4439c3', '18': '8a6cc0fe-a0d6-4940-8dfd-4554d5f2442b', '17': '5d5f50cf-a3e2-4a3e-900d-12f6f3d9a579', '16': '65376972-7f4d-4527-b5b8-9f8d5cf72361', '15': '98bccc61-8d8e-43dc-81d2-1f4c12cd2acb', '14': 'fd07a88d-7456-482e-9d21-d14cc38de2b2', '13': 'c3840ce2-78eb-450d-9960-4e4b22888b15', '12': '622ff198-61ef-4fee-8f8f-fef08211b9ce', '11': 'f0a0c50a-681a-4ae7-80bd-ecad8934efb5', '10': '56d8a315-d9b5-4205-ac90-bab9315de57f', '9': 'b4b6fece-ab59-470c-ac76-2a2433c049d8', '8': 'c9349971-63cd-4741-bc6c-1fc3436e7a3e', '7': '03e2c554-45f8-46b0-a961-f9d29aa7ad48', '6': 'ecd63d14-384e-4117-8ce3-76a18ca3f44d', '5': 'b50fa85b-a479-40b9-9b9c-8429c20f4611', '4': '2aebed45-07a2-4640-947a-fbffa6f7f892', '3': '83128bab-1dbe-4930-a3fb-b5aa69fae7d5', '2': 'd5252a15-e29f-4987-bff9-b078602e8794', '1': '8a949f61-cfea-4e0e-8db5-83e4f221e917'}), 'shounen-no-abyss': ('5439fe65-5b3a-420e-9ef4-27c9bcc49c5a', {'183': '104b3f0e-8d2b-4d05-b08c-1052f8477cea', '182': '58c24b27-ce8a-43c2-8117-1cd17dc309bc', '181': '024166c2-68be-47c0-95a6-a480a9b501dc', '180': '49810aaf-3b38-4e02-ad4f-850f24d84f1b', '179': 'bb00a3fa-3262-40e5-892f-d96e4847a357', '178': '132fd9f8-865a-403d-91d2-d7dabf7b8ee1', '177': 'a86363c5-9f79-49eb-be81-17e6dc41ba9c', '176': '68a2fe2c-ad8b-4729-a7e9-6ec6c376bf41', '175': '623d02c6-8b05-4aff-881b-f63e782837ba', '174': '341a0dd7-db49-4917-a166-e661639f27b6', '173': '0ea9ba63-4df8-4b5e-8ac1-a92cff0dd120', '172': '4d03bf43-fa3e-4b68-929c-e83b2d761b10', '171': '6fadfc0c-6a50-4fa9-a8be-56fbfabc6d9f', '170': 'becc2451-bd9f-45ee-a293-cc9d7eed1b61', '169': 'd1f7cb28-f0fb-4ac6-86a2-6f2aa7c61ba2', '168': '62badeef-c1fb-468b-af65-49e63edbadcf', '167': '9280477d-5204-4f2b-8b1f-2a65ae4beb6e', '166': '0220bc19-847e-42b6-8f6a-b42603308383', '165': 'd4036342-76d8-4a6a-b009-41687790170b', '164': 'a3aa3728-0ce2-41c1-984f-ffc6bba0879f', '163': '1c8bdc2e-5d3e-4bb7-8715-45ea4524b114', '162': 'cb9f4df2-3737-495d-b47d-cfce5f9382c1', '161': 'b6241856-d26c-419c-ac5d-e9f6e8d22bdc', '160': '309469c6-6c24-42b7-b36c-561fd0814166', '159': '7e1d242b-a26f-4fa3-864a-66a5db042c39', '158': '67f5e7ec-9e5b-48c0-9da9-493274630e1f', '157': 'e2d378be-fb8a-4764-8ea8-84e4b05084da', '156': 'b5169a99-a309-4e1b-a1e2-a22f21ecf811', '155': 'd3413acf-6a50-47db-a167-a75e00f15458', '154': '7a0a965e-0ff3-4255-a950-33cbe68ab54f', '153': 'cb311880-ee3e-4ee2-823d-76c0d9a9fada', '152': 'd3ce4876-a94f-4590-8ffc-d9172045bbe5', '151': '8e97993c-9d40-4133-9a80-d6a2f7781595', '150': '3f3120ed-e471-4823-98f9-4edba0160d8d', '149': 'c502de1d-708b-4c41-9b0b-5a645543e550', '148': '94cac9c9-45b6-4349-943f-c3e82ef47627', '147': '93359e64-f6ec-4fb3-b779-a9da3da45703', '146': '71050a8a-e1aa-486f-9214-5c32a68236ef', '145': 'cf42a369-754c-4634-be56-ed5da1884de9', '144': 'a0354585-f336-464f-8dc3-0aef58f4a3af', '143': '2a8c7fca-ee8d-4a13-b9cd-a9c9e4b18051', '142': 'a16d68db-1635-40a4-8ca3-aa7e1ffcbb41', '141': '6200eff2-4ad7-4c32-a459-95cfbcccee01', '140': '31167c33-7fb7-4814-a0e0-8699d5890cb1', '139': 'b22e0225-14b6-42b8-9243-29bd7f1f66ca', '138': 'f51b18b6-30c0-4732-ab44-3fb28a004a31', '137': '5767bcb1-e404-448e-959a-9cc5ae2a0e0e', '136': '029428d7-2e89-4595-8f69-c9d148e05533', '135': '93380dac-96d7-422b-bfcc-6c64601508e4', '134': '51eb5c18-35ee-4a17-a164-e64bc67a2fee', '133': 'a20f4d12-385a-47a1-8b29-4883baf11f25', '132': '2b513966-3fba-4891-8945-5bc6ff7700c0', '131': 'bb3a643b-b83c-4ba2-a88a-fc885154bccd', '130': '328d9659-72de-4c62-8a35-7c3bb66e0f03', '129': '754c2e23-e853-436a-843a-0ea33edc3815', '128': '9f4f9953-53b7-4949-bca0-d4aa876b8589', '127': 'a63476ba-48cf-402e-8a2e-1d07f90fab81', '126': '8c1cbe12-c349-4dfc-b44a-a9599c96d9f9', '125': '65f45669-9917-454d-8c73-ca24fc7ddd12', '124': '1de2fcfb-0f4b-45e4-8ff7-9e26d4d77c39', '123': '9f474c52-b8d8-4e7d-9bb2-f4a65cef9cb4', '122': 'd3690be9-16ef-4cc0-81d6-53f5d805dfae', '121': '9bc507f4-3020-44bf-97e9-05d9d56a9e27', '120': 'e79edca3-f09b-4f1c-aa23-b051c891f18a', '119': 'ff705336-1fb4-410a-8950-5c5e012df539', '118': '73491b1e-d9d6-4c70-8e97-106fbba80429', '117': '5ebfb8c8-d725-46a9-a1ba-2d8517dad5e4', '116': 'f02d7086-c10a-45bb-b7b6-01c834b8dd15', '115': '0435d69c-5bab-4112-9e19-d767d59424e8', '114': '37e5fc66-4cce-41f2-8fcd-fbff9416a31f', '113': '15869108-22af-405f-b33d-69f43b5beff7', '112': '05761954-96e0-43e1-a22c-c6f1c71dd56d', '111': '0ae6f8d8-86d9-497d-ba18-45b1b250e8fd', '110': '3f0d86f2-c63f-44a6-b691-a8b2b417d129', '109': '4b228cdd-e236-4de8-acee-7bde1a87774f', '108': '2a75b60a-718e-4077-8cee-b9e1f1f4a161', '107': '5196b108-af71-4a82-b315-889b59a3c4ad', '106': 'd397917b-38b6-4aaf-a873-c41963ff936d', '105': '33585ccd-7b40-4ad8-964e-ce82222c2aa2', '104': 'cb6a73bc-9e86-43f4-bb46-8932909be84f', '103': 'd907b5ed-9e1a-4684-a96a-8fa8448a77b1', '102': 'f076962d-2148-4314-98f4-3092db31c0f3', '101': '532af4c8-aecd-497c-9c41-16e745dd2764', '100': 'e981acb8-cfef-4971-af8e-c21cd9e96a14', '99': '2f01674f-926c-4d36-bf58-9f3b8893d1f6', '98': '0e4386a6-10cd-4e21-ac4a-7272aca5e714', '97': '47cc0c93-1364-498a-b792-fbf6edbf4be0', '96': '13fb8b7d-ce2e-4a3b-9748-ce1cb52aa904', '95': '42823e01-3ffd-4192-8843-15be92ccc4e2', '94': 'f0bfd331-2651-430f-ab96-65d5d333650d', '93': 'eabff42e-df4b-4fe3-882a-7844713e2767', '92': '0efaad6d-0c99-4812-9f7f-7deac825f3be', '91': '1e434d6d-17d5-4401-bd0d-e3ef6e6dd503', '90': '24009d8e-6f88-4933-8530-b9b4e9b7dd92', '89': '4367d268-dc27-4de1-ac3d-9983e8b4cef2', '88': '8bb7ca68-e8ae-4bac-93a8-03df151f0ced', '87': 'd085fd18-8439-4265-88c9-4cc267789c69', '86.5': '8383b24e-f089-4644-89c4-ccc1c17377cc', '86': '67c37e58-cddf-47dd-b46e-0ab10d896da9', '85': '1c431a96-1428-403c-9a5a-34f300ac5f62', '84': '3d2921df-3dac-4590-923d-097b6f321260', '83': 'c027e5b3-8a6d-4871-916a-e759d43b4f03', '82': '114a843f-c694-4808-acfa-4f7fe15babb6', '81': '5e699217-c00f-4bc5-99ce-c5a218a14d47', '80': '0953b520-eed3-466a-b1ac-1164b93d4637', '79.5': 'cf01088c-b142-41ce-9e98-5d57a3d4d7a6', '79': '461dcf01-791f-4aa6-a983-0340ff976619', '78': '20c12606-7261-489f-880a-1277945cc936', '77': '0e444bd9-c78e-4eb2-8de2-0e5aa3d449cf', '76': 'cb716afc-b253-4319-aef2-6df69e104208', '75': 'b3de54a4-7cc5-4f8a-8ee0-885d0bce32ca', '74': '346df659-5f21-4f9f-be07-763aed05684c', '73': 'd16341c0-71ec-4f07-b949-d96ceed7db35', '72': '861dad69-28a0-4f1e-8ff7-e9f96b21f6f6', '71': '1b6c46b5-f3a5-4f57-ab19-c9076fb3f083', '70': '8cee7969-661d-4f6f-b745-4d101def1b28', '69': '04ff30f5-61e1-4f6e-ae07-b5a556e585b9', '68': 'a062e287-b266-4f02-adb1-5052216893ec', '67': '3db278e8-aec6-4f6c-9c44-79eb2125c33f', '66': 'e8b375c4-8b9e-4f08-b404-11dc8705d5ca', '65': 'b161a383-e761-4f42-873e-b5f5728e98f9', '64': '6910dea0-f9d9-4f1e-a497-dd76787b4f2f', '63': '751dd570-ab2e-4f3d-b325-e8483accfbcb', '62': 'ecfd7c49-0598-4ff5-b40c-1984c568b50e', '61': '523c2132-52f6-4fd1-a18b-8a4e079388c2', '60': '4aa866bb-c12b-4f2a-bcaa-0d8dd77958ee', '59': '563ad8f7-c37e-4f41-9f2e-69d966a542e8', '58': 'c001e4eb-d751-4f7d-8514-b7239aa09421', '57': 'dc620599-bc51-4fc2-8444-f2d7d515f87c', '56': '3265814f-caf4-4ff0-88c0-22a1ac44c22d', '55': 'f996e22e-363c-4f74-8059-402ff2712ab1', '54': 'e2e76c06-39f3-4f30-9c0d-b3629edaed8a', '53': 'a4205ed0-c388-4f41-9dc5-b7f8c2e68bf5', '52': 'e4d5c0c8-f1e1-4f57-b383-e0f8d486bab1', '51': '4325dc78-92aa-4f38-8a1a-0fb43665b35b', '50': 'c20bb9e1-0d30-4f2a-ae5a-979a87212a73', '49': '5c8ae31d-f741-4fd7-bfbe-1b424f84a03a', '48': '82a897dd-295e-4fbb-89c1-d5ca81fec779', '47': '6e8652b6-177f-4f04-8185-99357e82672b', '46': '73193eb1-68e1-47c4-bf18-5549bd0ccc9d', '45': '44feed3a-2562-4ffc-afb7-acd942ee6d60', '44': '5cff77e7-4693-4f80-90a4-03e361d43197', '43': '6bcecc8c-96d9-4d56-9457-5f4fc0b35e61', '42': 'cadc9a60-e7fa-4e2d-871a-11ddeb70f257', '41': '075e40fd-39b7-4975-944b-c4cea6f011c8', '40': 'a18da850-fa89-4baa-aa20-7dbcbd11e3f4', '39': 'f35b9c43-3698-4e75-8015-10ddeaf1f935', '38': '090c2210-6302-440e-9bec-cc46c3297a85', '37': 'ba2925b8-d3c8-4598-9f9c-b566902368ab', '36': '09cafd00-2909-463f-a07d-7357466b7445', '35': 'ec2eaa80-0463-4bbd-b625-b9208334f0cb', '34': '77d375c5-e223-4a5a-ab2d-5e2390170763', '33': '2a58a1ba-8562-48e5-81bf-63e2f28ea2d8', '32': '0d87a8fe-6183-4a7c-82fa-6b6815ba2c52', '31': 'a06e0010-9720-4acb-b3f2-7bd54b1cdd76', '30': '94a659ab-1076-4095-81ac-cc0a9466fc87', '29': '24e858de-170a-41c3-8ce6-6226855a48ce', '28': 'd61b2927-b48d-4525-96c9-a4c237023491', '27': 'e9a4f9ef-6606-43fc-be44-9ab675e859c8', '26': '60a7b668-4622-4fb4-a269-5937f0be477d', '25': 'b6e7c480-f927-4033-bfd2-eba849f59d34', '24': '87fd4470-d0e0-4f04-8178-8fdbf67a65a0', '23': 'e7b3f206-17f9-4a69-a401-9c74841e659e', '22': '4232d570-aa9d-49b2-9cc9-e242c039a0a6', '21': '837bd3dd-fd86-4b03-a19e-4500037331df', '20': '33c23529-47eb-4bba-ab10-1572632c05cf', '19': 'db2b5031-bd66-4004-b37c-aa5e06efdec5', '18': '6f6d08c1-8a62-4f0c-907d-aa8098acc85c', '17': '16fb75bf-f0f1-447a-ab47-c50126c4b6bf', '16': '8c0bd4e7-bf48-4ca6-b139-77e4596f9e6e', '15': '8a6abdd7-5af3-4483-ab55-43bfb452bcd5', '14': '7b357b11-cb64-4e7f-98e3-43e8b82ce4ac', '13': '931d9ccd-ee0e-4de7-b4af-49899994ee8d', '12': 'f8595532-1a68-43eb-96ea-e1e8285687e8', '11': '41b6a25e-0365-4806-880f-e714f7469344', '10': 'd8310472-cd67-4f8c-901d-d68b47dfb21b', '9': 'aed14408-42ea-489f-b225-36ac946e4a6b', '8': 'ac9832fb-4473-43fd-a0a1-e7f70c5cba2c', '7': 'be39a0cc-ae66-4fcd-b511-abc7cc006c52', '6': 'bdc655fb-551a-4df5-a2f0-9a57f3a1f0f7', '5': '4e6c2680-0227-49b1-a883-5f8ae4d52e78', '4': '97c9d8dc-e514-4afa-a35d-f3bdfb34607b', '3': '342348a8-4f0c-411c-9c24-42fe0a16e2e6', '2': '84014354-2929-4a02-8d1c-851dfe22c56f', '1': '8425f08f-dbcc-43b1-bb2e-a7a4d0842108'})}
if _MD:
    import base64
    import threading
    import requests
    BASE = "https://mangadex.org"
    MANGA_ID, _CAPTURED = _MANGADEX_CAPTURE[_SELECTED]
    PAGE_TOTAL_SELECTORS = (".reader--meta.page",)
    TITLE_SELECTORS = (".reader--header-manga",)
    # MangaDex uses its native catalog + exact public manifest / decoded-blob
    # hooks below, not the generated ordered-DOM JavaScript transport.
    # Keep the declared mode consistent with the script opt-out so preflight
    # does not demand a generated file that manifest generation removes.
    CHAPTER_DOWNLOAD_TRANSPORT = 'native'
    CHAPTER_DOWNLOAD_JS = None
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
        return _await_document(page,fn)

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
