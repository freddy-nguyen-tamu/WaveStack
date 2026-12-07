// Server-only repository administration. Never return the installation-wide token.
import {providerFetch,retryAfter} from './provider_retry.mjs';
const NAME=/^(?:open-reader-tan(?:-browser-vol-\d{3,16})?|or-tan-[a-f0-9]{64}-[1-9]\d{0,15}|or-(?:tier|course|tribute)-[a-f0-9]{32,64}-[1-9]\d{0,15})$/, DESCRIPTION='Private Open Reader Tan archive';
const ready=new Map(),pending=new Map();
function error(message,status=503,headers={}){return Object.assign(new Error(message),{status,headers});}
async function checked(r){if(r.ok)return r;const msg=await r.text();if(r.status===429||r.status===403&&(r.headers.has('Retry-After')||r.headers.get('X-RateLimit-Remaining')==='0'||/secondary rate limit|abuse detection|rate limit exceeded/i.test(msg)))throw error('GitHub repository provisioning cooldown',429,{'Retry-After':String(retryAfter(r))});throw error('GitHub repository provisioning HTTP '+r.status+'; verify GitHub App Administration: write and repository access');}
function validate(info,owner,repo){if(info.private!==true||info.archived||info.name!==repo||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||info.description!==DESCRIPTION||!Number.isSafeInteger(info.id)||!info.default_branch)throw error('Unexpected Tan repository identity; refusing access');return info;}
async function provision(env,deps,repo,create){const owner=String(env.GITHUB_OWNER||'');if(!NAME.test(repo)||!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!deps.githubConfigured(env))throw error('Invalid Tan repository configuration');const key=owner+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID+':'+repo;
 const cached=ready.get(key);if(cached&&cached.until>Date.now())return cached.info;
 // Fresh installation token on creation, then fresh token to access newly added repo.
 let token=await deps.mintGithubToken(env,{});const headers=()=>({Authorization:'Bearer '+token.token,Accept:'application/vnd.github+json','Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'open-reader-tan'});const url=`https://api.github.com/repos/${owner}/${repo}`;
 let r=await (deps.providerFetch||providerFetch)(url,{headers:headers()});if(r.status===404){if(!create)return null;
  let result;try{result=await (deps.providerFetch||providerFetch)('https://api.github.com/user/repos',{method:'POST',headers:headers(),body:JSON.stringify({name:repo,private:true,auto_init:true,description:DESCRIPTION,has_issues:false,has_projects:false,has_wiki:false})});}catch(e){/* ambiguous write: check remote state before allowing retry */}
  if(result&&![201,422,408,500,502,503,504].includes(result.status))await checked(result);
  token=await deps.mintGithubToken(env,{});r=await (deps.providerFetch||providerFetch)(url,{headers:headers()});if(r.status===404)throw error('Tan repository not visible after creation attempt; retry upload after checking GitHub App access');
 }
 const info=validate(await (await checked(r)).json(),owner,repo);if(ready.size>=128)ready.delete(ready.keys().next().value);ready.set(key,{info,until:Date.now()+60000});return info;
}
export async function ensureTanRepo(env,deps,repo,create=false){const key=String(env.GITHUB_OWNER)+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID+':'+repo+':'+create;if(pending.has(key))return pending.get(key);const p=provision(env,deps,repo,create);pending.set(key,p);try{return await p;}finally{pending.delete(key);}}
