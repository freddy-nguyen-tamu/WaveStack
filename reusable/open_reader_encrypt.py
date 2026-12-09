"""Stage only the trusted Encrypt route, reusing the homepage theme."""
import hashlib
from pathlib import Path
import re
import shutil

FILES = ('reusable/open_reader_encrypt.py', 'reusable/manual_direct_upload.js', 'reusable/encrypt/index.html',
         'reusable/encrypt/style.css', 'reusable/encrypt/app.mjs',
         'reusable/encrypt/git.mjs', 'reusable/encrypt/codec.mjs', 'reusable/encrypt/history.mjs', 'reusable/encrypt/diagnostics.mjs',
         'reusable/worker_addon/comic_storage_codec.mjs',
         'reusable/worker_addon/comic_encryption_worker.mjs')


def hash_inputs(root):
    root = Path(root)
    return {f: hashlib.sha256((root / f).read_bytes()).hexdigest() for f in FILES}


def stage_assets(root, stage):
    root, stage = Path(root), Path(stage)
    home = stage / 'index.html'
    html = home.read_text(encoding='utf-8')
    roots = re.findall(r':root\s*\{([^{}]*)\}', html, re.S)
    tokens = [r for r in roots if all(t in r for t in ('--or-header:', '--or-canvas:', '--or-accent:'))]
    if len(tokens) != 1:
        raise RuntimeError('Encrypt: homepage theme not found')
    target = stage / 'encrypt'
    target.mkdir(exist_ok=True)
    # Always stage the exact shared module used in the revision digest.
    shutil.copy2(root / 'reusable/manual_direct_upload.js', stage / 'manual-direct-upload.js')
    for file in ('style.css', 'app.mjs', 'git.mjs', 'codec.mjs', 'history.mjs', 'diagnostics.mjs'):
        shutil.copy2(root / 'reusable/encrypt' / file, target / file)
    if (target / 'codec.mjs').read_bytes() != (root / 'reusable/worker_addon/comic_storage_codec.mjs').read_bytes():
        raise RuntimeError('Browser and Worker storage codec mismatch')
    page = (root / 'reusable/encrypt/index.html').read_text(encoding='utf-8')
    revision = hashlib.sha256(b''.join((target / f).read_bytes() for f in ('app.mjs', 'git.mjs', 'history.mjs', 'codec.mjs', 'diagnostics.mjs')) + (root / 'reusable/manual_direct_upload.js').read_bytes()).hexdigest()[:16]
    for filename in ('app.mjs', 'git.mjs', 'history.mjs'):
        path = target / filename
        code = path.read_text(encoding='utf-8')
        code = re.sub(r"(from ['\"]\./(?:git|history|codec|diagnostics)\.mjs)(['\"])", lambda m: m[1] + '?v=' + revision + m[2], code)
        code = code.replace("'../manual-direct-upload.js'", "'../manual-direct-upload.js?v=" + revision + "'")
        path.write_text(code, encoding='utf-8')
    page = page.replace('src="./app.mjs"', 'src="./app.mjs?v=' + revision + '"')
    (target / 'index.html').write_text(page.replace('<!-- ENCRYPT_THEME -->', '<style>:root{' + tokens[0] + '}</style>', 1), encoding='utf-8')
    if 'href="/encrypt/"' not in html:
        bars = list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>', html, re.S))
        if len(bars) != 1:
            raise RuntimeError('Encrypt: homepage navigation anchor changed')
        i = bars[0].end() - 4
        html = html[:i] + ' <a class="arcade-home-link" href="/encrypt/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Encrypt</a>' + html[i:]
        home.write_text(html, encoding='utf-8')
