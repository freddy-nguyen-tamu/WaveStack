/* One selected real browser tab + authenticated loopback Python. No automation stealth. */
let state = null;
let polling = false;
let lastError = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Browser APIs including StorageArea require their owning object as `this`.
// Passing e.g. chrome.storage.local.set into an unbound callback wrapper
// throws TypeError: Illegal invocation in Chrome/Firefox.
const call = (owner, name, ...args) => new Promise((resolve, reject) => {
  try {
    owner[name](...args, value => {
      const err = chrome.runtime.lastError;
      err ? reject(Error(err.message)) : resolve(value);
    });
  } catch (error) { reject(error); }
});
const tabsGet = id => call(chrome.tabs, 'get', id);
const tabsUpdate = (id, change) => call(chrome.tabs, 'update', id, change);
const sendRaw = (id, payload) => call(chrome.tabs, 'sendMessage', id, payload);
const lostReceiver = error => /receiving end does not exist|could not establish connection|message port closed|frame.*removed|no frame with id/i.test(String(error));
// Chrome's isolated-world script injection is a one-shot RPC into the live
// document. It doesn't require a long-lived content-script message receiver.
async function directTabCommand(id, payload) {
  const end=Date.now()+30000;
  let failure='not yet ready';
  while(Date.now()<end) {
    try {
      const tab=await tabsGet(id);
      if(!(await readyManagedDocument(tab))) {
        await sleep(250); continue;
      }
      const target={tabId:id};
      // Most normal chapter documents already have the content script. Do not
      // inject the same file for every missing image: the redundant scripting
      // call itself can stall, especially in a busy/background Chrome tab.
      const dispatch = async () => {
        const reply=await chrome.scripting.executeScript({target,
          func: command => {
            if(window.__comicBridgeContentLoadedVersion !== 10 ||
               window.__comicBridgeNestedScrollRevision !== 1 ||
               (command.payload?.rendered_reader_selector && window.__comicBridgeScopedRenderedRevision !== 1) ||
               ((command.type==='RECOVER_IMAGE_STATUS' || command.payload?.recovery_id) &&
                window.__comicBridgeRecoveryReceiptRevision !== 1) ||
               typeof window.__comicBridgeDirect !== 'function' ||
               ((command.type==='SCROLL' || command.type==='SCROLL_STATUS') &&
                window.__comicBridgeScrollRevision !== 1))
              return {__bridgeError:'Page command transport not initialized'};
            return window.__comicBridgeDirect(command);
          },args:[payload]});
        return reply?.[0]?.result;
      };
      let result=await dispatch();
      if (result?.__bridgeError==='Page command transport not initialized') {
        // A newly navigated tab or old extension content needs one injection.
        await chrome.scripting.executeScript({target,files:['content.js']});
        result=await dispatch();
      }
      if (result === undefined || result === null)
        throw Error('Page command transport returned no result');
      if(result?.__bridgeError) throw Error(result.__bridgeError);
      // A chapter navigation may finish between injection and dispatch.
      // The next operation automatically gets a fresh document on retry.
      if(result?.error) throw Error(String(result.error));
      return result;
    } catch(error) {
      failure=String(error);
      if(/RECOVERY_(DOCUMENT_CHANGED|RECEIPT_UNKNOWN|RECEIPT_UNVERIFIED)/.test(failure)) throw error;
      if(!lostReceiver(error) && !/context|frame|document|transport|navigation|cannot access/i.test(failure))
        throw error;
      await sleep(350);
    }
  }
  throw Error('Selected comic document did not become ready: '+failure);
}
// One-shot classifier: read only the CURRENT managed tab DOM. A prior content.js
// closure can survive until navigation and keep reporting a passive badge as a
// challenge. Do not replace the stable SCROLL/image message transport.
function classifyLiveDOM() {
  const visible = el => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r=el.getBoundingClientRect();
    if (!r || r.width<=0 || r.height<=0) return false;
    for (let n=el; n && n.nodeType===1; n=n.parentElement) {
      const s=getComputedStyle(n);
      if (s.display==='none' || s.visibility==='hidden' || s.visibility==='collapse') return false;
    }
    return true;
  };
  const passiveBadge = el => !!el.closest?.('.grecaptcha-badge');
  // Identical pre-existing challenge selectors: do not remove real checks.
  const challenged=[...document.querySelectorAll('iframe[src*="captcha" i], iframe[title*="captcha" i], #challenge-running, .cf-challenge, input[name*="captcha" i], .g-recaptcha, [data-sitekey]')];
  return {
    login:[...document.querySelectorAll('form input[type=password]')].some(visible),
    challenge:challenged.some(el => visible(el) && !passiveBadge(el)),
    title:document.title||'',
    classifierRevision:'live-dom-badge-aware-2'
  };
}

async function send(id,payload) {
  // Always classify the currently rendered managed tab, not a cached/old
  // content-script closure. No navigation, clicks or source requests.
  if (payload?.type === 'CLASSIFY' && chrome.scripting?.executeScript) {
    const result = await checkedIO(chrome.scripting.executeScript({
      target:{tabId:id}, func:classifyLiveDOM
    }), 'read current-tab challenge state');
    const state = result?.[0]?.result;
    if (!state || typeof state.challenge !== 'boolean' || typeof state.login !== 'boolean')
      throw Error('Current-tab challenge classifier returned no valid result');
    return state;
  }
  // A chapter transition creates a NEW document/receiver. The old receiver
  // can leave a RECOVER_IMAGE message pending even after PING succeeded.
  // RECOVER_IMAGE moves one known DOM tile, then restores the scroll offset:
  // issue it exactly once as a self-contained script in the current document,
  // rather than racing a possibly-stale asynchronous message receiver.
  // Never apply this to non-idempotent forward SCROLL or navigation.
  if(payload?.type==='RECOVER_IMAGE' && chrome.scripting?.executeScript)
    return directTabCommand(id,payload);
  // Fast path: reuse the live listener. A content listener left in an inactive
  // document can fail to answer CAPTURE_IMAGE_TILE even though the image is
  // decoded. Only this idempotent, absolute-position command can be safely
  // retried through direct injection; NEVER race SCROLL or navigation because
  // that could advance the reader twice and corrupt page order.
  const tile=payload?.type==='CAPTURE_IMAGE_TILE';
  try {
    if(tile && chrome.scripting?.executeScript) {
      let wake;
      const idle=new Promise(resolve=>{wake=setTimeout(()=>resolve(null),1400);});
      const raw=sendRaw(id,payload);
      let response;
      try {response=await Promise.race([raw,idle]);}
      finally {clearTimeout(wake);}
      if(response===null) {
        console.warn('Comic Bridge: content listener unresponsive for tile; retrying same position via fresh selected-tab injection');
        return directTabCommand(id,payload);
      }
      return response;
    }
    return await sendRaw(id,payload);
  } catch(error) {
    if (!lostReceiver(error) || !state || state.tabId!==id) throw error;
    if (chrome.scripting?.executeScript) return directTabCommand(id,payload);
    // Firefox fallback on the original active source tab.
    await waitContent(20000,(await tabInfo()).url);
    return sendRaw(id,payload);
  }
}
const storageSet = data => call(chrome.storage.local, 'set', data);
const storageGet = keys => call(chrome.storage.local, 'get', keys);

// A cross-origin image CDN is declared by the site adapter in the extension
// manifest. Such sites must NEVER start crawling without tab-response capture.
// Standalone extension fetch is known to be rejected on these image CDNs.
function requiresTabCapture() {
  const manifest = chrome.runtime.getManifest();
  const sourceOrigins = new Set((manifest.content_scripts?.[0]?.matches || []).map(p => {
    try { return new URL(p.replace(/\*/g, 'chapter')).origin; } catch {return '';} 
  }));
  const grants = [...(manifest.host_permissions || []), ...(manifest.permissions || [])];
  return grants.some(p => {
    if (typeof p !== 'string' || !p.startsWith('https://')) return false;
    try {return !sourceOrigins.has(new URL(p.replace(/\*/g, 'resource')).origin);}
    catch {return false;}
  });
}


// Chromium: read *already loaded* resources from the selected, user-paired tab.
// A CDN may permit normal <img> loads but refuse a new extension-origin fetch.
// Do not spoof headers, alter site protections, inspect other tabs or copy cookies.
let inspectedTabId = null;
let inspectedReady = false;
// Generic JavaScript-dialog policy for the extension-owned navigation.
let dialogNavigationInFlight = false;
let handledNavigationDialogs = 0;
const imageRequests = new Map(); // URL -> requestId, only this tab
const imageByRequest = new Map(); // requestId -> source provenance, cleared per chapter
const imageNetworkStatus = new Map(); // Sanitized CDP Network status (DevTools equivalent), this tab only
const imageWebRequestStatus = new Map(); // Permitted selected-tab HTTP status; independent of debugger
const networkRequestUrl = new Map(); // requestId -> permitted image URL, bounded per chapter
const capturedImages = new Map(); // URL -> original base64 response body
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 72 * 1024 * 1024;
const MAX_CAPTURE_IMAGES = 250;
let capturedBytes = 0;
let captureFailures = 0;
let snapshotAttempted = false;
const normalizeResourceUrl = raw => {
  try { const u = new URL(String(raw || '').trim()); u.hash = ''; return u.href; }
  catch { return ''; }
};
// A safe URL is NOT an independent network permission. These syntactic
// checks only admit a candidate already proved by a scoped reader DOM slot.
const safeReaderHttps = raw => {
  try { const u=new URL(raw); return u.protocol==='https:' && !!u.hostname && !u.username && !u.password && !u.port; }
  catch { return false; }
};
// Unknown CDN events retain bounded metadata, never eagerly acquire bytes.
// The exact reader slot must authorize any later read in this managed tab.
let scopedResourceDocument=null;
let imageMemoryEpoch=0;
const scopedImageResponses=new Map();
const scopedImageRequestKeys=new Map();
const imagePermission = raw => {
  const normalized = normalizeResourceUrl(raw);
  if (!normalized || !normalized.startsWith('https://')) return false;
  const origin = new URL(normalized).origin;
  const permitted = chrome.runtime.getManifest().host_permissions || [];
  return permitted.some(p => {
    if(p===origin+'/*') return true;
    const m=/^https:\/\/\*\.([a-z0-9.-]+)\/\*$/i.exec(p);
    const h=new URL(normalized).hostname;
    return !!m && !new URL(normalized).port && (h===m[1].toLowerCase() || h.endsWith('.'+m[1].toLowerCase()));
  });
};
function clearImageMemory() {
  imageMemoryEpoch++;
  scopedResourceDocument=null;
  scopedImageResponses.clear();
  scopedImageRequestKeys.clear();
  imageRequests.clear();
  imageByRequest.clear();
  imageNetworkStatus.clear();
  imageWebRequestStatus.clear();
  networkRequestUrl.clear();
  capturedImages.clear();
  capturedBytes = 0;
  captureFailures = 0;
  snapshotAttempted = false;
  visualImages.clear();
}
function storeOriginalImage(url, base64, provenance=null) {
  if (!imagePermission(url) || typeof base64 !== 'string' || !base64 ||
      base64.length > MAX_IMAGE_BYTES * 4 / 3 + 8) return false;
  const size = Math.floor(base64.length * 3 / 4);
  if (!size || size > MAX_IMAGE_BYTES) return false;
  const old = capturedImages.get(url);
  if (old) capturedBytes -= old.size;
  capturedImages.delete(url);
  capturedImages.set(url, {base64, size, provenance});
  capturedBytes += size;
  while (capturedImages.size > MAX_CAPTURE_IMAGES || capturedBytes > MAX_CAPTURE_BYTES) {
    const oldest = capturedImages.keys().next().value;
    capturedBytes -= capturedImages.get(oldest).size;
    capturedImages.delete(oldest);
  }
  return capturedImages.has(url);
}
const cdp = async (method, params={}) => {
  if (!chrome.debugger || inspectedTabId !== state?.tabId || !inspectedReady)
    throw Error('Chrome debugger unavailable on the paired tab');
  return call(chrome.debugger, 'sendCommand', {tabId: inspectedTabId}, method, params);
};
async function attachSelectedTab(tabId=state?.tabId) {
  if (!chrome.debugger?.attach || !Number.isInteger(tabId)) return false;
  if (inspectedTabId === tabId && inspectedReady) return true;
  if (inspectedTabId !== null) {
    try {await call(chrome.debugger, 'detach', {tabId: inspectedTabId});} catch {}
  }
  inspectedTabId = null;
  inspectedReady = false;
  clearImageMemory();
  await call(chrome.debugger, 'attach', {tabId}, '1.3');
  inspectedTabId = tabId;
  try {
    await call(chrome.debugger, 'sendCommand', {tabId}, 'Page.enable', {});
    await call(chrome.debugger, 'sendCommand', {tabId}, 'Network.enable', {
      maxTotalBufferSize: 96 * 1024 * 1024,
      maxResourceBufferSize: MAX_IMAGE_BYTES
    });
    inspectedReady = true;
  } catch (e) {
    try {await call(chrome.debugger, 'detach', {tabId});} catch {}
    inspectedTabId = null;
    throw e;
  }
  return true;
}
// Independent HTTP evidence even when DevTools or the debugger owns the tab.
// Permissions are still generated EXCLUSIVELY from the active site adapter.
const permittedWebRequestUrls=(chrome.runtime.getManifest().host_permissions || [])
  .filter(p=>p.startsWith('https://') && p.endsWith('/*'));
if (permittedWebRequestUrls.length && chrome.webRequest?.onBeforeRequest?.addListener) {
  chrome.webRequest.onBeforeRequest.addListener(details=>{
    if(!state||details.tabId!==state.tabId||details.type!=='image'||!imagePermission(details.url))return;
    const key=normalizeResourceUrl(details.url),previous=imageWebRequestStatus.get(key);
    if(previous?.documentId===details.documentId)imageWebRequestStatus.delete(key);
  },{urls:permittedWebRequestUrls,types:['image']});
}
if (permittedWebRequestUrls.length && chrome.webRequest?.onCompleted?.addListener) {
  chrome.webRequest.onCompleted.addListener(details=>{
    if(!state || details.tabId!==state.tabId || details.type!=='image' ||
       !imagePermission(details.url)) return;
    const url=normalizeResourceUrl(details.url);
    const status=Number(details.statusCode)||0;
    if(status<100 || status>599)return;
    imageWebRequestStatus.set(url,{
      status,source:'chrome.webRequest',fromCache:!!details.fromCache,
      observedInManagedTab:true,failed:false,documentId:details.documentId||null,frameId:details.frameId,epoch:imageMemoryEpoch
    });
    if(imageWebRequestStatus.size>400)
      imageWebRequestStatus.delete(imageWebRequestStatus.keys().next().value);
  }, {urls:permittedWebRequestUrls,types:['image']});
}
if (chrome.debugger?.onEvent?.addListener) {
  chrome.debugger.onEvent.addListener((source, method, params={}) => {
    if(source.tabId===inlineFilterTab){
      if(method==='Page.frameNavigated'&&!params.frame?.parentId&&params.frame?.id)inlineFilterFrame=params.frame.id;
      if(method==='Fetch.requestPaused'){filterPausedReaderDocument(source.tabId,params).catch(e=>console.warn('READER_INLINE_PREVENTION_ERROR:',String(e)));return;}
    }
    if (!state || source.tabId !== state.tabId || source.tabId !== inspectedTabId ||
        !inspectedReady) return;
    // Chrome JavaScript dialogs are NOT the native form-repost warning.
    // Never auto-accept arbitrary confirm/prompt/security dialogs.
    if (method === 'Page.javascriptDialogOpening') {
      const kind=String(params.type||'');
      if ((kind==='alert' || (kind==='beforeunload' && dialogNavigationInFlight)) &&
          handledNavigationDialogs<3) {
        handledNavigationDialogs++;
        cdp('Page.handleJavaScriptDialog',{accept:true}).then(()=>{
          console.info('BROWSER_DIALOG_AUTO_ACCEPTED kind=js-'+kind);
        }).catch(e=>console.warn('Comic Bridge dialog handler:',String(e)));
      } else {
        console.warn('BROWSER_DIALOG_MANUAL_ACTION_REQUIRED kind='+kind);
      }
      return;
    }
    // Observe normal managed-tab image responses even before the plan is built.
    // Only current top-frame/loader or exact document-ID evidence can be read.
    // An in-flight retry supersedes an earlier completed failure for its URL.
    if(method==='Network.requestWillBeSent'&&params.type==='Image'&&safeReaderHttps(params.request?.url)) {
      const key=JSON.stringify([normalizeResourceUrl(params.request.url),params.frameId||'',params.loaderId||'']);
      scopedImageResponses.set(key,{id:params.requestId,status:0,finished:false});
      scopedImageRequestKeys.set(params.requestId,key);
      for(const m of [scopedImageResponses,scopedImageRequestKeys]) if(m.size>2000)m.delete(m.keys().next().value);
    }
    if (method==='Network.responseReceived' && params.type==='Image' &&
        safeReaderHttps(params.response?.url)) {
      const url=normalizeResourceUrl(params.response.url);
      const key=JSON.stringify([url,params.frameId||'',params.loaderId||'']);
      const latest=scopedImageResponses.get(key);
      // Do not let a late response replace the newer request, but never
      // skip the independent legacy response observer below.
      if(!latest||latest.id===params.requestId||(!scopedImageRequestKeys.has(params.requestId)&&latest.status!==0)) {
        scopedImageResponses.set(key,{id:params.requestId,status:Number(params.response.status)||0,finished:false,
          fromServiceWorker:!!params.response.fromServiceWorker,fromDiskCache:!!params.response.fromDiskCache||!!(latest?.id===params.requestId&&latest.fromDiskCache)});
        scopedImageRequestKeys.set(params.requestId,key);
        for(const m of [scopedImageResponses,scopedImageRequestKeys]) if(m.size>2000)m.delete(m.keys().next().value);
      }
    } else if(method==='Network.requestServedFromCache') {
      const key=scopedImageRequestKeys.get(params.requestId),observed=scopedImageResponses.get(key);
      if(observed?.id===params.requestId)observed.fromDiskCache=true;
    } else if(method==='Network.loadingFinished'||method==='Network.loadingFailed') {
      const key=scopedImageRequestKeys.get(params.requestId), observed=scopedImageResponses.get(key);
      if(observed?.id===params.requestId) {
        observed.finished=method==='Network.loadingFinished';
        observed.failed=method==='Network.loadingFailed';
        observed.httpTerminal=observed.failed&&observed.status>=400&&!params.blockedReason&&!params.corsErrorStatus&&['net::ERR_HTTP_RESPONSE_CODE_FAILURE','net::ERR_ABORTED'].includes(params.errorText);
      }
      scopedImageRequestKeys.delete(params.requestId);
    }
    if (method === 'Network.responseReceived' && params.type === 'Image' &&
        imagePermission(params.response?.url)) {
      const url = normalizeResourceUrl(params.response.url);
      const status = Number(params.response.status) || 0;
      imageNetworkStatus.set(url, {status,
        mimeType:String(params.response.mimeType||'').slice(0,80),
        fromDiskCache:!!params.response.fromDiskCache,
        fromServiceWorker:!!params.response.fromServiceWorker});
      networkRequestUrl.set(params.requestId,url);
      if (imageNetworkStatus.size>400) imageNetworkStatus.delete(imageNetworkStatus.keys().next().value);
      if (networkRequestUrl.size>400) networkRequestUrl.delete(networkRequestUrl.keys().next().value);
      if (status>=200 && status<300) {
        imageRequests.set(url, params.requestId);
        imageByRequest.set(params.requestId, {url,frameId:params.frameId||'',loaderId:params.loaderId||'',epoch:imageMemoryEpoch});
        if (imageRequests.size > 400) imageRequests.delete(imageRequests.keys().next().value);
      }
    } else if (method === 'Network.loadingFinished') {
      // Critical: capture original bytes IMMEDIATELY after the normal page
      // loads an image, rather than waiting until the entire lazy scroll ends.
      // Chromium may evict response bodies long before Python requests them.
      const proof = imageByRequest.get(params.requestId);
      if (!proof) return;
      imageByRequest.delete(params.requestId);
      cdp('Network.getResponseBody', {requestId:params.requestId}).then(body => {
        if(proof.epoch!==imageMemoryEpoch || state?.tabId!==source.tabId || inspectedTabId!==source.tabId) return;
        if (body.base64Encoded && typeof body.body === 'string')
          storeOriginalImage(proof.url, body.body,{...proof,requestId:params.requestId});
        else captureFailures++;
      }).catch(() => {captureFailures++;});
    } else if (method === 'Network.loadingFailed') {
      const url=networkRequestUrl.get(params.requestId);
      if(url) imageNetworkStatus.set(url,{...(imageNetworkStatus.get(url)||{}),
        failed:true,errorText:String(params.errorText||'').slice(0,130)});
      imageByRequest.delete(params.requestId);
      networkRequestUrl.delete(params.requestId);
    }
  });
}
if (chrome.debugger?.onDetach?.addListener) {
  chrome.debugger.onDetach.addListener(source => {
    if(source.tabId===inlineFilterTab){inlineFilterTab=null;inlineFilterFrame=null;}
    if (source.tabId === inspectedTabId) {
      inspectedTabId = null; inspectedReady = false; clearImageMemory();
    }
  });
}
function findFrameResource(frameTree, sought) {
  if (!frameTree) return null;
  const own = (frameTree.resources || []).find(item =>
    item.type === 'Image' && normalizeResourceUrl(item.url) === sought);
  if (own) return {frameId:frameTree.frame.id, url:own.url};
  for (const child of frameTree.childFrames || []) {
    const match = findFrameResource(child, sought);
    if (match) return match;
  }
  return null;
}
// A page may have loaded its first images before the user paired the
// extension. Chrome can sometimes serialize already-loaded resources as
// MHTML. Parse only allowlisted ORIGINAL image bytes, never document content.
// A single best-effort snapshot is permitted per chapter; never reload tabs.
async function recoverExistingPageSnapshot() {
  if (snapshotAttempted || !inspectedReady) return;
  snapshotAttempted = true;
  try {
    const response = await cdp('Page.captureSnapshot', {format:'mhtml'});
    const raw = response?.data;
    if (typeof raw !== 'string' || raw.length > 180 * 1024 * 1024) return;
    const firstHeaderEnd = raw.search(/\r?\n\r?\n/);
    if (firstHeaderEnd < 0 || firstHeaderEnd > 10000) return;
    const header = raw.slice(0, firstHeaderEnd);
    const boundary = header.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)?.slice(1).find(Boolean);
    if (!boundary || boundary.length > 180) return;
    const parts = raw.split('--' + boundary);
    for (const part of parts) {
      const ix = part.search(/\r?\n\r?\n/);
      if (ix < 0 || ix > 8000) continue;
      const partHeaders = part.slice(0, ix);
      if (!/^Content-Type:\s*image\/(?:jpeg|png|webp|gif|avif|bmp)\b/im.test(partHeaders) ||
          !/^Content-Transfer-Encoding:\s*base64\s*$/im.test(partHeaders)) continue;
      const location = partHeaders.match(/^Content-Location:\s*(.+)$/im)?.[1]?.trim();
      if (!location || !imagePermission(location)) continue;
      const body = part.slice(ix).replace(/^\r?\n\r?\n/, '').trim().replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body)) continue;
      storeOriginalImage(normalizeResourceUrl(location), body);
    }
  } catch(e) { console.debug('Browser page snapshot did not expose original images:',String(e)); }
}

// Caller MUST have just proved this exact decoded image in its reader DOM.
// CDP is used solely to read bytes already delivered in that normal document.
// Unknown hosts require top-frame evidence and never trigger a network GET.
async function scopedReaderOriginal(key,tabId,expected) {
  if(!safeReaderHttps(key)||state?.tabId!==tabId||!inspectedReady||inspectedTabId!==tabId||
     scopedResourceDocument?.tabId!==tabId||scopedResourceDocument?.expected!==expected) return {};
  const bounded=b=>typeof b==='string'&&b.length>0&&b.length<=MAX_IMAGE_BYTES*4/3+8&&/^[A-Za-z0-9+/]+={0,2}$/.test(b);
  const known=imagePermission(key), epoch=imageMemoryEpoch;
  try {
    const tree=await checkedIO(cdp('Page.getResourceTree'),'scoped reader loaded tree',8000);
    const frame=tree?.frameTree?.frame;
    if(!frame?.id||epoch!==imageMemoryEpoch)return {};
    const observed=scopedImageResponses.get(JSON.stringify([key,frame.id,frame.loaderId||'']));
    if(observed?.status>=400)return {status:observed.status};
    if(observed?.failed)return {failed:true};
    const cached=capturedImages.get(key), proof=cached?.provenance;
    if(known && proof?.epoch===epoch && proof.frameId===frame.id && proof.loaderId && proof.loaderId===frame.loaderId && (!observed || (observed.finished&&observed.id===proof.requestId)))
      return {body:cached.base64};
    const entry=(tree.frameTree.resources||[]).find(r=>r.type==='Image'&&normalizeResourceUrl(r.url)===key);
    if(entry) {
      try {
        const raw=await checkedIO(cdp('Page.getResourceContent',{frameId:frame.id,url:entry.url}),'scoped reader delivered image',8000);
        if(raw?.base64Encoded&&bounded(raw.content)&&epoch===imageMemoryEpoch) {
          if(known)storeOriginalImage(key,raw.content,{frameId:frame.id,loaderId:frame.loaderId,epoch,requestId:observed?.id});
          return {body:raw.content};
        }
      } catch(e) {console.debug('Scoped reader resource expired:',String(e));}
    }
    if(observed?.finished&&observed.status>=200&&observed.status<300) {
      const raw=await checkedIO(cdp('Network.getResponseBody',{requestId:observed.id}),'scoped reader observed image',8000);
      if(raw?.base64Encoded&&bounded(raw.body)&&epoch===imageMemoryEpoch) {
        if(known)storeOriginalImage(key,raw.body,{frameId:frame.id,loaderId:frame.loaderId,epoch,requestId:observed?.id});
        return {body:raw.body};
      }
    }
  } catch(e) {console.debug('Scoped reader original unavailable:',String(e));}
  return {};
}
async function browserLoadedImage(url) {
  if (!imagePermission(url)) return null;
  if (!inspectedReady) {
    try {await attachSelectedTab();} catch(e) {
      lastError = 'Chrome cannot inspect already loaded images: ' + String(e);
      return null;
    }
  }
  const key = normalizeResourceUrl(url);
  const saved = capturedImages.get(key);
  if (saved) return {base64:saved.base64, via:'captured-during-scroll'};
  // The image may have loaded BEFORE pairing. Check page memory as a best
  // effort. Never reload the accepted page merely to collect its resources.
  try {
    const result = await cdp('Page.getResourceTree');
    const resource = findFrameResource(result.frameTree, key);
    if (resource) {
      const body = await cdp('Page.getResourceContent', resource);
      if (body.base64Encoded && typeof body.content === 'string' && body.content.length &&
          body.content.length <= MAX_IMAGE_BYTES * 4 / 3 + 8) {
        storeOriginalImage(key, body.content);
        return {base64:body.content,via:'page-resource-cache'};
      }
    }
  } catch(e) {console.debug('Loaded page resource unavailable:',String(e));}
  const id = imageRequests.get(key);
  if (id) {
    try {
      const body = await cdp('Network.getResponseBody', {requestId:id});
      if (body.base64Encoded && typeof body.body === 'string' && body.body.length &&
          body.body.length <= MAX_IMAGE_BYTES * 4 / 3 + 8) {
        storeOriginalImage(key, body.body);
        return {base64:body.body,via:'recent-network-response'};
      }
    } catch(e) {console.debug('Image response body expired:',String(e));}
  }
  await recoverExistingPageSnapshot();
  let recovered = capturedImages.get(key);
  if (recovered) return {base64:recovered.base64,via:'loaded-page-snapshot'};
  // The image was loaded before Chrome's debugger was attached. Re-load only
  // that exact, already decoded DOM image in its ORIGINAL document context;
  // never modify URL, create other tabs, or reload the chapter.
  try {
    const replay = await send(state.tabId, {type:'REOBSERVE_LOADED_IMAGE',payload:{url:key}});
    if (replay?.ok && replay?.loaded) {
      for (let i=0;i<14;i++) {
        await sleep(250);
        recovered=capturedImages.get(key);
        if (recovered) return {base64:recovered.base64,via:'normal-tab-image-reload'};
      }
      // A browser cache hit might not have emitted Network events.
      const latest = imageRequests.get(key);
      if (latest) {
        try {
          const body = await cdp('Network.getResponseBody', {requestId:latest});
          if (body.base64Encoded && typeof body.body === 'string' && storeOriginalImage(key,body.body))
            return {base64:body.body,via:'normal-tab-image-response'};
        } catch {}
      }
    }
  } catch(e) {console.debug('Original-tab image response not accessible:',String(e));}
  const recoveredAfter = capturedImages.get(key);
  if (recoveredAfter) return {base64:recoveredAfter.base64,via:'normal-tab-image-response'};
  return null;
}

// VISUAL-FIDELITY FALLBACK: a screenshot of decoded pixels from the ONE
// selected browser tab. This is not the original response; always label PNG.
// Chrome's captureVisibleTab requires <all_urls> or a user-activated activeTab
// grant, EVEN if a site-specific host permission exists. Unattended operation
// uses Page.captureScreenshot via the already-declared debugger permission
// when Chrome denies captureVisibleTab; no blanket all-sites grant is needed.
const visualImages = new Map();
let lastScreenshotAt = 0;
let screenshotBackend = 'auto';
const SCREENSHOT_GAP_MS = 560; // Chrome tabs capture API rate limit; NOT used for debugger.
// A hanging Chrome API must fail this ONE image, not block later scroll jobs.
// This is a per-I/O inactivity watchdog, never a chapter/run time limit.
const BROWSER_IO_STALL_MS = 18000;
let scrollCommandSequence = 0;
let recoveryCommandSequence = 0;
async function checkedIO(task, name, timeoutMs=BROWSER_IO_STALL_MS) {
  let timeout;
  try {
    return await Promise.race([
      Promise.resolve(task),
      new Promise((_, reject) => {timeout=setTimeout(() => reject(
        Error('Selected-tab browser API stalled: '+name)), timeoutMs);})
    ]);
  } finally { clearTimeout(timeout); }
}
const browserImageOrigins = () => {
  const source = new Set((chrome.runtime.getManifest().content_scripts?.[0]?.matches || []).map(p => {
    try{return new URL(p.replace(/\*/g, 'source')).origin;}catch{return '';}
  }));
  return (chrome.runtime.getManifest().host_permissions || []).filter(p => p.startsWith('https://'))
    .map(p => {try{return new URL(p.replace(/\*/g, 'resource')).origin;}catch{return '';}})
    .filter(o => o && !source.has(o));
};
const bytesToBase64 = bytes => {
  const chunks=[];
  for (let i=0;i<bytes.length;i+=16384) chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
  return btoa(chunks.join(''));
};
async function selectedTabScreenshot(tab) {
  // Neither capture API may be used for arbitrary tabs or off-site documents.
  if(!state || tab.id !== state.tabId || !sourceMatches(tab.url))
    throw Error('Screenshot refused outside the selected comic tab');
  let tabError = '';
  if(screenshotBackend !== 'debugger' && chrome.tabs.captureVisibleTab) {
    try {
      const screenshot = await call(chrome.tabs,'captureVisibleTab',tab.windowId,{format:'png'});
      if(typeof screenshot !== 'string' || !screenshot.startsWith('data:image/png;base64,'))
        throw Error('Chrome returned no screenshot PNG');
      screenshotBackend = 'chrome-tabs';
      return screenshot;
    } catch(error) {
      tabError = String(error);
      // Only the Chrome-specific capture permission failure warrants a switch
      // to debugger screenshots. Do not conceal unrelated capture failures.
      if(!/all_urls|activeTab|permission is required|permission not granted/i.test(tabError))
        throw error;
      screenshotBackend = 'debugger';
    }
  }
  if(!chrome.debugger?.attach || !chrome.debugger?.sendCommand)
    throw Error('Automatic screenshot needs the declared debugger permission; '+tabError);
  try {
    if(inspectedTabId !== state.tabId || !inspectedReady)
      await attachSelectedTab();
    const result = await cdp('Page.captureScreenshot', {
      format:'png',fromSurface:true,captureBeyondViewport:false
    });
    const data = result?.data;
    if(typeof data !== 'string' || !data ||
       data.length > MAX_IMAGE_BYTES * 4 / 3 + 8 ||
       !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      throw Error('Chrome debugger returned invalid screenshot PNG');
    return 'data:image/png;base64,' + data;
  } catch(error) {
    throw Error('Automatic screenshot unavailable on selected tab: '+String(error)+
      (tabError ? ' (captureVisibleTab: '+tabError+')' : '')+
      '. Close DevTools on that tab, then rerun Python; no pairing code is required.');
  }
}

async function captureVisibleImage(url, readerSelector=null) {
  const key=normalizeResourceUrl(url);
  // Same-origin blob images can already be fully decoded in the selected
  // browser tab. Only accept an actual decoded DOM image and an exact origin
  // match, then capture its rendered pixels. Never fetch arbitrary blob URLs.
  let selectedBlob=false;
  if(key.startsWith('blob:')) {
    const selected=await checkedIO(tabsGet(state.tabId),'verify blob owning tab');
    const blobOrigin=new URL(key).origin;
    selectedBlob=sourceMatches(selected.url) && blobOrigin===new URL(selected.url).origin &&
      !!(await checkedIO(send(state.tabId,{type:'IMAGE_STATUS',payload:{url:key}}),'verify decoded blob')).loaded;
  }
  let scopedTabUrl=null;
  if(readerSelector) {
    if(typeof readerSelector!=='string' || readerSelector.length>180 || !key.startsWith('https://'))
      throw Error('Invalid scoped rendered reader request');
    const selected=await checkedIO(tabsGet(state.tabId),'verify scoped reader tab');
    if(!sourceMatches(selected.url)) throw Error('Rendered image outside managed reader');
    scopedTabUrl=selected.url;
    const observation=await checkedIO(send(state.tabId,{type:'IMAGE_STATUS',payload:{url:key,rendered_reader_selector:readerSelector}}),'verify exact decoded native reader image');
    if(observation?.rendered_reader_revision!=='scoped-rendered-reader-v1' || !observation.loaded || observation.count!==1)
      throw Error('No unique decoded native reader image; refusing unapproved CDN access');
  }
  if(!imagePermission(key) && !selectedBlob && !scopedTabUrl) throw Error('Image URL not allowed by adapter or decoded tab');
  const prior=scopedTabUrl ? null : visualImages.get(key);
  if(prior) return {base64:prior,via:'rendered-png'};
  if ((!chrome.tabs.captureVisibleTab && !chrome.debugger?.attach) ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap !== 'function')
    throw Error('Chrome screenshot and image-composition APIs unavailable');
  const tab=await checkedIO(tabsGet(state.tabId), 'get selected tab');
  if(!tab.active) await checkedIO(tabsUpdate(state.tabId,{active:true}), 'focus selected tab');
  // Do not restore a stale scroll offset between individual screenshots.
  // In particular, checkpoint resumes often start at the bottom; restoring
  // that bottom after each tile visibly teleported up/down 100+ times.
  // Screenshots now advance the normal tab toward the next ordered image.
  let canvas=null, ctx=null, nextCss=0, sourceWidth=0, sourceHeight=0;
  for(let tile=0;tile<100;tile++) {
    if(scopedTabUrl && (await checkedIO(tabsGet(state.tabId),'verify reader tile document')).url!==scopedTabUrl)
      throw Error('Managed reader changed during image capture');
    const r=await checkedIO(send(state.tabId,{type:'CAPTURE_IMAGE_TILE',payload:{url:key,offsetCss:nextCss,
      ...(scopedTabUrl?{rendered_reader_selector:readerSelector}:{})}}), 'position image tile');
    if(scopedTabUrl && r?.rendered_reader_revision!=='scoped-rendered-reader-v1')
      throw Error('Scoped image tile not verified; reload extension');
    if(!r?.ok || !r.loaded) throw Error('The image is not visibly decoded in the paired tab: '+String(r?.reason||key));
    if (!r.rect || !r.rect.width || !r.rect.height) throw Error('Image has no visible dimensions');
    if(!canvas) {
      sourceWidth=Math.round(r.naturalWidth);sourceHeight=Math.round(r.naturalHeight);
      if(!sourceWidth || !sourceHeight || sourceWidth*sourceHeight>36000000) throw Error('Rendered image dimensions exceed safe limit');
      canvas=new OffscreenCanvas(sourceWidth,sourceHeight);
      ctx=canvas.getContext('2d',{alpha:false});
      if(!ctx) throw Error('2D screenshot renderer unavailable');
    }
    if(scopedTabUrl && (Math.round(r.naturalWidth)!==sourceWidth || Math.round(r.naturalHeight)!==sourceHeight))
      throw Error('Native reader image dimensions changed during capture');
    const rect=r.rect;
    // Only capture the unobscured viewport; keep space for sticky headers.
    const bounds=r.captureBounds;
    const start=Math.max(nextCss,Math.max(0,(bounds ? bounds.top : 90)-rect.top));
    const end=Math.min(rect.height, (bounds ? bounds.bottom : r.viewportHeight-12)-rect.top);
    if((bounds || scopedTabUrl) && (start>nextCss+0.5 || rect.left<(bounds?.left??0)-0.5 ||
        rect.left+rect.width>(bounds?.right??r.viewportWidth)+0.5))
      throw Error('Reader image is clipped: refusing to save an incomplete rendered panel');
    // A native image may be a single row (or column). Require actual
    // positive coverage, not an arbitrary >1 CSS-pixel tile height.
    // A very thin whole image must be fully visible, with no rounding gap.
    const geometryEpsilon=1e-6;
    if(!(end>start) || (rect.height<=1 && (start>geometryEpsilon || end<rect.height-geometryEpsilon)))
      throw Error('Image cannot be fully captured at this viewport size; '+
      JSON.stringify({tile,offset:nextCss,rect,viewport:[r.viewportWidth,r.viewportHeight],
        bounds:bounds||null,scroll:r.scrollDiagnostics||null}));
    // chrome.tabs.captureVisibleTab enforces 2 screenshots/sec. The CDP
    // selected-tab fallback does not need this additional artificial delay.
    const wait=screenshotBackend==='chrome-tabs'
      ? Math.max(0,SCREENSHOT_GAP_MS-(Date.now()-lastScreenshotAt)) : 0;
    if(wait) await sleep(wait);
    const dataURL=await checkedIO(selectedTabScreenshot(
      await checkedIO(tabsGet(state.tabId), 'screenshot tab lookup')), 'capture selected-tab pixels');
    lastScreenshotAt=Date.now();
    if(scopedTabUrl && (await checkedIO(tabsGet(state.tabId),'verify captured reader document')).url!==scopedTabUrl)
      throw Error('Managed reader changed while capturing pixels');
    const bmp=await checkedIO(createImageBitmap(
      await checkedIO((await checkedIO(fetch(dataURL), 'decode screenshot data URL')).blob(), 'read screenshot blob')),
      'decode screenshot bitmap');
    try {
      const scaleX=bmp.width/r.viewportWidth, scaleY=bmp.height/r.viewportHeight;
      const destY=start/rect.height*sourceHeight;
      const destHeight=(end-start)/rect.height*sourceHeight;
      // The image may be horizontally centered and scaled by browser zoom.
      const left=Math.max(0,rect.left);
      const right=Math.min(r.viewportWidth,rect.left+rect.width);
      const destX=(left-rect.left)/rect.width*sourceWidth;
      const destWidth=(right-left)/rect.width*sourceWidth;
      // CSS pixels and bitmap pixels differ with zoom/device scale. For
      // extremely thin tiles, require at least one real screenshot pixel
      // and enough samples for the native rows/columns being written.
      // Never turn a clipped or collapsed larger image into a fake strip.
      const sampleHeight=(end-start)*scaleY, sampleWidth=(right-left)*scaleX;
      if((end-start<=1 && (sampleHeight<1-geometryEpsilon || sampleHeight<destHeight-geometryEpsilon)) ||
         (rect.width<=1 && (left>rect.left+geometryEpsilon || right<rect.left+rect.width-geometryEpsilon ||
           sampleWidth<1-geometryEpsilon || sampleWidth<destWidth-geometryEpsilon)))
        throw Error('Thin image has insufficient visible bitmap pixels; use normal browser zoom or restore its native layout');
      ctx.drawImage(bmp,left*scaleX,(rect.top+start)*scaleY,
        (right-left)*scaleX,(end-start)*scaleY,
        destX,destY,destWidth,destHeight);
    } finally {bmp.close?.();}
    if(end>=rect.height-0.5) {
      const blob=await checkedIO(canvas.convertToBlob({type:'image/png'}), 'encode image PNG');
      const bytes=new Uint8Array(await blob.arrayBuffer());
      if(!bytes.length || bytes.length>MAX_IMAGE_BYTES) throw Error('Rendered PNG exceeds per-image limit');
      const base64=bytesToBase64(bytes);
      if(!scopedTabUrl) {
        visualImages.set(key,base64);
        if(visualImages.size>3) visualImages.delete(visualImages.keys().next().value);
      }
      return {base64,via:'rendered-png'};
    }
    nextCss=end;
  }
  throw Error('Visual image capture exceeded the tile safety limit');
}

function captureDiagnostics() {
  return {debuggerAttached:!!inspectedReady, capturedImages:capturedImages.size,
          capturedBytes, captureFailures, observedImageRequests:imageRequests.size,
          pageSnapshotChecked:snapshotAttempted};
}

async function api(path, data) {
  if (!state) throw Error('Not connected');
  const response = await fetch('http://127.0.0.1:' + state.port + path, {
    method:data === undefined ? 'GET' : 'POST',
    headers:{'Content-Type':'application/json','X-Comic-Bridge-Token':state.token,
      'X-Comic-Bridge-Client':chrome.runtime.id},
    body:data === undefined ? undefined : JSON.stringify(data),
    cache:'no-store'
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || ('HTTP ' + response.status));
  return result;
}
function sourceMatches(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    // Permission patterns are generated from site_specific/site_adapter.py.
    const patterns = chrome.runtime.getManifest().content_scripts?.[0]?.matches || [];
    return patterns.some(p => {
      const parts = p.split('*');
      return parts.length === 2 && parsed.href.startsWith(parts[0]);
    });
  } catch {return false;}
}
async function tabInfo() {
  const tab=await checkedIO(tabsGet(state.tabId),'inspect managed tab',5000);
  if (!tab || !sourceMatches(tab.url)) throw Error('Selected tab is no longer on this source website');
  return tab;
}
// Wait for the *destination document*, not merely a tab on the same site.
// tabs.update() resolves before navigation necessarily commits.  A PING from
// the previous chapter can otherwise be accepted and immediately disappear.
const canonicalPage = value => {
  try { const u = new URL(value); u.hash = ''; return u.href; } catch { return ''; }
};
// Tab loading includes images, analytics and other subresources. It is not
// document readiness. Check the actual committed top frame without changing it.
async function committedDocument(tab, expected='') {
  if (!tab || tab.pendingUrl || !sourceMatches(tab.url) ||
      (expected && canonicalPage(tab.url)!==canonicalPage(expected)) ||
      !chrome.scripting?.executeScript) return null;
  try {
    const reply=await checkedIO(chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>({
      url:location.href, ready:document.readyState,
      timeOrigin:performance.timeOrigin, hasBody:!!document.body
    })}), 'inspect committed reader document', 5000);
    const top=reply?.[0], doc=top?.result;
    if (!doc || (top.frameId!==undefined && top.frameId!==0) ||
        canonicalPage(doc.url)!==canonicalPage(tab.url)) return null;
    const after=await checkedIO(tabsGet(tab.id),'verify committed reader tab',5000);
    if (!after || after.id!==tab.id || after.pendingUrl ||
        canonicalPage(after.url)!==canonicalPage(tab.url)) return null;
    const identity=top.documentId || (Number.isFinite(doc.timeOrigin) ? String(doc.timeOrigin) : '');
    if (!identity) return null;
    return {identity,ready:doc.hasBody===true && ['interactive','complete'].includes(doc.ready)};
  } catch(e) { return null; }
}
async function readyManagedDocument(tab, expected='') {
  if (!tab || tab.pendingUrl || !sourceMatches(tab.url) ||
      (expected && canonicalPage(tab.url)!==canonicalPage(expected))) return false;
  if (tab.status!=='loading') return true;
  return (await committedDocument(tab,expected))?.ready===true;
}
async function waitContent(timeoutMs=85000, targetUrl='', previousDocument='') {
  const until=Date.now()+timeoutMs;
  const wanted=canonicalPage(targetUrl);
  let lastInject=0;
  let lastProblem='';
  while(Date.now()<until) {
    let tab;
    try {tab=await tabInfo();}
    catch(e) {lastProblem=String(e);await sleep(350);continue;}
    // Require a committed destination. Outstanding subresources may keep the
    // tab spinner active long after DOMContentLoaded.
    if (wanted && canonicalPage(tab.url)!==wanted) {
      await sleep(250);continue;
    }
    if (previousDocument) {
      const doc=await committedDocument(tab,wanted);
      if(!doc?.ready || doc.identity===previousDocument) {await sleep(250);continue;}
    } else if (!(await readyManagedDocument(tab,wanted))) {await sleep(250);continue;}
    try {
      const response=await checkedIO(send(state.tabId,{type:'PING'}),'destination document PING',5000);
      if (response?.ok && response.bridgeContentProtocol===6 &&
          sourceMatches(response.url) &&
          (!wanted || canonicalPage(response.url)===wanted) &&
          canonicalPage(response.url)===canonicalPage(tab.url)) {
        const after=await checkedIO(tabsGet(tab.id),'verify destination after PING',5000);
        if(state?.tabId===tab.id && !after.pendingUrl && canonicalPage(after.url)===canonicalPage(response.url)) {
          if(previousDocument) {
            const fresh=await committedDocument(after,wanted);
            if(!fresh?.ready || fresh.identity===previousDocument) {await sleep(250);continue;}
          }
          if(after.status==='loading') console.info('COMIC_BRIDGE_DOM_READY_WITH_PENDING_RESOURCES tab_id='+tab.id);
          return {...response,tab_id:tab.id,tab_title:String(after.title||'').slice(0,200)};
        }
      }
      lastProblem='Content-script PING belongs to a different document or old protocol';
    } catch(e) {lastProblem=String(e);}
    // Initial injection may race with commit; permit further attempts after
    // the destination DOM is ready, instead of trying exactly once.
    if (Date.now()-lastInject >= 1200) {
      lastInject=Date.now();
      try {
        if (chrome.scripting?.executeScript)
          await chrome.scripting.executeScript({target:{tabId:state.tabId},files:['content.js']});
        else if (chrome.tabs.executeScript)
          await call(chrome.tabs,'executeScript',state.tabId,{file:'content.js'});
      } catch(e) {lastProblem=String(e);}
    }
    await sleep(350);
  }
  throw Error('Comic Bridge content script not ready in destination chapter '+
    (wanted || '(current tab)')+'; '+lastProblem+
    '. Keep the selected tab open and verify extension access to its URL.');
}
async function toBase64(bytes) {
  const blob = new Blob([bytes]);
  const reader=new FileReader();
  return new Promise((resolve,reject) => {
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.onerror=()=>reject(Error('Image conversion failed'));
    reader.readAsDataURL(blob);
  });
}
// Never create or close a Chrome tab to recover a stalled SCROLL. That
// behavior used to open a duplicate chapter and could provoke native repost
// dialogs, while discarding browser-rendered image bytes. The scroll may
// already have executed, so do NOT send it again. Probe only the original
// extension-owned document; Python can restart its scanner from checkpoints.
// Keep the historical function/transport marker for existing release gates.
async function recycleManagedChapterTab() {
  if (!state) throw Error('No paired tab to resynchronize');
  const tabId=state.tabId;
  const original=await checkedIO(tabsGet(tabId),'inspect managed tab before resynchronizing',5000);
  if (!original || !sourceMatches(original.url))
    throw Error('Untrusted tab cannot be resynchronized');
  const saved=await checkedIO(storageGet(['comicBridgeManagedTabId','comicBridgeManagedSite']),
    'verify managed tab ownership',5000);
  const hostname=new URL(original.url).hostname;
  if (saved.comicBridgeManagedTabId!==tabId || saved.comicBridgeManagedSite!==hostname)
    throw Error('Refusing to resynchronize a tab not owned by Comic Bridge');

  const failures=[];
  let ping;
  // The SCROLL listener may have become unresponsive while the isolated-world
  // one-shot command still works. PING is read-only; no reload/navigation.
  if (chrome.scripting?.executeScript) {
    try {
      ping=await checkedIO(directTabCommand(tabId,{type:'PING'}),
        'read existing document via one-shot PING',10000);
    } catch(error) {failures.push('one-shot PING: '+String(error));}
  }
  const validPing = reply => reply?.ok===true && reply.bridgeContentProtocol===6 &&
    canonicalPage(reply.url)===canonicalPage(original.url) && sourceMatches(reply.url);
  if (!validPing(ping)) {
    if (ping) failures.push('one-shot PING did not identify the same chapter document');
    try {
      ping=await checkedIO(sendRaw(tabId,{type:'PING'}),
        'read existing content listener PING',4500);
    } catch(error) {failures.push('listener PING: '+String(error));}
  }
  if (!validPing(ping))
    throw Error('Same-tab scroll transport could not be verified; no new tab, '
      +'reload, or second SCROLL attempted. '+failures.join('; ').slice(0,250));
  const current=await checkedIO(tabsGet(tabId),'verify existing tab after PING',5000);
  if (!current || state.tabId!==tabId || !sourceMatches(current.url) ||
      canonicalPage(current.url)!==canonicalPage(original.url) || !(await readyManagedDocument(current,original.url)))
    throw Error('Managed tab navigated while recovering; refusing unverified scroll restart');
  console.info('COMIC_BRIDGE_SAME_TAB_RESYNCHRONIZED: tab_id='+tabId);
  return {transport_reset:true,tab_id:tabId,url:current.url,
    reason:'existing managed chapter document responded; restart scanner from checkpoint'};
}

// Optional local adapter-script acquisition. No dynamic eval, no screenshot RPC.
// PERMANENT MODE CONTRACT: do not delete. Only the adapter defines a
// website-specific chapter download plan. The reusable layer executes the
// trusted installed script, validates its ordered URL/filename commands and
// handles native browser receipts. See reusable/chapter_script.py.
let nativeChapterPlan=null;
function nativeAllowedImage(raw) {
  try {
    const u=new URL(raw);
    if(u.protocol!=='https:' || u.username || u.password || u.port) return false;
    return imagePermission(u.href);
  } catch {return false;}
}
// Permanent CORS warning: successful <img> rendering or HTTP 200 does NOT
// imply that page-context fetch() can read a cross-origin response. Do not
// disable browser security, use opaque no-cors responses as bytes, or treat
// an interrupted/HTML download as an image. See the adapter contract.
function scriptCapabilities() {
  // Feature detection is read-only and has no chapter document dependency.
  // The tab may be between documents after /hello; no script is injected here.
  const scripting=!!chrome.scripting?.executeScript;
  return {revision:'native-chapter-download-v2',
    native:scripting && !!chrome.downloads?.download && !!chrome.downloads?.search,
    orderedDom:scripting, scopedReaderResources:1,
    loadedResource:scripting && !!chrome.debugger?.attach && !!chrome.debugger?.sendCommand};
}
// Provider-independent ordered DOM acquisition. A stable page identity is not a
// network URL. Only the installed adapter supplies exact scoped image selectors.
let orderedDomPlan=null;
async function orderedDomCommand(action,payload,tab) {
  const tabId=state.tabId, expected=canonicalPage(payload.url), target={tabId};
  const identityMode=action==='script_dom_plan'?(payload.document_identity||'canonical'):(orderedDomPlan?.identityMode||'canonical');
  if(!['canonical','location'].includes(identityMode)) throw Error('ORDERED_DOM: invalid identity policy');
  const locationIdentity=identityMode==='location';
  if(!expected || !sourceMatches(expected) || new URL(expected).origin!==new URL(tab.url).origin || !(await readyManagedDocument(tab,locationIdentity?expected:'')))
    throw Error('ORDERED_DOM: unexpected managed document');
  const checkTab=async()=>{
    const t=await checkedIO(tabsGet(tabId),'ordered DOM tab',5000);
    if(state?.tabId!==tabId || !(await readyManagedDocument(t,locationIdentity?expected:'')) || !sourceMatches(t.url) ||
       new URL(t.url).origin!==new URL(expected).origin || t.pendingUrl)
      throw Error('ORDERED_DOM: managed document changed');
  };
  const checkDocument=async nonce=>{
    await checkTab();
    const r=await checkedIO(chrome.scripting.executeScript({target,func:(nonce,expected,locationIdentity)=>{
      const loc=new URL(location.href); loc.hash='';
      const c=locationIdentity?loc.href:(document.querySelector('link[rel="canonical"]')?.href||location.href);
      return globalThis.__comicArchiverOrderedDomNonce===nonce && c===expected;
    },args:[nonce,expected,locationIdentity]}),'ordered DOM identity',10000);
    if(r?.[0]?.result!==true) throw Error('ORDERED_DOM: chapter document replaced');
  };
  if(action==='script_dom_plan') {
    if(!Array.isArray(payload.reader_selectors)||!payload.reader_selectors.length||payload.reader_selectors.length>12||payload.reader_selectors.some(s=>typeof s!=='string'||!s.length||s.length>512))
      throw Error('ORDERED_DOM: reader selectors required');
    // Normal selected-tab network capture is optional for blob/canvas, but
    // permits already-delivered authorized HTTPS responses without a new GET.
    if(chrome.debugger?.attach && !inspectedReady) {
      try {await checkedIO(attachSelectedTab(),'ordered DOM network observer',10000);} catch(e) {console.warn('Ordered DOM original-response observer unavailable:',String(e));}
    }
    orderedDomPlan=null;
    await checkedIO(chrome.scripting.executeScript({target,func:()=>{delete globalThis.__comicArchiverNativePlan;}}),'clear old ordered DOM plan',10000);
    await checkedIO(chrome.scripting.executeScript({target,files:['chapter_download_adapter.js']}),'ordered DOM adapter',10000);
    const nonce=crypto.randomUUID();
    const r=await checkedIO(chrome.scripting.executeScript({target,func:nonce=>{
      globalThis.__comicArchiverOrderedDomNonce=nonce;
      return globalThis.__comicArchiverNativePlan;
    },args:[nonce]}),'ordered DOM plan',10000);
    const envelope=r?.[0]?.result, plan=envelope?.plan;
    if(envelope?.digest!==payload.digest || plan?.url!==expected || !Array.isArray(plan.items) || !plan.items.length || plan.items.length>2000 || plan.total!==plan.items.length)
      throw Error('ORDERED_DOM: invalid or stale installed adapter plan');
    const seen=new Set();
    for(const [i,x] of plan.items.entries()) {
      const n=String(i+1);
      if(x.key!==n||x.order!==i+1||x.url!==expected+'#reader-page-'+n||x.filename!==n.padStart(4,'0')+'.png'||typeof x.selector!=='string'||!x.selector.length||x.selector.length>512||seen.has(x.selector))
        throw Error('ORDERED_DOM: invalid native slot');
      seen.add(x.selector);
    }
    await checkDocument(nonce);
    orderedDomPlan={tabId,expected,nonce,identityMode,documentId:r?.[0]?.documentId||null,items:plan.items,roots:payload.reader_selectors,token:null};
    scopedResourceDocument={tabId,expected,mode:"ordered-dom"};
    return plan;
  }
  // Optional native reader notice: position its exact scoped container, then
  // use only an actually displayed close control. Never alter the notice,
  // timer, cookies, image URLs, access state or affiliate links ourselves.
  if(action==='script_dom_dismiss') {
    const plan=orderedDomPlan, ordinal=payload.ordinal;
    const container=payload.container_selector, control=payload.control_selector;
    if(!plan||plan.tabId!==tabId||plan.expected!==expected||!Number.isInteger(ordinal)||!plan.items[ordinal-1]||
       [container,control].some(s=>typeof s!=='string'||!s.length||s.length>512))
      throw Error('ORDERED_DOM: invalid native notice operation');
    await checkDocument(plan.nonce);
    const r=await checkedIO(chrome.scripting.executeScript({target,func:(roots,container,control,nonce,expected,locationIdentity)=>{
      const loc=new URL(location.href); loc.hash='';
      const identity=locationIdentity?loc.href:(document.querySelector('link[rel="canonical"]')?.href||location.href);
      if(identity!==expected||globalThis.__comicArchiverOrderedDomNonce!==nonce)throw Error('Native notice document changed');
      const matches=[...new Set(roots.flatMap(s=>[...document.querySelectorAll(s)].flatMap(root=>[...root.querySelectorAll(container)])))];
      if(!matches.length)return {state:'absent'};
      if(matches.length!==1)throw Error('Ambiguous native notice');
      const box=matches[0];
      const inViewport=el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;};
      if(!inViewport(box)) {box.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return {state:'positioned'};}
      const controls=[...box.querySelectorAll(control)];
      if(!controls.length)return {state:'waiting'};
      if(controls.length!==1)throw Error('Ambiguous native close control');
      const el=controls[0];
      if(el.closest('a,form,iframe')||el.matches('input,button[type="submit"],button[type="reset"]')||el.disabled||el.getAttribute('aria-disabled')==='true')throw Error('Unsafe native close control');
      if((typeof el.checkVisibility==='function'&&!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))||getComputedStyle(el).pointerEvents==='none'||getComputedStyle(el).visibility!=='visible')return {state:'waiting'};
      if(!inViewport(el)){el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return {state:'positioned'};}
      const rect=el.getBoundingClientRect(), x=Math.max(0,Math.min(innerWidth-1,rect.left+rect.width/2)), y=Math.max(0,Math.min(innerHeight-1,rect.top+rect.height/2));
      const hit=document.elementFromPoint(x,y);
      if(!hit||!(hit===el||el.contains(hit)))return {state:'waiting'};
      el.click();
      return {state:box.isConnected&&box.matches(container)?'waiting':'dismissed'};
    },args:[plan.roots,container,control,plan.nonce,expected,locationIdentity]}),'native reader notice',10000);
    await checkDocument(plan.nonce);
    const result=r?.[0]?.result;
    if(!result||!['positioned','waiting','dismissed','absent'].includes(result.state))throw Error('Native notice result unverified');
    return result;
  }
  const plan=orderedDomPlan, item=payload.item;
  if(action!=='script_dom_read'||!plan||plan.tabId!==tabId||plan.expected!==expected||!/^[a-f0-9]{32}$/.test(payload.token||'')||!item||
      !plan.items[item.order-1]||['key','order','url','filename','selector'].some(k=>plan.items[item.order-1][k]!==item[k])||
      (plan.token!==null&&plan.token!==payload.token)) throw Error('ORDERED_DOM: request differs from verified plan');
  plan.token=payload.token;
  await checkDocument(plan.nonce);
  const receipt=(state,extra={})=>({key:item.key,url:item.url,state,...extra});
  // Read only the declared img, never other DOM nodes or site internals.
  const inspect=async (selector,roots,expected,position,mode,prior,maxBytes,locationIdentity)=>{
    // Chrome can return an InjectionResult without result when an injected
    // function throws. Keep every page-side outcome serializable, including
    // failures before the old canvas try/catch (selector/scroll/layout).
    let phase='document';
    try {
    const loc=new URL(location.href); loc.hash='';
    const canon=locationIdentity?loc.href:(document.querySelector('link[rel="canonical"]')?.href||location.href);
    if(canon!==expected) throw Error('ORDERED_DOM: wrong chapter document');
    phase='locate';
    const readerRoots=[...new Set(roots.flatMap(s=>[...document.querySelectorAll(s)]))];
    const list=[...new Set(readerRoots.flatMap(root=>[...root.querySelectorAll(selector)]))];
    // A slot is a logical page, not necessarily a single DOM node. Readers
    // may retain hidden clones or duplicate the very same loaded resource.
    // Positioning is harmless even if acquisition identity is still ambiguous.
    const valid=e=>e.tagName==='IMG'&&!e.closest('noscript,script')&&e.isConnected!==false;
    const describe=e=>{
      if(!valid(e)) return {valid:false,visible:false,ready:false};
      const rect=e.getBoundingClientRect(), style=getComputedStyle(e);
      const layout=rect.width>0&&rect.height>0&&style.display!=='none';
      const visible=layout&&style.visibility==='visible'&&Number(style.opacity)!==0&&
        (typeof e.checkVisibility!=='function'||e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
      const declared=e.getAttribute?.('data-src')||e.getAttribute?.('data-original')||e.getAttribute?.('data-lazy-src')||'';
      let placeholder=false;
      if(declared&&/^data:/i.test(e.currentSrc||'')){try {const u=new URL(declared,location.href);placeholder=u.protocol==='https:'&&!u.username&&!u.password&&!u.port;}catch{}}
      const decoded=!placeholder&&!!e.complete&&e.naturalWidth>0&&e.naturalHeight>0&&!!e.currentSrc;
      return {valid:true,layout,visible,decoded,placeholder,declared,ready:visible&&decoded,
        width:e.naturalWidth||0,height:e.naturalHeight||0,src:e.currentSrc||'',top:rect.top||0};
    };
    const entries=list.map(e=>({e,...describe(e)}));
    const slotDetails=()=>JSON.stringify({phase:mode,selector,roots:roots.map(s=>({selector:s,count:document.querySelectorAll(s).length})),matches:list.length,elements:entries.slice(0,6).map(v=>({tag:v.e.tagName,connected:v.e.isConnected!==false,invalidAncestor:!!v.e.closest('noscript,script'),visible:v.visible,layout:v.layout,decoded:v.decoded,ready:v.ready,width:v.width,height:v.height,top:v.top,protocol:v.src?.split(':')[0]||'',sourceGroup:v.src?entries.findIndex(w=>w.src===v.src):null}))});
    if(!list.length) {
      // A virtualized reader can have a native slot wrapper before its IMG
      // exists. Only position the exact parent of an adapter-declared direct
      // child image selector. Never treat the wrapper itself as image proof.
      if(mode==='position') {
        const split=selector.lastIndexOf(' > ');
        if(split>0 && /^img(?:[.\[#]|$)/i.test(selector.slice(split+3))) {
          const parentSelector=selector.slice(0,split);
          const anchors=[...new Set(readerRoots.flatMap(r=>[...r.querySelectorAll(parentSelector)]))];
          if(anchors.length===1) {
            const a=anchors[0];
            if(a.isConnected!==false && a.tagName!=='IMG' && !a.closest('noscript,script') && typeof a.scrollIntoView==='function') {
              a.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
              return {state:'positioned',strategy:'unmounted-slot-wrapper'};
            }
          }
        }
      }
      return {state:'pending',reason:'Native slot temporarily absent '+slotDetails()};
    }
    if(entries.some(v=>!v.valid)) return {state:'unavailable',reason:'Native slot invalid '+slotDetails()};
    phase='position';
    if(mode==='position') {
      // Positioning must not require an image to be decoded or visible: the
      // normal lazy-loading trigger may depend on reaching its placeholder.
      // A positioning target is NEVER evidence for accepting image bytes.
      const targets=entries.filter(v=>v.layout);
      const chosen=targets.find(v=>v.visible)||targets[0]||entries[0];
      const options={block:'center',inline:'nearest',behavior:'instant'};
      if(chosen.layout) {
        // Native lazy loading can stall outside the viewport. Promote only
        // the single visible, undecoded IMG selected by the verified plan.
        // Never change its URL, reveal hidden UI, or accept positioning as proof.
        if(entries.length===1 && chosen.visible && !chosen.decoded &&
           chosen.e.getAttribute?.('loading')?.toLowerCase()==='lazy' &&
           !chosen.e.closest('[inert],[hidden],[aria-hidden="true"]')) {
          const raw=chosen.e.getAttribute('src')||'';
          try {
            const u=new URL(raw,location.href);
            if(raw && u.protocol==='https:' && !u.username && !u.password && !u.port &&
               (!chosen.declared || new URL(chosen.declared,location.href).href===u.href)) {
              chosen.e.loading='eager';
            }
          } catch(_) { /* invalid source stays untouched */ }
        }
        chosen.e.scrollIntoView(options);
        return {state:'positioned',strategy:'image'};
      }
      const root=readerRoots.find(r=>r.contains?.(chosen.e));
      const rect=chosen.e.getBoundingClientRect();
      const hasBox=e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).display!=='none';};
      // Prefer the nearest real slot wrapper, not the whole chapter (which
      // can be many screens tall). Do not select another page or click UI.
      for(let e=chosen.e.parentElement;root&&e&&e!==root;e=e.parentElement) {
        if(hasBox(e)&&typeof e.scrollIntoView==='function') {
          e.scrollIntoView({...options,block:'start'});
          return {state:'positioned',strategy:'slot-ancestor'};
        }
      }
      // A zero-sized image may still have an actual document position. In
      // particular, an unloaded placeholder can have a finite offscreen top.
      // Native scrollIntoView also handles nested scrolling and horizontal axes.
      if((chosen.e.getClientRects?.().length>0 || (Number.isFinite(rect.top)&&rect.top!==0) ||
          (Number.isFinite(rect.left)&&rect.left!==0))&&typeof chosen.e.scrollIntoView==='function') {
        chosen.e.scrollIntoView(options);
        return {state:'positioned',strategy:'zero-size-slot'};
      }
      // No slot box yet. Make a bounded ordinary scroll in the nearest
      // scrollable ancestor (including the reader itself), not an arbitrary
      // page-wide jump. No mutation of src/loading/CSS or access controls.
      const doc=document.scrollingElement||document.documentElement;
      let scroller=null;
      for(let e=chosen.e.parentElement;e&&e!==doc;e=e.parentElement) {
        if(/^(auto|scroll|overlay)$/.test(getComputedStyle(e).overflowY||'')&&
           e.clientHeight>0&&e.scrollHeight>e.clientHeight+2) {scroller=e;break;}
      }
      scroller=scroller||doc;
      if(scroller) {
        const viewport=scroller.clientHeight||0, bottom=Math.max(0,(scroller.scrollHeight||0)-viewport);
        const y=scroller.scrollTop||0;
        if(viewport>0&&bottom>0&&typeof scroller.scrollTo==='function') {
          const step=Math.max(1,Math.floor(viewport*.8));
          const top=y>=bottom-2?Math.max(0,y-step):Math.min(bottom,y+step);
          scroller.scrollTo({top,behavior:'instant'});
          return {state:'positioned',strategy:scroller===doc?'document-step':'nested-reader-step'};
        }
      }
      return {state:'pending',reason:'Native slot has no positionable anchor or scroll range '+slotDetails()};
    }
    phase='layout';
    const visible=entries.filter(v=>v.visible), ready=visible.filter(v=>v.ready);
    if(!ready.length) {
      // A server error requires an exact, unique, broken native IMG, not a
      // missing wrapper, an unloaded lazy image, a hidden clone, or a timeout.
      const v=entries.length===1?entries[0]:null;
      let brokenSrc=null;
      if(v&&v.valid&&!v.decoded&&((!v.width&&!v.height)||v.placeholder)) {
        const raw=v.placeholder?v.declared:(v.e.currentSrc||v.e.getAttribute?.('src')||v.declared);
        if(raw) {try {const u=new URL(raw,location.href);if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port)brokenSrc=u.href;}catch{}}
      }
      return {state:'pending',reason:'Native slot not decoded '+slotDetails(),brokenSrc,brokenComplete:!!v?.e?.complete};
    }
    const chosen=ready[0];
    // A hidden clone cannot be the displayed page. For multiple visible
    // nodes, first require all to be decoded at identical natural dimensions.
    // Distinct resource URLs (e.g. separate blob instances) are only equivalent
    // if the browser permits reading their decoded pixels and the hashes agree.
    if(visible.length>1) {
      if(visible.some(v=>!v.ready||v.width!==chosen.width||v.height!==chosen.height))
        return {state:'pending',reason:'Native slot ambiguous '+slotDetails()};
      if(visible.some(v=>v.src!==chosen.src)) {
        if(visible.length>4||chosen.width*chosen.height>36000000)
          return {state:'pending',reason:'Native slot ambiguous (comparison limit) '+slotDetails()};
        const allowedSource=v=>{try{const u=new URL(v.src);return u.protocol==='blob:'?u.origin===location.origin:u.protocol==='https:'&&!!u.hostname&&!u.username&&!u.password&&!u.port;}catch{return false;}};
        if(!visible.every(allowedSource)) return {state:'denied',reason:'Duplicate slot contains an invalid URL or foreign blob'};
        const fingerprint=async v=>{
          const canvas=document.createElement('canvas');
          try {
            canvas.width=v.width;canvas.height=v.height;
            const ctx=canvas.getContext('2d',{willReadFrequently:true});
            if(!ctx)throw Error('Canvas unavailable');
            ctx.drawImage(v.e,0,0);
            const data=ctx.getImageData(0,0,v.width,v.height).data;
            const hash=await crypto.subtle.digest('SHA-256',data);
            return Array.from(new Uint8Array(hash)).join(',');
          } finally {canvas.width=canvas.height=0;}
        };
        try {
          const first=await fingerprint(chosen);
          for(const v of visible.slice(1)) {
            if(await fingerprint(v)!==first) return {state:'pending',reason:'Native slot ambiguous (different decoded pixels) '+slotDetails()};
          }
        } catch(e) {return {state:e?.name==='SecurityError'?'denied':'pending',reason:'Duplicate pixel comparison: '+String(e?.name||'Error')+': '+String(e?.message||e)};}
        // Async digest can yield to reader DOM changes; never accept stale nodes.
        const current=[...new Set(roots.flatMap(s=>[...document.querySelectorAll(s)].flatMap(root=>[...root.querySelectorAll(selector)])))];
        if(current.length!==list.length||current.some((e,i)=>e!==list[i])||entries.some(v=>{const n=describe(v.e);return n.visible!==v.visible||n.ready!==v.ready||n.src!==v.src||n.width!==v.width||n.height!==v.height;}))
          return {state:'pending',reason:'Native slot changed during duplicate comparison'};
      }
    }
    const im=chosen.e, width=chosen.width,height=chosen.height,src=chosen.src;
    let u; try{u=new URL(src);}catch{return {state:'unavailable',reason:'Invalid image URL'};}
    if(u.protocol==='blob:') {
      if(u.origin!==location.origin) return {state:'denied',reason:'Foreign blob origin'};
    } else if(u.protocol==='https:') {
      if(!u.hostname||u.username||u.password||u.port) return {state:'denied',reason:'Invalid reader HTTPS source'};
    } else return {state:'unavailable',reason:'Unsupported image scheme'};
    if(mode==='inspect') return {state:'loaded',src,width,height};
    if(!prior||src!==prior.src||width!==prior.width||height!==prior.height) return {state:'pending'};
    const encode=async blob=>{
      if(!blob||!blob.size||blob.size>maxBytes) throw Error('Image exceeds bounded transfer size');
      const bytes=new Uint8Array(await blob.arrayBuffer()), pieces=[];
      for(let i=0;i<bytes.length;i+=16384)pieces.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
      return btoa(pieces.join(''));
    };
    // Same-origin local blob retrieval only. No fresh CDN request is issued.
    if(u.protocol==='blob:') {
      try {
        const response=await fetch(src,{signal:AbortSignal.timeout(10000)});
        if(response.ok) {
          const blob=await response.blob();
          if(blob.type.startsWith('image/') && blob.size>0 && blob.size<=maxBytes) {
            const bitmap=await createImageBitmap(blob);
            try {if(bitmap.width===width&&bitmap.height===height) return {state:'complete',base64:await encode(blob),via:'reader-blob-original',width,height};}
            finally {bitmap.close();}
          }
        } else if(response.status===401||response.status===403||response.status===429) return {state:'denied',reason:'Blob response '+response.status};
      } catch(e) { /* revoked blob: only origin-clean canvas may follow */ }
    }
    if(width*height>36000000) return {state:'unavailable',reason:'Decoded pixel limit exceeded'};
    const canvas=document.createElement('canvas');
    try {
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');if(!ctx)throw Error('Canvas unavailable');
      ctx.drawImage(im,0,0);
      const blob=await new Promise((resolve,reject)=>{try{canvas.toBlob(b=>b?resolve(b):reject(Error('PNG encoding failed')),'image/png');}catch(e){reject(e);}});
      return {state:'complete',base64:await encode(blob),via:'reader-decoded-png',width,height};
    } catch(e) {return {state:e.name==='SecurityError'?'denied':'unavailable',reason:e.name+': '+e.message};}
    finally {canvas.width=canvas.height=0;}
    } catch(e) {
      return {state:e?.name==='SecurityError'?'denied':'unavailable',reason:phase+': '+String(e?.name||'Error')+': '+String(e?.message||e)};
    }
  };
  const callInspect=async (mode,prior=null)=>{
    // DOM-only operations do not need the site's JS world. Isolate them from
    // overridden page globals; retain MAIN for existing authorized blob/canvas export.
    const result=await checkedIO(chrome.scripting.executeScript({target,world:mode==='export'?'MAIN':'ISOLATED',func:inspect,args:[item.selector,plan.roots,expected,false,mode,prior,MAX_IMAGE_BYTES,locationIdentity]}),'ordered DOM '+mode,35000);
    await checkDocument(plan.nonce);
    const v=result?.[0]?.result;
    if(!v||typeof v.state!=='string') {
      const detail=String(result?.[0]?.error?.message||result?.[0]?.error||'no result').slice(0,240);
      console.warn('ORDERED_DOM_RECEIPT_MISSING page='+item.key+' phase='+mode+' detail='+detail);
      // Missing receipt is not image data or permission to use another source.
      // Let Python poll the same verified slot, bounded by its page deadline.
      return {state:'pending',reason:'missing '+mode+' receipt: '+detail};
    }
    return v;
  };
  // Reuse one document-scoped evidence reader for broken and HTTP-error-body images.
  const scopedFailure=async key=>{
    const epoch=imageMemoryEpoch;
  let tree=null;
      if(inspectedReady&&inspectedTabId===tabId)try {tree=await checkedIO(cdp('Page.getResourceTree'),'ordered DOM failure provenance',8000);}catch{}
      await checkDocument(plan.nonce);
      const frame=tree?.frameTree?.frame;
      const observed=frame?.id&&frame.loaderId&&epoch===imageMemoryEpoch?scopedImageResponses.get(JSON.stringify([key,frame.id,frame.loaderId])):null;
      // A webRequest completion can predate debugger attachment. Only use it
      // when Chrome supplies the exact same top-level document ID, never URL
      // alone, so a previous chapter/reload cannot poison the current page.
      const web=imageWebRequestStatus.get(key);
      let net=null,debuggerReady=false;
      if((observed?.finished&&!observed.failed||observed?.httpTerminal)&&!observed.fromServiceWorker) {
        net={status:observed.status,failed:false,fromServiceWorker:false,fromDiskCache:!!observed.fromDiskCache};debuggerReady=true;
      } else if(!observed&&plan.documentId&&web?.documentId===plan.documentId&&web.frameId===0&&web.epoch===epoch) {
        net={status:web.status,failed:false,source:'chrome.webRequest',observedInManagedTab:true,fromDiskCache:!!web.fromCache};
      }
    return {net,debuggerReady,epoch};
  };
  let positioning=null;
  if(payload.position) {
    const pos=await callInspect('position');
    if(pos.state!=='positioned'&&(pos.state!=='pending'||String(pos.reason).startsWith('missing '))) return receipt(pos.state,{reason:pos.reason});
    positioning=pos.strategy||null;
    if(pos.state==='positioned')await sleep(250);
  }
  const dom=await callInspect('inspect');
  if(dom.state!=='loaded') {
    const extra={reason:dom.reason+(positioning?' [position='+positioning+']':'')};
    // Metadata only, never a fresh request or a retry through another CDN.
    // Require the same current top-frame loader and completed response.
    if(dom.state==='pending'&&dom.brokenSrc&&safeReaderHttps(dom.brokenSrc)) {
      const key=normalizeResourceUrl(dom.brokenSrc);
      extra.brokenImage={url:key,complete:dom.brokenComplete===true,decoded:false};
      const {net,debuggerReady,epoch}=await scopedFailure(key);
      if(net?.status>=400) {
        const current=await callInspect('inspect');
        if(current.state==='pending'&&current.brokenSrc===dom.brokenSrc&&epoch===imageMemoryEpoch) {
          if([401,403,429].includes(net.status))return receipt('denied',{reason:'HTTP '+net.status,status:net.status});
          extra.serverEvidence={url:key,debuggerReady,capturedOriginal:false,network:net,dom:{found:true,loaded:false,dimensions:[0,0]}};
        }
      }
    }
    return receipt(dom.state,extra);
  }
  if(dom.src.startsWith('https:')) {
    const key=normalizeResourceUrl(dom.src);
    const legacyStatus=imageNetworkStatus.get(key)||imageWebRequestStatus.get(key);
    // Access restrictions remain fail-closed even without document-scoped proof.
    if([401,403,429].includes(legacyStatus?.status))return receipt('denied',{reason:'HTTP '+legacyStatus.status,status:legacyStatus.status});
    // Even a decoded PNG/JPEG may be the server's HTTP error illustration.
    // Never save it as a panel when a completed exact-document HTTP error exists.
    const original=await scopedReaderOriginal(key,tabId,expected);
    const web=imageWebRequestStatus.get(key);
    if(original.status>=400 || (plan.documentId&&web?.documentId===plan.documentId&&web.frameId===0&&web.epoch===imageMemoryEpoch&&web.status>=400)) {
      const {net,debuggerReady,epoch}=await scopedFailure(key);
      const status=net?.status||original.status||web?.status;
      if([401,403,429].includes(status))return receipt('denied',{reason:'HTTP '+status,status});
      if(net&&(status===404||status===410||status>=500&&status<=599)) {
        const now=await callInspect('inspect');
        if(now.state==='loaded'&&now.src===dom.src&&now.width===dom.width&&now.height===dom.height&&epoch===imageMemoryEpoch)
          return receipt('pending',{reason:'HTTP '+status+' error response contains decoded image data',serverEvidence:{url:key,debuggerReady,capturedOriginal:false,network:net,dom:{found:true,loaded:true,httpErrorBody:true,dimensions:[dom.width,dom.height]}}});
      }
      return receipt('pending',{reason:'Unconfirmed HTTP image error '+status,brokenImage:{url:key,complete:true}});
    }
    if(original.failed)return receipt('pending',{reason:'Reader image network request failed'});
    const body=original.body;
    if(body) {
      const now=await callInspect('inspect');
      if(now.state!=='loaded'||now.src!==dom.src||now.width!==dom.width||now.height!==dom.height)return receipt('pending');
      return receipt('complete',{base64:body,via:'reader-https-original',width:dom.width,height:dom.height});
    }
  }
  const result=await callInspect('export',dom);
  if(result.state==='complete') {
    if(!result.base64||result.base64.length>MAX_IMAGE_BYTES*4/3+8) throw Error('ORDERED_DOM: invalid transfer size');
    const now=await callInspect('inspect');
    if(now.state!=='loaded'||now.src!==dom.src||now.width!==dom.width||now.height!==dom.height)return receipt('pending');
  }
  return {...result,key:item.key,url:item.url};
}

async function nativeChapterCommand(action,payload,tab) {
  const tabId=state.tabId;
  const expected=canonicalPage(payload.url);
  const capabilities=scriptCapabilities();
  if(action.startsWith('script_resource_') ? !capabilities.loadedResource :
     action.startsWith('script_download_') ? !capabilities.native : !chrome.scripting?.executeScript)
    throw Error('SCRIPT_DOWNLOAD: requested transport unavailable; reload current Chrome/Edge extension');
  const documentError=(phase,t)=>Error('SCRIPT_DOWNLOAD: chapter document changed ('+phase+
    '; expected='+expected+'; actual='+canonicalPage(t?.url)+'; status='+String(t?.status||'unknown')+
    '; pending='+canonicalPage(t?.pendingUrl)+')');
  const isReady=async t=>!!t && state?.tabId===tabId && await readyManagedDocument(t,expected);
  if(!expected || !sourceMatches(expected)) throw documentError('invalid requested chapter',tab);
  // Only wait for a navigation to the exact expected chapter. This is a
  // bounded read-only readiness check: no extra navigation, reload or action.
  const waitingForExpected=t=>!!t && state?.tabId===tabId &&
    (t.pendingUrl ? canonicalPage(t.pendingUrl)===expected :
      canonicalPage(t.url)===expected && t.status==='loading');
  const deadline=Date.now()+12000;
  while(!(await isReady(tab)) && waitingForExpected(tab) && Date.now()<deadline) {
    await sleep(250);
    tab=await checkedIO(tabsGet(tabId),'wait for requested chapter document',5000);
  }
  if(!(await isReady(tab))) {
    if(waitingForExpected(tab)) throw Error('Selected-tab browser API stalled: requested chapter still loading before '+action);
    throw documentError('before '+action,tab);
  }
  const target={tabId};
  const verify=async()=>{
    const after=await checkedIO(tabsGet(tabId),'native download document',5000);
    if(!(await isReady(after))) throw documentError('after '+action,after);
  };
  if(action==='script_resource_prepare') {
    await checkedIO(attachSelectedTab(),'attach normal reader response observer',10000);
    if(!inspectedReady || inspectedTabId!==tabId) throw Error('SCRIPT_RESOURCE: selected-tab response inspection unavailable');
    await verify(); scopedResourceDocument={tabId,expected,mode:'loaded-resource'}; return {ready:true};
  }
  if(action==='script_scroll') {
    const result=await checkedIO(chrome.scripting.executeScript({target,func:(reset,selectors,wanted)=>{
      if(location.href!==wanted) throw Error('SCRIPT_DOWNLOAD: wrong scroll document');
      const roots=[...new Set(selectors.flatMap(s=>[...document.querySelectorAll(s)]))];
      if(!roots.length) throw Error('SCRIPT_DOWNLOAD: reader absent');
      const imgs=[...new Set(roots.flatMap(root=>[...root.querySelectorAll('img')]))].filter(im=>!im.closest('noscript,script'));
      const doc=document.scrollingElement||document.documentElement;
      // Scroll the actual reader containers, not always the window. Nested
      // readers can have a document height of one viewport while pages remain
      // unloaded. Recompute geometry on every step as lazy content expands.
      const scrollers=new Set();
      for(const root of roots) {
        for(let el=root;el&&el!==doc&&el!==document.body;el=el.parentElement) {
          const style=getComputedStyle(el);
          if(/^(auto|scroll|overlay)$/.test(style.overflowY)&&el.clientHeight>0&&el.scrollHeight>el.clientHeight+2) scrollers.add(el);
        }
      }
      if(!scrollers.size) scrollers.add(doc);
      const boxes=[...scrollers].map(el=>{const viewport=el===doc?innerHeight:el.clientHeight;
        const height=el.scrollHeight,y=el.scrollTop,bottom=Math.max(0,height-viewport);
        return {el,height,y,bottom,viewport};});
      const atBottom=boxes.every(b=>b.y>=b.bottom-2);
      for(const b of boxes) {
        const top=reset?0:Math.min(b.bottom,b.y+Math.max(1,Math.floor(b.viewport*.8)));
        if(b.el===doc)window.scrollTo({top,behavior:'instant'});else b.el.scrollTo({top,behavior:'instant'});
      }
      return {url:location.href,height:boxes.map(b=>b.height+':'+b.viewport).join(','),count:imgs.length,loaded:imgs.filter(x=>x.complete&&x.naturalWidth>0&&x.naturalHeight>0).length,atBottom:!reset&&atBottom};
    },args:[!!payload.reset,payload.reader_selectors||[],tab.url]}),'native chapter scroll',10000);
    await verify(); return result?.[0]?.result;
  }
  if(action==='script_plan') {
    // The local file is generated exclusively from the trusted installed Python adapter.
    nativeChapterPlan=null;
    await checkedIO(chrome.scripting.executeScript({target,func:()=>{delete globalThis.__comicArchiverNativePlan;}}),'clear old native plan',10000);
    await checkedIO(chrome.scripting.executeScript({target,files:['chapter_download_adapter.js']}),'native chapter script',10000);
    const result=await checkedIO(chrome.scripting.executeScript({target,func:()=>globalThis.__comicArchiverNativePlan}),'native chapter script result',10000);
    const envelope=result?.[0]?.result;
    if(!envelope || envelope.digest!==payload.digest) throw Error('SCRIPT_DOWNLOAD: stale adapter script; reload Comic Bridge');
    const plan=envelope.plan;
    await verify();
    if(!plan || canonicalPage(plan.url)!==expected || !Array.isArray(plan.items) || !plan.items.length || plan.items.length>2000)
      throw Error('SCRIPT_DOWNLOAD: invalid native catalog');
    const loadedOnly=scopedResourceDocument?.mode==='loaded-resource'&&scopedResourceDocument.tabId===tabId&&scopedResourceDocument.expected===expected;
    for(const [i,x] of plan.items.entries()) {
      if(x.key!==String(i+1) || x.order!==i+1 || !new RegExp('^'+String(i+1).padStart(4,'0')+'\\.(jpg|jpeg|png|webp|avif|gif|bmp)$').test(x.filename) || !(loadedOnly?safeReaderHttps(x.url):nativeAllowedImage(x.url)))
        throw Error('SCRIPT_DOWNLOAD: invalid adapter download command');
    }
    nativeChapterPlan={tabId,url:expected,items:plan.items,loadedOnly};
    return plan;
  }
  if(!nativeChapterPlan || nativeChapterPlan.tabId!==tabId || nativeChapterPlan.url!==expected || !/^[a-f0-9]{32}$/.test(payload.token||'') || !Array.isArray(payload.items) || !payload.items.length || payload.items.length>6)
    throw Error('SCRIPT_DOWNLOAD: missing verified chapter plan');
  for(const x of payload.items) {
    const match=nativeChapterPlan.items[Number(x.order)-1];
    if(!match || ['key','order','url','filename'].some(k=>match[k]!==x[k])) throw Error('SCRIPT_DOWNLOAD: command differs from adapter plan');
  }
  if(action.startsWith('script_download_') && (nativeChapterPlan.loadedOnly||payload.items.some(x=>!nativeAllowedImage(x.url))))
    throw Error('SCRIPT_DOWNLOAD: independent download requires declared host and native plan');
  if(action==='script_resource_position' || action==='script_resource_read') {
    if(!nativeChapterPlan.loadedOnly) throw Error('SCRIPT_RESOURCE: loaded-resource plan required');
    if(payload.items.length!==1) throw Error('SCRIPT_RESOURCE: one ordered resource per response');
    if(!inspectedReady || inspectedTabId!==tabId) throw Error('SCRIPT_RESOURCE: selected-tab response observer detached');
    const item=payload.items[0];
    const inspectResource=async position=>checkedIO(chrome.scripting.executeScript({target,func:(url,wanted,position,attrs,selectors)=>{
      if(location.href!==wanted) throw Error('SCRIPT_RESOURCE: wrong document');
      const exact=raw=>{try{const u=new URL(raw,location.href);u.hash='';return u.href===url;}catch{return false;}};
      const roots=[...new Set(selectors.flatMap(s=>[...document.querySelectorAll(s)]))];
      const matches=[...new Set(roots.flatMap(root=>[...root.querySelectorAll('img')]))].filter(im=>!im.closest('noscript,script') &&
        [im.currentSrc,im.getAttribute('src'),...attrs.map(a=>im.getAttribute(a))].some(x=>x&&exact(x)));
      if(!matches.length) return {found:false,loaded:false};
      const im=matches.find(x=>x.complete&&x.naturalWidth>0&&x.naturalHeight>0&&exact(x.currentSrc||x.src))||matches[0];
      if(position) im.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      return {found:true,loaded:im.complete&&im.naturalWidth>0&&im.naturalHeight>0&&exact(im.currentSrc||im.src),width:im.naturalWidth,height:im.naturalHeight};
    },args:[normalizeResourceUrl(item.url),tab.url,position,payload.image_attributes||[],payload.reader_selectors||[]]}),'read exact reader resource state',10000);
    const found=await inspectResource(action==='script_resource_position');
    const dom=found?.[0]?.result;
    await verify();
    if(!dom?.found) return action==='script_resource_position'?{positioned:false,pending:true}:{key:item.key,url:item.url,state:'pending',reason:'Exact image temporarily absent from reader'};
    if(action==='script_resource_position') return {positioned:true,loaded:dom.loaded};
    const key=normalizeResourceUrl(item.url);
    const http=imageNetworkStatus.get(key)||imageWebRequestStatus.get(key);
    if(http?.status>=400) return {key:item.key,url:item.url,state:'denied',status:http.status};
    let body=null;
    // Only read already-delivered bytes. Never re-request a failed CDN URL,
    // change referrer/cookies, bypass CORS, or alter source access decisions.
    if(!body && dom.loaded) {
      const original=await scopedReaderOriginal(key,tabId,expected);
      if(original.status>=400)return {key:item.key,url:item.url,state:'denied',status:original.status};
      if(original.failed)return {key:item.key,url:item.url,state:'pending'};
      body=original.body;
      // Legacy snapshots are not frame/loader-bound. Do not use them as
      // proof for scoped script acquisition.
    }
    await verify();
    if(!body) return {key:item.key,url:item.url,state:dom.loaded?'unavailable':'pending'};
    const current=(await inspectResource(false))?.[0]?.result;
    await verify();
    if(!current?.loaded || current.width!==dom.width || current.height!==dom.height)
      return {key:item.key,url:item.url,state:'pending',reason:'Reader image changed during resource read'};
    return {key:item.key,url:item.url,state:'complete',base64:body,via:'managed-reader-original-response',width:dom.loaded?dom.width:0,height:dom.loaded?dom.height:0};
  }
  const receipt=async item=>{
    const relative='ComicArchiver-script/'+payload.token+'/'+item.filename;
    const ledgerKey='nativeDownload:'+payload.token+':'+item.key;
    const ledger=(await checkedIO(call(chrome.storage.local,'get',ledgerKey),'native download ledger',5000))[ledgerKey];
    if(ledger && (ledger.url!==item.url || ledger.relative!==relative)) throw Error('SCRIPT_DOWNLOAD: conflicting download ledger');
    const query=ledger?.id!==undefined?{id:ledger.id}:{url:item.url};
    const entries=await checkedIO(call(chrome.downloads,'search',query),'native download status',5000);
    const suffix='/'+relative;
    const norm=d=>String(d.filename||'').replace(/\\/g,'/');
    const scoped=d=>norm(d).includes('/ComicArchiver-script/'+payload.token+'/') && norm(d).split('/').slice(-3,-1).join('/')==='ComicArchiver-script/'+payload.token;
    const owned=entries.filter(d=>d.url===item.url && !ledger?.superseded?.includes(d.id) && (d.byExtensionId===chrome.runtime.id || (ledger?.id===d.id && !d.byExtensionId)));
    // Chrome can report temporary paths while a transfer is active and can
    // choose another final extension/name. The persisted ID, not a filename,
    // binds the receipt to the exact adapter URL and ordinal. Never recover a
    // renamed external file by URL alone when the start acknowledgement is lost.
    const candidates=owned.filter(d=>ledger?.id!==undefined ? d.id===ledger.id : norm(d).endsWith(suffix));
    if(candidates.length>1) throw Error('SCRIPT_DOWNLOAD: duplicate browser download receipts');
    const d=candidates[0];
    if(!d) return {key:item.key,url:item.url,filename:item.filename,state:'pending',ledger,relative,ledgerKey};
    if(d.finalUrl && (!nativeAllowedImage(d.finalUrl) || canonicalPage(d.finalUrl)!==canonicalPage(item.url))) throw Error('SCRIPT_DOWNLOAD: native download redirected away from the exact planned image URL');
    const idBound=Number.isInteger(d.id) && (ledger?.id===d.id || norm(d).endsWith(suffix));
    const extensionOwned=d.byExtensionId===chrome.runtime.id;
    const managed=scoped(d);
    if(d.state==='complete' && (typeof d.exists!=='boolean' || !d.filename || !idBound || (!managed && !extensionOwned)))
      throw Error('SCRIPT_DOWNLOAD: completed native file missing or receipt ownership uncertain');
    const missingFile=d.state==='complete' && d.exists===false;
    if(missingFile && ledger?.id!==d.id) throw Error('SCRIPT_DOWNLOAD: missing native file lacks persisted ID');
    return {key:item.key,url:item.url,filename:item.filename,state:missingFile?'missing_file':d.state,path:d.filename||'',error:d.error||'',id:d.id,idBound,extensionOwned,managed,fileSize:d.fileSize??-1,canResume:!!d.canResume,ledger,relative,ledgerKey};
  };
  if(action==='script_download_status') {
    const receipts=[];
    for(const item of payload.items) {
      const r=await receipt(item);
      receipts.push({key:r.key,url:r.url,filename:r.filename,state:r.state,path:r.path,error:r.error,id:r.id,idBound:r.idBound,extensionOwned:r.extensionOwned,managed:r.managed,fileSize:r.fileSize});
    }
    await verify(); return {receipts};
  }
  if(action==='script_download_start') {
    const interval=Math.max(1000,Number(payload.interval_ms)||1500);
    if(!Number.isFinite(interval))throw Error('SCRIPT_DOWNLOAD: invalid request pacing');
    for(const item of payload.items) {
      await verify();
      const r=await receipt(item);
      const networkFailure=r.state==='interrupted' && ['NETWORK_FAILED','NETWORK_TIMEOUT','NETWORK_DISCONNECTED'].includes(r.error);
      if(r.state==='interrupted' && !networkFailure) continue; // never retry a source denial through another method
      if(networkFailure && r.canResume && (r.ledger?.resumes||0)<2) {
          await checkedIO(call(chrome.storage.local,'set',{[r.ledgerKey]:{...r.ledger,url:item.url,relative:r.relative,id:r.id,resumes:(r.ledger?.resumes||0)+1}}),'native download retry receipt',5000);
          await checkedIO(call(chrome.downloads,'resume',r.id),'native download resume',5000);
          await sleep(interval);
          continue;
      }
      // A terminal, ID-bound missing file or failed network transfer can be
      // replaced without touching any other browser download. An unacknowledged
      // intent remains ambiguous; never start a second download blindly.
      const replace=r.state==='missing_file'||networkFailure;
      if(!replace && r.state!=='pending') continue;
      if(replace && (!r.idBound||!r.extensionOwned&&!r.managed))throw Error('SCRIPT_DOWNLOAD: cannot replace unowned terminal receipt');
      if(!replace && r.ledger) continue;
      const intent={url:item.url,relative:r.relative,...(replace?{superseded:[...(r.ledger?.superseded||[]),r.id]}:{})};
      await checkedIO(call(chrome.storage.local,'set',{[r.ledgerKey]:intent}),'native download intent',5000);
      const id=await checkedIO(call(chrome.downloads,'download',{url:item.url,filename:r.relative,saveAs:false,conflictAction:'uniquify'}),'native download start',10000);
      await checkedIO(call(chrome.storage.local,'set',{[r.ledgerKey]:{...intent,id}}),'native download receipt',5000);
      await sleep(interval);
    }
    return {started:true};
  }
  throw Error('SCRIPT_DOWNLOAD: unsupported command');
}

async function execute(job) {
  const {action,payload={}}=job;

  // COMICARCHIVER_SOURCE_DIAGNOSTICS_V1
  if (action === 'diagnostic_capture' || action === 'diagnostic_scroll') {
    const tab=await tabInfo();
    if (!state?.managedSite || !state.managedNonce || tab.id!==state.tabId ||
        new URL(tab.url).hostname!==state.managedSite)
      throw Error('Diagnostics require the extension-owned source tab');
    if (!chrome.scripting?.executeScript) throw Error('Diagnostics require Chrome or Edge');
    const before=tab.url;
    const func=action==='diagnostic_capture' ? () => {
 const attrs = e => Object.fromEntries([...e.attributes].map(a=>[a.name,a.value]));
 const selector = e => {
   if(!e || e.nodeType!==1) return '';
   const parts=[];
   while(e && e.nodeType===1 && parts.length<12){
     if(e.id){parts.unshift('#'+CSS.escape(e.id));break;}
     const tag=e.localName; let n=1,p=e;
     while((p=p.previousElementSibling)) if(p.localName===tag)n++;
     parts.unshift(tag+':nth-of-type('+n+')');e=e.parentElement;
   }
   return parts.join(' > ');
 };
 const text = e => (e.innerText || e.textContent || '').trim().slice(0,500);
 const row = e => ({selector:selector(e),tag:e.localName,text:text(e),attrs:attrs(e)});
 const nodes = s => [...document.querySelectorAll(s)];
 const scrolling = document.scrollingElement;
 return {
   html:document.documentElement.outerHTML,url:location.href,title:document.title,base:document.baseURI,lang:document.documentElement.lang,
   metadata:nodes('meta,link[rel],h1,h2,h3,[itemprop],script[type="application/ld+json"]').map(row),
   links:nodes('a[href],area[href]').map(e=>({...row(e),url:e.href})),
   controls:nodes('button,select,[role="button"],[role="option"],[role="menuitem"],summary,input[type="radio"],input[type="checkbox"]').map(e=>({...row(e),options:e.options?[...e.options].map(o=>({value:o.value,text:o.text,selected:o.selected,attrs:attrs(o)})):undefined})),
   images:nodes('img,picture source,canvas,svg image,[data-src],[data-original],[data-lazy-src],[data-image],[data-url]').map(e=>({...row(e),currentSrc:e.currentSrc||null,src:e.src||null,loaded:e.complete??null,naturalWidth:e.naturalWidth??null,naturalHeight:e.naturalHeight??null,rect:{x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height}})),
   frames:nodes('iframe').map(row),
   scripts:nodes('script[src]').map(e=>({src:e.src,attrs:attrs(e)})),
   scroll:{top:scrolling?.scrollTop,height:scrolling?.scrollHeight,view:innerHeight},
   scrollContainers:nodes('body,main,article,section,div').filter(e=>e.clientHeight>100&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/.test(getComputedStyle(e).overflowY)).map(e=>({selector:selector(e),top:e.scrollTop,height:e.scrollHeight,view:e.clientHeight})),
   resources:performance.getEntriesByType('resource').map(e=>({url:e.name,type:e.initiatorType,transferSize:e.transferSize,decodedBodySize:e.decodedBodySize,duration:e.duration,responseStatus:e.responseStatus||null}))
 };
} : () => {
 const root=document.scrollingElement;
 const nested=[...document.querySelectorAll('main,article,section,div')].filter(e=>e.clientHeight>100&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/.test(getComputedStyle(e).overflowY)&&e.getBoundingClientRect().width>200&&e.getBoundingClientRect().height>200);
 const targets=[root,...nested].filter(Boolean);
 return targets.map(e=>{const before=e.scrollTop;const view=e===root?innerHeight:e.clientHeight;e.scrollTop=Math.min(e.scrollHeight-view,before+Math.max(100,Math.floor(view*.8)));return {before,after:e.scrollTop,height:e.scrollHeight,view};});
};
    const raw=await checkedIO(chrome.scripting.executeScript({target:{tabId:tab.id},func}),
      'diagnostic managed-tab inspection',30000);
    const after=await tabInfo();
    if(after.id!==tab.id || canonicalPage(after.url)!==canonicalPage(before))
      throw Error('Diagnostic document changed during operation; capture again');
    const value=raw?.[0]?.result;
    if(value===undefined || value===null) throw Error('No diagnostic result');
    return value;
  }

  // Pairing already established the managed tab. Query features without
  // asking Chrome for a stable document or touching the source website.
  if (action==='script_capabilities') return scriptCapabilities();
  if (action==='release_managed_reader') {
    // Do not re-pair the SAME closing Python session between the release ACK
    // and listener shutdown, even if Chrome restarts the service worker.
    if(state?.managedNonce) await checkedIO(storageSet({comicBridgeRetiredStartupNonce:state.managedNonce}),'retire closing session',3000);
    return releaseOwnedReader(state, true);
  }
  const initialTab=await tabInfo();
  if (action.startsWith('script_dom_')) return orderedDomCommand(action,payload,initialTab);
  if (action.startsWith('script_')) return nativeChapterCommand(action,payload,initialTab);
  // The browser may detach on navigation or when DevTools takes ownership.
  // Stop BEFORE another scroll if loaded-response inspection was lost.
  // The visual path is independent of debugger state.  Never stall a chapter
  // trying to reattach a debugger that Chrome already rejected.
  // Provider-neutral metadata UI operation. Selectors come from the local adapter.
  // Exactly one visible, enabled button, on the already managed document.
  // One shot only: a lost acknowledgement is never a reason to click again.
  if (action === 'catalog_button' || action === 'catalog_navigate_button' || action === 'catalog_label') {
    const navigation=action==='catalog_navigate_button';
    const tabId=state.tabId;
    const before=await checkedIO(tabsGet(tabId),'catalog document',5000);
    if (!(await readyManagedDocument(before,payload.url)) ||
        canonicalPage(before.url)!==canonicalPage(payload.url)) throw Error('Catalog document changed');
    const selector=payload.selector, text=payload.text;
    if (typeof selector!=='string' || !selector.length || selector.length>240 ||
        (text!==null && text!==undefined && (typeof text!=='string' || text.length>100)))
      throw Error('Invalid catalog control selector');
    if (!chrome.scripting?.executeScript) throw Error('Catalog button requires Chrome/Edge');
    if(navigation) { clearImageMemory(); nativeChapterPlan=null; orderedDomPlan=null; }
    const result=await checkedIO(chrome.scripting.executeScript({target:{tabId},
      func:(selector,text,expected,labelMode)=>{
        if(location.href!==expected) throw Error('Catalog document changed');
        const visible=el=>(labelMode ? el instanceof HTMLLabelElement && el.control instanceof HTMLInputElement && ['checkbox','radio'].includes(el.control.type) && !el.control.disabled : el instanceof HTMLButtonElement && el.type==='button') &&
          !el.disabled && el.getAttribute('aria-disabled')!=='true' &&
          el.getClientRects().length>0 && getComputedStyle(el).visibility==='visible';
        const buttons=[...document.querySelectorAll(selector)].filter(el=>visible(el) &&
          (text==null || el.textContent.trim()===text));
        if(buttons.length!==1) throw Error('Expected exactly one enabled catalog button; found '+buttons.length);
        buttons[0].click(); return {clicked:true,url:location.href};
      },args:[selector,text,before.url,action==='catalog_label']}),'catalog button click',10000);
    const receipt=result?.[0]?.result;
    const after=await checkedIO(tabsGet(tabId),'catalog document after click',5000);
    if(!receipt?.clicked || state.tabId!==tabId || !sourceMatches(after.url) ||
       (navigation ? new URL(after.url).origin!==new URL(before.url).origin : canonicalPage(after.url)!==canonicalPage(before.url)))
      throw Error('Catalog button outcome unverified');
    return receipt;
  }
  if (action === 'navigate') {
    const desired=new URL(payload.url);
    const current=new URL((await tabsGet(state.tabId)).url);
    if (!sourceMatches(desired.href) || desired.host !== current.host)
      throw Error('Cross-site navigation refused');
    if(payload.reuse_current===true) {
      if(canonicalPage(desired.href)!==canonicalPage(current.href))
        throw Error('Startup reuse refused: managed chapter changed');
      const result=await waitContent(30000,desired.href);
      console.info('COMIC_BRIDGE_STARTUP_DOCUMENT_REUSED tab_id='+result.tab_id);
      return {url:result.url,status:200,tab_id:result.tab_id,tab_title:result.tab_title,reused_current:true};
    }
    await cleanupArchiverTabs(state.tabId,current.href);
    clearImageMemory();
    nativeChapterPlan=null;orderedDomPlan=null;
    let previousDocument='';
    if (desired.href !== current.href) {
      await tabsUpdate(state.tabId,{url:desired.href});
    } else if (chrome.scripting?.executeScript) {
      // Explicit recovery still requires a NEW document. The Chrome spinner
      // is not proof of document replacement and may never report complete.
      const tabId=state.tabId;
      const before=await committedDocument(await tabsGet(tabId),current.href);
      if(!before?.identity) throw Error('Same-URL recovery: cannot identify old document safely');
      previousDocument=before.identity;
      await checkedIO(call(chrome.tabs,'reload',tabId,{bypassCache:false}),'reload managed reader',10000);
    } else {
      // Firefox fallback retains its existing load-event contract.
      // A recovery reload must create a NEW document even at the SAME URL.
      // The prior no-op reused a stalled content script forever. Observe the
      // loading->complete transition; a same-URL PING alone is not proof.
      const tabId=state.tabId;
      const completed=new Promise((resolve,reject)=>{
        let sawLoading=false, done=false, timer;
        const finish=error=>{
          if(done)return; done=true;clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(observer);
          error?reject(error):resolve();
        };
        const observer=(id,info)=>{
          if(id!==tabId)return;
          if(info.status==='loading')sawLoading=true;
          if(info.status==='complete' && sawLoading)finish();
        };
        chrome.tabs.onUpdated.addListener(observer);
        timer=setTimeout(()=>finish(Error('Same-URL reload did not finish loading')),45000);
        // Listener is installed BEFORE starting reload. There is no valid
        // shortcut based on the existing page answering a PING.
      });
      await Promise.all([completed,call(chrome.tabs,'reload',tabId,{bypassCache:false})]);
    }
    // Never accept the old chapter's receiver while navigation commits.
    const result=await waitContent(85000, desired.href, previousDocument);
    await cleanupArchiverTabs(state.tabId,current.href);
    return {url:result.url,status:200,tab_id:result.tab_id,tab_title:result.tab_title};
  }
  // COMICARCHIVER_AUTH_BLOB_TRANSFER_20261122 provider-neutral extension action follows
  // Generic browser-memory transfer for a decoded blob: image.  This reads
  // the image that the source page ALREADY created, in its own main world.
  // There is no external fetch, cookie copy, extension-origin CDN request,
  // redirect or bypass. Source selectors are supplied by the ONE site adapter.
  if (action === 'read_loaded_blob') {
    const tab=await tabsGet(state.tabId);
    if (!sourceMatches(tab.url)) throw Error('Decoded image requested outside the selected site');
    const origin=new URL(tab.url).origin;
    const wanted=String(payload?.url||'').trim();
    if (!wanted.startsWith('blob:'+origin+'/'))
      throw Error('Decoded blob does not belong to the selected source page');
    const roots=Array.isArray(payload?.reader_selectors)?payload.reader_selectors:[];
    if (!roots.length || roots.length>12 || roots.some(x=>typeof x!=='string' || x.length>180))
      throw Error('Decoded image requires adapter-defined reader selectors');
    const raw=await checkedIO(chrome.scripting.executeScript({
      target:{tabId:state.tabId}, world:'MAIN',
      func:async (blobUrl,selectors,expectedOrigin)=>{
        if (location.origin!==expectedOrigin || !blobUrl.startsWith('blob:'+location.origin+'/'))
          return {status:403,reason:'Blob origin/document mismatch'};
        const roots=selectors.map(s=>{try{return document.querySelector(s);}catch{return null;}}).filter(Boolean);
        const images=roots.flatMap(r=>[...r.querySelectorAll('img')]);
        const matches=images.filter(im=>(im.currentSrc||im.src||'')===blobUrl &&
          im.complete && im.naturalWidth>0 && im.naturalHeight>0);
        if (!matches.length) return {status:424,reason:'No decoded matching image in the current reader'};
        try {
          // This is a local browser blob read, not a request to the image CDN.
          const result=await fetch(blobUrl);
          if(!result.ok) return {status:424,reason:'The local blob is no longer accessible'};
          const bytes=new Uint8Array(await result.arrayBuffer());
          if(!bytes.length || bytes.length>20*1024*1024)
            return {status:413,reason:'Decoded reader image exceeds size limit'};
          const chunks=[];
          for(let i=0;i<bytes.length;i+=16384)
            chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
          return {status:200,base64:btoa(chunks.join('')),via:'decoded-source-tab-blob',
            headers:{'content-type':result.headers.get('content-type')||'application/octet-stream'}};
        }catch(e){
          // ADDITIVE CLEAN PIXEL RECOVERY: the displayed HTMLImageElement can
          // retain decoded pixels even after its blob URL is revoked. Unlike a
          // viewport screenshot, drawImage(image) contains no overlay, toolbar,
          // fixed header or other document UI. Same-origin canvas is required.
          try {
            const image=matches[0], w=image.naturalWidth, h=image.naturalHeight;
            if(!w || !h || w*h>36000000)
              throw Error('Decoded source image has invalid pixel dimensions');
            const canvas=document.createElement('canvas');
            canvas.width=w;canvas.height=h;
            const ctx=canvas.getContext('2d',{alpha:false});
            if(!ctx) throw Error('Decoded image canvas unavailable');
            ctx.drawImage(image,0,0,w,h);
            const blob=await new Promise((resolve,reject)=>{
              try {canvas.toBlob(b=>b?resolve(b):reject(Error('Decoded image PNG encoder returned no blob')),'image/png');}
              catch(error){reject(error);}
            });
            if(!blob || !blob.size || blob.size>20*1024*1024)
              throw Error('Decoded image PNG exceeds transfer bounds');
            const bytes=new Uint8Array(await blob.arrayBuffer());
            const chunks=[];
            for(let i=0;i<bytes.length;i+=16384)
              chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
            return {status:200,base64:btoa(chunks.join('')),
              via:'decoded-source-img-pixels',
              headers:{'content-type':'image/png'},
              width:w,height:h};
          }catch(pixelError){
            return {status:424,reason:'Source document cannot read its decoded blob: '+String(e).slice(0,120)+
              '; clean decoded-image canvas failed: '+String(pixelError).slice(0,180)};
          }
        }
      },args:[wanted,roots,origin]
    }), 'read exact decoded image from managed browser tab',35000);
    const value=raw?.[0]?.result;
    if(!value || !Number.isInteger(value.status))
      throw Error('Decoded browser image returned no structured result');
    if (value.status===200 && (!value.base64 || value.base64.length>MAX_IMAGE_BYTES*4/3+8))
      throw Error('Decoded image result exceeds transport limit');
    // ADDITIVE: a decoded <img> may keep displaying a browser-created blob
    // after the source page revokes its blob URL.  MAIN-world fetch then
    // raises TypeError despite real pixels being visible.  Keep original
    // byte transfer as the first choice.  Only for this exact failed local
    // blob read, reuse the existing selected-tab rendered-PNG capture, which
    // rechecks the exact image URL and decoded state before capturing tiles.
    // Never replace this with a cross-origin request or guessed CDN address.
    if (value.status===424 &&
        /^(Source document cannot read its decoded blob:|The local blob is no longer accessible)/.test(value.reason||'')) {
      // A source adapter may require strict panel pixels. Other providers retain
      // the original screenshot fallback unchanged. Never certify page UI as art.
      if (payload?.require_clean_pixels === true) {
        return {url:wanted,status:424,base64:'',reason:value.reason||'Clean panel pixels unavailable',
          via:value.via||'decoded-source-tab-blob',headers:value.headers||{},
          diagnostics:{pixelFallbackError:'viewport screenshot disallowed by strict adapter'},
          bridge_revision:'decoded-blob-fallback-diagnostics-v1'};
      }
      try {
        const rendered=await captureVisibleImage(wanted);
        if (!rendered?.base64 || rendered.base64.length>MAX_IMAGE_BYTES*4/3+8)
          throw Error('Selected-tab rendered image returned no bounded PNG');
        console.info('BROWSER_DECODED_BLOB_PIXEL_FALLBACK exact_image=true fidelity=rendered-png');
        return {url:wanted,status:200,base64:rendered.base64,
          headers:{'content-type':'image/png'},via:'rendered-png',
          diagnostics:{blobReadFailed:true,visualProof:true},
          bridge_revision:'decoded-blob-fallback-diagnostics-v1'};
      } catch (error) {
        // The existing 424 remains authoritative when screenshot recovery
        // cannot prove the exact image. Preserve image-order/checkpoint gates.
        return {url:wanted,status:value.status,base64:'',
          headers:value.headers||{},via:value.via||'decoded-source-tab-blob',
          reason:value.reason||'',
          diagnostics:{pixelFallbackError:String(error).slice(0,320)},
          bridge_revision:'decoded-blob-fallback-diagnostics-v1'};
      }
    }
    return {url:wanted,status:value.status,base64:value.base64||'',
      headers:value.headers||{},via:value.via||'decoded-source-tab-blob',
      reason:value.reason||'',bridge_revision:'decoded-blob-fallback-diagnostics-v1'};
  }
  if (action === 'probe') {
    // Open tabs predating extension installation need content-script injection.
    await waitContent(10000);
    const first=await checkedIO(send(state.tabId,{type:'FIRST_LOADED_IMAGE',payload:{origins:browserImageOrigins(),reader_selectors:Array.isArray(payload?.reader_selectors)?payload.reader_selectors:[],rendered_reader_selector:payload?.rendered_reader_selector}}), 'probe visible images');
    if(!first?.url) throw Error('No decoded CDN image on the selected page; scroll to the first chapter image and retry pairing');
    if(payload?.rendered_reader_selector) {
      if(first.rendered_reader_revision!=='scoped-rendered-reader-v1') throw Error('Outdated scoped reader extension; reload');
      const result=await captureVisibleImage(first.url,payload.rendered_reader_selector);
      return {url:first.url,status:200,base64:result.base64,via:result.via,rendered_reader_revision:'scoped-rendered-reader-v1'};
    }
    const already=capturedImages.get(normalizeResourceUrl(first.url));
    const original=already ? {base64:already.base64,via:'captured-during-scroll'} : null;
    // For browser-created blob URLs, original bytes are intentionally not
    // recoverable via the CDN cache. Prove real displayed pixels instead.
    const result=first.url.startsWith('blob:')
      ? await captureVisibleImage(first.url)
      : (original || await captureVisibleImage(first.url));
    return {url:first.url,status:200,base64:result.base64,via:result.via};
  }
  if (action === 'image') {
    const u=new URL(payload.url);
    if (u.protocol !== 'https:') throw Error('Images must use HTTPS');
    if (!imagePermission(u.href)) {
      if(!payload?.rendered_reader_selector) throw Error('Image host has no declared permission; update the site adapter');
      // No CDN fetch, CDP response lookup, optional permission grant or cache lookup.
      const rendered=await captureVisibleImage(u.href,payload.rendered_reader_selector);
      return {url:u.href,status:200,headers:{'content-type':'image/png'},base64:rendered.base64,
        via:rendered.via,rendered_reader_revision:'scoped-rendered-reader-v1'};
    }
    // Read the actual image response the human-selected tab already received.
    // This avoids a redundant extension-origin CDN request that may return 403.
    const already=capturedImages.get(normalizeResourceUrl(u.href));
    const loaded = already ? {base64:already.base64,via:'captured-during-scroll'} : null;
    if (loaded) return {url:u.href,status:200,headers:{},base64:loaded.base64,via:loaded.via};
    if (requiresTabCapture()) {
      const rendered=await captureVisibleImage(u.href);
      return {url:u.href,status:200,headers:{},base64:rendered.base64,via:rendered.via};
    }
    // When an adapter declares a cross-origin CDN, DO NOT issue the separate
    // extension fetch known to get 403. Report what the normal tab can render.
    if (requiresTabCapture()) {
      const diagnostics=captureDiagnostics();
      try {diagnostics.tabImage=await send(state.tabId,{type:'IMAGE_STATUS',payload:{url:u.href}});} catch{}
      return {url:u.href,status:424,headers:{},base64:'',diagnostics,
        reason:'No original image bytes were available from the paired browser tab'};
    }
    // Same-origin sites may still use a normal extension fetch.
    // A normal <img> can decode in the managed tab even when a SEPARATE
    // extension-origin fetch throws (CORS on redirects, network failures).
    // The existing HTTP-error fallback below cannot run when fetch rejects.
    // Keep original-byte success unchanged; use only the already-implemented
    // rendered-pixel capture if this particular fetch failed AND the exact
    // image is decoded in the currently managed tab.
    let response;
    try {
      response=await fetch(u.href,{credentials:'include',cache:'default'});
    } catch(fetchError) {
      const diagnostics=captureDiagnostics();
      diagnostics.originalFetchError=String(fetchError).slice(0,240);
      try {
        diagnostics.tabImage=await send(state.tabId,{type:'IMAGE_STATUS',payload:{url:u.href}});
      } catch(statusError) {
        diagnostics.tabStatusError=String(statusError).slice(0,240);
      }
      if (diagnostics.tabImage?.loaded) {
        try {
          const rendered=await captureVisibleImage(u.href);
          if (rendered?.base64) {
            return {url:u.href,status:200,headers:{},base64:rendered.base64,
              via:rendered.via,diagnostics};
          }
        } catch(captureError) {
          diagnostics.renderFallbackError=String(captureError).slice(0,240);
        }
      }
      lastError='Original image fetch rejected; decoded-tab fallback unavailable. '
        + JSON.stringify(diagnostics);
      return {url:u.href,status:424,headers:{},base64:'',
        reason:'Original-byte fetch rejected; visible-image recovery unavailable',
        diagnostics};
    }
    const bytes=response.ok ? await response.arrayBuffer() : new ArrayBuffer(0);
    if (bytes.byteLength > 90*1024*1024) throw Error('Image exceeds safety limit');
    const encoded= response.ok ? await toBase64(bytes) : '';
    const diagnostics=captureDiagnostics();
    if (!response.ok) {
      try {diagnostics.tabImage=await send(state.tabId,{type:'IMAGE_STATUS',payload:{url:u.href}});} catch{}
      // Additive fallback after a failed original-byte fetch. Preserve the
      // existing original response path for every site where it works.
      if (diagnostics.tabImage?.loaded) {
        try {
          const rendered=await captureVisibleImage(u.href);
          if (rendered?.base64) return {url:u.href,status:200,headers:{},base64:rendered.base64,via:rendered.via,
            diagnostics:{...diagnostics,originalFetchStatus:response.status}};
        } catch (error) {
          diagnostics.renderFallbackError=String(error).slice(0,240);
        }
      }
      lastError='Image not recoverable from loaded tab; extension fetch HTTP '+response.status+'. '+JSON.stringify(diagnostics);
    }
    return {url:response.url,status:response.status,headers:{'retry-after':response.headers.get('retry-after') || ''},base64:encoded,diagnostics};
  }
  if(action==='image_diagnostics') {
    const key=normalizeResourceUrl(payload?.url);
    if(!imagePermission(key)) {
      if(!payload?.rendered_reader_selector || !key.startsWith('https://'))
        throw Error('Image diagnostics must be limited to adapter-permitted URLs');
      const dom=await checkedIO(send(state.tabId,{type:'IMAGE_STATUS',payload:{url:key,rendered_reader_selector:payload.rendered_reader_selector}}),'scoped reader image status');
      return {url:key,network:null,capturedOriginal:false,dom,debuggerReady:!!inspectedReady};
    }
    let dom=null;
    try {dom=await checkedIO(send(state.tabId,{type:'IMAGE_STATUS',payload:{url:key}}),
      'read-only source image status',3500);} catch {}
    return {url:key,network:imageNetworkStatus.get(key)||imageWebRequestStatus.get(key)||null,
      capturedOriginal:capturedImages.has(key),dom,debuggerReady:!!inspectedReady};
  }
  if (action === 'scroll') {
    // A fresh command ID makes the requested relative *step* idempotent. The
    // document records its absolute target before scrolling. An ACK timeout
    // is not proof the page stopped moving: query this same ID read-only.
    const tabId=state.tabId;
    const before=await checkedIO(tabsGet(tabId),'inspect scroll owner',5000);
    if (!(await readyManagedDocument(before)))
      throw Error('SCROLL_NOT_READY: current chapter tab is not ready');
    const commandId=Date.now().toString(36)+'-'+(++scrollCommandSequence).toString(36);
    const request={type:'SCROLL',payload:{command_id:commandId}};
    // Firefox MV2 has no scripting.executeScript: preserve its installed
    // content-message transport, using the SAME ID/receipt contract.
    const dispatchScroll = command => chrome.scripting?.executeScript ?
      directTabCommand(tabId,command) : sendRaw(tabId,command);
    const valid = value => value?.command_id===commandId && value.status==='applied' &&
      typeof value.move==='number' && Number.isFinite(value.move) &&
      canonicalPage(value.url)===canonicalPage(before.url);
    try {
      const response=await checkedIO(dispatchScroll(request),
        'scroll page command',BROWSER_IO_STALL_MS);
      if (!valid(response)) throw Error('SCROLL_UNVERIFIED: page returned no matching applied command receipt');
      return response.move;
    } catch(error) {
      if (!String(error).includes('Selected-tab browser API stalled: scroll page command'))
        throw error;
      // The first operation may still be executing. Never resend it or start
      // a replacement tab. Inspect the original document's operation ledger.
      for (let attempt=0;attempt<3;attempt++) {
        let receipt;
        try {
          receipt=await checkedIO(dispatchScroll({type:'SCROLL_STATUS',
            payload:{command_id:commandId}}),'read scroll command receipt',7000);
        } catch(statusError) {
          console.warn('COMIC_BRIDGE_SCROLL_ACK_PENDING',String(statusError).slice(0,170));
        }
        if (valid(receipt)) {
          const after=await checkedIO(tabsGet(tabId),'verify scroll document',5000);
          if (state.tabId!==tabId || canonicalPage(after.url)!==canonicalPage(before.url) ||
              !(await readyManagedDocument(after,before.url))) throw Error('SCROLL_DOCUMENT_CHANGED: refusing stale receipt');
          console.info('COMIC_BRIDGE_SCROLL_ACK_RECOVERED command_id='+commandId);
          return receipt.move;
        }
        if (receipt && receipt.status!=='unknown' && receipt.status!=='issued')
          throw Error('SCROLL_OUTCOME_UNVERIFIED: unexpected command state');
        if(attempt<2) await sleep(350);
      }
      throw Error('SCROLL_OUTCOME_UNKNOWN: command may have executed; no second scroll, '+
        'tab replacement, or scanner reset is safe. Keep chapter checkpoint intact.');
    }
  }
  const type={page:'PAGE',snapshot:'SNAPSHOT',classify:'CLASSIFY',scroll:'SCROLL',recover_image:'RECOVER_IMAGE'}[action];
  if (!type) throw Error('Unsupported command');
  // Also watch ordinary scroll/snapshot commands. A stalled content-script
  // message must not block the single extension command queue indefinitely.
  let result;
  const commandPayload=action==='recover_image' ? {...payload,
    recovery_id:Date.now().toString(36)+'-'+(++recoveryCommandSequence).toString(36),
    recovery_chapter:canonicalPage(initialTab.url)} : payload;
  const recoveryTabId=state.tabId;
  try {
    // recoverImage waits at most ~7 seconds for a lazy-loaded DOM image. A
    // longer scripting wait means the Chrome API/transport is stalled, not
    // that we should abandon every other image in this chapter.
    result=await checkedIO(send(state.tabId,{type,payload:commandPayload}), action+' page command',
      action==='recover_image' ? 11000 : BROWSER_IO_STALL_MS);
  } catch(error) {
    if (action==='scroll' &&
        String(error).includes('Selected-tab browser API stalled: scroll page command')) {
      // SCROLL may have executed before its response was lost. A new document
      // and fresh scanner, not a second SCROLL, is the only safe recovery.
      try {return await recycleManagedChapterTab();}
      catch(recoveryError) {
        // Preserve the original failure classification and a precise reason
        // for any unsafe/unavailable tab recovery. Never invent server faults.
        throw Error(String(error)+'; managed-tab recovery unavailable: '+String(recoveryError));
      }
    }
    if(action!=='recover_image' ||
       !String(error).includes('Selected-tab browser API stalled: recover_image page command')) throw error;
    // The scripting API may hang independently from tabs.sendMessage. Fall
    // back once to the already-installed content listener in this SAME tab.
    // This command targets one absolute ordinal, not forward scroll or nav.
    console.warn('Comic Bridge: recovery injection stalled; trying existing tab listener once');
    const tab=await checkedIO(tabsGet(state.tabId),'inspect managed tab for image recovery',5000);
    if(!(await readyManagedDocument(tab))) throw error;
    result=await checkedIO(sendRaw(state.tabId,{type,payload:commandPayload}),
      'recover_image existing-listener fallback', 8500);
  }
  // Old responses have no receipt and retain exactly their existing behavior.
  // A short ACK is not an image success: poll read-only from the extension
  // worker, which is independent of the reader's throttled animation timers.
  if(action==='recover_image' && result?.recovery_id) {
    const expected=commandPayload.recovery_id;
    const requested=String(payload.url||'').trim();
    const chapter=canonicalPage(initialTab.url);
    const valid=r=>r?.recovery_id===expected && r.key===String(payload.key) &&
      r.requested===requested && canonicalPage(r.chapter_url)===chapter &&
      (r.status==='pending' || r.status==='decoded') && r.loaded===(r.status==='decoded') &&
      (!r.loaded || (r.width>0 && r.height>0));
    const deadline=Date.now()+7000;
    if(!valid(result)) throw Error('RECOVERY_RECEIPT_UNVERIFIED: wrong document, ordinal or URL');
    console.info('COMIC_BRIDGE_LAZY_RECOVERY_ACK key='+payload.key);
    while(!result.loaded && Date.now()<deadline) {
      await sleep(250);
      if(state.tabId!==recoveryTabId) throw Error('RECOVERY_DOCUMENT_CHANGED: managed tab changed');
      const command={type:'RECOVER_IMAGE_STATUS',payload:commandPayload};
      const status=chrome.scripting?.executeScript ? directTabCommand(recoveryTabId,command) : sendRaw(recoveryTabId,command);
      // Do not replay mutation after an uncertain status read. Existing
      // reconnect/checkpoint handling owns a genuinely stalled transport.
      result=await checkedIO(status,'read lazy image recovery receipt',3000);
      if(result?.error) throw Error(result.error);
      if(!valid(result)) throw Error('RECOVERY_RECEIPT_UNVERIFIED: wrong document, ordinal or URL');
    }
    if(state.tabId!==recoveryTabId) throw Error('RECOVERY_DOCUMENT_CHANGED: managed tab changed');
    const after=await checkedIO(tabsGet(recoveryTabId),'verify lazy recovery document',5000);
    if(!(await readyManagedDocument(after,chapter))) throw Error('RECOVERY_DOCUMENT_CHANGED: chapter changed');
    console.info('COMIC_BRIDGE_LAZY_RECOVERY_RESULT key='+payload.key+' loaded='+result.loaded);
  }
  if (result?.error) throw Error(result.error);
  return result;
}
// Auto-discovery and authorization are strictly local. The Python listener
// serves a per-run token only to browser-extension origins (never web pages).
const AUTO_PORT=18765;
let autoConnecting=false;
// A failed startup can leave a marked wake tab without a paired reader.
// Require two unavailable bootstrap observations before deleting that exact tab.
let orphanWakeTabs = new Map();
function trustedStartupUrl(site, startupUrl) {
  try {
    const u=new URL(startupUrl);
    if(u.protocol!=='https:' || u.hostname!==site || !sourceMatches(u.href) ||
       u.username || u.password) return '';
    return u.href;
  } catch {return '';}
}
// Only close our uniquely marked launch tabs and blank/duplicate chapter
// popups whose opener is the managed reader. Never close manual reader tabs.
function isArchiverWakeTab(t) {
  return !!t && !t.pinned && /^about:blank#comicarchiver-[a-f0-9]{32}$/.test(t.url||'') &&
    (!t.pendingUrl || t.pendingUrl===t.url);
}
async function cleanupArchiverTabs(managedId, previousUrl='', includeWakeTabs=true, wakeNonce='', verify=false) {
  if (!chrome.tabs?.query || !chrome.tabs?.remove) {
    if(verify) throw Error('Owned tab cleanup API unavailable');
    return 0;
  }
  const all=await checkedIO(call(chrome.tabs,'query',{}),'list owned auxiliary tabs',5000);
  const tagged=t=>isArchiverWakeTab(t) && (includeWakeTabs ||
    (!!wakeNonce && t.url==='about:blank#comicarchiver-'+wakeNonce));
  const children=new Set([managedId]);
  for(let i=0;i<all.length;i++) for(const t of all) if(children.has(t.openerTabId)) children.add(t.id);
  const removable=t=>t.id!==managedId && !t.pinned && (tagged(t) || (children.has(t.id) &&
    (!t.pendingUrl || t.pendingUrl===t.url) && (t.url==='about:blank' || (previousUrl && canonicalPage(t.url)===canonicalPage(previousUrl)))));
  let closed=0;
  for(const tab of all.filter(removable)) {
    try {
      const now=await tabsGet(tab.id);
      if(!removable(now) || now.url!==tab.url || now.openerTabId!==tab.openerTabId) continue;
      await checkedIO(call(chrome.tabs,'remove',tab.id),'close owned auxiliary tab',5000); closed++;
    } catch(e) { console.warn('COMIC_BRIDGE_OWNED_TAB_CLEANUP:',String(e)); }
  }
  if(closed) console.info('COMIC_BRIDGE_OWNED_TABS_CLOSED count='+closed);
  if(verify) {
    const remaining=await checkedIO(call(chrome.tabs,'query',{}),'verify owned auxiliary tabs closed',5000);
    if(remaining.some(removable)) throw Error('Owned auxiliary tabs still open');
  }
  return closed;
}
// Release only a tab whose saved automatic-session ownership still matches.
// A disconnect may race the next Python launch: do not close its new wake tab.
async function releaseOwnedReader(session, includeWakeTabs=false) {
  if (!session?.managedSite || !Number.isInteger(session.tabId)) return {closed:false,reason:'not automatic'};
  const id=session.tabId;
  const keys=['comicBridgeManagedTabId','comicBridgeManagedSite','comicBridgeManagedNonce'];
  const owns=s=>s.comicBridgeManagedTabId===id && s.comicBridgeManagedSite===session.managedSite &&
    (s.comicBridgeManagedNonce||'')===(session.managedNonce||'');
  const safe=t=>{try{return !!t && !t.pinned && sourceMatches(t.url) &&
    new URL(t.url).hostname===session.managedSite && (!t.pendingUrl ||
      (sourceMatches(t.pendingUrl) && new URL(t.pendingUrl).hostname===session.managedSite));}catch{return false;}};
  if(!owns(await checkedIO(storageGet(keys),'verify reader ownership',3000))) return {closed:false,reason:'ownership changed'};
  let tab;
  try {tab=await checkedIO(tabsGet(id),'inspect reader before release',3000);} catch(e) {
    // A tab may have already disappeared. Verify absence independently rather
    // than mistaking a browser API timeout for a successful close.
    const all=await checkedIO(call(chrome.tabs,'query',{}),'verify reader absent',5000);
    if(all.some(t=>t.id===id)) throw e;
  }
  if(!tab) {
    const auxiliaryClosed=await cleanupArchiverTabs(id,'',false,session.managedNonce,true);
    if(owns(await storageGet(keys))) await storageSet({comicBridgeManagedTabId:null,comicBridgeManagedSite:null,comicBridgeManagedNonce:null});
    return {closed:true,tab_id:id,auxiliary_closed:auxiliaryClosed};
  }
  if(!safe(tab) && !isArchiverWakeTab(tab)) return {closed:false,reason:'reader no longer owned'};
  // Close children before their opener, which Chrome may otherwise forget.
  const auxiliaryClosed=await cleanupArchiverTabs(id,tab.url,includeWakeTabs,session.managedNonce,true);
  if(inspectedTabId===id) {
    try {if(chrome.debugger?.detach) await checkedIO(call(chrome.debugger,'detach',{tabId:id}),'release reader debugger',3000);} catch(e) {console.warn('COMIC_BRIDGE_DEBUGGER_RELEASE:',String(e));}
    inspectedTabId=null;inspectedReady=false;clearImageMemory();nativeChapterPlan=null;orderedDomPlan=null;
  }
  if(!owns(await checkedIO(storageGet(keys),'recheck reader ownership',3000))) return {closed:false,reason:'ownership changed'};
  const now=await checkedIO(tabsGet(id),'recheck reader tab',3000);
  if((!safe(now) && !isArchiverWakeTab(now)) || now.url!==tab.url) return {closed:false,reason:'reader navigated'};
  await checkedIO(call(chrome.tabs,'remove',id),'release owned reader',5000);
  const remaining=await checkedIO(call(chrome.tabs,'query',{}),'verify reader tab closed',5000);
  if(remaining.some(t=>t.id===id)) throw Error('Owned reader tab still open');
  await storageSet({comicBridgeManagedTabId:null,comicBridgeManagedSite:null,comicBridgeManagedNonce:null});
  console.info('COMIC_BRIDGE_READER_RELEASED tab_id='+id);
  return {closed:true,tab_id:id,auxiliary_closed:auxiliaryClosed};
}
// Managed-reader request prevention. Never change the user's other tabs or
// disable reader JavaScript, CSS, image requests, authentication or API calls.
const READER_FILTER_IDS=[827401,827402,827403];
const READER_AD_DOMAINS=Object.freeze([
  'doubleclick.net','googlesyndication.com','googleadservices.com',
  'adnxs.com','adsrvr.org','adform.net','advertising.com','pubmatic.com',
  'rubiconproject.com','openx.net','criteo.com','criteo.net','taboola.com',
  'outbrain.com','popads.net','popcash.net','propellerads.com','exoclick.com',
  'trafficjunky.net','adsterra.com','adservice.google.com','amazon-adsystem.com',
  'bidswitch.net','adroll.com','smartadserver.com','yieldmo.com','33across.com',
  'casalemedia.com','lijit.com','sharethrough.com','triplelift.com'
]);
function readerRequestRules(tabId) {
  if(!Number.isInteger(tabId)||tabId<0)throw Error('Invalid owned reader tab');
  const scope={tabIds:[tabId]};
  const rule=(id,condition)=>({id,priority:1,action:{type:'block'},condition:{...scope,...condition}});
  return [
    rule(READER_FILTER_IDS[0],{requestDomains:[...READER_AD_DOMAINS],domainType:'thirdParty',resourceTypes:['script','sub_frame','image','xmlhttprequest','media','ping','other']}),
    // Explicit advertising script filenames on third-party hosts only. A
    // generic path containing "ad" is not sufficient to block a request.
    rule(READER_FILTER_IDS[1],{domainType:'thirdParty',regexFilter:'^https?://[^/?#]+/([^?#]*/)?(adsbygoogle|adserver|adnetwork|adservice|advertising|popunder|popads)\\.js([?#].*)?$',resourceTypes:['script']}),
    // A browser ping is hyperlink/beacon telemetry, not a reader image or API.
    rule(READER_FILTER_IDS[2],{domainType:'thirdParty',resourceTypes:['ping']})
  ];
}
let readerFilterQueue=Promise.resolve();
function serializeReaderFilter(fn){const next=readerFilterQueue.then(fn);readerFilterQueue=next.catch(()=>{});return next;}
async function armReaderFilter(tabId){
  if(!chrome.declarativeNetRequest?.updateSessionRules)return false;
  return serializeReaderFilter(async()=>{
    await checkedIO(call(chrome.declarativeNetRequest,'updateSessionRules',{
      removeRuleIds:READER_FILTER_IDS,addRules:readerRequestRules(tabId)
    }),'install owned reader request filter',5000);
    const rules=await checkedIO(call(chrome.declarativeNetRequest,'getSessionRules'),'verify owned reader request filter',5000);
    if(!READER_FILTER_IDS.every(id=>rules.some(r=>r.id===id&&r.condition?.tabIds?.length===1&&r.condition.tabIds[0]===tabId)))
      throw Error('Reader request filter installation was not verified');
    console.info('READER_REQUEST_FILTER_READY tab_id='+tabId);
    return true;
  });
}
async function disarmReaderFilter(tabId){
  if(!chrome.declarativeNetRequest?.getSessionRules)return;
  return serializeReaderFilter(async()=>{
    const rules=await call(chrome.declarativeNetRequest,'getSessionRules');
    const ids=rules.filter(r=>READER_FILTER_IDS.includes(r.id)&&r.condition?.tabIds?.includes(tabId)).map(r=>r.id);
    if(ids.length)await call(chrome.declarativeNetRequest,'updateSessionRules',{removeRuleIds:ids});
  });
}
chrome.tabs.onRemoved?.addListener(tabId=>disarmReaderFilter(tabId).catch(e=>console.warn('READER_REQUEST_FILTER_CLEANUP:',String(e))));

// Inline marketing script prevention. Inspect original HTML before parsing;
// never mutate a live reader DOM, simulate clicks or change its image sources.
function isStandaloneMarketingScript(code) {
  if(typeof code!=='string'||code.length<80||code.length>250000)return false;
  // Independent positive evidence: commercial purpose AND unsolicited UI
  // AND an automatic trigger. Never classify a script merely for using scroll,
  // timers, modal, blur or images. Mixed/unknown reader logic is left alone.
  const commercial=/\b(?:advertis(?:e|ing|ement)|affiliate|sponsor(?:ed|ship)?|promotional|promotion|product(?:s|list|link|url|offer)|adserver|adnetwork|popunder)\b|(?:^|[^\w])(?:aff|promo|ads)[_-]/i.test(code);
  const ui=/\b(?:modal|overlay|popup|popunder|interstitial|blur)\b|(?:modal|overlay|popup|blur)(?:[A-Z_-]|s\b)/i.test(code);
  const automatic=/\b(?:setTimeout|setInterval|IntersectionObserver)\s*\(|\baddEventListener\s*\(\s*['"]scroll['"]|\.on\s*\(\s*['"]scroll[.'"]/i.test(code);
  const mutation=/\b(?:appendChild|insertAdjacentHTML|replaceWith|showModal|createElement|classList\s*\.\s*add|window\s*\.\s*open)\s*\(|\.(?:append|wrap|addClass|show)\s*\(/i.test(code);
  const independent=/\b(?:products|productList|productLinks|affiliate|advertisement|advertising|sponsored|promotion|promotional|adserver|adnetwork|popunder)\b/i.test(code);
  // Do not change login, anti-bot, subscriptions/DRM, network-fed readers, or
  // code that actually assigns reader image URLs or implements navigation.
  const protectedCode=/\b(?:captcha|recaptcha|hcaptcha|turnstile|paywall|drm|subscription|subscribeToRead|authToken|password|login|signIn|licenseKey|accessToken|fetch|XMLHttpRequest|WebSocket|EventSource|createImageBitmap|drawImage|decodeImage|loadImage|loadImages|loadPage|loadPages|nextChapter|previousChapter|lazyLoad|lazyload)\b|\.\s*(?:src|srcset)\s*=|\.\s*(?:setAttribute|attr)\s*\(\s*['"](?:src|srcset|data-src)['"]|\bimport\s*\(/i.test(code);
  const socialPromo=/\bfollowLink\b|follow[_-](?:popup|link|page)/i.test(code)&&/\blaterBtn\b|\b(?:remindLater|dismissLater)\b/i.test(code)&&/\bshowPopup\b|\bshowModal\b/i.test(code);
  const explicitAd=/\b(?:advertis(?:e|ing|ement)|affiliate|sponsored|promotional|adserver|adnetwork|popunder)\b|(?:^|[^a-z0-9])(?:aff|ad|ads|promo)(?=[^a-z0-9]|$)/i.test(code);
  return ((commercial&&independent&&explicitAd)||socialPromo)&&ui&&automatic&&mutation&&!protectedCode;
}
function filterReaderInlineScripts(html) {
  // Bounded, quote-aware HTML token scanner. Skip comments and raw-text
  // elements; only consider inline executable scripts in the document.
  const lower=html.replace(/[A-Z]/g,c=>c.toLowerCase());let pos=0,start=0,templateDepth=0,blocked=0;const pieces=[];
  const endTag=i=>{let q='';for(;i<html.length;i++){const c=html[i];if(q){if(c===q)q='';}else if(c==='"'||c==="'")q=c;else if(c==='>')return i+1;}return -1;};
  while(pos<html.length){
    const i=html.indexOf('<',pos);if(i<0)break;
    if(lower.startsWith('<!--',i)){const e=lower.indexOf('-->',i+4);if(e<0)break;pos=e+3;continue;}
    const m=/^<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])/i.exec(html.slice(i,i+128));
    if(!m){pos=i+1;continue;}
    const e=endTag(i+m[0].length);if(e<0)break;
    const name=m[2].toLowerCase(), closing=!!m[1];pos=e;
    if(name==='template'){templateDepth=Math.max(0,templateDepth+(closing?-1:1));continue;}
    if(closing)continue;
    if(name==='plaintext')break;
    if(!['script','style','textarea','title','xmp','iframe','noembed','noframes','noscript'].includes(name))continue;
    const close=new RegExp('</'+name+'(?=[\\s/>])','ig');close.lastIndex=e;const found=close.exec(html);if(!found)break;
    const after=endTag(found.index+found[0].length);if(after<0)break;
    pos=after;if(name!=='script'||templateDepth)continue;
    const attrs=html.slice(i+m[0].length,e-1);
    const parsed=Object.create(null);const attrPattern=/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;let a;
    while((a=attrPattern.exec(attrs)))if(!Object.hasOwn(parsed,a[1].toLowerCase()))parsed[a[1].toLowerCase()]=a[2]??a[3]??a[4]??'';
    if(Object.hasOwn(parsed,'src'))continue;
    const type=(parsed.type||'').trim().toLowerCase();
    if(type&&!['text/javascript','application/javascript','text/ecmascript','application/ecmascript','module'].includes(type))continue;
    if(!isStandaloneMarketingScript(html.slice(e,found.index)))continue;
    // Empty script body, preserve its original tag and attributes. No inserted
    // executable content, CSP changes, HTML restructuring or live DOM cleanup.
    pieces.push(html.slice(start,e));start=found.index;blocked++;
  }
  if(!blocked)return {html,blocked:0};pieces.push(html.slice(start));return {html:pieces.join(''),blocked};
}
let inlineFilterTab=null,inlineFilterFrame=null;
const readerDebugger=(tabId,method,params={})=>call(chrome.debugger,'sendCommand',{tabId},method,params);
async function armReaderInlineFilter(tabId) {
  if(!chrome.debugger?.attach||!chrome.debugger?.onEvent?.addListener){console.warn('READER_INLINE_PREVENTION_UNAVAILABLE: debugger API unavailable');return false;}
  if(inlineFilterTab===tabId&&inspectedTabId===tabId&&inspectedReady)return true;
  await attachSelectedTab(tabId);
  const tree=await checkedIO(readerDebugger(tabId,'Page.getFrameTree'),'identify owned top frame',5000);
  if(!tree?.frameTree?.frame?.id)throw Error('Owned top frame unavailable');
  inlineFilterTab=tabId;inlineFilterFrame=tree.frameTree.frame.id;
  try{await checkedIO(readerDebugger(tabId,'Fetch.enable',{patterns:[{urlPattern:'https://*',resourceType:'Document',requestStage:'Response'}]}),'arm inline marketing prevention',5000);}
  catch(e){inlineFilterTab=null;inlineFilterFrame=null;throw e;}
  console.info('READER_INLINE_PREVENTION_READY tab_id='+tabId);return true;
}
function encodeReaderBody(value){const bytes=new TextEncoder().encode(value);let binary='';for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));return btoa(binary);}
function decodeReaderBody(body){if(!body.base64Encoded)return body.body;const bytes=Uint8Array.from(atob(body.body),c=>c.charCodeAt(0));return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
async function filterPausedReaderDocument(tabId,p) {
  const cmd=(method,params={})=>readerDebugger(tabId,method,{requestId:p.requestId,...params});
  let fulfilled=false;
  try {
    if(tabId!==inlineFilterTab||p.frameId!==inlineFilterFrame||p.resourceType!=='Document'||!sourceMatches(p.request?.url)||p.request?.method!=='GET'||p.responseStatusCode!==200)return;
    const headers=p.responseHeaders||[],get=n=>headers.find(h=>h.name.toLowerCase()===n)?.value||'';
    const type=get('content-type');if(!/^text\/html(?:\s*;|$)/i.test(type))return;
    const charset=/charset\s*=\s*["']?([^;\s"']+)/i.exec(type)?.[1];
    // Only explicit UTF-8 documents; do not rewrite unknown encodings or very
    // large responses, partial responses, or integrity-signed documents.
    if(!charset||!/^utf-?8$/i.test(charset)||Number(get('content-length'))>8000000||get('content-range')||get('signature')||get('signature-input')||get('content-digest')||get('digest'))return;
    const body=await cmd('Fetch.getResponseBody');if(typeof body?.body!=='string'||body.body.length>12000000)return;
    const html=decodeReaderBody(body);const result=filterReaderInlineScripts(html);if(!result.blocked)return;
    const responseHeaders=headers.filter(h=>!['content-length','content-encoding','transfer-encoding','etag','content-md5'].includes(h.name.toLowerCase()));
    await cmd('Fetch.fulfillRequest',{responseCode:200,responseHeaders,body:encodeReaderBody(result.html)});fulfilled=true;
    console.info('READER_INLINE_PREVENTED scripts='+result.blocked+' tab_id='+tabId);
  }catch(e){console.warn('READER_INLINE_PREVENTION_ERROR:',String(e));}
  finally{if(!fulfilled){try{await cmd('Fetch.continueRequest');}catch(e){console.warn('READER_INLINE_CONTINUE_ERROR:',String(e));}}}
}


async function pickComicTab(site, startupUrl='', nonce='') {
  const requested=trustedStartupUrl(site,startupUrl);
  // Never silently fall back to a manual tab when an automatic startup URL is invalid.
  if(startupUrl && !requested) return null;
  const tabs=await call(chrome.tabs,'query',{});
  const candidates=(tabs||[]).filter(tab => {
    if(!sourceMatches(tab.url)) return false;
    try {return new URL(tab.url).hostname===site;} catch{return false;}
  });
  if(requested) {
    // The extension owns the archiver tab. Never select an arbitrary tab with
    // the same URL: Chrome tabs.query() is not creation-order sorted, and the
    // user's older manual tab must NEVER be repurposed for an automatic run.
    const saved=await storageGet(['comicBridgeManagedTabId','comicBridgeManagedSite','comicBridgeManagedNonce']).catch(()=>({}));
    const managed=candidates.find(tab => tab.id===saved.comicBridgeManagedTabId &&
      saved.comicBridgeManagedSite===site && !tab.pinned);
    // Consume the launcher-created tab instead of opening a second tab/window.
    // Never use an ordinary about:blank or a manually opened reader.
    const wake=(tabs||[]).filter(t=>isArchiverWakeTab(t) &&
      (!nonce || t.url==='about:blank#comicarchiver-'+nonce)).sort((a,b)=>Number(!!b.active)-Number(!!a.active))[0];
    const previousSession=!!nonce && nonce!==saved.comicBridgeManagedNonce;
    if(managed && !previousSession && !wake) {
      await armReaderFilter(managed.id);
      await armReaderInlineFilter(managed.id).catch(e=>console.warn('READER_INLINE_PREVENTION_UNAVAILABLE:',String(e)));
      if(canonicalPage(managed.url)!==canonicalPage(requested)) {
        await cleanupArchiverTabs(managed.id,managed.url);
        return tabsUpdate(managed.id,{url:requested,active:true});
      }
      return managed;
    }
    // Create the destination BEFORE closing the former tab so that we never
    // close the only Chrome window and lose the extension during a restart.
    let owned;
    if(chrome.declarativeNetRequest?.updateSessionRules) {
      // Blank staging tab ensures rules precede the first page request.
      const staging=wake || await call(chrome.tabs,'create',{url:'about:blank',active:true});
      try {
        await armReaderFilter(staging.id);
        await armReaderInlineFilter(staging.id).catch(e=>console.warn('READER_INLINE_PREVENTION_UNAVAILABLE:',String(e)));
        owned=await tabsUpdate(staging.id,{url:requested,active:true});
      } catch(e) {
        await disarmReaderFilter(staging.id).catch(()=>{});
        await call(chrome.tabs,'remove',staging.id).catch(()=>{});
        throw e;
      }
    } else {
      console.warn('READER_REQUEST_FILTER_UNAVAILABLE: browser has no session-rule API');
      owned=wake ? await tabsUpdate(wake.id,{url:requested,active:true}) :
        await call(chrome.tabs,'create',{url:requested,active:true});
    }
    if(managed && managed.id!==owned.id) {
      try {await releaseOwnedReader({tabId:managed.id,managedSite:site,managedNonce:saved.comicBridgeManagedNonce||''},false);}
      catch(e) {console.warn('COMIC_BRIDGE_STALE_READER_RELEASE:',String(e));}
    }
    await storageSet({comicBridgeManagedTabId:owned.id,comicBridgeManagedSite:site,comicBridgeManagedNonce:nonce});
    if(wake) console.info('COMIC_BRIDGE_WAKE_TAB_REUSED tab_id='+owned.id);
    return owned;
  }
  // No startup URL: retain the original manual-only fallback for legacy
  // callers. An automatic current release always supplies startup_url.
  if(!candidates.length) return null;
  const preferred=await storageGet(['selectedTabId']).catch(()=>({}));
  return candidates.find(t=>t.id===preferred.selectedTabId) ||
         candidates.find(t=>t.active) || candidates[0];
}
async function cleanupDisconnectedWakeTabs() {
  if(state || polling || !chrome.tabs?.query || !chrome.tabs?.remove) return;
  const all=await checkedIO(call(chrome.tabs,'query',{}),'list disconnected wake tabs',5000);
  const now=Date.now(), next=new Map();
  for(const t of all.filter(isArchiverWakeTab)) {
    const old=orphanWakeTabs.get(t.id);
    if(old?.url===t.url && now-old.since>=2500) {
      const current=await tabsGet(t.id);
      if(isArchiverWakeTab(current) && current.url===t.url) {
        // Removing an owned last tab also closes its empty Chrome window.
        // Never close an ordinary blank, new-tab page, or personal window.
        await checkedIO(call(chrome.tabs,'remove',t.id),'close disconnected wake tab',5000);
        console.info('COMIC_BRIDGE_ORPHAN_WAKE_CLOSED tab_id='+t.id);
        continue;
      }
    }
    next.set(t.id,old?.url===t.url?old:{url:t.url,since:now});
  }
  orphanWakeTabs=next;
}
// Explicit user-authorized retry cleanup, separate from reader ownership.
// Never run this on ordinary idle Chrome or close a blank tab in a mixed window.
function blankOnlyWindow(w) {
  const blank=t=>!t.pinned && t.status==='complete' && !t.pendingUrl &&
    /^(?:about:blank(?:#comicarchiver-[a-f0-9]{32})?|about:newtab|chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?|edge:\/\/newtab\/?)$/.test(t.url||'');
  return !!w && !w.incognito && ['normal','popup'].includes(w.type) &&
    Array.isArray(w.tabs) && w.tabs.length>0 && w.tabs.every(blank);
}
async function closeEmptyBrowserWindows() {
  if(!chrome.windows?.getAll || !chrome.windows?.get || !chrome.windows?.remove)
    throw Error('Browser window cleanup API unavailable');
  const list=()=>checkedIO(call(chrome.windows,'getAll',{populate:true,windowTypes:['normal','popup']}),'list browser windows',5000);
  const initial=await list();
  let closed=0;
  for(const w of initial.filter(blankOnlyWindow)) {
    try {
      const now=await checkedIO(call(chrome.windows,'get',w.id,{populate:true}),'recheck blank browser window',3000);
      if(!blankOnlyWindow(now) || now.tabs.length!==w.tabs.length ||
          now.tabs.some(t=>!w.tabs.some(old=>old.id===t.id && old.url===t.url))) continue;
      await checkedIO(call(chrome.windows,'remove',w.id),'close blank browser window',5000);
      closed++;
    } catch(e) {console.warn('COMIC_BRIDGE_EMPTY_WINDOW_CLEANUP:',String(e));}
  }
  const remaining=(await list()).filter(blankOnlyWindow).length;
  return {closed,remaining};
}
async function autoConnect() {
  if(autoConnecting || polling || state) return;
  autoConnecting=true;
  try {
    const saved=await storageGet(['lastPort']).catch(()=>({}));
    const port=Number(saved.lastPort)||AUTO_PORT;
    if(!Number.isInteger(port)||port<1024||port>65535) return;
    let resp;
    try {
      resp=await fetch('http://127.0.0.1:'+port+'/bootstrap',
        {cache:'no-store',headers:{Accept:'application/json',
          'X-Comic-Bridge-Bootstrap':'1',
          'X-Comic-Bridge-Client':chrome.runtime.id}});
    } catch(error) {
      // Only transport failure (not HTTP rejection) is evidence of no listener.
      await cleanupDisconnectedWakeTabs().catch(e=>console.warn('COMIC_BRIDGE_ORPHAN_WAKE:',String(e)));
      if(orphanWakeTabs.size) setTimeout(()=>autoConnect(),3000);
      throw error;
    }
    orphanWakeTabs.clear();
    const config=await resp.json().catch(()=>({}));
    if(!resp.ok) throw Error('Local bridge bootstrap HTTP '+resp.status+
      ': '+String(config.error||'unknown server rejection'));

    if(config.protocol==='cleanup-empty-windows-1') {
      // Cleanup-only bootstraps never create a tab or enter the reader work loop.
      if(config.port!==port || !/^[A-Za-z0-9_-]{20,100}$/.test(config.token) ||
          !sourceMatches(config.cleanup_source_url)) throw Error('Unexpected retry cleanup configuration');
      const receipt=await closeEmptyBrowserWindows();
      const ack=await fetch('http://127.0.0.1:'+port+'/retry-window-cleanup',{
        method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',
          'X-Comic-Bridge-Token':config.token,'X-Comic-Bridge-Client':chrome.runtime.id},
        body:JSON.stringify(receipt)});
      if(!ack.ok) throw Error('Retry window cleanup receipt rejected');
      return;
    }
    if(config.protocol!=='visual-transfer-2'||!Number.isInteger(config.port)||
       !/^[A-Za-z0-9_-]{20,100}$/.test(config.token)) throw Error('Unexpected local bridge protocol');
    // Run-scoped reload once BEFORE tab matching and pairing. This reloads
    // unpacked script changes and provider-specific manifest permissions, even
    // when Chrome kept an old MV3 worker alive after files were edited. The
    // nonce is not a credential; the actual bridge token is still required.
    // Persist BEFORE reloading, otherwise Chrome could restart in a loop.
    if(config.startup_nonce) {
      if(!/^[a-f0-9]{32}$/i.test(config.startup_nonce))
        throw Error('Invalid local startup refresh nonce');
      const previous=await storageGet(['comicBridgeRefreshedStartupNonce','comicBridgeRetiredStartupNonce']);
      if(previous.comicBridgeRetiredStartupNonce===config.startup_nonce) return;
      if(previous.comicBridgeRefreshedStartupNonce!==config.startup_nonce) {
        if(typeof chrome.runtime.reload!=='function')
          throw Error('This browser does not support updating the unpacked extension automatically');
        await storageSet({comicBridgeRefreshedStartupNonce:config.startup_nonce});
        console.info('COMIC_BRIDGE_STARTUP_REFRESH: reloading installed extension for this run');
        chrome.runtime.reload();
        return;
      }
    }
    const tab=await pickComicTab(config.site,config.startup_url,config.startup_nonce||'');
    if(!tab) { lastError='No authorized comic tab or startup URL available';return;}
    state={tabId:tab.id,port:config.port,token:config.token,
      managedSite:config.startup_url?config.site:null,managedNonce:config.startup_nonce||''};
    try {
      // No debugger requirement: pixel capture is available in normal Chrome.
      // tabs.update may return the OLD document before the resume URL commits.
      // Use the trusted bootstrap URL for document readiness and first /hello;
      // otherwise a previous prologue can incorrectly claim this Python run.
      const expectedResumeUrl=trustedStartupUrl(config.site,config.startup_url);
      await waitContent(20000,expectedResumeUrl || tab.url);
      const readyTab=await tabInfo();
      await cleanupArchiverTabs(readyTab.id,readyTab.url);
      if(expectedResumeUrl && canonicalPage(readyTab.url)!==canonicalPage(expectedResumeUrl))
        throw Error('BROWSER_RESUME_TARGET_NOT_READY: managed tab is not at the requested unfinished chapter');
      await api('/hello',{url:readyTab.url,
        bridge_protocol:'visual-transfer-2',capabilities:['probe','image','content-v2'],
        startup_refresh_revision:1,tab_ownership:'extension-managed',tab_id:state.tabId,
        tab_title:String((await tabInfo()).title||'').slice(0,200)});
      await storageSet({lastPort:port,selectedTabId:tab.id}).catch(()=>{});
      lastError='';
      workLoop();
    } catch(error) {
      try {await releaseOwnedReader(state,false);} catch(e) {console.warn('COMIC_BRIDGE_PAIR_RELEASE:',String(e));}
      state=null;throw error;
    }
  } catch(error) {
    lastError=String(error);
  } finally {autoConnecting=false;}
}
// Manifest V3 workers may be suspended; alarms wake them even when no popup
// is open. Restarted Python processes issue a new bootstrap token automatically.
if(chrome.alarms?.create) {
  try {chrome.alarms.create('comic-bridge-autoconnect',{periodInMinutes:0.5});} catch {}
  chrome.alarms.onAlarm?.addListener(alarm => {
    if(alarm.name==='comic-bridge-autoconnect') autoConnect();
  });
}
chrome.runtime.onStartup?.addListener(()=>autoConnect());
chrome.runtime.onInstalled?.addListener(()=>autoConnect());
chrome.tabs.onActivated?.addListener(()=>autoConnect());
chrome.tabs.onCreated?.addListener(()=>autoConnect());
chrome.tabs.onUpdated?.addListener((_tabId,changeInfo)=>{
  if(changeInfo?.url && !sourceMatches(changeInfo.url) && !/^about:blank(?:#|$)/.test(changeInfo.url))
    disarmReaderFilter(_tabId).catch(e=>console.warn('READER_REQUEST_FILTER_CLEANUP:',String(e)));
  if(changeInfo?.url || changeInfo?.status==='complete') {
    autoConnect();
    // A wake tab can arrive AFTER an already-running extension paired. Close
    // only the uniquely tagged auxiliary, even if it appeared in a new window.
    const session=state;
    if(session?.managedSite && polling && !autoConnecting && _tabId!==session.tabId) {
      (async()=>{const tab=await tabsGet(_tabId);
        if(state===session && isArchiverWakeTab(tab) &&
          tab.url==='about:blank#comicarchiver-'+session.managedNonce) await checkedIO(call(chrome.tabs,'remove',_tabId),'close late wake tab',5000);
      })().catch(()=>{});
    }
  }
});
setTimeout(()=>autoConnect(),200);
// The Python RPC may run for an arbitrarily long healthy image/chapter job.
// Heartbeats allow it to distinguish real browser work from a dead MV3 worker.
if (typeof setInterval === 'function') setInterval(() => {
  if (!state || !polling) return;
  api('/heartbeat', {active:true}).catch(() => {});
}, 5000);

async function workLoop() {
  if (polling || !state) return;
  polling=true;
  try {
    await api('/hello',{url:(await tabInfo()).url,bridge_protocol:'visual-transfer-2',capabilities:['probe','image','content-v2'],
        startup_refresh_revision:1,tab_ownership:'extension-managed',tab_id:state.tabId,
        tab_title:String((await tabInfo()).title||'').slice(0,200)});
    while (state) {
      const command=(await checkedIO(api('/next'), 'poll local Python bridge')).command;
      if (!command) {
        // Chrome MV3 service workers suspend while idle. Refresh the extension
        // API activity timer during long archive runs.
        if (chrome.runtime.getPlatformInfo) {
          try {await call(chrome.runtime, 'getPlatformInfo');} catch {}
        }
        await sleep(700);continue;
      }
      let response;
      try {
        if(command.action==='navigate' && command.payload?.reuse_current!==true) {
          dialogNavigationInFlight=true;
          handledNavigationDialogs=0;
          // Best-effort: the existing debugger also observes JS dialogs.
          try {if(state.managedSite)await armReaderInlineFilter(state.tabId);else await attachSelectedTab();}
          catch(e) {console.debug('Managed tab JS dialog monitor unavailable:',String(e));}
        }
        response={id:command.id,ok:true,data:await execute(command)};
      } catch(e) {response={id:command.id,ok:false,error:String(e)};}
      finally {if(command.action==='navigate')dialogNavigationInFlight=false;}
      await checkedIO(api('/result',response), 'deliver local Python result');
      if(command.action==='release_managed_reader') break;
    }
  } catch(e) {
    lastError=String(e);
    if (state) console.warn('Comic Bridge:',lastError);
  } finally {
    // Keep polling locked until old session cleanup finishes. On a hard Python
    // exit there is no cleanup RPC, so the extension owns this fallback.
    try {await releaseOwnedReader(state,false);} catch(e) {console.warn('COMIC_BRIDGE_DISCONNECT_RELEASE:',String(e));}
    polling=false;
    // Python may restart with a new per-run token. Never retry the stale one.
    state=null;
    setTimeout(()=>autoConnect(), 2500);
  }
}
chrome.runtime.onMessage.addListener((m,_sender,respond) => {
  if(m?.type==='AUTO_CONNECT') {
    (async()=>{
      if(m.tabId) {
        const tab=await tabsGet(m.tabId);
        if(!sourceMatches(tab.url)) throw Error('Select a supported comic chapter');
        await storageSet({selectedTabId:m.tabId});
        if(state && state.tabId!==m.tabId) state=null;
      }
      await autoConnect();
      return {ok:!!state,connected:!!state,error:lastError};
    })().then(respond,e=>respond({ok:false,error:String(e)}));
    return true;
  }
  if(m?.type==='STATUS') {
    respond({connected:!!state,polling,tabId:state?.tabId||null,
      error:lastError,bridgeProtocol:'visual-transfer-2',
      extensionVersion:chrome.runtime.getManifest().version,
      capture:captureDiagnostics()});
  }
});
