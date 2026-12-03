"""Tribute static route and homepage integration; no comic state mutation."""
from pathlib import Path
import hashlib
import re
import shutil

FILES = ('reusable/open_reader_tribute.py', 'reusable/tribute/index.html',
         'reusable/tribute/style.css', 'reusable/tribute/app.js',
         'reusable/worker_addon/tribute_worker.mjs')


def hash_inputs(root):
    root = Path(root)
    return {name: hashlib.sha256((root / name).read_bytes()).hexdigest()
            for name in FILES if (root / name).is_file()}


def stage_assets(root, stage):
    root, stage = Path(root), Path(stage)
    if not (root / 'reusable/tribute/index.html').is_file():
        return
    target = stage / 'tribute'
    target.mkdir(exist_ok=True)
    for name in ('index.html', 'style.css', 'app.js'):
        shutil.copy2(root / 'reusable/tribute' / name, target / name)
    home = stage / 'index.html'
    html = home.read_text(encoding='utf-8')
    # Reuse the actual generated homepage stylesheet, not a separately maintained theme.
    styles = re.findall(r'<style\b[^>]*>(.*?)</style\s*>', html, re.I | re.S)
    shared = [css for css in styles if '--or-header:' in css and '--or-canvas:' in css and '--or-accent:' in css]
    if len(shared) != 1:
        raise RuntimeError('Tribute: unable to identify the Open Reader homepage stylesheet')
    tribute = target / 'index.html'
    page = tribute.read_text(encoding='utf-8')
    marker = '<!-- OPEN_READER_HOMEPAGE_CSS -->'
    if page.count(marker) != 1:
        raise RuntimeError('Tribute: missing unique homepage stylesheet insertion marker')
    tribute.write_text(page.replace(marker, '<style id="open-reader-homepage-css">' + shared[0] + '</style>', 1), encoding='utf-8')
    if 'href="/tribute/"' not in html:
        bars = list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>', html, re.S))
        if len(bars) != 1:
            raise RuntimeError('Tribute: expected exactly one homepage navigation bar')
        bar = bars[0]
        link = ' <a class="arcade-home-link" href="/tribute/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Tribute</a>'
        pos = bar.end() - len('</p>')
        html = html[:pos] + link + html[pos:]
        home.write_text(html, encoding='utf-8')
    print('open-reader: Tribute route staged; profile content remains in private GitHub.', flush=True)
