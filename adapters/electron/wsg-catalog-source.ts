import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import { exactWsgVariant, resolveWsgAlias, verifyWsgReference, type WsgAircraftMatch } from '../../core/wsg-reference';
import { parseWsgCatalog, type WsgCatalog } from '../../core/wsg-catalog';

export const WSG_PUBLIC_CATALOG = 'https://wesimglide.org/api/flap-happy/catalog-v2.json';
const LIMIT = 262144;

/** Fixed anonymous public endpoint. No account, cookies, tokens, or user data. */
export async function loadPublishedWsgCatalog(fetcher: typeof fetch = fetch): Promise<WsgCatalog> {
  return parseWsgCatalog(await publicJson(WSG_PUBLIC_CATALOG, fetcher));
}

/** Manual selection uses an exact canonical catalog key, never a guessed alias. */
export async function loadPublishedWsgVariant(key:string,fetcher:typeof fetch=fetch):Promise<WsgAircraftMatch|null>{
  if(typeof key!=='string'||!key||key.length>100)return null;
  const catalog=await loadPublishedWsgCatalog(fetcher);
  const profile=catalog.profiles.find(p=>p.variantKey===key);
  if(!profile)return null;
  const reference=await publicJson('https://wesimglide.org/api/GetGliderReference.php?'+new URLSearchParams({type:key}),fetcher);
  return verifyWsgReference(key,reference,profile);
}

async function publicJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { method: 'GET', credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok || !(response.headers.get('content-type') || '').toLowerCase().startsWith('application/json') || !response.body) throw new Error('Published WSG catalog unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > LIMIT) { await reader.cancel(); throw new Error('Published WSG catalog is too large'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

/** Resolve only exact, independently confirmed WSG variants. No title guesses. */
export async function matchPublishedWsgAircraft(container: string | null, span: number | null, fetcher: typeof fetch = fetch): Promise<WsgAircraftMatch | null> {
  if(typeof container!=='string'||!/^[a-zA-Z0-9_-]{1,150}$/.test(container)||container.split(/[_-]/).length<2||typeof span!=='number'||!isFinite(span)||span<5||span>40)return null;
  const root = 'https://wesimglide.org/api/';
  const rules = parseRules(await publicJson(root + 'GetGliderRules.php', fetcher));
  const exact=resolveWsgAlias(container,span,rules);if(!exact)return null;
  const {alias,key}=exact;
  const [catalog, reference] = await Promise.all([
    loadPublishedWsgCatalog(fetcher),
    publicJson(root + 'GetGliderReference.php?' + new URLSearchParams({ type: alias, wingMeters: String(span) }), fetcher),
  ]);
  const profile = catalog.profiles.find(p => p.variantKey.toLowerCase() === key.toLowerCase()) ?? null;
  return verifyWsgReference(key, reference, profile);
}

function parseRules(raw:unknown):unknown {
  const r=raw as {ok?:unknown;rules?:unknown[];gliders?:unknown[]};
  const nonempty=(v:unknown):boolean=>typeof v==='string'&&v.trim().length>0;
  if(!r||r.ok!==true||!Array.isArray(r.rules)||!Array.isArray(r.gliders)||
     !r.rules.every(row=>{const x=row as {RuleType?:unknown;Pattern?:unknown;GliderKey?:unknown};return !!x&&nonempty(x.RuleType)&&nonempty(x.Pattern)&&nonempty(x.GliderKey);})||
     !r.gliders.every(row=>!!row&&nonempty((row as {GliderKey?:unknown}).GliderKey)))throw Error('Invalid WSG public rules');
  return raw;
}
/** Anonymous public-only cache. Each payload is validated before replacement
 * and again before use; an outage or malformed response retains the last good
 * data. The cache contains no local aircraft paths, profile overrides or account data. */
export class CachedWsgSource{
 private pending=new Map<string,Promise<unknown>>();
 private memory=new Map<string,unknown>();
 private catalogListener:((catalog:WsgCatalog)=>void)|null=null;
 private publishedRevision:number|null=null;
 constructor(private root:string,private fetcher:typeof fetch=fetch){}
 private get<T>(url:string,decode:(raw:unknown)=>T,refresh=false):Promise<T>{
  if(!refresh&&this.memory.has(url)){try{return Promise.resolve(decode(this.memory.get(url)));}catch{this.memory.delete(url);}}
  const existing=this.pending.get(url);
  if(existing)return existing.then(decode);
  const pending=this.getRaw(url,decode).then(raw=>{this.memory.set(url,raw);return raw;}).finally(()=>{if(this.pending.get(url)===pending)this.pending.delete(url);});
  this.pending.set(url,pending);
  return pending.then(decode);
 }
 private cacheFile(url:string):string { return join(this.root,createHash('sha256').update(url).digest('hex')+'.json'); }
 private async readCached<T>(url:string,decode:(raw:unknown)=>T):Promise<unknown>{
  const text=await readFile(this.cacheFile(url),'utf8');
  if(Buffer.byteLength(text)>LIMIT)throw Error('Oversized cache');
  const raw=JSON.parse(text);decode(raw);return raw;
 }
 private async getRaw<T>(url:string,decode:(raw:unknown)=>T):Promise<unknown>{
  const file=this.cacheFile(url);
  try{
   const raw=await publicJson(url,this.fetcher);decode(raw);
   try{await mkdir(this.root,{recursive:true});const temp=file+'.tmp';await writeFile(temp,JSON.stringify(raw),'utf8');await rename(temp,file);}catch{/* cache failure must not break valid online data */}
   return raw;
  }catch(error){
   try{return await this.readCached(url,decode);}catch{throw error;}
  }
 }
 private publishCatalog(catalog:WsgCatalog):void{
  if(!this.catalogListener||this.publishedRevision===catalog.revision)return;
  this.publishedRevision=catalog.revision;
  this.catalogListener(catalog);
 }
 catalog=async():Promise<WsgCatalog>=>{
  const catalog=await this.get(WSG_PUBLIC_CATALOG,parseWsgCatalog);
  this.publishCatalog(catalog);
  return catalog;
 };
 /** Local read only: resolves immediately without waiting for remote HTTP. */
 cachedCatalog=async():Promise<WsgCatalog|null>=>{
  try{return parseWsgCatalog(await this.readCached(WSG_PUBLIC_CATALOG,parseWsgCatalog));}catch{return null;}
 };
 /** A main-process owner can publish the last valid cache first and refresh
  * asynchronously. No selection or user profile writes occur here. */
 async startCatalog(onCatalog:(catalog:WsgCatalog)=>void):Promise<void>{
  this.catalogListener=onCatalog;
  try{
   const initial=this.memory.get(WSG_PUBLIC_CATALOG)??await this.readCached(WSG_PUBLIC_CATALOG,parseWsgCatalog);
   const raw=this.memory.get(WSG_PUBLIC_CATALOG)??initial;
   const cached=parseWsgCatalog(raw);
   this.memory.set(WSG_PUBLIC_CATALOG,raw);
   this.publishCatalog(cached);
  }catch{/* no valid cache */}
  // Keep the listener for later successful catalog() calls, including
  // automatic aircraft lookup retries after a completely offline startup.
  try{this.publishCatalog(await this.get(WSG_PUBLIC_CATALOG,parseWsgCatalog,true));}catch{/* keep local profiles available */}
 }
 private async reference(key:string,profile:WsgCatalog['profiles'][number]|null,type=key,span?:number):Promise<WsgAircraftMatch|null>{
  const qs=new URLSearchParams({type});if(span!==undefined)qs.set('wingMeters',String(span));
  const decode=(raw:unknown)=>{const match=verifyWsgReference(key,raw,profile);if(!match)throw Error('WSG reference failed exact mapping validation');return match;};
  return this.get('https://wesimglide.org/api/GetGliderReference.php?'+qs,decode);
 }
 variant=async(key:string):Promise<WsgAircraftMatch|null>=>{
  if(typeof key!=='string'||!key||key.length>100)return null;
  const catalog=await this.catalog();
  const profile=catalog.profiles.find(p=>p.variantKey===key);
  if(!profile)return null;
  // Some canonical identifiers resolve to another add-on via the public
  // reference API. Try only an exact, unambiguous published alias for this key.
  try{return await this.reference(key,profile);}catch(error){
    try{
      const rules=await this.rules() as {rules:Array<{RuleType:string;Pattern:string;GliderKey:string}>};
      const candidates=rules.rules.filter(r=>r.GliderKey===key&&(r.RuleType==='EXACT'||r.RuleType==='REGEX'&&/^\^[a-zA-Z0-9_-]+\$?$/.test(r.Pattern)))
        .map(r=>r.RuleType==='REGEX'?r.Pattern.slice(1).replace(/\$$/,''):r.Pattern)
        .filter(alias=>exactWsgVariant(alias,rules)===key);
      // A literal alias ending in a declared span is especially useful.
      candidates.sort((a,b)=>Number(/[_-]\d+m$/i.test(b))-Number(/[_-]\d+m$/i.test(a)));
      if(candidates.length){
        const alias=candidates[0],span=Number(/[_-](\d+)m$/i.exec(alias)?.[1]);
        return await this.reference(key,profile,alias,isFinite(span)&&span>0?span:undefined);
      }
    }catch(aliasError){
      if(aliasError instanceof Error&&aliasError.message==='WSG reference failed exact mapping validation')return null;
    }
    if(error instanceof Error&&error.message==='WSG reference failed exact mapping validation')return null;
    // An unavailable reference cannot fabricate TAS or IAS limits. The exact
    // cached catalog still supports the manually chosen, fully mapped profile.
    return {variantKey:key,displayName:key,profile,visualVneTasKph:null};
  }
 };
 private rules=()=>this.get('https://wesimglide.org/api/GetGliderRules.php',parseRules);
 aircraft=async(container:string|null,span:number|null):Promise<WsgAircraftMatch|null>=>{
  if(typeof container!=='string'||!/^[a-zA-Z0-9_-]{1,150}$/.test(container)||typeof span!=='number'||!isFinite(span)||span<5||span>40)return null;
  const rules=await this.rules();
  const exact=resolveWsgAlias(container,span,rules);if(!exact)return null;
  const catalog=await this.catalog();
  const profile=catalog.profiles.find(p=>p.variantKey.toLowerCase()===exact.key.toLowerCase())??null;
  return this.reference(exact.key,profile,exact.alias,span);
 };
}
