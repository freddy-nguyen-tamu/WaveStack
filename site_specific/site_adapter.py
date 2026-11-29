"""Four independent native-reader jobs, selected in fresh queue children."""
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
import os
import re
import time
from decimal import Decimal
from urllib.parse import urljoin, urlsplit
from bs4 import BeautifulSoup
import json

# One installed extension for all four explicit series; only the selected
# series is accepted by Python and the per-run bridge binds its own origin.
_SERIES = {
    'red-light': ('Red Light', 'manhwaread.com', '/manhwa/red-light/', 'chapter-01/', '#imagesList', '.image-page[data-page]', ' > img.reading-image', 'data-page', 1),
    'cohabitation': ('Cohabitation!', 'www.toongod.org', '/webtoon/cohabitation/', 'chapter-1/', '.reading-content', '.page-break > img.wp-manga-chapter-img[id]', '', 'id', 0),
    'can-i-help-you-ajeossi': ('Can I Help You? (Ajeossi)', 'toonily.com', '/serie/can-i-help-you-7638c564/', 'chapter-1/', '.reading-content', '.page-break > img.wp-manga-chapter-img[id]', '', 'id', 0),
    'loser-team-201': ('Loser (Team 201)', 'toonz.to', '/manga/loser-team-201/', 'chapter/0', 'main div:has(> div[data-page-index])', ':scope > div[data-page-index]', ' > img[data-dimmable]', 'data-page-index', 0),
}
SERIES_QUEUE=tuple((k,v[0]) for k,v in _SERIES.items())
_SELECTED=os.environ.get('COMIC_ARCHIVER_QUEUE_ITEM') or SERIES_QUEUE[0][0]
if _SELECTED not in _SERIES: raise ValueError('Unknown series queue member: '+_SELECTED)
_SERIES_TITLE,_HOST,_PREFIX,_SEED,_ROOT,_SLOTS,_CHILD,_ATTR,_FIRST=_SERIES[_SELECTED]
SOURCE_NAME={'red-light':'manhwaread','cohabitation':'toongod','can-i-help-you-ajeossi':'toonily','loser-team-201':'toonz'}[_SELECTED]+'-'+_SELECTED
SERIES_SLUG_HINT=_SELECTED
SOURCE_BROWSER_TRANSPORT='extension'
STATE_STORAGE_MODE='scoped'
TITLE_ADAPTER_VERSION='native-four-series-ordered-dom-v2' if _SELECTED=='can-i-help-you-ajeossi' else 'native-four-series-ordered-dom-v1'
# Explicit one-time source replacement, only for the selected queue member.
# Never infer a reset from a change of domain or title.
ARCHIVE_SOURCE_RESET = ({'id':'ajeossi-toonily-20261129-v1',
    'slug':_SELECTED, 'old_scope':'mangadna-can-i-help-you-ajeossi',
    'old_url_prefix':'https://mangadna.com/manga/can-i-help-you-ajeossi/'}
    if _SELECTED=='can-i-help-you-ajeossi' else None)
ALLOWED_HOSTS=tuple(v[1] for v in _SERIES.values())
# Only observed CDN hosts for passive eager capture. No new CDN fetches.
BRIDGE_IMAGE_HOSTS=('i.tngcdn.com','data.tnlycdn.com')
EXTENSION_MATCHES=tuple('https://'+v[1]+v[2]+'*' for v in _SERIES.values())
_BASE='https://'+_HOST+_PREFIX
DEFAULT_START_URL=_BASE+_SEED
TITLE_SELECTORS=('h1',)
CHAPTER_LIST_SELECTORS=()
CHAPTER_MENU_SELECTORS=()
NEXT_NAV_SELECTORS=()
PREV_NAV_SELECTORS=()
READER_SELECTORS=(_ROOT,)
PAGE_TOTAL_SELECTORS=(_ROOT+' '+_SLOTS,)
IMAGE_ATTRIBUTES=('data-src','data-original','data-lazy-src','src')
IMAGE_PLACEHOLDER_URL_MARKERS=()
SOURCE_CONFIRMED_MISSING_PANELS={}
CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom'


def _chapter_url(raw,base=None):
    p=urlsplit(urljoin(base or _BASE,str(raw or '')))
    if p.scheme!='https' or p.netloc!=_HOST or not p.path.startswith(_PREFIX) or p.query or p.fragment: return None
    route=p.path[len(_PREFIX):].rstrip('/')
    if _SELECTED=='loser-team-201': pattern=r'chapter/\d+(?:\.\d+)?(?:-[a-z0-9]+)*'
    else: pattern=r'chapter-\d+(?:[.-]\d+)?(?:-[a-z0-9]+)*'
    if not re.fullmatch(pattern,route): return None
    # Native routes have different trailing slash conventions. Preserve canonical style.
    return _BASE+route+('/' if _SELECTED in ('red-light','cohabitation','can-i-help-you-ajeossi') else '')


def _number(text):
    m=re.match(r'^(?:Chapter|Ch\.)\s*(\d+(?:\.\d+)?)(?=$|[\s:–—-])',str(text).strip(),re.I)
    return format(Decimal(m.group(1)).normalize(),'f') if m else None


def _route_number(url):
    route=url[len(_BASE):].rstrip('/')
    m=re.match(r'chapter[-/](\d+(?:[.-]\d+)?)',route)
    if not m: raise RuntimeError('Unrecognized chapter route: '+route)
    return format(Decimal(m.group(1).replace('-','.')).normalize(),'f')


def series_slug_from_url(url): return SERIES_SLUG_HINT if _chapter_url(url) else None

def chapter_identity(anchor,url,label):
    url=_chapter_url(url)
    if not url: raise RuntimeError('Outside selected series')
    ident=_route_number(url); n=_number(label)
    if n is not None and n!=ident: raise RuntimeError('Native chapter number conflicts with route: '+str(label))
    return ident


def _canonical(soup):
    rows=soup.select('link[rel="canonical"]')
    return _chapter_url(rows[0].get('href')) if len(rows)==1 else None


def title_from_html(soup):
    if not _canonical(soup): return None
    if _SELECTED=='can-i-help-you-ajeossi':
        heading=soup.select_one('#chapter-heading')
        if heading and re.fullmatch(r'Can I Help You\?\s+Chapter\s+'+re.escape(_route_number(_canonical(soup)))+r'(?:\s+.*)?',heading.get_text(' ',strip=True),re.I): return _SERIES_TITLE
        return None
    if any(_SERIES_TITLE.casefold() in h.get_text(' ',strip=True).casefold() for h in soup.select('h1,h2,title')): return _SERIES_TITLE
    return None


def _document(raw,page_url):
    soup=BeautifulSoup(raw,'html.parser'); u=_chapter_url(page_url)
    if not u or _canonical(soup)!=u or title_from_html(soup)!=_SERIES_TITLE: raise RuntimeError('Wrong or unready native chapter document: '+str(page_url))
    return soup,u


def _native_catalog(raw,page_url):
    soup,current=_document(raw,page_url)
    if _SELECTED=='loser-team-201':
        # The supplied native selects contain only the current chapter. Their
        # opaque option IDs are NOT URL slugs. Use native forward navigation.
        return None
    if _SELECTED=='red-light': groups=[soup.select('a.chapter-item[href]')]
    elif _SELECTED=='cohabitation': groups=[m.select('option[data-redirect]') for m in soup.select('select.single-chapter-select')]
    else:
        groups=[soup.select('#'+region+' .chapter-options .chapter-option[data-redirect]') for region in ('manga-reading-nav-head','manga-reading-nav-foot')]
        if any(not rows for rows in groups): raise RuntimeError('Native Toonily header/footer catalog not ready')
    catalogs=[]
    for rows in groups:
        if not rows: continue
        entries={}
        for a in rows:
            raw_url=a.get('href') or a.get('data-redirect') or a.get('data-c')
            u=_chapter_url(raw_url,_BASE); label=a.get_text(' ',strip=True)
            if not u or not label: raise RuntimeError(f'Invalid native row: {raw_url!r}, {label!r}')
            k=chapter_identity(a,u,label)
            if _SELECTED=='can-i-help-you-ajeossi' and (a.get('data-value')!=u[len(_BASE):].rstrip('/') or _number(label)!=k):
                raise RuntimeError('Native Toonily menu route/label disagreement')
            if k in entries and entries[k]!=(u,label): raise RuntimeError('Conflicting native chapter identity '+k)
            entries[k]=(u,label)
        catalogs.append(entries)
    if not catalogs or any(x!=catalogs[0] for x in catalogs[1:]): raise RuntimeError('Native chapter menus missing or disagree')
    entries=catalogs[0]
    if current not in {u for u,_ in entries.values()}: raise RuntimeError('Native catalog omits current chapter')
    # These counts were verified in the supplied full native menus. They are
    # lower bounds for detecting a partially hydrated menu, not archive hints.
    minimum={'red-light':66,'cohabitation':54,'can-i-help-you-ajeossi':64}[_SELECTED]
    if len(entries)<minimum: raise RuntimeError(f'Native catalog incomplete: {len(entries)} of at least {minimum} captured entries')
    return [(k,*entries[k]) for k in sorted(entries,key=Decimal)]


def _toonz_title(soup,url):
    number=_route_number(url)
    # Actual native h1 is the title + chapter label. Prefer a richer native
    # heading when present; the chapter number is independently checked.
    for h in soup.select('h1'):
        label=h.get_text(' ',strip=True)
        if label.startswith(_SERIES_TITLE):
            label=label[len(_SERIES_TITLE):].strip(' -–—:')
            if _number(label)==number:
                options=[o.get_text(' ',strip=True) for o in soup.select('select[aria-label="Chapter"] option[selected]')]
                richer=[t for t in options if _number(t)==number and re.sub(r'^(?:Chapter|Ch\.)\s*\d+(?:\.\d+)?','',t,flags=re.I).strip(' -–—:')]
                return max([label,*richer],key=len)
    raise RuntimeError('Native chapter heading missing or inconsistent: '+url)


def _toonz_next(soup,current):
    links={_chapter_url(a.get('href'),current) for a in soup.select('a[aria-label="Next chapter"][href]')}
    if None in links or len(links)>1: raise RuntimeError('Conflicting native next chapter controls')
    return next(iter(links),None)


def _quiet_retry(fn,page):
    try: return fn(page.content(),page.url)
    except RuntimeError as first:
        # No browser RPC, reload, clicks or scrolls during this grace period.
        # Active verification is handled separately by the existing guard.
        from reusable.browser_bridge import _quiet_reader_image_wait
        _quiet_reader_image_wait('native reader/catalog not ready: '+str(first))
        return fn(page.content(),page.url)


def custom_chapters(raw_html,page_url,chapter_class):
    rows=_native_catalog(raw_html,page_url)
    return None if rows is None else [chapter_class(k,label,u) for k,u,label in rows]


def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    if _SELECTED!='loser-team-201':
        try: chapters=custom_chapters(seed_html,seed_url,chapter_class)
        except RuntimeError:
            page=context.pages[0] if context.pages else context.new_page()
            chapters=_quiet_retry(lambda raw,url:custom_chapters(raw,url,chapter_class),page)
        print(f'NATIVE_MENU_COMPLETE logical_chapters={len(chapters)} series={_SERIES_TITLE}',flush=True)
        return chapters
    # A partial hydrated select is not a complete catalog. Follow the actual
    # same-series Next controls (no invented chapter routes or image scrolling).
    # The seed's advertised count is a lower-bound check only, never a fabricated list.
    page=context.pages[0] if context.pages else context.new_page()
    current=_chapter_url(seed_url); seen=set(); chapters=[]; raw=seed_html; advertised=0
    while current:
        if current in seen or len(seen)>=1000: raise RuntimeError('Native chapter traversal loop or limit')
        try: soup,u=_document(raw,current)
        except RuntimeError: soup,u=_quiet_retry(lambda html,url:_document(html,current),page)
        desc=soup.select_one('meta[name="description"]')
        m=re.search(r'\b(\d+)\s+chapters\b',str(desc.get('content','')) if desc else '',re.I)
        if m: advertised=max(advertised,int(m.group(1)))
        k=_route_number(u); label=_toonz_title(soup,u)
        if any(ch.chapter_id==k for ch in chapters): raise RuntimeError('Duplicate native chapter identity: '+k)
        seen.add(u); chapters.append(chapter_class(k,label,u))
        print(f'NATIVE_NEXT_CATALOG chapter={k} title={label} discovered={len(chapters)}',flush=True)
        nxt=_toonz_next(soup,u)
        if not nxt:
            if advertised and len(chapters)<advertised:
                # Allow normal hydration once; do not synthesize a missing route.
                from reusable.browser_bridge import _quiet_reader_image_wait
                _quiet_reader_image_wait('native next link absent before advertised catalog count')
                soup,_=_document(page.content(),u); nxt=_toonz_next(soup,u)
                if not nxt: raise RuntimeError(f'Incomplete native catalog: {len(chapters)} of advertised {advertised}')
            else: break
        if Decimal(_route_number(nxt))<=Decimal(k): raise RuntimeError('Native next chapter is not forward')
        visit(page,nxt); raw=page.content(); current=nxt
    print(f'NATIVE_MENU_COMPLETE logical_chapters={len(chapters)} series={_SERIES_TITLE}',flush=True)
    return chapters


def chapter_title_from_anchor(anchor,fallback): return fallback

def chapter_title_from_html(soup,fallback):
    u=_canonical(soup)
    if not u: return fallback
    if _SELECTED=='loser-team-201':
        try: return _toonz_title(soup,u)
        except RuntimeError: return fallback
    try:
        return next((label for _,target,label in _native_catalog(str(soup),u) if target==u),fallback)
    except RuntimeError: return fallback


def _slots(soup):
    roots=soup.select(_ROOT)
    if len(roots)!=1: raise RuntimeError('Expected one native reader root')
    nodes=roots[0].select(_SLOTS)
    if not nodes: raise RuntimeError('Native page slots not yet available')
    result=[]
    for i,node in enumerate(nodes):
        n=i+_FIRST; value=node.get(_ATTR,'')
        if _ATTR=='id': good=value==f'image-{n}'
        elif _ATTR=='alt': good=bool(re.search(r'\bPage '+str(n)+r'$',value))
        else: good=str(value)==str(n)
        if not good: raise RuntimeError(f'Native slot sequence invalid at {i+1}: {value!r}')
        if _SELECTED=='red-light':
            im=node.select('img.reading-image')
            if len(im)!=1 or im[0].get('alt')!=f'Page {n}': raise RuntimeError('Reader wrapper/alt disagreement')
        if _SELECTED=='loser-team-201':
            im=node.select('img[data-dimmable]')
            if len(im)>1 or (im and im[0].get('alt')!=f'Page {i+1}'): raise RuntimeError('Reader wrapper/alt disagreement')
        result.append(value)
    return result


def _validated_slots(raw,page_url):
    soup,u=_document(raw,page_url)
    return u,_slots(soup)


def after_chapter_visit(page,page_url):
    def verify(raw,url):
        if _chapter_url(url)!=_chapter_url(page_url): raise RuntimeError('Reader redirected')
        return _validated_slots(raw,page_url)
    _quiet_retry(verify,page)


def script_download_expected(raw_html,page_url):
    u,slots=_validated_slots(raw_html,page_url)
    return [(str(i),u+'#reader-page-'+str(i)) for i in range(1,len(slots)+1)]

# Shared synchronous plan: same exact digest for every queue child. Provider
# rules are generated only from this adapter. No page requests, no CSS edits.
_RULES=[dict(host=v[1],prefix=v[2],root=v[4],slots=v[5],child=v[6],attr=v[7],first=v[8],key=k) for k,v in _SERIES.items()]
CHAPTER_DOWNLOAD_JS=r'''(() => {
 const rules=__RULES__;
 const c=document.querySelector('link[rel="canonical"]');
 if(!c)throw Error('Missing canonical chapter');
 const url=c.href,u=new URL(url);
 const rule=rules.find(r=>u.hostname===r.host&&u.pathname.startsWith(r.prefix));
 if(!rule||u.origin!==location.origin)throw Error('Outside declared series');
 const roots=[...document.querySelectorAll(rule.root)];
 if(roots.length!==1)throw Error('Expected one reader root');
 const nodes=[...roots[0].querySelectorAll(rule.slots)];
 if(!nodes.length)throw Error('Native page slots absent');
 let loaded=0;
 const items=nodes.map((node,i)=>{
   const n=i+rule.first,v=node.getAttribute(rule.attr)||'';
   const good=rule.attr==='id'?v==='image-'+n:rule.attr==='alt'?v.endsWith(' Page '+n):v===String(n);
   if(!good)throw Error('Native slot order invalid at '+(i+1));
   const ims=rule.child?[...node.querySelectorAll(rule.child.trim().slice(1).trim())]:[node];
   if(ims.length>1||(rule.key==='red-light'&&(ims.length!==1||ims[0].alt!=='Page '+n))||(rule.key==='loser-team-201'&&ims.length&&ims[0].alt!=='Page '+(i+1)))throw Error('Native slot identity mismatch');
   if(ims[0]?.complete&&ims[0].naturalWidth>0&&ims[0].naturalHeight>0)loaded++;
   const selector=rule.slots.replace(/\[(?:data-page|data-page-index|id|alt)\]$/, '['+rule.attr+'='+JSON.stringify(v)+']')+rule.child;
   const k=String(i+1);return {key:k,order:i+1,url:url+'#reader-page-'+k,filename:k.padStart(4,'0')+'.png',selector};
 });
 return {url,items,total:items.length,loaded};
})()'''.replace('__RULES__',json.dumps(_RULES,separators=(',',':'),ensure_ascii=False))
