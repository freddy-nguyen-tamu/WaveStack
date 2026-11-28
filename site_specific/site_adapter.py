
"""MangaFire native paginated English chapter catalog and virtualized reader."""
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


import re
import time
from decimal import Decimal
from urllib.parse import urlsplit
from bs4 import BeautifulSoup

SOURCE_BROWSER_TRANSPORT='extension'
SOURCE_NAME='mangafire-mato-seihei-no-slave'
STATE_STORAGE_MODE='scoped'
TITLE_ADAPTER_VERSION='mangafire-native-modal-v1'
_SERIES_TITLE='Mato Seihei no Slave'
SERIES_SLUG_HINT='mato-seihei-no-slave'
_SITE='https://mangafire.to'
_PATH='/title/pj5p9-mato-seihei-no-slave/chapter/'
DEFAULT_START_URL=_SITE+_PATH+'6158040'
ALLOWED_HOSTS=('mangafire.to',)
# Both families are visible in the supplied captures, with different edge hosts.
BRIDGE_IMAGE_HOSTS=('*.mfcdn1.xyz','*.mfcdn3.xyz')
EXTENSION_MATCHES=(_SITE+_PATH+'*',)
TITLE_SELECTORS=()
CHAPTER_LIST_SELECTORS=()
NEXT_NAV_SELECTORS=()
PREV_NAV_SELECTORS=()
CHAPTER_MENU_SELECTORS=('button[aria-label="Chapters"]',)
READER_SELECTORS=('.reader__paged',)
PAGE_TOTAL_SELECTORS=('.reader-progress[aria-valuemax]',)
IMAGE_ATTRIBUTES=('src',)
IMAGE_PLACEHOLDER_URL_MARKERS=()
SOURCE_CONFIRMED_MISSING_PANELS={}
_MENU='.reader-modal__panel.reader-chapters'
_ROWS=_MENU+' .reader-chapters__list > button.reader-chapters__item'
_PAGER=_MENU+' .npager__num[aria-current="page"]'

def _chapter_url(url):
    p=urlsplit(str(url))
    if p.scheme=='https' and p.netloc=='mangafire.to' and not p.query and re.fullmatch(re.escape(_PATH)+r'\d+/?',p.path):
        return _SITE+p.path.rstrip('/')
    return None

def series_slug_from_url(url):
    return SERIES_SLUG_HINT if _chapter_url(url) else None

def chapter_identity(anchor,url,label):
    if not _chapter_url(url): raise ValueError('Unexpected chapter URL')
    match=re.match(r'(?:Ch\.|Chapter)\s*(\d+(?:\.\d+)?)(?:\s|$)',str(label),re.I)
    if not match: raise ValueError('Native chapter number must come from catalog, not opaque route')
    return _number('Ch. '+match.group(1))

def _number(value):
    m=re.fullmatch(r'(?:Ch\.|Chapter)\s*(\d+(?:\.\d+)?)',value.strip(),re.I)
    if not m: raise RuntimeError('Unrecognized native chapter number: '+value)
    return format(Decimal(m.group(1)).normalize(),'f')

def _current(soup):
    pill=soup.select_one('.reader__pill-ch')
    if not pill: raise RuntimeError('Native chapter identity absent')
    m=re.fullmatch(r'Ch\.\s*(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)',pill.get_text(' ',strip=True))
    if not m: raise RuntimeError('Unexpected chapter indicator')
    return _number('Ch. '+m.group(1)),_number('Ch. '+m.group(2))

def title_from_html(soup):
    if soup.select_one('.reader__pill-ch') and soup.title and soup.title.get_text(strip=True).startswith(_SERIES_TITLE+' - Chapter '):
        return _SERIES_TITLE
    return None

def chapter_title_from_html(soup,fallback):
    # The catalog label is authoritative; retain it even if a reader end
    # subtitle is missing or its generic title differs.
    return fallback

def chapter_title_from_anchor(anchor,fallback): return fallback
def title_catalog_url(saved_url): return DEFAULT_START_URL
def native_chapter_titles_from_catalog(raw_html,page_url): return {}
def accept_catalog_title(chapter_id,title): return False

def _soup(page):
    return BeautifulSoup(page.content(),'html.parser')

def _wait(page, predicate, seconds=25):
    end=time.monotonic()+seconds
    while True:
        s=_soup(page)
        result=predicate(s)
        if result is not None and result is not False: return result
        if time.monotonic()>=end: raise RuntimeError('Native reader UI did not reach the requested state')
        time.sleep(.25)

def _click(page,selector,text=None,navigate=False):
    if not _chapter_url(page.url): raise RuntimeError('Outside source chapter scope')
    r=page.context.bridge.rpc('catalog_navigate_button' if navigate else 'catalog_button',
        {'url':page.url,'selector':selector,'text':text},timeout=30)
    if r.get('clicked') is not True: raise RuntimeError('Native button click not confirmed')

def _modal(page):
    s=_soup(page)
    if not s.select_one(_MENU):
        _click(page,'button[aria-label="Chapters"]')
    def ready(s):
        if not s.select_one(_MENU) or not s.select(_ROWS): return None
        tab=s.select_one(_MENU+' .reader-chapters__tab.is-active')
        if not tab or tab.get_text(strip=True)!='Chapters':
            raise RuntimeError('Native chapter menu is not on Chapters tab')
        filters={b.select_one('.select__label').get_text(strip=True):b.select_one('.select__value').get_text(' ',strip=True)
                 for b in s.select(_MENU+' button.select') if b.select_one('.select__label') and b.select_one('.select__value')}
        if 'English' not in filters.get('Lang','') or filters.get('Type')!='All':
            raise RuntimeError('Native catalog must use English and All release types')
        sort=s.select_one(_MENU+' .segment__btn--active')
        if not sort or sort.get_text(strip=True)!='Chapter ↓':
            raise RuntimeError('Native menu must use chapter sorting')
        search=s.select_one(_MENU+' input[type="number"]')
        if search and search.get('value',''): raise RuntimeError('Native menu has an active search')
        return s
    return _wait(page,ready)

def _rows(s):
    out=[]
    for i,b in enumerate(s.select(_ROWS),1):
        n=b.select_one('.reader-chapters__num')
        name=b.select_one('.reader-chapters__name')
        flag=b.select_one('.reader-chapters__flag')
        if not n or not flag or flag.get_text(strip=True)!='🇬🇧':
            raise RuntimeError('Unexpected native catalog row')
        number=_number(n.get_text(' ',strip=True))
        title=name.get_text(' ',strip=True) if name else ''
        official=bool(b.select_one('.reader-chapters__badge[title="Official"]'))
        out.append((number,title,official,i))
    if not out: raise RuntimeError('Empty native chapter catalog page')
    return out

def _pager(s):
    b=s.select_one(_PAGER)
    return int(b.get_text(strip=True)) if b else 1

def _turn_menu(page,s,target):
    # Native pager controls; never infer opaque chapter IDs or URLs.
    while _pager(s)!=target:
        current=_pager(s)
        choice=next((b for b in s.select(_MENU+' .npager__num') if b.get_text(strip=True)==str(target)),None)
        if choice:
            _click(page,_MENU+' button.npager__num',str(target))
            expected=target
        else:
            direction='Next page' if target>current else 'Previous page'
            selector=_MENU+' button[aria-label="'+direction+'"]'
            if not s.select_one(selector): raise RuntimeError('Native catalog pagination ended unexpectedly')
            _click(page,selector)
            expected=current+(1 if target>current else -1)
        old_rows=_rows(s)
        s=_wait(page,lambda z:z if z.select(_ROWS) and _pager(z)==expected and _rows(z)!=old_rows else None)
    return s

def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    page=context.new_page()
    # The managed reader is already open. The engine passed its rendered HTML.
    if not _chapter_url(page.url): visit(page,seed_url)
    seed=_soup(page); _,last_number=_current(seed)
    s=_turn_menu(page,_modal(page),1)
    catalog=[]; seen_pages=set()
    while True:
        p=_pager(s)
        if p in seen_pages or len(seen_pages)>=1000: raise RuntimeError('Native pagination loop')
        seen_pages.add(p)
        rows=_rows(s)
        catalog.extend((n,t,o,p,i) for n,t,o,i in rows)
        print('NATIVE_MENU_PAGE page='+str(p)+' rows='+str(len(rows)),flush=True)
        next_button=s.select_one(_MENU+' button[aria-label="Next page"]')
        # The captured final page has no next button. Some readers omit the
        # arrow but expose a next numbered button; support either native control.
        next_num=any(b.get_text(strip=True)==str(p+1) for b in s.select(_MENU+' .npager__num'))
        if not next_num and (not next_button or next_button.has_attr('disabled')):
            visible_pages=[int(b.get_text(strip=True)) for b in s.select(_MENU+' .npager__num') if b.get_text(strip=True).isdigit()]
            if visible_pages and max(visible_pages)>p: raise RuntimeError('Native pager skipped a page')
            break
        s=_turn_menu(page,s,p+1)
    # One logical English chapter per native number; prefer official variants.
    chosen={}
    for r in catalog:
        n,t,o,_,_=r
        if n not in chosen or (o and not chosen[n][2]): chosen[n]=r
    ordered=sorted(chosen.values(),key=lambda r:Decimal(r[0]))
    if not ordered or ordered[0][0]!='0' or ordered[-1][0]!=last_number:
        raise RuntimeError('Native menu boundaries disagree with reader indicator')
    # Preserve fractional chapters. Do not invent absent integers.
    print(f'NATIVE_MENU_COMPLETE pages={len(seen_pages)} entries={len(catalog)} logical_chapters={len(ordered)}',flush=True)
    result=[]; urls=set()
    for number,title,official,p,i in ordered:
        s=_turn_menu(page,_modal(page),p)
        rows=_rows(s)
        if i>len(rows) or rows[i-1]!=(number,title,official,i):
            raise RuntimeError('Native catalog changed during navigation; no guessed URL')
        selector=_MENU+' .reader-chapters__list > button.reader-chapters__item:nth-child('+str(i)+')'
        _click(page,selector,navigate=True)
        def destination(z):
            try: actual,_=_current(z)
            except RuntimeError: return None
            url=_chapter_url(page.url)
            if actual!=number or not url or not z.select_one('.reader-progress') or z.select_one(_MENU): return None
            # A currently selected chapter may legitimately retain its URL.
            return url
        url=_wait(page,destination)
        if url in urls: raise RuntimeError('Native navigation returned duplicate chapter URL')
        urls.add(url)
        label='Chapter '+number+(' - '+title if title else '')
        result.append(chapter_class(chapter_identity(None,url,label),label,url))
        print(f'NATIVE_CHAPTER_RESOLVED {len(result)}/{len(ordered)} {label} {url}',flush=True)
    return result

def _slots(s):
    progress=s.select_one('.reader-progress[role="progressbar"][aria-valuemax]')
    if not progress: raise RuntimeError('Missing native reader progress')
    total=int(progress['aria-valuemax'])
    labels=[b.get('aria-label') for b in progress.select('button.reader-progress__seg')]
    if total<1 or total>2000 or labels!=['Page '+str(i) for i in range(1,total+1)]:
        raise RuntimeError('Incomplete native page-control catalog')
    return range(1,total+1)

def after_chapter_visit(page,page_url):
    def ready(s):
        if _chapter_url(page.url)!=_chapter_url(page_url) or not s.select_one('.reader__paged'): return None
        try: _slots(s); return True
        except (RuntimeError,ValueError): return None
    _wait(page,ready)

def prepare_ordered_dom_slot(page,chapter_url,ordinal):
    # A virtualized carousel only mounts nearby pages. Use native progress
    # buttons instead of scrolling an image that does not yet exist.
    s=_soup(page)
    if _chapter_url(page.url)!=_chapter_url(chapter_url): raise RuntimeError('Wrong native reader')
    if ordinal not in _slots(s): raise RuntimeError('Invalid page ordinal')
    # Always choose the requested page on native carousel, unless its active
    # spread already contains it. Do not click again if already on target.
    active=s.select_one('.reader__paged .swiper-slide-active img.reader-img[alt="page '+str(ordinal)+'"]')
    if not active:
        _click(page,'.reader-progress button.reader-progress__seg[aria-label="Page '+str(ordinal)+'"]')
    _wait(page,lambda z: True if z.select_one('.reader__paged .swiper-slide-active img.reader-img[alt="page '+str(ordinal)+'"]') else None,seconds=20)

CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom'
CHAPTER_DOWNLOAD_JS=r"""(() => {
 const url=location.href;
 const progress=document.querySelector('.reader-progress[role="progressbar"][aria-valuemax]');
 const root=document.querySelector('.reader__paged');
 if(!progress||!root) throw Error('Missing native reader controls');
 const total=Number(progress.getAttribute('aria-valuemax'));
 const controls=[...progress.querySelectorAll('button.reader-progress__seg')];
 if(!Number.isInteger(total)||total<1||total>2000||controls.length!==total||
    controls.some((b,i)=>b.getAttribute('aria-label')!=='Page '+(i+1))) throw Error('Incomplete native page controls');
 const items=controls.map((_,i)=>{const n=String(i+1);return {key:n,order:i+1,url:url+'#reader-page-'+n,
 filename:n.padStart(4,'0')+'.png',selector:'.swiper-slide-active img.reader-img[alt="page '+n+'"]'};});
 return {url,items,total,loaded:[...root.querySelectorAll('img.reader-img')].filter(im=>im.complete&&im.naturalWidth>0&&im.naturalHeight>0).length};
})()"""

def script_download_expected(raw_html,page_url):
    url=_chapter_url(page_url)
    if not url: raise RuntimeError('Wrong chapter URL')
    return [(str(i),url+'#reader-page-'+str(i)) for i in _slots(BeautifulSoup(raw_html,'html.parser'))]
