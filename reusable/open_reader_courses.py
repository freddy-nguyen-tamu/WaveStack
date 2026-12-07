"""Stage the course library shell only; uploaded content is never static assets."""
from pathlib import Path
import hashlib, re, shutil
FILES=('reusable/open_reader_courses.py','reusable/courses/index.html','reusable/courses/style.css','reusable/courses/app.mjs','reusable/courses/archive_zip.mjs','reusable/courses/course_upload.mjs','reusable/worker_addon/course_archive_worker.mjs','reusable/manual_direct_upload.js','reusable/worker_addon/metadata_parts.mjs','reusable/worker_addon/upload_volumes.mjs','reusable/worker_addon/tan_provision.mjs','reusable/tiers/pack_upload.mjs')
def hash_inputs(root):
    root=Path(root)
    return {n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in FILES}
def stage_assets(root,stage):
    root,stage=Path(root),Path(stage); target=stage/'courses';target.mkdir(exist_ok=True)
    for n in ('index.html','style.css','app.mjs','archive_zip.mjs','course_upload.mjs'):shutil.copy2(root/'reusable/courses'/n,target/n)
    if not (stage/'manual-direct-upload.js').is_file():shutil.copy2(root/'reusable/manual_direct_upload.js',stage/'manual-direct-upload.js')
    home=stage/'index.html'; html=home.read_text(encoding='utf-8')
    styles=re.findall(r'<style\b[^>]*>(.*?)</style\s*>',html,re.I|re.S)
    css=[s for s in styles if all(t in s for t in ('--or-header:','--or-canvas:','--or-accent:'))]
    if len(css)!=1:raise RuntimeError('Courses: expected one existing homepage stylesheet')
    page=target/'index.html'; raw=page.read_text(encoding='utf-8'); marker='<!-- OPEN_READER_HOMEPAGE_CSS -->'
    if raw.count(marker)!=1:raise RuntimeError('Courses: stylesheet marker missing')
    page.write_text(raw.replace(marker,'<style>'+css[0]+'</style>',1),encoding='utf-8')
    if 'href="/courses/"' not in html:
        bars=list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>',html,re.S))
        if len(bars)!=1:raise RuntimeError('Courses: homepage navigation anchor changed')
        pos=bars[0].end()-4
        html=html[:pos]+' <a class="arcade-home-link" href="/courses/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Courses</a>'+html[pos:]
        home.write_text(html,encoding='utf-8')

