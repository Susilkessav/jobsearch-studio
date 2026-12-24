import {lookup} from 'node:dns';
import {isIP} from 'node:net';
import {Agent, fetch} from 'undici';
import {checkSite, deferSite} from './poll.ts';
export function publicAddress(address:string):boolean {
  if(isIP(address)===4){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19)||a===192&&b===0);}
  // Permit only globally routed IPv6 unicast; mapped IPv4 and link-local are rejected.
  return isIP(address)===6&&/^[23][0-9a-f]{3}:/i.test(address)&&!/^2001:(?:db8|0):/i.test(address);
}
export function httpUrl(input:string) {
  const u=new URL(input);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port&&!['80','443'].includes(u.port))throw new Error('Use a public HTTP(S) URL without credentials or custom ports.');
  if(u.hostname==='localhost'||isIP(u.hostname.replace(/[\[\]]/g,''))&&!publicAddress(u.hostname.replace(/[\[\]]/g,'')))throw new Error('Private network destinations are not allowed.');
  return u;
}
const dispatcher=new Agent({connect:{lookup:(hostname,options,callback)=>{
  lookup(hostname,{all:true},(err,addresses)=>{
    if(err)return callback(err,'',4);
    if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))return callback(new Error('Destination resolves to a private or reserved network.'),'',4);
    if((options as {all?:boolean}).all) (callback as Function)(null,addresses);
    else callback(null,addresses[0].address,addresses[0].family);
  });
}}});
// headers: conditional-request validators (If-None-Match, If-Modified-Since) from poll.ts. A 304 comes back as status 304
// with an empty body, and every answer carries the source's ETag and Last-Modified for next time.
// post: a JSON body sent with POST (Workday's career-site search is a POST); redirects then fall back to GET as browsers do.
export async function safeFetch(input:string, signal?:AbortSignal, limit=10*1024*1024, headers:Record<string,string>={}, post?:string):Promise<{body:string;url:string;status:number;etag?:string;lastModified?:string}> {
  let url=httpUrl(input);
  const timeout=AbortSignal.timeout(20_000);const combined=signal?AbortSignal.any([signal,timeout]):timeout;
  for(let n=0;n<=5;n++){
    checkSite(url.hostname);
    const res=await fetch(url,{dispatcher,signal:combined,redirect:'manual',...(post!==undefined&&n===0?{method:'POST',body:post}:{}),headers:{'User-Agent':'PersonalJobDiscovery/0.1','Accept':'application/json,text/html',...(post!==undefined&&n===0?{'Content-Type':'application/json'}:{}),...headers}});
    if([301,302,303,307,308].includes(res.status)){
      await res.body?.cancel();const destination=res.headers.get('location');if(!destination)throw new Error('Redirect has no destination.');url=httpUrl(new URL(destination,url).href);continue;
    }
    const validators={etag:res.headers.get('etag')||undefined,lastModified:res.headers.get('last-modified')||undefined};
    if(res.status===304){await res.body?.cancel();return {body:'',url:url.href,status:304,...validators};}
    if(!res.ok){await res.body?.cancel();const message=`Source returned HTTP ${res.status}${res.headers.get('retry-after')?`; retry after ${res.headers.get('retry-after')}`:''}.`;
      deferSite(url.hostname,message);throw new Error(message);}
    const chunks:Uint8Array[]=[];let size=0;
    if(res.body)for await(const chunk of res.body){size+=chunk.byteLength;if(size>limit){throw new Error(`Source exceeds the ${limit/1048576} MiB response limit.`);}chunks.push(chunk);}
    return {body:Buffer.concat(chunks).toString('utf8'),url:url.href,status:res.status,...validators};
  }
  throw new Error('Too many source redirects.');
}
// Ashby and Lever posting links: jobs.ashbyhq.com/<org>/<uuid>, jobs.lever.co/<org>/<uuid> (org lower-cased, as their APIs accept).
// An org name can have a space ("Bioscope%20AI"): it's decoded here and encoded again wherever it goes into a URL.
export function atsIdentity(input:string):{board:string;id:string;ats:'ashby'|'lever'|'smartrecruiters'}|null {
  try{const u=httpUrl(input);
    // SmartRecruiters: jobs.smartrecruiters.com/<Company>/<posting id>-<title>, keyed as its board's postings are, so the same
    // posting imported from a list or a hiring post is the board's job, not a second one (SBT Global, NielsenIQ).
    if(/^(jobs|careers)\.smartrecruiters\.com$/.test(u.hostname)){const m=u.pathname.match(/^\/([\w.-]{1,100})\/(\d{6,20})(?:-[^/]*)?\/?$/);return m?{board:m[1].toLowerCase(),id:m[2],ats:'smartrecruiters'}:null;}
    const ats=u.hostname==='jobs.ashbyhq.com'?'ashby':u.hostname==='jobs.lever.co'?'lever':null;if(!ats)return null;
    const m=u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})(?:\/(?:application|apply))?\/?$/i);const board=m&&decodeURIComponent(m[1]);return m&&/^[\w .&'-]{1,100}$/.test(board!)?{board:board!.toLowerCase(),id:m[2].toLowerCase(),ats}:null;
  }catch{return null;}
}
export function greenhouseIdentity(input:string):{board:string;id:string}|null {
  try{const u=httpUrl(input);if(!['boards.greenhouse.io','job-boards.greenhouse.io','boards.eu.greenhouse.io','job-boards.eu.greenhouse.io'].includes(u.hostname))return null;
    const m=u.pathname.match(/^\/([a-zA-Z0-9_-]+)\/jobs\/(\d+)\/?$/);return m?{board:m[1],id:m[2]}:null;
  }catch{return null;}
}
