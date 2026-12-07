"""Stage the tier list library shell only; uploaded images is never static assets."""
from pathlib import Path
import hashlib, re, shutil
FILES=('reusable/open_reader_route_loading.py','reusable/route_loading.js','reusable/route_loading.css','reusable/open_reader_tierlists.py','reusable/install_tier_ux.py','reusable/tiers/index.html','reusable/tiers/style.css','reusable/tiers/app.mjs','reusable/worker_addon/tierlist_worker.mjs','reusable/manual_direct_upload.js','reusable/tiers/pack_upload.mjs','reusable/save_queue/client.js','reusable/save_queue/worker.js','reusable/worker_addon/provider_retry.mjs','reusable/worker_addon/metadata_parts.mjs','reusable/worker_addon/upload_volumes.mjs','reusable/worker_addon/tan_provision.mjs')
def hash_inputs(root):
    root=Path(root)
    return {n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in FILES}
def stage_assets(root,stage):
    root,stage=Path(root),Path(stage); target=stage/'tiers';target.mkdir(exist_ok=True)
    for n in ('index.html','style.css','app.mjs','pack_upload.mjs'):shutil.copy2(root/'reusable/tiers'/n,target/n)
    if not (stage/'manual-direct-upload.js').is_file():shutil.copy2(root/'reusable/manual_direct_upload.js',stage/'manual-direct-upload.js')
    home=stage/'index.html'; html=home.read_text(encoding='utf-8')
    styles=re.findall(r'<style\b[^>]*>(.*?)</style\s*>',html,re.I|re.S)
    css=[s for s in styles if all(t in s for t in ('--or-header:','--or-canvas:','--or-accent:'))]
    if len(css)!=1:raise RuntimeError('Tier Lists: expected one existing homepage stylesheet')
    page=target/'index.html'; raw=page.read_text(encoding='utf-8'); marker='<!-- OPEN_READER_HOMEPAGE_CSS -->'
    if raw.count(marker)!=1:raise RuntimeError('Tier Lists: stylesheet marker missing')
    # Import the actual homepage design tokens, not its grid, heading or search layout.
    # The homepage rules assume that h1, #search, .subtitle and #grid are direct
    # children of a CSS grid body. Tier Lists has a different document structure.
    roots=re.findall(r':root\s*\{([^{}]*)\}',css[0],re.S)
    tokens=[r for r in roots if all(t in r for t in ('--or-header:', '--or-canvas:', '--or-accent:'))]
    if len(tokens)!=1:raise RuntimeError('Tier Lists: expected one homepage theme token block')
    page.write_text(raw.replace(marker,'<style id="open-reader-theme">:root{'+tokens[0]+'}</style>',1),encoding='utf-8')
    if 'href="/tiers/"' not in html:
        bars=list(re.finditer(r'<p\b[^>]*class=["\']subtitle["\'][^>]*>.*?</p>',html,re.S))
        if len(bars)!=1:raise RuntimeError('Tier Lists: homepage navigation anchor changed')
        pos=bars[0].end()-4
        html=html[:pos]+' <a class="arcade-home-link" href="/tiers/" style="margin-right:14px;color:#f5d99f;font-weight:650;text-decoration:underline;white-space:nowrap">Tier Lists</a>'+html[pos:]
        home.write_text(html,encoding='utf-8')


def stage_save_queue(root,stage):
    root,stage=Path(root),Path(stage)
    shutil.copy2(root/'reusable/save_queue/client.js',stage/'open-reader-save.js')
    shutil.copy2(root/'reusable/save_queue/worker.js',stage/'open-reader-save-worker.js')
    # Only trusted generated application shells, never archived user HTML.
    candidates=[stage/'index.html',stage/'tribute/index.html',stage/'courses/index.html',stage/'fable/index.html',stage/'add-comic/index.html',stage/'arcade/index.html',stage/'games/index.html']
    candidates.extend(stage.glob('comics/*/overview/index.html'))
    candidates.append(stage/'manual-reader-template/overview/index.html')
    for path in candidates:
        if not path.is_file():continue
        html=path.read_text(encoding='utf-8')
        if '/open-reader-save.js' in html:continue
        if '<head>' in html:html=html.replace('<head>','<head><script src="/open-reader-save.js"></script>',1)
        else:continue
        path.write_text(html,encoding='utf-8')
    stage_parent_navigation(stage)
    from .open_reader_route_loading import stage_assets as stage_route_loading
    stage_route_loading(root,stage)

# Native application shells only; never rewrite uploaded HTML or third-party games.
def stage_parent_navigation(stage):
    stage=Path(stage)
    icon='<img class="or-home-icon" src="/favicon.svg" width="24" height="28" alt="">'
    def home(extra=''):
        return '<a '+extra+' class="or-home-link" href="/" aria-label="Open Reader homepage" title="Open Reader homepage">'+icon+'</a>'
    def back(href):return '<a class="or-parent-back" href="'+href+'">‹ Back</a>'
    css='''<style id="or-parent-navigation-style">.or-home-link{display:inline-flex!important;align-items:center;justify-content:center;vertical-align:middle;flex:none;width:34px;height:36px;padding:4px!important;border-radius:4px;background:#131921!important;border:0!important;text-decoration:none;box-sizing:border-box}.or-home-icon{display:block;flex:none;width:24px;height:28px;object-fit:contain}.or-home-link:focus-visible,.or-parent-back:focus-visible{outline:2px solid #ff9900;outline-offset:2px}.or-parent-back{display:inline-flex;align-items:center;white-space:nowrap;font-weight:650;text-decoration:none;vertical-align:middle;margin-right:8px}.or-panel-nav{display:flex;align-items:center;gap:12px;padding:5px 0}.or-panel-nav .or-parent-back{color:inherit}.or-native-heading::before,.brand:has(.or-home-icon)::before{display:none!important}.or-native-heading .or-home-link{margin-right:10px}.courses-page .subtitle,.tribute-page .subtitle{justify-content:flex-end}</style>'''
    def edit(path,fn):
        if not path.is_file():return
        text=path.read_text(encoding='utf-8')
        if 'id="or-parent-navigation-style"' in text:return
        out=fn(text)
        if out!=text:
            out=out.replace('</head>',css+'</head>',1)
            path.write_text(out,encoding='utf-8')
    edit(stage/'index.html',lambda t:t.replace('<h1>open-reader</h1>','<h1 class="or-native-heading">'+home()+'open-reader</h1>',1))
    # Root-level routes have no separate Back to the homepage: their icon does it.
    for route in ('courses','tribute'):
        edit(stage/route/'index.html',lambda t,route=route:t.replace('<h1>'+route.title()+'</h1>','<h1 class="or-native-heading">'+home()+route.title()+'</h1>',1).replace('<a href="/">Open Reader</a>','',1))
    edit(stage/'fable/index.html',lambda t:t.replace('<a href="/">Return to Open Reader homepage</a>',home(),1))
    for route in ('your-journey','privacy'):
        edit(stage/route/'index.html',lambda t:t.replace('<a href="/">← Open Reader</a>',home(),1))
    def brand(t):
        t=t.replace('<a class="brand" href="/">open-reader</a>',home(),1)
        t=t.replace('<a href="/">Your comic library</a> / ','',1)
        t=t.replace('<a href="/" class="action secondary">Back to library</a>','')
        return t
    edit(stage/'add-comic/index.html',brand)
    for folder in [*stage.glob('comics/*'),stage/'manual-reader-template']:
        if not folder.is_dir():continue
        edit(folder/'overview/index.html',brand)
        # The reader already has its own golden home icon with page-flip/save behavior.
        # Add a distinct parent Back in the navigation panel, not another home button.
        edit(folder/'index.html',lambda t:t.replace('<div class="panel-controls">','<div class="panel-controls"><div class="or-panel-nav">'+back('./overview/')+'</div>',1))
        edit(folder/'settings.html',lambda t:t.replace('<body><h1>','<body>'+home()+'<h1>',1).replace('>Return to reader</a>','>‹ Back</a>',1))
    for folder in [stage/'games',stage/'arcade',*stage.glob('arcade/*')]:
        if not folder.is_dir():continue
        def arcade(t,folder=folder):
            hub=folder in (stage/'games',stage/'arcade')
            # Preserve home-return ID for existing cloud-save-aware handler.
            t=re.sub(r'<a\b[^>]*\bid="home-return"[^>]*>.*?</a>',home('id="home-return"'),t,count=1,flags=re.S)
            t=t.replace('<a href="/games/">Open Reader <strong>Games</strong></a>','' if hub else back('/games/'),1)
            t=t.replace('<a href="/">Open Reader</a>','' if hub else back('/games/'),1)
            t=t.replace('<p><a href="/games/">Other games</a> · <a href="/">Comic library</a></p>','')
            # Move the parent Back link onto the existing safe-save exit action;
            # do not add an unsafe navigation link or duplicate home buttons.
            if not hub and 'id="exit"' in t:
                t=t.replace(back('/games/'),'<a id="or-arcade-back" class="or-parent-back" href="/games/">‹ Back</a>',1)
                t=t.replace('</head>', '<script defer src="/arcade-parent-back.js"></script></head>',1)
            return t
        edit(folder/'index.html',arcade)
    (stage/'arcade-parent-back.js').write_text('''(()=>{const a=document.getElementById("or-arcade-back"),exit=document.getElementById("exit");if(!a||!exit)return;a.addEventListener("click",e=>{if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button!==0)return;e.preventDefault();if(!exit.disabled&&!document.getElementById("player").hidden)exit.click();else if(confirm("Return to Games? The current game may not be saved."))location.assign("/games/");});})();''',encoding='utf-8')


