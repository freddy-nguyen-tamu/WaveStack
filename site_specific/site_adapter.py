"""Authorized Blogger long-volume queue: catalog and cover mappings captured from user HTML.
Each source post is a separate comic with one complete ordered chapter.
"""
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
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit, urljoin
from bs4 import BeautifulSoup

# Captured catalog: Pasted text(20261130-085954).txt.
# Source spelling and volume numbers are retained (even when URL slugs disagree).
_CATALOG = {2: ('Bí mật hành tinh màu tím (2)',
     'https://truyentranhonlinekt.blogspot.com/2016/01/doremon-tap-2bi-mat-hanh-tinh-mau-tim.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEiX4A2ns6RY5dEfJuoybrxkOPvHePMPv_6_zdPnsgk1eiDWMiTh_G_8pdyRVRgJ04PXp_y1EBMPzUpcaUzM1JVvlKuWp1OOFzyf7sCWzMZPwJUYsLHmuC6hILjTW2erlk2zr82b62B8EFo/s640/Doremon+truyen+dai+Tap+2.jpg'),
 3: ('Pho tượng thần khổng lồ (3)',
     'https://truyentranhonlinekt.blogspot.com/2016/01/doremon-tap-3pho-tuong-than-khong-lo.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEiLRyzNLaq05dTIrk0sICA0-xRBp55mAMbaXz7ETNzo7UJ-2FAgQdi1FMxC8RNC4qYUzxN9okUFTHxa1n3Txok_6S6rthq4J2x9jgXIBvdnfbLLdAuci1FRsvWs2fs7skOGmxcFqJSNPcM/s640/20120501044103%2521Pho_t%25C6%25B0%25E1%25BB%25A3ng_th%25E1%25BA%25A7n_kh%25E1%25BB%2595ng_l%25E1%25BB%2593_%2528tt%2529.jpg'),
 4: ('Lâu đài dưới đáy biển (4)',
     'https://truyentranhonlinekt.blogspot.com/2016/06/doremon-tap-4lau-ai-duoi-ay-bien.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEiKss8Dzp4VJcZjwHy-fkOt9kkLFOQ_45dg5fxY6_eGAxnEYtOagbIPDR1qUp2IFc_WWd3rP3k4N9xerz9RvK8IKLF3YwFnulR9CSP3G3XJQGzhLn8o6rLlYTZcxgxKIV2ok1t9o-YoN3U/s640/lau-dai-duoi-day-bien.jpg'),
 5: ('Nôbita lạc vào xứ quỷ (5)',
     'https://truyentranhonlinekt.blogspot.com/2018/01/doremon-tap-5nobita-lac-vao-xu-quy.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEjdR0sNnj8pGsEr_idUudC7Bw57pFlJ2xu8qik9slYTcleI1v5k4iti2Q2FhjngiC6h-rLCKp9-MO29YmNp8VYobCpWRfgJ62GsXL5j8mYhDLCVh6gehyeKaexKETvZzUHaOOXI6HyxwDA/s640/Doremon+truyen+dai+Tap+5+.jpg'),
 6: ('Tên độc tài vũ trụ (6)',
     'https://truyentranhonlinekt.blogspot.com/2016/06/doremon-tap-6ten-oc-tai-vu-tru.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgcFrgwwdw4YRAtF1gKGKTayzcKrX3oTHLmmRHIwde-fmmmu3lXwvPThCTkr9u9KeGfLoMvgmtUpE92uLv4CHyGp8SpI5fwcafZ2chbLLAp599UYoqZS3CQhpU__nZ5GMUPVGkNeWxtmNQ/s640/6_7.jpg'),
 7: ('Cuộc xâm lăng của binh đoàn rôbôt (7)',
     'https://truyentranhonlinekt.blogspot.com/2016/06/doremon-tap-7cuoc-xam-lang-cua-binh-oan.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEiJxcMU-mZ6Hs040_VwPNJqLrWykdrvM3OoFFcwHafJvRNUeo3kRoTPx5NIAwDz0W8k1nX3hcoWFRTsL7C0G0TCp0rTsG5gkWmG08CZ4unH3U6DMNkR40gl0xXp1oVVTUoqZJmVLZRH8nw/s640/Vol07_001.jpg'),
 8: ('Cuộc phiêu lưu vào lòng đất (8)',
     'https://truyentranhonlinekt.blogspot.com/2018/01/truyen-dai-doremon-tap-8cuoc-phieu-luu.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhu5j61HwLMCYB8aIOzldMTU8dVkNhgnufb5UAZe7aznyjE13AejKVrQrRpGIEjn5aoPq5_VCaLVBMUG8qNKcJ9uL70qP0QPIrvR421CCU-Rp2y0aZi7e3K7dTNqnlQDHYhd6BZQwgEeX8/s640/taptam+001.jpg'),
 9: ('chiến thắng quỷ kamat (9)',
     'https://truyentranhonlinekt.blogspot.com/2016/06/1hgczmgpz1baclcbgass16001019.html',
     'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhUKhZo3g9TYnJQApQYfZklLICOU4EaZ2_yWExK5zz9H7Hdo6yLALvYtlwWHqS9yHJfCA0zrY8-LbZPDtf6sjOGYuJ9u_HNA7UNtIbF_pdu_1aAOJTaUbUj36KdoIfkWiOONqc8Sh4j-mw/s640/bia.jpg'),
 10: ('ngôi sao cảm (10)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-10ngoi-sao-cam.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgeCQcbCLg9glOjt4vpKwIv6RlrMviy5xYBEc5crHHES_5ZPiVyigJV1Kft-mBY1-kWFMKwZobfGX7rLwZCNC2G2CiR3p_5IpVm91SLOGDpFj9SeqOGNNwhAmVRzPQ_DTxf4nBhoaUo0gQ/s640/t%25E1%25BA%25A3i+xu%25E1%25BB%2591ng.jpg'),
 11: ('Nôbita đến xứ batư (11)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-11nobita-en-xu.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEib-ueKC-8IFz5kXvxTAWpmHPGBA2lDjFTY5xRU4mxY6azelDVp5sGOuyU_2ZxTz4XyFcLcNa72A1XGAzex6rMK4MohpV1xs1tRP4nFRXmARlhNLdsVevgR3kkzqqgqm7dmenxTlJHg404/s640/001.jpg'),
 12: ('vương quốc trên mây (12)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-oremon-tap-12vuong-quoc-tren.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgtkP6UjcUsry4Pt3AZ0LrChSqRxTH2RmZoiw8qIOE4LHUpLPliEoZjDoRJjy9wLtBGVc_JHgyG2SBZmXMOp5OMhG9h_9dJI-BGQPngxo8qjaK7qTUWrcbSCCWnJtMh1ul15ZEuB8M7kus/s640/doremon__vuong_quoc_tren_may_001.jpg'),
 13: ('Bí mật mê cung Bliki (13)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-14bi-mat-me-cung.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhoVSmLn5ndBD_2Q3ypCDbU5ktZHECDwKt3geDicsl90Ozrk5HVQ00gqPRT96LVjvXl_vJyzTrqi_8PdN2kJIde9vtcjeNYrdrHcYL4u3LoWNgEQ_CDBchquGsHthcSwpRqwQQiPBAz-NQ/s640/0002mi9-001_20002.jpg'),
 14: ('Ba chàng hiệp sĩ mộng mơ (14)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-15ba-chang-hiep.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgQyxGuIEQ948wEUtvFinT43AUGOIayMzdv5T_tzso4ejR62QUkBU-2crXIc4o1NP1nxxUPDkJajTIwNYb4LZm4g4W0AnvV0K6nslDj2nw3YpE8fPPORb9Keqe0Q2uhrHNq-OXLE3lUGkk/s640/001_1Cover.jpg'),
 15: ('Lạc vào thế giới côn trùng (15)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-15lac-vao-gioi.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEg4J7rB197xoesX06NKNr5LJkAJ2jtSeMFVVIP9xNGQeht0R14QAtqrHY8F9jXSkZFNMFDqKMI7Bo2REJW-QEYZ9hdOlPMGlv_gdUXW9GQEFlRh9Yoy7keDGheEvcUr6LJts6Rj4Kga6Rw/s640/bia.jpg'),
 17: ('Thành phố thú nhồi bông (17)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-17thanh-pho-thu.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEj-3f9p9mphpTmWFc9Np2PqaJaLmIGndZ4RIBPfxAXjfDApXZSnKIb3Vb_lNW0wWqWs5OpE9FBed_2w4HBX5Qmt580jeFPdtf8QTkUZ4pOinTCthhQZaW11EapWLFmI6ejLZmfVCW2NDHQ/s640/001.jpg'),
 18: ('Cuộc phưu lưu tới đảo giấu vàng (18)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-18cuoc-phuu-luu.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEjPcBYW7IvWvINCy92v2jrhDlQILNW1zkPw294gQ9Gi0I0ClHHpmI9qwureidb8BNXIU8csxGRyW6jkSg3Lg5zaOHV68jqWkc8nQ2cS4ykIgCEESQaGMoQx6HN9MZkHQXNGbATOJGji6pU/s640/08.18.03.28.04.06.jpg'),
 19: ('Đi tìm miền đất mới (19)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-19i-tim-mien-at.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEib6skI6a7cICsG3Tqn43foTSCO1R50RyTgMBYGlLQSo__XbvWGaXZ2gNLSrGloN2_qO8mq-Wk2w5gcl2STNo0mH4Cgo9DCW59CXVEYwqaseA3gI2KnsIrqcjCexiY6OgXp_Z33bd3GQNM/s640/truyn-doremon-di-tp-i-tm-min-t-mi-1-638.jpg'),
 20: ('Truyền thuyết về vua mặt trời (20)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-20truyen-thuyet.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEi5XhoeyWVo-vwkRJu_NVwFWY3IK-lN7W91wLlBQx48zgCIXlHdjRPyl6Ez64R1uC8JbYQrvC76C9L-pODypbKOrW1EBwHo9-tk_lgvIVL5bllWddeM7i39R_EO-4yaWZlLGphljpNVmnY/s640/doremon__truyen_thuyet_ve_vua_mat_troi_nobita_001.jpg'),
 21: ('Du hành đến vương quốc loài chim (21)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-21du-hanh-en.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEhgxl_OPPUKJYxJgXkBupv6F_-QXJvEL4sHONQ9wEcQQC8o-18Mt6d0Jsa3TLQt63A4PqD3FIqLUR1XpQSy7ocErNZIXfgdAEI8u_2EQ8yIjEQ26smgFDIoxxZsUhByLGUzQKmyJzeW-Ts/s640/0.jpg'),
 22: ('Cuộc chiến ở xứ sở rôbôt (22)',
      'https://truyentranhonlinekt.blogspot.com/2016/06/truyen-dai-doremon-tap-22cuoc-chien-o.html',
      'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEh2Y4Nb0cptqn7BP17uT9Kqb_L_RzJ5RgL-L6eXp41xJK6YniopMAksetAIF1OmWY3FNtiiq9j4Theiy382oXULF55JzsnhsVDybnJL77OB5OXi_AaU2dx3k16jz6SsBeo_Fh1IEIw48lc/s640/0.jpg')}
# Reader DOM independently verified against Pasted text (2)(20261130-090023).txt.
_CAPTURED_COUNTS = {3: 187, 6: 186}
_SERIES = {f'doremon-long-{n:02d}': (n, *row) for n,row in _CATALOG.items()}
# The 20261130-101905 run log has SERIES_QUEUE_VERIFIED for volumes 2–5.
# Keep their metadata for explicit cover repair, but never enqueue them again.
_COMPLETED_VOLUMES = frozenset({2, 3, 4, 5})
SERIES_QUEUE = tuple((key, value[1]) for key,value in _SERIES.items() if value[0] not in _COMPLETED_VOLUMES)
_SELECTED = os.environ.get('COMIC_ARCHIVER_QUEUE_ITEM') or SERIES_QUEUE[0][0]
_NUMBER, _TITLE, DEFAULT_START_URL, _THUMBNAIL = _SERIES[_SELECTED]
SOURCE_NAME = 'blogger-' + _SELECTED
STATE_STORAGE_MODE = 'scoped'
SOURCE_BROWSER_TRANSPORT = 'extension'
TITLE_ADAPTER_VERSION = 'blogger-long-doremon-attachment-v1'
# Match the engine's actual safe_slug(title,44) so recovery and artwork agree.
SERIES_SLUG_HINT = re.sub(r'[^a-z0-9]+','-',_TITLE.casefold()).strip('-')[:44].rstrip('-')
ALLOWED_HOSTS = ('truyentranhonlinekt.blogspot.com',)
BRIDGE_IMAGE_HOSTS = ('blogger.googleusercontent.com', '1.bp.blogspot.com', '2.bp.blogspot.com', '3.bp.blogspot.com', '4.bp.blogspot.com')
# Identical grants and script digest for ALL queue children; one extension reload.
EXTENSION_MATCHES = tuple(v[2]+'*' for v in _SERIES.values())
TITLE_SELECTORS = ('h1.post-title.entry-title',)
READER_SELECTORS = ('.post-body.entry-content',)
PAGE_TOTAL_SELECTORS = ('.post-body.entry-content a[imageanchor] > img',)
CHAPTER_LIST_SELECTORS = CHAPTER_MENU_SELECTORS = NEXT_NAV_SELECTORS = PREV_NAV_SELECTORS = ()
IMAGE_ATTRIBUTES = ('data-src','data-original','src')
IMAGE_PLACEHOLDER_URL_MARKERS = ('data:image/gif',)
SOURCE_CONFIRMED_MISSING_PANELS = {}
CHAPTER_DOWNLOAD_TRANSPORT = 'ordered-dom'
_TITLE_PATTERN = re.compile(r'Truy(?:ệ|ê)n dài doremon tập\s*(\d+)\s*:\s*(.+)', re.I)


def _same_post(url):
    u = urlsplit(urljoin(DEFAULT_START_URL, str(url or '')))
    v = urlsplit(DEFAULT_START_URL)
    return u.scheme == 'https' and u.netloc == v.netloc and u.path == v.path and not u.query and not u.fragment


def _image_url(raw):
    try:
        u=urlsplit(urljoin(DEFAULT_START_URL,str(raw or '')))
        return u.scheme=='https' and u.hostname in BRIDGE_IMAGE_HOSTS and not u.username and not u.password and not u.port and bool(u.path)
    except ValueError:
        return False


def _document(soup, page_url=None):
    canonical=soup.select_one('link[rel="canonical"]')
    head=soup.select_one('h1.post-title.entry-title')
    if (page_url is not None and not _same_post(page_url)) or not canonical or not _same_post(canonical.get('href')):
        raise RuntimeError(f'Blogger volume {_NUMBER}: canonical document mismatch')
    m=_TITLE_PATTERN.fullmatch(head.get_text(' ',strip=True)) if head else None
    if not m or int(m[1])!=_NUMBER:
        raise RuntimeError(f'Blogger volume {_NUMBER}: native post title/number mismatch: {head.get_text(" ",strip=True) if head else "missing"}')
    roots=soup.select(READER_SELECTORS[0])
    if len(roots)!=1:
        raise RuntimeError(f'Blogger volume {_NUMBER}: expected exactly one article reader, found {len(roots)}')
    return roots[0]


# Catalog identity is structural, not a CDN allowlist. The ordered-DOM
# bridge independently verifies the exact reader slot and its live resource.
# Do NOT broaden extension permissions or make independent requests for an
# unfamiliar CDN. _image_url remains strict for _download_cover.
_slot_diagnostics = set()


def _native_image_link(raw):
    """Recognize a declared link without granting network access."""
    if not raw or not str(raw).strip():
        return False
    try:
        u=urlsplit(urljoin(DEFAULT_START_URL,str(raw).strip()))
        return u.scheme in ('http','https') and bool(u.hostname and u.path) and not u.username and not u.password and not u.port
    except ValueError:
        return False


def _describe_slot(j, im, anchor):
    # Print the real source attributes, not a guessed reason. Keep long inline
    # data and query strings out of logs; never print an entire data URI.
    def show(raw):
        raw=str(raw or '').strip()
        if raw.lower().startswith('data:'):
            return raw.split(',',1)[0][:80]+' [inline data omitted]'
        return raw.split('?',1)[0][:350]
    fields={k:show(im.get(k)) for k in ('src','data-src','data-original','data-lazy-src','srcset','data-srcset','alt') if im.has_attr(k)}
    if anchor:fields['imageanchor_href']=show(anchor.get('href'))
    line=f'BLOGGER_NATIVE_SLOT_SOURCE volume={_NUMBER} image={j} attributes={json.dumps(fields,ensure_ascii=True)}; retaining native slot for scoped browser validation'
    if line not in _slot_diagnostics:
        _slot_diagnostics.add(line)
        print(line,flush=True)


def _slots(soup, page_url):
    root=_document(soup,page_url)
    images=[i for i in root.select('img') if not i.find_parent(['noscript','script'])]
    if not images:
        raise RuntimeError(f'Blogger volume {_NUMBER}: native article image list is empty')
    for j,im in enumerate(images,1):
        anchor=im.find_parent('a',attrs={'imageanchor':True})
        # A native image anchor or Blogger's declared original dimensions
        # identifies the slot even if src is lazy, absent, or on another CDN.
        # The matching JS still enumerates all article IMG elements in order.
        if not ((anchor and _native_image_link(anchor.get('href'))) or (im.get('data-original-width') and im.get('data-original-height'))):
            _describe_slot(j,im,anchor)
            raise RuntimeError(f'Blogger volume {_NUMBER}: unrecognized article image {j}; refusing to silently drop it')
        if '<' in str(im.get('src','')) or not any(_image_url(im.get(k)) for k in IMAGE_ATTRIBUTES if im.get(k)):
            _describe_slot(j,im,anchor)
            # A missing or unfamiliar declared URL is not proof of a server
            # failure. Retain this exact ordinal; generic ordered-DOM acquisition
            # must prove decoded bytes or affirmative source-error evidence.
    if _NUMBER in _CAPTURED_COUNTS and len(images)!=_CAPTURED_COUNTS[_NUMBER]:
        raise RuntimeError(f'Blogger volume {_NUMBER}: live image count {len(images)} differs from captured count {_CAPTURED_COUNTS[_NUMBER]}; check source')
    return images


def title_from_html(soup):
    # Empty startup HTML is permitted; nonempty actual posts must match the catalog.
    if soup.select_one('h1.post-title.entry-title'):
        _document(soup)
    return _TITLE


def series_slug_from_url(url):
    return SERIES_SLUG_HINT if _same_post(url) else None


def chapter_identity(anchor,url,label):
    if not _same_post(url):raise RuntimeError('Outside selected volume')
    return '1'


def chapter_title_from_html(soup,fallback):
    _document(soup)
    return _TITLE


def custom_chapters(raw_html,page_url,chapter_class):
    _slots(BeautifulSoup(raw_html,'html.parser'),page_url)
    return [chapter_class('1',_TITLE,DEFAULT_START_URL)]


def _quiet(page,fn):
    for delay in (0,2,10):
        if delay:time.sleep(delay)
        try:return fn(page.content(),page.url)
        except (RuntimeError,ValueError) as exc:
            failure=exc
            if delay==2:print('BROWSER_READER_QUIET_WAIT: '+str(exc)+'; waiting 10s without interaction',flush=True)
    raise failure


def custom_browser_chapters(context,seed_url,seed_html,chapter_class,visit):
    try: rows=custom_chapters(seed_html,seed_url,chapter_class)
    except (RuntimeError,ValueError):
        if not context.pages:raise RuntimeError('Managed Blogger reader tab missing')
        rows=_quiet(context.pages[0],lambda raw,url:custom_chapters(raw,url,chapter_class))
    print(f'BLOGGER_SINGLE_VOLUME_CATALOG volume={_NUMBER} chapters=1 title={_TITLE}',flush=True)
    return rows


def script_download_expected(raw_html,page_url):
    return [(str(i),DEFAULT_START_URL+'#reader-page-'+str(i)) for i in range(1,len(_slots(BeautifulSoup(raw_html,'html.parser'),page_url))+1)]


def title_catalog_url(saved_url):return DEFAULT_START_URL

def native_chapter_titles_from_catalog(raw_html,page_url):
    _document(BeautifulSoup(raw_html,'html.parser'),page_url)
    return {'1':_TITLE}

def captured_native_chapter_titles():return {'1':_TITLE}
def accept_catalog_title(chapter_id,title):return str(chapter_id)=='1' and title==_TITLE

# This expression is deliberately independent of the selected queue member.
# It does not change reader structure, click links, fetch arbitrary URLs or execute
# a second RPC. It repairs only a proven malformed src using the same image's
# explicit native Blogger full-image link, not an inferred CDN path. No access
# denial or ordinary slow/broken but well-formed URL triggers this repair.
# Stable slot identity and selectors preserve existing checkpoints.
CHAPTER_DOWNLOAD_JS = r"""(() => {
  const root = document.querySelector('.post-body.entry-content');
  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  if (!root || document.querySelectorAll('.post-body.entry-content').length !== 1 || !canonical || canonical !== location.href)
    return {url:canonical||location.href,items:[],total:0,loaded:0};
  const images = [...root.querySelectorAll('img')].filter(im=>!im.closest('noscript,script'));
  const nativeHosts = new Set(['blogger.googleusercontent.com','1.bp.blogspot.com','2.bp.blogspot.com','3.bp.blogspot.com','4.bp.blogspot.com']);
  const repairs = [];
  for (const [j,im] of images.entries()) {
    const src = im.getAttribute('src') || '';
    // In the actual volume 6 HTML, six SRC attributes swallowed an HTML tag
    // fragment. Only repair that explicit corruption, not a network failure.
    if (!/<div\s+class\s*=/i.test(src)) continue;
    const a = im.closest('a[imageanchor]');
    if (!a || !root.contains(a) || a.querySelectorAll('img').length !== 1 ||
        !/^[1-9]\d*$/.test(im.getAttribute('data-original-width')||'') ||
        !/^[1-9]\d*$/.test(im.getAttribute('data-original-height')||'')) continue;
    const href = a.getAttribute('href') || '';
    if (!/^https:\/\//i.test(href) || /[<>\s]/.test(href)) continue;
    let u; try {u=new URL(href);} catch {continue;}
    if (u.protocol !== 'https:' || !nativeHosts.has(u.hostname) || u.username || u.password || u.port ||
        !/\.(?:jpe?g|png|webp|gif|avif)$/i.test(u.pathname)) continue;
    // The same anchor is the ordinary public full-size image the user could
    // click. Assign only its exact declared URL; leave DOM order unchanged.
    im.removeAttribute('srcset'); im.removeAttribute('sizes');
    im.setAttribute('src',href);
    repairs.push(j+1);
    console.info('BLOGGER_MALFORMED_SRC_REPAIRED slot='+String(j+1),u.href);
  }
  const path = im => {
    const bits=[];
    for(let e=im;e && e!==root;e=e.parentElement){
      const p=e.parentElement;if(!p)return '';
      bits.unshift(e.localName+':nth-child('+([...p.children].indexOf(e)+1)+')');
    }
    return ':scope > '+bits.join(' > ');
  };
  const items=images.map((im,j)=>{
    const n=j+1,k=String(n);
    return {key:k,order:n,url:canonical+'#reader-page-'+k,filename:k.padStart(4,'0')+'.png',selector:path(im),width:0,height:0};
  });
  return {url:canonical,items,total:items.length,repaired:repairs,loaded:images.filter(im=>im.complete&&im.naturalWidth>1&&im.naturalHeight>1&&/^https:/i.test(im.currentSrc||im.src)).length};
})()"""

# === Homepage artwork: use the EXISTING D1 schema, not a new storage system. ===
# There is no post-publish adapter hook in this release. Stage artwork before
# acquisition, after the engine's rights gate, so it exists before the comic
# can become published. The homepage only lists published comics. The operation
# is idempotent, confined to this one slug, and verified by reading D1 back.
# This intentionally does not modify the generic publisher or bypass site login:
# it uses the account owner's already-authenticated local Wrangler CLI.

def _cover_jpeg(raw):
    from PIL import Image, ImageOps
    with Image.open(io.BytesIO(raw)) as im:
        fmt=im.format
        im.load()
        im=ImageOps.exif_transpose(im)
        # 64 KiB JPEG keeps its base64 SQL literal comfortably bounded.
        # Preserve exact original JPEG bytes when already suitable.
        if fmt=='JPEG' and len(raw)<=65536 and im.width<=600 and im.height<=900 and im.getexif().get(274,1)==1:
            return raw
        im=im.convert('RGBA')
        bg=Image.new('RGB',im.size,'white');bg.paste(im,mask=im.getchannel('A'));im=bg
        im.thumbnail((600,900),Image.Resampling.LANCZOS)
        while True:
            for quality in (92,86,80,72,64,56):
                out=io.BytesIO();im.save(out,format='JPEG',quality=quality,optimize=True)
                if len(out.getvalue())<=65536:return out.getvalue()
            if min(im.size)<100:raise RuntimeError('Cannot fit homepage cover within bounded artwork payload')
            im.thumbnail((max(1,int(im.width*.8)),max(1,int(im.height*.8))),Image.Resampling.LANCZOS)


def _download_cover(engine):
    import requests
    from reusable.source_session import SourceRequestGuard
    if not _image_url(_THUMBNAIL):raise RuntimeError('Invalid captured homepage thumbnail host')
    guard=SourceRequestGuard(engine.DATA,min_interval_seconds=engine.CONFIG.get('source_min_host_interval_seconds',1.5),max_inline_wait_seconds=engine.CONFIG.get('source_max_inline_wait_seconds',25),emit=engine.event)
    guard.before(_THUMBNAIL,operation='homepage-thumbnail')
    with requests.get(_THUMBNAIL,timeout=(15,45),stream=True,allow_redirects=False,headers={'Accept':'image/*'}) as response:
        guard.response(_THUMBNAIL,response.status_code,dict(response.headers))
        response.raise_for_status()
        if response.status_code!=200:raise RuntimeError('Homepage thumbnail HTTP '+str(response.status_code))
        data=bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data)>10*1024*1024:raise RuntimeError('Homepage thumbnail exceeds bounded download size')
    return _cover_jpeg(bytes(data))


def _d1_diagnostic(proc):
    # Preserve useful CLI diagnostics without dumping image base64 or SQL literals.
    def clean(value):
        value=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', str(value or ''))
        value=re.sub(r'[A-Za-z0-9+/]{128,}={0,2}', '[large payload omitted]', value)
        return value[-600:].strip()
    return f'exit={proc.returncode}; stdout={clean(proc.stdout)!r}; stderr={clean(proc.stderr)!r}'


def _d1_results(proc):
    if proc.returncode:raise RuntimeError('Wrangler artwork query failed: '+_d1_diagnostic(proc))
    # Wrangler can prefix/suffix JSON with informational text. Accept only a
    # complete D1 result envelope, never infer success from a banner or exit 0.
    raw=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', str(proc.stdout or '')).lstrip('\ufeff')
    decoder=json.JSONDecoder()
    candidates=[raw.lstrip()]+[raw[m.start():].lstrip() for m in re.finditer(r'(?m)^\s*(?=[\[{])',raw)]
    for candidate in candidates:
        try:obj,_=decoder.raw_decode(candidate)
        except ValueError:continue
        if isinstance(obj,dict) and isinstance(obj.get('result'),list):obj=obj['result']
        if not isinstance(obj,list) or not obj or any(not isinstance(x,dict) or 'success' not in x for x in obj):continue
        if any(x.get('success') is not True for x in obj):raise RuntimeError('D1 artwork query reported failure: '+_d1_diagnostic(proc))
        return obj
    raise RuntimeError('Wrangler artwork query did not return a D1 JSON result: '+_d1_diagnostic(proc))


def _write_cover_and_verify(engine,args,sql_file,slug,encoded,digest):
    # --file can succeed without emitting a machine-readable result (observed
    # on Windows). Never demand JSON from a mutation; verify actual stored bytes.
    write=engine.npx_wrangler(args+['--file',str(sql_file)],check=False)
    try:
        result=_d1_results(engine.npx_wrangler(args+['--command',f"SELECT jpeg,revision FROM comic_artwork_v1 WHERE slug='{slug}';"],check=False))
        rows=result[-1].get('results',[])
        if len(rows)!=1 or rows[0].get('jpeg')!=encoded or rows[0].get('revision')!=digest:
            raise RuntimeError('D1 homepage cover bytes/revision readback mismatch')
    except (RuntimeError,ValueError) as exc:
        raise RuntimeError(f'Homepage cover could not be verified for {slug}: {exc}; SQL-file operation: {_d1_diagnostic(write)}') from exc
    # A nonzero exit after a committed write is recoverable only with exact proof.
    if write.returncode:print('BLOGGER_COVER_WRITE_RECOVERED_BY_READBACK slug='+slug,flush=True)


def _save_cover(engine):
    from reusable import open_reader
    cfg_path=engine.ROOT/'.archiver_state'/'open_reader_journey.json'
    if not cfg_path.is_file():raise RuntimeError('Homepage cover requires the existing Open Reader Your Journey D1 configuration: '+str(cfg_path))
    dbid=json.loads(cfg_path.read_text(encoding='utf-8')).get('database_id','')
    if not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',dbid):raise RuntimeError('Invalid existing Journey database UUID')
    slug=engine.safe_slug(_TITLE,44)
    if slug!=SERIES_SLUG_HINT:raise RuntimeError('Artwork slug differs from archive slug')
    existing=open_reader.load_state(engine.ROOT).get('comics',{}).get(slug)
    if existing and existing.get('title')!=_TITLE:raise RuntimeError('Existing comic title/slug conflict; not overwriting artwork')
    marker=engine.DATA/'homepage-cover-receipt.json'; cover=engine.DATA/'homepage-cover.jpg'
    if marker.is_file() and cover.is_file():
        try:
            saved=json.loads(marker.read_text(encoding='utf-8'))
            if saved=={'slug':slug,'database_id':dbid,'url':_THUMBNAIL,'sha256':hashlib.sha256(cover.read_bytes()).hexdigest()}:return
        except (OSError,ValueError):pass
    jpeg=_download_cover(engine); digest=hashlib.sha256(jpeg).hexdigest(); encoded=base64.b64encode(jpeg).decode('ascii')
    # Reuse a unique already-selected account when present; never guess among conflicting accounts.
    account_file=engine.DATA/'cloudflare_account.txt'
    if not account_file.exists():
        paths=[engine.ROOT/'.archiver_state'/'cloudflare_account.txt',*(engine.ROOT/'.archiver_state'/'sites').glob('*/cloudflare_account.txt')]
        ids={p.read_text(encoding='utf-8').strip() for p in paths if p.is_file()}
        ids={i for i in ids if re.fullmatch(r'[a-fA-F0-9]{32}',i)}
        if len(ids)==1:account_file.parent.mkdir(parents=True,exist_ok=True);account_file.write_text(next(iter(ids)),encoding='utf-8')
    engine.select_cloudflare_account()
    with tempfile.TemporaryDirectory(prefix='comic-artwork-') as folder:
        folder=Path(folder); cfg=folder/'wrangler.json'
        cfg.write_text(json.dumps({'name':'open-reader','compatibility_date':'2026-11-21','d1_databases':[{'binding':'JOURNEY_DB','database_name':'open-reader-journey','database_id':dbid}]}),encoding='utf-8')
        args=['d1','execute','JOURNEY_DB','--remote','--config',str(cfg),'--json','--yes']
        schema='CREATE TABLE IF NOT EXISTS comic_artwork_v1 (slug TEXT PRIMARY KEY, jpeg TEXT NOT NULL, revision TEXT NOT NULL);'
        _d1_results(engine.npx_wrangler(args+['--command',schema],check=False))
        # All interpolated values have restricted alphabets (slug, base64, hex).
        sql=(f"INSERT INTO comic_artwork_v1(slug,jpeg,revision) VALUES('{slug}','{encoded}','{digest}') "
             "ON CONFLICT(slug) DO UPDATE SET jpeg=excluded.jpeg,revision=excluded.revision WHERE comic_artwork_v1.jpeg<>excluded.jpeg OR comic_artwork_v1.revision<>excluded.revision;")
        if len(sql.encode())>95000:raise RuntimeError('Artwork SQL exceeds conservative statement budget')
        sql_file=folder/'cover.sql';sql_file.write_text(sql,encoding='utf-8')
        _write_cover_and_verify(engine,args,sql_file,slug,encoded,digest)
    cover.parent.mkdir(parents=True,exist_ok=True);tmp=cover.with_suffix('.tmp');tmp.write_bytes(jpeg);os.replace(tmp,cover)
    engine.atomic_json(marker,{'slug':slug,'database_id':dbid,'url':_THUMBNAIL,'sha256':digest})
    engine.event('BLOGGER_HOMEPAGE_COVER_VERIFIED',slug=slug,volume=_NUMBER,bytes=len(jpeg))
    print(f'BLOGGER_HOMEPAGE_COVER_VERIFIED slug={slug} volume={_NUMBER} route=/api/comic-artwork/{slug}',flush=True)


def after_chapter_visit(page,page_url):
    if not _same_post(page_url):raise RuntimeError('Wrong volume before acquisition')
    count=_quiet(page,lambda raw,url:len(_slots(BeautifulSoup(raw,'html.parser'),url)))
    print(f'BLOGGER_NATIVE_IMAGE_CATALOG volume={_NUMBER} images={count}',flush=True)
    if '--authorized' in sys.argv:
        from reusable import engine
        _save_cover(engine)

# Optional explicit repair for a published volume with a missing/edited cover.
# No rearchive or redeploy. Run as module with selected queue key and --authorized.
if __name__=='__main__':
    if sys.argv[1:]!=['--repair-cover','--authorized'] or not os.environ.get('COMIC_ARCHIVER_QUEUE_ITEM'):
        raise SystemExit('Set COMIC_ARCHIVER_QUEUE_ITEM and run python -m site_specific.site_adapter --repair-cover --authorized')
    from reusable import engine
    engine.DATA=engine.ROOT/'.archiver_state'/'sites'/engine.safe_slug(SOURCE_NAME)
    marker=engine.DATA/'homepage-cover-receipt.json'
    if marker.exists():marker.unlink()
    _save_cover(engine)
