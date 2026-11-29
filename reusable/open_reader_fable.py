
"""Stage the independent authenticated Fable route without modifying comic state."""
from pathlib import Path
import json, re, shutil, hashlib

CONFIG = '.archiver_state/open_reader_fable.json'

def hash_inputs(root):
    root=Path(root)
    paths=[root/CONFIG,root/'reusable/open_reader_fable.py',root/'reusable/fable/index.html',root/'reusable/fable/schema.sql',root/'reusable/worker_addon/fable_worker.mjs',root/'reusable/worker_addon/fable_prompts.mjs']
    return {str(p.relative_to(root)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths if p.is_file()}

def stage_assets(root,stage):
    root,stage=Path(root),Path(stage)
    if not (root/CONFIG).is_file():return
    target=stage/'fable';target.mkdir(exist_ok=True)
    shutil.copy2(root/'reusable/fable/index.html',target/'index.html')
    home=stage/'index.html';html=home.read_text(encoding='utf-8')
    if 'href="/fable/"' in html:return
    bars=list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>',html,re.S))
    if len(bars)!=1:raise RuntimeError('Cannot locate unique Open Reader navigation for Fable')
    bar=bars[0];links=list(re.finditer(r'<a\b[^>]*href=["\']/(?:arcade/[^/]+/|games/|add-comic/)["\'][^>]*>.*?</a>',bar.group(),re.S))
    if not links:raise RuntimeError('Cannot locate Add Comic/Arcade navigation for Fable')
    pos=bar.start()+links[-1].end();link=' <a class="arcade-home-link" href="/fable/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Fable</a>'
    home.write_text(html[:pos]+link+html[pos:],encoding='utf-8')

def bind_database(root,cfg):
    path=Path(root)/CONFIG
    if not path.is_file():return
    data=json.loads(path.read_text(encoding='utf-8'))
    dbid=data.get('database_id')
    if not isinstance(dbid,str) or not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',dbid):raise RuntimeError('Invalid Fable D1 database ID')
    cfg.setdefault('d1_databases',[]).append({'binding':'FABLE_DB','database_name':'open-reader-fable','database_id':dbid})
    for k,v in data.get('settings',{}).items():
        if k not in {'FABLE_CHAT_PROVIDER','FABLE_GROQ_MODEL','FABLE_OPENROUTER_MODEL','FABLE_FISH_MODEL'} or not isinstance(v,str):raise RuntimeError('Invalid Fable nonsecret configuration')
        cfg.setdefault('vars',{})[k]=v

