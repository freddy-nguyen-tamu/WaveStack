"""Publisher-only native desktop window. No HTTP listener, no background service."""
import os, queue, subprocess, sys, threading, time, webbrowser
from pathlib import Path
from . import game_static as gs
ROOT=Path(__file__).resolve().parents[1]
SITE='https://open-reader.av-chatbot1.workers.dev/games/'

class Publisher:
    def __init__(self, root):
        import tkinter as tk
        from tkinter import ttk, filedialog, messagebox
        self.tk=tk;self.ttk=ttk;self.dialog=filedialog;self.msg=messagebox;self.root=root
        self.events=queue.Queue();self.stop=threading.Event();self.busy=False;self.publishing=threading.Event()
        self.logfile=gs.cache(ROOT)/'publisher.log'
        root.title('Open Reader — Games publisher');root.geometry('900x620');root.minsize(680,450)
        frame=ttk.Frame(root,padding=16);frame.pack(fill='both',expand=True)
        ttk.Label(frame,text='Games publisher',font=('Segoe UI',17,'bold')).pack(anchor='w')
        ttk.Label(frame,text='Publish from this administrator computer. Players only need the hosted Games page.').pack(anchor='w',pady=(4,12))
        row=ttk.Frame(frame);row.pack(fill='x',pady=4)
        ttk.Label(row,text='ISO platform:').pack(side='left');self.iso=tk.StringVar(value='auto')
        ttk.Combobox(row,textvariable=self.iso,values=('auto','psp','ps1','ps2','pc','disc'),state='readonly',width=12).pack(side='left',padx=6)
        self.add=ttk.Button(row,text='Choose games & publish',command=self.pick_games);self.add.pack(side='left',padx=3)
        self.retry=ttk.Button(row,text='Publish prepared / retry',command=lambda:self.start('publish',None));self.retry.pack(side='left',padx=3)
        row=ttk.Frame(frame);row.pack(fill='x',pady=4)
        ttk.Label(row,text='Web runtime:').pack(side='left');self.kind=tk.StringVar(value='emulatorjs')
        ttk.Combobox(row,textvariable=self.kind,values=tuple(gs.RUNTIMES),state='readonly',width=12).pack(side='left',padx=6)
        self.runtime=ttk.Button(row,text='Choose trusted runtime folder & publish',command=self.pick_runtime);self.runtime.pack(side='left',padx=3)
        ttk.Label(frame,text='Compiled browser builds only. Each runtime asset must be ≤25 MiB.').pack(anchor='w')
        row=ttk.Frame(frame);row.pack(fill='x',pady=9)
        self.pause=ttk.Button(row,text='Pause preparation',command=self.request_pause,state='disabled');self.pause.pack(side='left')
        ttk.Button(row,text='Open hosted Games',command=lambda:webbrowser.open(SITE)).pack(side='left',padx=8)
        self.phase=tk.StringVar(value='Ready');ttk.Label(row,textvariable=self.phase).pack(side='left',padx=4)
        logframe=ttk.Frame(frame);logframe.pack(fill='both',expand=True);self.log=tk.Text(logframe,wrap='word',state='disabled',font=('Consolas',10));sb=ttk.Scrollbar(logframe,command=self.log.yview);self.log.configure(yscrollcommand=sb.set);self.log.pack(side='left',fill='both',expand=True);sb.pack(side='right',fill='y')
        root.protocol('WM_DELETE_WINDOW',self.close);root.after(150,self.poll)
    def report(self,msg):
        msg=str(msg).rstrip()
        if not msg:return
        self.events.put(('log',msg))
        try:
            self.logfile.parent.mkdir(parents=True,exist_ok=True)
            with self.logfile.open('a',encoding='utf-8') as f:f.write(time.strftime('%H:%M:%S ')+msg+'\n')
        except OSError:pass
    def pick_games(self):
        files=self.dialog.askopenfilenames(parent=self.root,title='Select all games',filetypes=[('Supported games',' '.join('*'+e for e in gs.FORMATS)),('All files','*.*')]);
        if files:self.start('games',(tuple(files),self.iso.get()))
    def pick_runtime(self):
        if not self.msg.askyesno('Trusted code only','Only publish an emulator build you trust. Its scripts run in the authenticated Open Reader origin. Continue?',parent=self.root):return
        folder=self.dialog.askdirectory(parent=self.root,title='Choose compiled browser emulator folder')
        if folder:self.start('runtime',(self.kind.get(),folder))
    def set_busy(self,busy):
        self.busy=busy
        for w in (self.add,self.retry,self.runtime):w.configure(state='disabled' if busy else 'normal')
        self.pause.configure(state='normal' if busy and not self.publishing.is_set() else 'disabled')
    def start(self,action,opts):
        if self.busy:return
        self.stop.clear();self.publishing.clear();self.set_busy(True);self.phase.set('Preparing')
        threading.Thread(target=self.work,args=(action,opts),daemon=False).start()
    def request_pause(self):
        if not self.publishing.is_set():self.stop.set();self.report('Pause requested. Verified chunks are retained.')
    def close(self):
        if self.busy:
            self.msg.showinfo('Publication in progress','Pause preparation if needed, or let the active deployment finish before closing.',parent=self.root);return
        self.root.destroy()
    def poll(self):
        for _ in range(200):
            try:kind,msg=self.events.get_nowait()
            except queue.Empty:break
            if kind=='log':
                self.log.configure(state='normal');self.log.insert('end',msg+'\n');self.log.see('end');self.log.configure(state='disabled')
            elif kind=='phase':self.phase.set(msg);self.pause.configure(state='disabled' if self.publishing.is_set() else ('normal' if self.busy else 'disabled'))
            elif kind=='done':self.phase.set(msg);self.set_busy(False)
        self.root.after(150,self.poll)
    def work(self,action,opts):
        result='Failed — see log'
        try:
            if action=='games':
                files,iso=opts;self.report(f'Selected {len(files)} games. Preparing local chunks before upload.')
                failures=[]
                for path in files:
                    if self.stop.is_set():raise InterruptedError('Paused; prepared chunks retained.')
                    try:gs.import_game(ROOT,path,self.report,self.stop.is_set,iso)
                    except InterruptedError:raise
                    except Exception as e:failures.append(Path(path).name);self.report(f'Skipped {Path(path).name}: {e}')
                if failures:self.report('Files needing attention: '+', '.join(failures))
                if not gs.load(ROOT)['games']:raise RuntimeError('No valid games prepared')
            elif action=='runtime':
                kind,folder=opts;gs.install_runtime(ROOT,kind,folder,self.report)
            elif action!='publish':raise ValueError('Unknown operation')
            if self.stop.is_set():raise InterruptedError('Paused before deployment; use Publish prepared / retry.')
            self.publishing.set();self.events.put(('phase','Publishing to Cloudflare'));self.deploy()
            result='Published — refresh hosted Games';self.report('Publication completed. Players can open '+SITE)
        except InterruptedError as e:result='Paused — local cache retained';self.report(e)
        except Exception as e:self.report('ERROR: '+str(e))
        finally:self.publishing.clear();self.events.put(('done',result))
    def deploy(self):
        py=Path(sys.executable)
        if py.name.lower()=='pythonw.exe':py=py.with_name('python.exe')
        cmd=[str(py),'-u','run.py','--deploy','--authorized','--open-reader-update-scope','site','--skip-initial-github-check']
        env=os.environ.copy();env.update(PYTHONUTF8='1',PYTHONUNBUFFERED='1',NO_COLOR='1')
        with subprocess.Popen(cmd,cwd=ROOT,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,encoding='utf-8',errors='replace',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0) if os.name=='nt' else 0) as p:
            for line in p.stdout:self.report(line)
            if p.wait():raise RuntimeError('Deployment failed; prepared cache retained. Fix the error and retry.')

def main():
    # Prevent simultaneous native publisher windows on Windows, including URL activation.
    mutex=None
    if os.name=='nt':
        import ctypes,hashlib
        k=ctypes.WinDLL('kernel32',use_last_error=True);k.CreateMutexW.restype=ctypes.c_void_p;k.CreateMutexW.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_wchar_p];k.CloseHandle.argtypes=[ctypes.c_void_p]
        mutex=k.CreateMutexW(None,0,'Local\\OpenReaderGamesPublisher_'+hashlib.sha256(str(ROOT).lower().encode()).hexdigest()[:24]);err=ctypes.get_last_error()
        if not mutex:raise OSError('Could not acquire publisher lock')
        if err==183:k.CloseHandle(mutex);return
    try:
        import tkinter as tk
        root=tk.Tk();Publisher(root);root.mainloop()
    finally:
        if mutex:k.CloseHandle(mutex)
if __name__=='__main__':main()
