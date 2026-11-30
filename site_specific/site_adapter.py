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
import os, json, re, time
from decimal import Decimal
from urllib.parse import urljoin, urlsplit
from bs4 import BeautifulSoup

_SERIES={
 'bulmaxoolong':('BulmaXOolong','hentairead-bulmaxoolong','https://hentairead.com/hentai/bulmaxoolong/english/','https://hentairead.com/hentai/bulmaxoolong/english/*','', 'BulmaXOolong'),
 'chainsaw-man-colored':('Chainsaw Man Colored','readchainsawman-colored','https://ww6.readchainsawman.com/chapter/chainsaw-man-colored-chapter-1/','https://ww6.readchainsawman.com/chapter/chainsaw-man-colored-chapter-*','','Chainsaw Man Colored'),
 'duty-after-school':('Duty After School','comix-duty-after-school','https://comix.to/title/81rl8-afterschool-military-activity/6314100-chapter-1','https://comix.to/title/81rl8-afterschool-military-activity/*','81rl8','Afterschool Military Activity'),
 'hive':('Hive','comix-hive','https://comix.to/title/221k2-hive/6556920-chapter-0','https://comix.to/title/221k2-hive/*','221k2','Hive'),
 'sirens-lament':("Siren's Lament",'comix-sirens-lament','https://comix.to/title/mjlr0-sirens-lament/6309600-chapter-0','https://comix.to/title/mjlr0-sirens-lament/*','mjlr0',"Siren's Lament"),
}
SERIES_QUEUE=tuple((k,v[0]) for k,v in _SERIES.items())
_SELECTED=os.environ.get('COMIC_ARCHIVER_QUEUE_ITEM') or SERIES_QUEUE[0][0]
_TITLE,SOURCE_NAME,DEFAULT_START_URL,_MATCH,_HID,_SOURCE_TITLE=_SERIES[_SELECTED]
SERIES_SLUG_HINT=_SELECTED
_BASE=DEFAULT_START_URL.rsplit('/',1)[0] if _HID else DEFAULT_START_URL
SOURCE_BROWSER_TRANSPORT='extension'
STATE_STORAGE_MODE='scoped'
TITLE_ADAPTER_VERSION='native-five-series-ordered-dom-v1' if not _HID else 'comix-native-official-menu-v1'
ALLOWED_HOSTS=tuple(dict.fromkeys(urlsplit(v[2]).hostname for v in _SERIES.values()))
BRIDGE_IMAGE_HOSTS=('447.brittanyswrites.site', '447.gentlegoodsstore.site', '447.quietluxuryshop.site', 'cdn.readchainsawman.com', 'lov.markscorner.site', 'lov.meganwrites.site', 'lov.tylerspace.site', 'rxn.ashleywrites.site', 'rxn.cozycornerstories.site', 'rxn.gentlelivingnotes.site', 'rxn.lifebetweenlines.site', 'rxn.lifeinpixels.site', 'rxn.realtalkjournal.site', 'rxn.simplelivingshop.site', 'rxn.softstylemarket.site', 'rxn.softvisualstudio.site', 'rxn.visualstorystudio.site')
EXTENSION_MATCHES=tuple(v[3] for v in _SERIES.values())
TITLE_SELECTORS=('title',)
CHAPTER_LIST_SELECTORS=CHAPTER_MENU_SELECTORS=NEXT_NAV_SELECTORS=PREV_NAV_SELECTORS=()
READER_SELECTORS=('main.rpage-main .rpage-main__inner',) if _HID else ('#readingImages',) if _SELECTED=='bulmaxoolong' else ('.js-pages-container',)
PAGE_TOTAL_SELECTORS=('.rpage-progress .rpage-progress__seg',) if _HID else ('#readingImages > .reading-page > img',) if _SELECTED=='bulmaxoolong' else ('.js-pages-container > .text-center > img.js-page',)
IMAGE_ATTRIBUTES=('data-src','src')
IMAGE_PLACEHOLDER_URL_MARKERS=('data:image/gif',)
SOURCE_CONFIRMED_MISSING_PANELS={}

# Source-owned malformed CDN references: only the Chainsaw Man reader can
# declare this fault. A normal URL, pending lazy image, or decoded image is
# never excused. Apply the same rule to later chapters, not just chapter 10.
def confirmed_broken_source_reference(page_url, key, broken):
    if _SELECTED != 'chainsaw-man-colored' or not isinstance(broken, dict):
        return False
    if broken.get('decoded') is not False or broken.get('complete') is not True:
        return False
    if not re.fullmatch(r'[1-9]\d*', str(key)):
        return False
    chapter = urlsplit(page_url)
    if (chapter.scheme, chapter.netloc) != ('https', 'ww6.readchainsawman.com') or not re.fullmatch(r'/chapter/chainsaw-man-colored-chapter-\d+(?:\.\d+)?/', chapter.path):
        return False
    raw = broken.get('url')
    if not isinstance(raw, str):
        return False
    image = urlsplit(raw)
    if (image.scheme, image.netloc) != ('https', 'cdn.readchainsawman.com'):
        return False
    # The server prepended its own CDN path to an already absolute URL.
    # The exact pattern appears in Chapter 10 / Page 12. Do not construct
    # a replacement URL or assume that an arbitrary HTTP failure is this fault.
    prefix = '/file/mangap/'
    if not image.path.startswith(prefix):
        return False
    try:
        embedded = urlsplit(image.path[len(prefix):])
        return (embedded.scheme in ('http', 'https') and bool(embedded.hostname)
                and bool(embedded.path.strip('/')) and not embedded.username
                and not embedded.password)
    except ValueError:
        return False

CHAPTER_DOWNLOAD_TRANSPORT='ordered-dom'
_DIALOG='.rpage-modal--chaplist'
_ROW=_DIALOG+' button.rpage-chaplist__item'
_NAV=_DIALOG+' .npager button.npager__num'

def _comix_chapter_url(raw):
    u=urlsplit(urljoin(_BASE+'/',str(raw or '')))
    if u.scheme!='https' or u.netloc!='comix.to' or u.query or u.fragment: return None
    if not re.fullmatch(re.escape(urlsplit(_BASE).path)+r'/\d+-chapter-\d+(?:\.\d+)?',u.path):return None
    return 'https://comix.to'+u.path

def _number(s):
    return format(Decimal(str(s)).normalize(),'f')

def _route(url):
    m=re.fullmatch(r'.*/(\d+)-chapter-(\d+(?:\.\d+)?)',url)
    return int(m[1]),_number(m[2])

def series_slug_from_url(url): return SERIES_SLUG_HINT if _chapter_url(url) else None

def _json(soup,id):
    el=soup.select_one('script#'+id+'[type="application/json"]')
    try: return json.loads(el.string or el.get_text()) if el else {}
    except (ValueError,TypeError):return {}

def _comix_title_from_html(soup):
    data=_json(soup,'initial-data'); detail=data.get('queries',{}).get(json.dumps(['manga','detail',_HID],separators=(',',':')),{})
    return _TITLE if detail.get('hid')==_HID and detail.get('title')==_SOURCE_TITLE else None

def _comix_document(raw,url):
    s=BeautifulSoup(raw,'html.parser'); u=_chapter_url(url)
    read=_json(s,'initial-data').get('read',{}); sync=_json(s,'syncData')
    if not u or title_from_html(s)!=_TITLE or read.get('mangaHid')!=_HID:raise RuntimeError('Native reader not ready or wrong series')
    ident,num=_route(u)
    if read.get('chapterId')!=ident or _number(read.get('chapterNumber'))!=num or sync.get('manga_id')!=_HID or _number(sync.get('number'))!=num:raise RuntimeError('Native chapter identity mismatch')
    # The native reader attribution is authoritative, not the default firstChapterUrl
    # (which in this capture points to the OTHER release).
    groups={e.get_text(' ',strip=True) for e in s.select('.rpage-main strong,.rpage-cmpanel__like-attribution strong') if e.parent.get_text(' ',strip=True).startswith('Translated by ')}
    if groups!={'WebToon'}:raise RuntimeError('Reader is not the selected WebToon edition: '+str(groups))
    return s,u

def _comix_slots(s):
    roots=s.select(READER_SELECTORS[0]);
    if len(roots)!=1:raise RuntimeError('Native reader root not ready')
    nodes=roots[0].select(':scope > .rpage-page[data-page]')
    progress=s.select('.rpage-progress .rpage-progress__seg')
    if not nodes or len(nodes)!=len(progress):raise RuntimeError('Native page count disagrees with progress controls')
    for i,(node,seg) in enumerate(zip(nodes,progress),1):
        if node.get('data-page')!=str(i) or seg.get('aria-label')!=f'Go to page {i}':raise RuntimeError('Native page sequence invalid')
        imgs=node.select(':scope > img.rpage-page__img')
        if len(imgs)>1 or (imgs and imgs[0].get('alt')!=f'Page {i}'):raise RuntimeError('Native page identity mismatch')
    return len(nodes)

def _quiet(fn,page):
    # A new route can be visible before its native chapter JSON has hydrated.
    # A first mismatch is provisional, not grounds for the full 10s wait.
    # Already-ready documents have no artificial delay. During each grace
    # interval do not poll, navigate, click, scroll, or reload the browser.
    try:
        return fn(page.content(),page.url)
    except (RuntimeError,ValueError,ArithmeticError) as exc:
        print('BROWSER_READER_INITIAL_GRACE: native reader/catalog not ready: '
              +str(exc)+'; rechecking after 2s before any 10s wait.',flush=True)
    time.sleep(2)
    try:
        return fn(page.content(),page.url)
    except (RuntimeError,ValueError,ArithmeticError) as exc:
        from reusable.browser_bridge import _quiet_reader_image_wait
        _quiet_reader_image_wait('native reader/catalog not ready: '+str(exc))
    return fn(page.content(),page.url)

def _comix_after_chapter_visit(page,page_url):
    def validate(raw,url):
        if _chapter_url(url)!=_chapter_url(page_url):raise RuntimeError('Reader redirected')
        return _comix_slots(_comix_document(raw,url)[0])
    _quiet(validate,page)

def _comix_script_download_expected(raw_html,page_url):
    s,u=_comix_document(raw_html,page_url)
    return [(str(i),u+'#reader-page-'+str(i)) for i in range(1,_comix_slots(s)+1)]

def _menu(s):
    dialogs=s.select(_DIALOG)
    if len(dialogs)!=1:raise RuntimeError('Native chapter dialog not mounted')
    rows={}
    for b in s.select(_ROW):
        group=b.select_one('.rpage-chaplist__group'); n=b.select_one('.rpage-chaplist__num'); t=b.select_one('.rpage-chaplist__title')
        if not group or group.get_text(' ',strip=True)!='WebToon' or not group.select_one('[aria-label="Official"]'):continue
        if not n or not re.fullmatch(r'Ch\.\d+(?:\.\d+)?',n.get_text(strip=True)):raise RuntimeError('Unexpected official row')
        k=_number(n.get_text(strip=True)[3:]); label=n.get_text(strip=True)+(' · '+t.get_text(' ',strip=True) if t else '')
        if k in rows:raise RuntimeError('Duplicate official chapter '+k)
        rows[k]=label
    pages=[int(b.get_text(strip=True)) for b in s.select(_NAV) if b.get_text(strip=True).isdigit()]
    active=s.select_one(_NAV+'[aria-current="page"]')
    return rows,pages,int(active.get_text(strip=True)) if active else 1

def _click(page,selector,text=None):
    return page.context.bridge.rpc('catalog_button',{'url':page.url,'selector':selector,'text':text},timeout=35)

def _wait(page,fn):
    end=time.monotonic()+25
    while True:
        s=BeautifulSoup(page.content(),'html.parser')
        try:
            result=fn(s)
            if result is not None:return result
        except (RuntimeError,ValueError):pass
        if time.monotonic()>=end:raise RuntimeError('Native menu did not settle')
        time.sleep(.5)

def _comix_custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    page=context.pages[0] if context.pages else context.new_page()
    # Catalog starts on the known official seed, even if caller supplied another
    # release as the website's default first chapter.
    if _chapter_url(page.url)!=DEFAULT_START_URL:visit(page,DEFAULT_START_URL)
    soup,u=_quiet(_comix_document,page)
    if not soup.select_one(_DIALOG):
        _click(page,'button.rpage-floatctl__chap[aria-label="Chapter list"]')
        soup=_wait(page,lambda s:s if s.select_one(_ROW) else None)
    rows,pages,current=_menu(soup)
    lock=soup.select_one(_DIALOG+' .rpage-chaplist__lock input')
    if not lock:raise RuntimeError('Native edition lock unavailable')
    if not lock.has_attr('checked'):
        page.context.bridge.rpc('catalog_label',{'url':page.url,'selector':_DIALOG+' label.rpage-chaplist__lock'},timeout=35)
        soup=_wait(page,lambda s:s if s.select_one(_DIALOG+' .rpage-chaplist__lock.is-on') else None)
        rows,pages,current=_menu(soup)
    # Pagination may expose only a moving window (particularly long series).
    # Walk native numbered controls, not guessed URLs, until the frontier is exhausted.
    seen_pages={current}; titles=dict(rows); discovered=set(pages)|{current}
    for _ in range(1000):
        available=set(pages)-seen_pages
        if not available:break
        index=min(available)
        prior_text=tuple(b.get_text(' ',strip=True) for b in soup.select(_ROW))
        _click(page,_NAV,str(index))
        def settled(s):
            r,p,a=_menu(s)
            current_text=tuple(b.get_text(' ',strip=True) for b in s.select(_ROW))
            return (s,r,p,a) if a==index and current_text and current_text!=prior_text else None
        soup,r,pages,a=_wait(page,settled)
        if set(titles)&set(r):raise RuntimeError('Native catalog page repeated or changed')
        titles.update(r);seen_pages.add(a);discovered.update(pages)
    if seen_pages!=discovered or seen_pages!=set(range(1,max(seen_pages)+1)):
        raise RuntimeError('Native catalog pagination incomplete')
    if _route(DEFAULT_START_URL)[1] not in titles or len(titles)<6:raise RuntimeError('Official native catalog incomplete')
    print(f'NATIVE_OFFICIAL_MENU_COMPLETE pages={len(seen_pages)} official_chapters={len(titles)}',flush=True)
    # Native syncData provides the exact opaque Next URL. Validate every
    # destination's number AND WebToon attribution; never fabricate release IDs.
    chapters=[]; seen=set(); expected=sorted(titles,key=Decimal)
    for i,k in enumerate(expected):
        if i:visit(page,u)
        soup,actual=_quiet(_comix_document,page)
        if actual!=u or _route(actual)[1]!=k or actual in seen:raise RuntimeError('Native WebToon next chain differs from official catalog at '+k)
        seen.add(actual);chapters.append(chapter_class(k,titles[k],actual))
        print(f'NATIVE_OFFICIAL_CHAPTER chapter={k} title={titles[k]} discovered={len(chapters)}',flush=True)
        nxt=_json(soup,'syncData').get('next_chapter_url')
        if i+1<len(expected):
            u=_chapter_url(nxt)
            if not u or _route(u)[1]!=expected[i+1]:raise RuntimeError('Native next link does not match official menu after '+k)
    if _chapter_url(_json(soup,'syncData').get('next_chapter_url')):raise RuntimeError('Official menu did not reach final native chapter')
    return chapters

def chapter_title_from_html(soup,fallback):
    # Catalog label already retains the verified official title.
    return fallback



def _chapter_url(raw):
    if _HID:return _comix_chapter_url(raw)
    u=urlsplit(urljoin(DEFAULT_START_URL,str(raw or '')))
    if u.scheme!='https' or u.netloc!=urlsplit(DEFAULT_START_URL).netloc or u.query or u.fragment:return None
    if _SELECTED=='bulmaxoolong':
        base=urlsplit(DEFAULT_START_URL).path
        return DEFAULT_START_URL if u.path==base or re.fullmatch(re.escape(base)+r'p/[1-9]\d*/?',u.path) else None
    return 'https://'+u.netloc+u.path.rstrip('/')+'/' if re.fullmatch(r'/chapter/chainsaw-man-colored-chapter-\d+(?:\.\d+)?/?',u.path) else None

def _other_number(url):
    return '1' if _SELECTED=='bulmaxoolong' else _number(re.search(r'chapter-(\d+(?:\.\d+)?)/?$',url)[1])

def chapter_identity(anchor,url,label):
    u=_chapter_url(url)
    if not u:raise RuntimeError('Outside selected comic')
    return _route(u)[1] if _HID else _other_number(u)

def title_from_html(soup):
    if _HID:return _comix_title_from_html(soup)
    if _SELECTED=='bulmaxoolong':
        h=soup.select_one('#readingNavTop .detail-name'); c=soup.select_one('link[rel="canonical"]')
        return _TITLE if h and h.get_text(' ',strip=True)==_TITLE and c and _chapter_url(c.get('href')) else None
    t=soup.title.get_text(strip=True) if soup.title else ''
    return _TITLE if re.fullmatch(r'Chainsaw Man Colored Chapter \d+(?:\.\d+)?',t) else None

def _other_document(raw,url):
    s=BeautifulSoup(raw,'html.parser'); u=_chapter_url(url)
    if not u or title_from_html(s)!=_TITLE:raise RuntimeError('Wrong or unready native reader')
    c=s.select_one('link[rel="canonical"]') or s.select_one('meta[property="og:url"]')
    if not c or _chapter_url(c.get('href') or c.get('content'))!=u:raise RuntimeError('Reader URL mismatch')
    if _SELECTED=='chainsaw-man-colored' and _number(s.title.get_text(strip=True).split()[-1])!=_other_number(u):raise RuntimeError('Reader title/URL mismatch')
    return s,u

def _hentai_total(s):
    # The title is presentation metadata and may omit "Page N of M" in
    # all-pages mode. Prefer the actual native navigator, not mounted images.
    counter=s.select_one('#totalPage')
    text=counter.get_text(strip=True) if counter else ''
    count=int(text) if re.fullmatch(r'[1-9]\d*',text) else None
    rows=s.select('#pagesList > [data-paged]')
    if rows:
        if any(r.get('data-paged')!=str(i) or r.get_text(strip=True)!=str(i) for i,r in enumerate(rows,1)):
            raise RuntimeError('Native page menu sequence invalid')
        if count is not None and count!=len(rows):raise RuntimeError(f'Native page menu/counter disagree: menu={len(rows)} counter={count}')
        count=len(rows)
    if count is None:
        m=re.search(r'Page\s+\d+\s+of\s+(\d+)',s.title.get_text(strip=True) if s.title else '',re.I)
        count=int(m[1]) if m else None
    if not count:raise RuntimeError('Native page total unavailable')
    return count

def _hentai_slots(s):
    roots=s.select('#readingImages'); total=_hentai_total(s)
    if len(roots)!=1:raise RuntimeError('Native reader root absent')
    nodes=roots[0].select(':scope > .reading-page')
    if len(nodes)!=total:raise RuntimeError(f'Native page wrappers not ready: wrappers={len(nodes)} expected={total}')
    for i,node in enumerate(nodes,1):
        imgs=node.select(':scope > img')
        if node.get('data-page')!=str(i) or len(imgs)>1 or (imgs and imgs[0].get('data-page')!=str(i)):
            raise RuntimeError(f'Native page ordering mismatch at {i}')
    return total

def _other_slots(s,u):
    if _SELECTED=='bulmaxoolong':return _hentai_slots(s)
    roots=s.select(READER_SELECTORS[0]); imgs=s.select(PAGE_TOTAL_SELECTORS[0])
    if len(roots)!=1 or not imgs:raise RuntimeError('Reader slots absent')
    if any(im.get('alt')!=f'{_TITLE} Chapter {_other_number(u)} - Page {i}' for i,im in enumerate(imgs,1)):raise RuntimeError('Native image order mismatch')
    return len(imgs)

def _other_catalog(raw,url,cls):
    s,u=_other_document(raw,url)
    if _SELECTED=='bulmaxoolong':
        # The one-volume catalog does not depend on which reader mode mounted
        # the images. The complete plan is verified AFTER switching modes.
        _hentai_total(s)
        return [cls('1',_TITLE,u)]
    _other_slots(s,u)
    groups=[]
    for menu in s.select('select[aria-label="Select Chapter"]'):
        rows={}
        for o in menu.select('option[value]'):
            label=o.get_text(' ',strip=True); v=_chapter_url(o['value'])
            if not v:
                if label=='View all chapters':continue
                raise RuntimeError('Unexpected native catalog row')
            k=_other_number(v)
            if k in rows:raise RuntimeError('Duplicate chapter')
            rows[k]=(label,v)
        groups.append(rows)
    if len(groups)<2 or groups[0]!=groups[1] or len(groups[0])<97 or _other_number(u) not in groups[0]:raise RuntimeError('Native chapter lists incomplete or disagree')
    return [cls(k,*groups[0][k]) for k in sorted(groups[0],key=Decimal)]

def custom_chapters(raw_html,page_url,chapter_class):
    return None if _HID else _other_catalog(raw_html,page_url,chapter_class)

def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    if _HID:return _comix_custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit)
    try:return _other_catalog(seed_html,seed_url,chapter_class)
    except (RuntimeError,ValueError):
        page=context.pages[0] if context.pages else context.new_page()
        return _quiet(lambda raw,url:_other_catalog(raw,url,chapter_class),page)

def after_chapter_visit(page,page_url):
    if _HID:return _comix_after_chapter_visit(page,page_url)
    def validate(raw,url):
        s,u=_other_document(raw,url)
        if u!=_chapter_url(page_url):raise RuntimeError('Wrong chapter')
        if _SELECTED=='bulmaxoolong':_hentai_total(s)
        else:_other_slots(s,u)
        return s
    s=_quiet(validate,page)
    if _SELECTED!='bulmaxoolong':return
    def all_pages_ready(html):
        _,u=_other_document(str(html),page.url)
        if u!=_chapter_url(page_url):raise RuntimeError('Wrong chapter')
        total=_hentai_slots(html)
        if html.select('#readingImages > .reading-page.hidden'):return None
        if html.body and 'reading-mode-single-page' in html.body.get('class',[]):return None
        return total
    try:
        if all_pages_ready(s):return
    except RuntimeError:pass
    # Use the native All Pages option before checking the full slot list.
    # Single-page mode may have only one wrapper, or many hidden wrappers.
    if not s.select_one('#pageModeSettingToggle[checked]'):
        page.context.bridge.rpc('catalog_label',{'url':page.url,'selector':'label#pageModeSettingToggleBtn'},timeout=35)
    page.context.bridge.rpc('catalog_label',{'url':page.url,'selector':'label[for="all-pages-mode"]'},timeout=35)
    _wait(page,all_pages_ready)

def script_download_expected(raw_html,page_url):
    if _HID:return _comix_script_download_expected(raw_html,page_url)
    s,u=_other_document(raw_html,page_url)
    return [(str(i),u+'#reader-page-'+str(i)) for i in range(1,_other_slots(s,u)+1)]

def title_catalog_url(saved_url):return DEFAULT_START_URL

def native_chapter_titles_from_catalog(raw_html,page_url):
    if _HID:
        s,_=_comix_document(raw_html,page_url)
        return _menu(s)[0] if s.select_one(_DIALOG) else {}
    return {x[0]:x[1] for x in _other_catalog(raw_html,page_url,lambda *args:args)}

def accept_catalog_title(chapter_id,title):return bool(title)


CHAPTER_DOWNLOAD_JS=r"""(() => {
 const u=new URL(location.href); let url=location.href, nodes=[],selector,loaded=0;
 if(u.origin==='https://comix.to'){
  const m=u.pathname.match(/^\/title\/(mjlr0-sirens-lament|81rl8-afterschool-military-activity|221k2-hive)\/(\d+)-chapter-(\d+(?:\.\d+)?)$/);
  const read=JSON.parse(document.querySelector('#initial-data').textContent).read;
  if(!m||read.mangaHid!==m[1].split('-')[0]||read.chapterId!==Number(m[2])||read.chapterNumber!==Number(m[3]))throw Error('Wrong chapter');
  const roots=document.querySelectorAll('main.rpage-main .rpage-main__inner');if(roots.length!==1)throw Error('Reader root missing');
  nodes=[...roots[0].querySelectorAll(':scope > .rpage-page[data-page]')];
  const progress=[...document.querySelectorAll('.rpage-progress .rpage-progress__seg')];if(nodes.length!==progress.length)throw Error('Native count mismatch');
  selector=(n,i)=>{if(nodes[i].dataset.page!==n||progress[i].getAttribute('aria-label')!=='Go to page '+n)throw Error('Native order mismatch');const imgs=nodes[i].querySelectorAll(':scope > img.rpage-page__img');if(imgs.length>1||(imgs.length&&imgs[0].alt!=='Page '+n))throw Error('Native image mismatch');return '.rpage-page[data-page="'+n+'"] > img.rpage-page__img';};
 }else if(u.origin==='https://hentairead.com'&&/^\/hentai\/bulmaxoolong\/english\/(?:p\/\d+\/?)?$/.test(u.pathname)){
  url=document.querySelector('link[rel="canonical"]').href;
  const roots=document.querySelectorAll('#readingImages');if(roots.length!==1)throw Error('Native reader root absent');
  nodes=[...roots[0].querySelectorAll(':scope > .reading-page')];
  const countText=document.querySelector('#totalPage')?.textContent.trim()||'';
  let total=/^[1-9]\d*$/.test(countText)?Number(countText):null;
  const menu=[...document.querySelectorAll('#pagesList > [data-paged]')];
  if(menu.length){if(menu.some((row,i)=>row.dataset.paged!==String(i+1)||row.textContent.trim()!==String(i+1)))throw Error('Native page menu sequence invalid');if(total!==null&&total!==menu.length)throw Error('Native page menu/counter disagree');total=menu.length;}
  if(total===null)total=Number((document.title.match(/Page\s+\d+\s+of\s+(\d+)/i)||[])[1]);
  if(!total||nodes.length!==total)throw Error('Native page wrappers not ready: '+nodes.length+'/'+total);
  selector=(n,i)=>{const imgs=nodes[i].querySelectorAll(':scope > img');if(nodes[i].dataset.page!==n||imgs.length>1||(imgs.length&&imgs[0].dataset.page!==n))throw Error('Native page order mismatch');return ':scope > .reading-page[data-page="'+n+'"] > img[data-page="'+n+'"]';};
 }else if(u.origin==='https://ww6.readchainsawman.com'){
  const m=u.pathname.match(/^\/chapter\/chainsaw-man-colored-chapter-(\d+(?:\.\d+)?)\/$/);if(!m)throw Error('Wrong chapter');
  const roots=document.querySelectorAll('.js-pages-container');if(roots.length!==1)throw Error('Reader root missing');nodes=[...roots[0].querySelectorAll(':scope > .text-center > img.js-page')];
  selector=(n,i)=>{const alt='Chainsaw Man Colored Chapter '+m[1]+' - Page '+n;if(nodes[i].alt!==alt)throw Error('Native page order mismatch');return ':scope > .text-center > img.js-page[alt="'+alt+'"]';};
 }else throw Error('Unconfigured reader');
 if(!nodes.length)throw Error('Reader slots absent');
 const items=nodes.map((node,i)=>{const n=String(i+1),sel=selector(n,i),im=node.tagName==='IMG'?node:node.querySelector('img');if(im?.complete&&im.naturalWidth>0&&im.naturalHeight>0&&!im.currentSrc.startsWith('data:'))loaded++;return {key:n,order:i+1,url:url+'#reader-page-'+n,filename:n.padStart(4,'0')+'.png',selector:sel};});
 return {url,items,total:items.length,loaded};
})()"""
