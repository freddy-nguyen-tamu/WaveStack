"""Toonily native reader adapter with an ordered, independent series queue."""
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
# BRIDGE_IMAGE_HOSTS is optional for ordered-dom and loaded-resource reads of
# already-delivered HTTPS bytes. No predeclared CDN is required for a decoded
# image proven by the exact scoped reader slot and managed document. Unknown
# hosts use top-frame resource evidence or matching completed network response
# metadata, never an independent request. Keep explicit bounded host grants for
# native/legacy downloads and optional eager capture of known hosts. Do not use
# all-sites grants, broaden source navigation, disable CORS or fetch unknown URLs.
# === END PERMANENT ADAPTER CONTRACT ===

# Each queue member retains the exact identity used by its individual patch.
# The launcher selects a member in a fresh process; no source files are swapped.
import os
_SERIES = {
    'love-parameter': ('Love Parameter', 'love-parameter-aeb8a349', 'chapter-1/'),
    'refrain-love': ('Refrain Love', 'refrain-love-74e74ba2', 'chapter-1/'),
    'sweet-guy': ('Sweet Guy', 'sweet-guy-ccbdcdd8', 'chapter-0/'),
}
SERIES_QUEUE = tuple((key, item[0]) for key, item in _SERIES.items())
_SELECTED = os.environ.get('COMIC_ARCHIVER_QUEUE_ITEM') or SERIES_QUEUE[0][0]
if _SELECTED not in _SERIES:
    raise ValueError('Unknown series queue member: '+_SELECTED)
_SERIES_TITLE, _SERIES_ROUTE, _SEED = _SERIES[_SELECTED]
SOURCE_NAME = 'toonily-'+_SELECTED
SERIES_SLUG_HINT = _SELECTED
import re
import time
from decimal import Decimal
from urllib.parse import urljoin, urlsplit
from bs4 import BeautifulSoup

SOURCE_BROWSER_TRANSPORT = 'extension'
STATE_STORAGE_MODE = 'scoped'
TITLE_ADAPTER_VERSION = 'toonily-native-options-ordered-dom-v1'
ALLOWED_HOSTS = ('toonily.com',)
# Optional eager capture for the observed host; ordered-dom supports other
# already-delivered HTTPS origins without requiring additional CDN entries.
BRIDGE_IMAGE_HOSTS = ('data.tnlycdn.com',)
_BASE = 'https://toonily.com/serie/' + _SERIES_ROUTE + '/'
DEFAULT_START_URL = _BASE + _SEED
# One generated extension covers the three explicit series routes. The Python
# adapter still accepts only the currently selected series/chapter.
EXTENSION_MATCHES = tuple('https://toonily.com/serie/'+row[1]+'/*' for row in _SERIES.values())
TITLE_SELECTORS = ('#chapter-heading',)
CHAPTER_LIST_SELECTORS = ()  # Native menu entries are DIVs, not anchors.
NEXT_NAV_SELECTORS = ('a.next_page[href]',)
PREV_NAV_SELECTORS = ('a.prev_page[href]',)
CHAPTER_MENU_SELECTORS = ('#manga-reading-nav-head .chapter-trigger',)
READER_SELECTORS = ('.reading-content',)
PAGE_TOTAL_SELECTORS = ('.reading-content .page-break > img.wp-manga-chapter-img',)
IMAGE_ATTRIBUTES = ('data-src','data-original','data-lazy-src','src')
IMAGE_PLACEHOLDER_URL_MARKERS = ('/wp-content/assets/999.png',)
SOURCE_CONFIRMED_MISSING_PANELS = {}
# A captured minimum is only a catalog completeness check, not an archive hint.
_CAPTURED_MINIMUM = 126 if _SERIES_ROUTE == 'love-parameter-aeb8a349' else None
_ROOT = '.reading-content'
_IMAGES = '.page-break > img.wp-manga-chapter-img'
_LABEL = re.compile(r'^Chapter\s+(\d+(?:\.\d+)?)(?=$|[\s:–—-])',re.I)
_NUMERIC_ROUTE = re.compile(r'chapter-(\d+(?:[.-]\d+)?)')
_SPECIAL_ROUTE = re.compile(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*')


def _number(label):
    m = _LABEL.match(str(label).strip())
    if not m:
        raise RuntimeError('Unrecognized native chapter label: '+str(label))
    return format(Decimal(m.group(1)).normalize(),'f')


def _chapter_url(raw, base=None):
    p = urlsplit(urljoin(base or _BASE,str(raw or '')))
    # One native route segment only. Special entries are admitted by the
    # catalog's matching data-value and label, not by guessing chapter URLs.
    prefix='/serie/'+_SERIES_ROUTE+'/'
    if p.scheme!='https' or p.netloc!='toonily.com' or p.query or p.fragment or not p.path.startswith(prefix):
        return None
    route=p.path[len(prefix):].removesuffix('/')
    if not _NUMERIC_ROUTE.fullmatch(route) and (not _SPECIAL_ROUTE.fullmatch(route) or route.startswith('chapter-') or len(route)>45):
        return None
    return 'https://toonily.com'+prefix+route+'/'


def _route_number(url):
    route=url.rstrip('/').rsplit('/',1)[1]
    m=_NUMERIC_ROUTE.fullmatch(route)
    return format(Decimal(m.group(1).replace('-','.')).normalize(),'f') if m else route


def series_slug_from_url(url):
    return SERIES_SLUG_HINT if _chapter_url(url) else None


def chapter_identity(anchor,url,label):
    canonical = _chapter_url(url)
    if not canonical:
        raise RuntimeError('Outside selected Toonily series')
    ident = _route_number(canonical)
    if _LABEL.match(str(label or '')) and _number(label)!=ident:
        raise RuntimeError('Native chapter number disagrees with route')
    return ident


def _native_row(row,current):
    raw_url=str(row.get('data-redirect') or '').strip()
    url=_chapter_url(raw_url,current) if raw_url else None
    label=row.get_text(' ',strip=True)
    val=str(row.get('data-value','')).strip()
    route=url.rstrip('/').rsplit('/',1)[1] if url else ''
    # Non-numbered entries must have the native value and exact route, with a
    # nonempty native title. Keep the same-series and identity checks strict.
    if not url or not label or (val and val!=route):
        raise RuntimeError(f'Invalid native catalog row: value={val!r}, label={label!r}, route={route!r}')
    if _NUMERIC_ROUTE.fullmatch(route):
        if not _LABEL.match(label):
            raise RuntimeError(f'Numeric native route has invalid label: {route!r}, {label!r}')
    elif val!=route or _LABEL.match(label):
        raise RuntimeError(f'Invalid named native catalog entry: {route!r}, {label!r}')
    return chapter_identity(None,url,label),url,label


def _native_order(entries):
    # The menus have an explicit display order. Infer its direction from
    # numeric neighbors, then retain named entries at their native positions.
    # No synthetic chapter numbers or guessed placement for special chapters.
    ids=list(entries)
    numeric=[Decimal(k) for k in ids if re.fullmatch(r'\d+(?:\.\d+)?',k)]
    if len(numeric)>1:
        asc=all(a<b for a,b in zip(numeric,numeric[1:]))
        desc=all(a>b for a,b in zip(numeric,numeric[1:]))
        if not (asc or desc):
            if len(numeric)==len(ids):
                return sorted(entries.items(),key=lambda kv:Decimal(kv[0]))
            raise RuntimeError('Cannot establish named chapter order from inconsistent native menu')
        if desc: ids.reverse()
    elif len(ids)>1:
        # Toonily native menus are newest first (observed header and footer).
        ids.reverse()
    return [(k,entries[k]) for k in ids]


def _canonical(soup):
    nodes=soup.select('link[rel="canonical"]')
    if len(nodes)!=1:
        return None
    return _chapter_url(nodes[0].get('href'))


def title_from_html(soup):
    current = _canonical(soup)
    h = soup.select_one('#chapter-heading')
    if not current or not h:
        return None
    heading=h.get_text(' ',strip=True)
    if heading.casefold().startswith((_SERIES_TITLE+' Chapter ').casefold()):
        return _SERIES_TITLE
    # Native breadcrumb links independently establish title and series.
    for a in soup.select('#manga-reading-nav-head .breadcrumb a[href]'):
        if urljoin(_BASE,a['href']).rstrip('/')==_BASE.rstrip('/') and a.get_text(' ',strip=True).casefold()==_SERIES_TITLE.casefold():
            return _SERIES_TITLE
    return None


def _native_catalog(raw_html,page_url):
    soup=BeautifulSoup(raw_html,'html.parser')
    current=_chapter_url(page_url)
    if not current or _canonical(soup)!=current or title_from_html(soup)!=_SERIES_TITLE:
        raise RuntimeError('Wrong series or chapter document during catalog discovery')
    menus=[]
    for nav in ('#manga-reading-nav-head','#manga-reading-nav-foot'):
        rows=soup.select(nav+' .chapter-options .chapter-option[data-redirect]')
        if not rows:
            continue
        entries={}; selected=[]
        for r in rows:
            number,url,label=_native_row(r,current)
            entry=(url,label)
            if number in entries and entries[number]!=entry:
                raise RuntimeError('Conflicting native chapter releases: '+number)
            entries[number]=entry
            if 'selected' in r.get('class',[]): selected.append(url)
        if selected and selected!=[current]:
            raise RuntimeError('Native catalog selected chapter differs from document')
        menus.append(_native_order(entries))
    if not menus:
        raise RuntimeError('Native chapter menu not populated')
    if any(m!=menus[0] for m in menus[1:]):
        raise RuntimeError('Header and footer chapter catalogs disagree')
    ordered=menus[0]
    entries=dict(ordered)
    if current not in {u for u,_ in entries.values()}:
        raise RuntimeError('Current chapter missing from native catalog')
    if _CAPTURED_MINIMUM and not all(str(n) in entries for n in range(1,_CAPTURED_MINIMUM+1)):
        raise RuntimeError('Live native menu omits chapters verified in supplied capture')
    # Verify native next/previous links agree with the sorted catalog when present.
    urls=[row[1][0] for row in ordered]; ix=urls.index(current)
    for sel,j in ((NEXT_NAV_SELECTORS[0],ix+1),(PREV_NAV_SELECTORS[0],ix-1)):
        links={_chapter_url(a.get('href'),current) for a in soup.select(sel)}
        if links and (not 0<=j<len(urls) or links!={urls[j]}):
            raise RuntimeError('Native navigation disagrees with chapter menu')
    return [(n,url,label) for n,(url,label) in ordered]


def custom_chapters(raw_html,page_url,chapter_class):
    return [chapter_class(n,label,url) for n,url,label in _native_catalog(raw_html,page_url)]


def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    try:
        chapters=custom_chapters(seed_html,seed_url,chapter_class)
    except RuntimeError as initial_error:
        # Some lazy menus hydrate after native interaction. No guessed routes.
        page=context.new_page()
        try:
            visit(page,seed_url)
            deadline=time.monotonic()+20
            clicked=False
            while True:
                raw=page.content()
                try:
                    chapters=custom_chapters(raw,page.url,chapter_class)
                    break
                except RuntimeError as error:
                    if time.monotonic()>=deadline:
                        raise RuntimeError('Native catalog unavailable: '+str(error)) from initial_error
                    if not clicked and not BeautifulSoup(raw,'html.parser').select('.chapter-options .chapter-option[data-redirect]'):
                        # Exact visible native button; no arbitrary page scripts.
                        try:
                            page.context.bridge.rpc('catalog_button',{'url':page.url,'selector':CHAPTER_MENU_SELECTORS[0],'text':None},timeout=10)
                        except Exception:
                            # No blind repeated clicks; allow normal hydration.
                            pass
                        clicked=True
                    time.sleep(.3)
        finally:
            page.close()
    print(f'NATIVE_MENU_COMPLETE logical_chapters={len(chapters)} series={_SERIES_TITLE}',flush=True)
    return chapters


def chapter_title_from_anchor(anchor,fallback): return fallback

def chapter_title_from_html(soup,fallback):
    # Use native selected row for richer title if available. Do not replace a
    # previously discovered subtitle with a generic chapter heading.
    url=_canonical(soup)
    if url:
        for row in soup.select('#manga-reading-nav-head .chapter-option.selected[data-redirect]'):
            try: ident, target, label=_native_row(row,url)
            except RuntimeError: continue
            if target==url and ident==_route_number(url):
                if len(label)>len(fallback): return label
    return fallback


def title_catalog_url(saved_url): return DEFAULT_START_URL

def native_chapter_titles_from_catalog(raw_html,page_url):
    return {n:label for n,_,label in _native_catalog(raw_html,page_url)}


def accept_catalog_title(chapter_id,title):
    ident=str(chapter_id)
    if _LABEL.match(str(title)):
        return _number(title)==ident
    return bool(_SPECIAL_ROUTE.fullmatch(ident) and not ident.startswith('chapter-') and str(title).strip())


def _slots(soup):
    roots=soup.select(_ROOT)
    if len(roots)!=1:
        raise RuntimeError('Expected one native reader container')
    images=roots[0].select(_IMAGES)
    ids=[im.get('id','') for im in images]
    if not ids or any(not re.fullmatch(r'image-\d+',x) for x in ids):
        raise RuntimeError('Missing native reader image IDs')
    nums=[int(x[6:]) for x in ids]
    if nums[0] not in (0,1) or nums!=list(range(nums[0],nums[0]+len(nums))) or len(ids)!=len(set(ids)):
        raise RuntimeError('Native reader image IDs are incomplete or out of order')
    return ids


def after_chapter_visit(page,page_url):
    soup=BeautifulSoup(page.content(),'html.parser')
    expected=_chapter_url(page_url)
    if not expected or _chapter_url(page.url)!=expected or _canonical(soup)!=expected or title_from_html(soup)!=_SERIES_TITLE:
        raise RuntimeError('Reader redirected away from expected series/chapter')
    if not _NUMERIC_ROUTE.fullmatch(expected.rstrip('/').rsplit('/',1)[1]):
        if expected not in {u for _,u,_ in _native_catalog(str(soup),page_url)}:
            raise RuntimeError('Named reader entry not confirmed by native catalog')
    _slots(soup)


CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom'
CHAPTER_DOWNLOAD_JS=r'''(() => {
 const canonical=document.querySelector('link[rel="canonical"]');
 const roots=[...document.querySelectorAll('.reading-content')];
 if(!canonical||roots.length!==1)throw Error('Missing native reader');
 const url=canonical.href;
 const images=[...roots[0].querySelectorAll('.page-break > img.wp-manga-chapter-img')];
 const ids=images.map(im=>im.id);
 if(!ids.length||ids.some(id=>!/^image-\d+$/.test(id)))throw Error('Missing native reader image IDs');
 const nums=ids.map(id=>Number(id.slice(6)));
 if(![0,1].includes(nums[0])||nums.some((n,i)=>n!==nums[0]+i)||new Set(ids).size!==ids.length)throw Error('Incomplete native reader slots');
 const items=ids.map((id,i)=>{const n=String(i+1);return {key:n,order:i+1,url:url+'#reader-page-'+n,filename:n.padStart(4,'0')+'.png',selector:'.page-break > img.wp-manga-chapter-img[id="'+id+'"]'};});
 return {url,items,total:items.length,loaded:images.filter(im=>im.complete&&im.naturalWidth>0&&im.naturalHeight>0).length};
})()'''


def script_download_expected(raw_html,page_url):
    soup=BeautifulSoup(raw_html,'html.parser')
    url=_chapter_url(page_url)
    if not url or _canonical(soup)!=url or title_from_html(soup)!=_SERIES_TITLE:
        raise RuntimeError('Wrong native chapter for script plan')
    return [(str(i),url+'#reader-page-'+str(i)) for i,_ in enumerate(_slots(soup),1)]
