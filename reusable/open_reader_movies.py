"""Additive Movies staging; video content never enters Workers static assets."""
import hashlib,re,shutil
from pathlib import Path

def hash_inputs(root):
    root=Path(root)
    files=[root/'reusable/open_reader_movies.py',root/'reusable/worker_addon/movies_worker.mjs',*sorted((root/'reusable/movies').glob('*'))]
    return {p.relative_to(root).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in files if p.is_file()}

def stage_assets(root,stage):
    root,stage=Path(root),Path(stage)
    src=root/'reusable/movies'; dst=stage/'movies';dst.mkdir(exist_ok=True)
    for p in src.iterdir():
        if p.is_file() and p.name not in ('import-cli.mjs','import-authorized.mjs') and p.suffix in ('.html','.css','.mjs'):shutil.copy2(p,dst/p.name)
    # Use same theme variables as the existing homepage when available.
    home=stage/'index.html'; html=home.read_text(encoding='utf-8')
    theme=next((x for x in re.findall(r':root\s*\{([^{}]*)\}',html,re.S) if all(t in x for t in ('--or-header:', '--or-canvas:', '--or-accent:'))),None)
    if theme:
        p=dst/'index.html';p.write_text(p.read_text(encoding='utf-8').replace('<!-- MOVIES_THEME -->','<style>:root{'+theme+'}</style>'),encoding='utf-8')
    if 'href="/movies/"' not in html:
        matches=list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>',html,re.S))
        if len(matches)!=1:raise RuntimeError('Movies: homepage navigation anchor changed')
        i=matches[0].end()-4;html=html[:i]+' <a class="arcade-home-link" href="/movies/" style="color:#f5d99f;font-weight:650;margin-right:14px">Movies</a>'+html[i:];home.write_text(html,encoding='utf-8')
