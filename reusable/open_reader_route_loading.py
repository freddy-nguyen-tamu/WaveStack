"""Stage one navigation layer on trusted native shells, never on archived HTML.
No changes to authentication, storage, service workers or archived comic bytes.
"""
from pathlib import Path
import re


def stage_assets(root,stage):
    root,stage=Path(root),Path(stage)
    js=(root/'reusable/route_loading.js').read_text(encoding='utf-8')
    css=(root/'reusable/route_loading.css').read_text(encoding='utf-8')
    block='<style id="or-route-loading-css">'+css+'</style><script id="or-route-loading-script">'+js+'</script>'
    readers=[*stage.glob('comics/*'),stage/'manual-reader-template']
    native=[stage/p for p in ('index.html','tiers/index.html','tan/index.html','tribute/index.html','courses/index.html','fable/index.html','add-comic/index.html','games/index.html','arcade/index.html','your-journey/index.html','privacy/index.html','encrypt/index.html')]
    native += list(stage.glob('arcade/*/index.html'))
    for folder in readers:
        native.extend(folder/p for p in ('overview/index.html','settings.html'))
        # Reader pages own their loading UI. Also clean old staged copies when
        # this hook is called on an already generated directory.
        reader=folder/'index.html'
        if reader.is_file():
            original=reader.read_text(encoding='utf-8')
            cleaned=re.sub(r'<style id="or-route-loading-css">.*?</style><script id="or-route-loading-script">.*?</script>', '', original, flags=re.S)
            if cleaned!=original:reader.write_text(cleaned,encoding='utf-8')
    count=0
    for path in native:
        if not path.is_file():continue
        text=path.read_text(encoding='utf-8')
        if 'id="or-route-loading-script"' in text:
            text=re.sub(r'<style id="or-route-loading-css">.*?</style><script id="or-route-loading-script">.*?</script>',lambda _:block,text,count=1,flags=re.S)
            path.write_text(text,encoding='utf-8');continue
        head=re.search(r'<head\b[^>]*>',text,re.I)
        if not head:raise RuntimeError('Missing native route head: '+str(path))
        charset=re.match(r'\s*<meta\s+charset=[^>]+>',text[head.end():],re.I)
        pos=head.end()+(charset.end() if charset else 0)
        text=text[:pos]+block+text[pos:]
        path.write_text(text,encoding='utf-8');count+=1

    # These are initial data loads only. Refreshes, upload progress and saves
    # keep their existing nonblocking behavior. The spinner ends on success
    # or error, not on every image decode or background API request.
    def edit(rel,old,new,last=False):
        path=stage/rel
        if not path.is_file():return
        text=path.read_text(encoding='utf-8')
        if new in text:return
        pos=text.rfind(old) if last else text.find(old)
        if pos<0:
            print('ROUTE_LOADING_HOOK_NOT_FOUND',rel,old[:80],flush=True);return
        path.write_text(text[:pos]+new+text[pos+len(old):],encoding='utf-8')

    edit('index.html',"fetch('/library.json',{cache:'no-cache'})", "const orLibraryReady=window.ORNavigation.begin('Comic library');fetch('/library.json',{cache:'no-cache'})")
    edit('index.html',"grid.textContent='Could not load the library. Please refresh.';console.error(e)});", "grid.textContent='Could not load the library. Please refresh.';console.error(e)}).finally(orLibraryReady);")
    edit('courses/app.mjs',';refresh();',';void window.ORNavigation.run(refresh,\'Courses catalogue\');',last=True)
    edit('tribute/app.js',';reload();',';void window.ORNavigation.run(reload,\'Tribute catalogue\');',last=True)
    edit('fable/index.html','\nloadCharacters();\n</script>', '\nvoid window.ORNavigation.run(loadCharacters,\'Fable catalogue\').catch(e=>{document.getElementById("configText").textContent=e.message;});\n</script>')
    edit('your-journey/index.html',"\nrefresh();\n})();", "\nvoid window.ORNavigation.run(refresh,'Your Journey');\n})();",last=True)
    edit('manual-import.js','await refresh();const query=new URLSearchParams(location.search)',"await window.ORNavigation.run(refresh,'Add Comic');const query=new URLSearchParams(location.search)")
    edit('manual-import.js','if(query&&/^import-[a-f0-9]{32}$/.test(query))await edit(query);',"if(query&&/^import-[a-f0-9]{32}$/.test(query))await window.ORNavigation.run(()=>edit(query),'Open imported comic draft');")
    edit('comic-landing.js',"fetch('../manifest.json',{cache:'no-cache'})", "const orComicReady=window.ORNavigation.begin('Comic overview');fetch('../manifest.json',{cache:'no-cache'})")
    edit('comic-landing.js',"}).catch(e=>{$('#chapter-list').textContent='Unable to load chapters: '+String(e.message||e)});", "}).catch(e=>{$('#chapter-list').textContent='Unable to load chapters: '+String(e.message||e)}).finally(orComicReady);")
    # Actual route changes driven by JS: cover browsers without Navigation API.
    # Existing confirmation, checkpoint, and page-turn handlers keep control.
    scripts=[stage/'comic-landing.js',stage/'manual-import.js',stage/'arcade/arcade.js',stage/'arcade-parent-back.js',stage/'tribute/app.js',stage/'manual-overview.js',stage/'your-journey/index.html',stage/'fable/index.html']
    for folder in readers:
        # Do not wrap reader render() or reader navigation. Restore any older
        # staged wrapper without touching the reader's own loader/error UI.
        path=folder/'app.js'
        if path.is_file():
            original=path.read_text(encoding='utf-8')
            cleaned=original.replace("window.ORNavigation.run(()=>render(),'Comic chapter').catch(err=>{console.error('Reader initialization error:',err);settings.auto=false;write();const p=document.createElement('p');p.textContent='Could not load chapter: '+err.message;document.getElementById('pages')?.append(p);});", "render().catch(err=>{console.error('Reader initialization error:',err);settings.auto=false;write();});")
            cleaned=re.sub(r'window\.ORNavigation\.(assign|replace)\(',r'location.\1(',cleaned)
            if cleaned!=original:path.write_text(cleaned,encoding='utf-8')
    # Only these known native files contain direct location.assign calls.
    for path in scripts:
        if not path.is_file():continue
        text=path.read_text(encoding='utf-8')
        # Do not rewrite the injected navigation implementation itself.
        prefix=''
        if path.suffix=='.html' and 'id="or-route-loading-script"' in text:
            end=text.index('</script>',text.index('id="or-route-loading-script"'))+len('</script>')
            prefix,text= text[:end],text[end:]
        new=re.sub(r'(?<![\w.])location\.(assign|replace)\(', r'window.ORNavigation.\1(',text)
        if text!=new:path.write_text(prefix+new,encoding='utf-8')
    # Arcade game boot may show prompts or require player action: only hide its
    # initial catalogue/session fetch, NOT emulator startup or save confirmation.
    edit('arcade/arcade.js',"(async()=>{try{const s=await req('session');", "(async()=>{const orGamesReady=window.ORNavigation.begin('Games');try{const s=await req('session');")
    edit('arcade/arcade.js',"const id=location.pathname.split('/')[2];if(!id", "orGamesReady();const id=location.pathname.split('/')[2];if(!id")
    edit('arcade/arcade.js',"await start(g);}}catch(e){status(e.message,true);}})();", "await start(g);}}catch(e){status(e.message,true);}finally{orGamesReady();}})();")
    print(f'open-reader: route loading feedback staged on {count} native HTML shells',flush=True)

