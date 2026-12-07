"""Deploy only native Tan shell and runtime. Never stage user's archived content."""
from pathlib import Path
import hashlib,re,shutil
FILES=('reusable/open_reader_tan.py','reusable/tan/index.html','reusable/tan/style.css','reusable/tan/app.mjs','reusable/tan/review.mjs','reusable/tan/sha256.mjs','reusable/tan/browser-scan.mjs','reusable/tan/browser-preview.mjs','reusable/tan/browser-upload.mjs','reusable/worker_addon/tan_browser_worker.mjs','reusable/worker_addon/tan_provision.mjs','reusable/worker_addon/tan_worker.mjs','reusable/worker_addon/provider_retry.mjs','reusable/worker_addon/metadata_parts.mjs')
def hash_inputs(root):
    root=Path(root);vendor=root/'reusable/tan/vendor';files=list(FILES)+[p.relative_to(root).as_posix() for p in sorted(vendor.rglob('*')) if p.is_file()]
    return {p:hashlib.sha256((root/p).read_bytes()).hexdigest() for p in files}
def stage_assets(root,stage):
    root,stage=Path(root),Path(stage);target=stage/'tan';target.mkdir(exist_ok=True)
    home=stage/'index.html';s=home.read_text(encoding='utf-8');roots=re.findall(r':root\s*\{([^{}]*)\}',s,re.S);tokens=[v for v in roots if all(t in v for t in ('--or-header:','--or-canvas:','--or-accent:'))]
    if len(tokens)!=1:raise RuntimeError('Tan: expected one native homepage theme block')
    for f in ('style.css','app.mjs','review.mjs','sha256.mjs','browser-scan.mjs','browser-preview.mjs','browser-upload.mjs'):shutil.copy2(root/'reusable/tan'/f,target/f)
    vendor=root/'reusable/tan/vendor'
    for name in ('archive','cfb','sql'):
        if not (vendor/name/'version.json').is_file():raise RuntimeError('Tan browser libraries missing; site administrator must run install_tan.py once')
    shutil.copytree(vendor,target/'vendor',dirs_exist_ok=True)
    h=(root/'reusable/tan/index.html').read_text(encoding='utf-8');h=h.replace('<!-- TAN_THEME -->','<style>:root{'+tokens[0]+'}</style>',1);(target/'index.html').write_text(h,encoding='utf-8')
    if 'href="/tan/"' not in s:
        m=list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>',s,re.S))
        if len(m)!=1:raise RuntimeError('Tan: homepage link integration changed')
        i=m[0].end()-4;s=s[:i]+' <a class="arcade-home-link" href="/tan/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Tan</a>'+s[i:];home.write_text(s,encoding='utf-8')

