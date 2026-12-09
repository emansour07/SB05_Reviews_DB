// Autodesk Reviews integration. All provider calls and credentials remain server-side.
import './date-rules.js';
import {enrichRoundReviews,syncRoundHistorySource,requestRoundExtraction} from './round-history.mjs';
export const FORMA_PROJECT='3a53d588-cf1e-451a-8083-4febcfb07486';
const FROOT='sb05/forma/', API='https://developer.api.autodesk.com', PERIOD=300000;
const fj=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store',...headers}});
const txt=v=>typeof v==='string'?v.trim():v==null?'':String(v);
const epoch=v=>{if(!v)return null;const n=Date.parse(v);if(!Number.isFinite(n))throw Error('Invalid Autodesk date.');return n;};
const enc=new TextEncoder();
function configured(env){return ['APS_CLIENT_ID','APS_CLIENT_SECRET','APS_CALLBACK_URL','APS_TOKEN_KEY'].every(k=>!!env[k]);}
async function readF(env,key){const o=await env.BUCKET.get(FROOT+key);return o?{value:await o.json(),etag:o.etag}:null;}
async function putF(env,key,value,etag){return env.BUCKET.put(FROOT+key,JSON.stringify(value),etag?{onlyIf:{etagMatches:etag}}:{});}
async function aes(env){const raw=Uint8Array.from(atob(env.APS_TOKEN_KEY),c=>c.charCodeAt(0));if(raw.length!==32)throw Error('Invalid token encryption key.');return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);}
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
async function seal(env,value){const iv=crypto.getRandomValues(new Uint8Array(12)),body=await crypto.subtle.encrypt({name:'AES-GCM',iv},await aes(env),enc.encode(JSON.stringify(value)));return {iv:b64(iv),body:b64(body)};}
async function unseal(env,value){const from=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:from(value.iv)},await aes(env),from(value.body))));}
async function hash(s){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)))].map(v=>v.toString(16).padStart(2,'0')).join('');}
async function tokenRequest(env,body){
 const r=await fetch(API+'/authentication/v2/token',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(20000),headers:{Authorization:'Basic '+btoa(env.APS_CLIENT_ID+':'+env.APS_CLIENT_SECRET),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
 if(!r.ok)throw Error('Autodesk authorization failed. Reconnect Autodesk or check the application settings.');
 const t=await r.json();if(!t.access_token||!t.refresh_token||!Number.isFinite(t.expires_in))throw Error('Invalid Autodesk token response.');
 return {...t,expiresAt:Date.now()+t.expires_in*1000};
}
async function accessToken(env){const saved=await readF(env,'tokens');if(!saved)throw Error('Autodesk is not connected.');let t=await unseal(env,saved.value);if(t.expiresAt<Date.now()+120000){t=await tokenRequest(env,{grant_type:'refresh_token',refresh_token:t.refresh_token});if(!await putF(env,'tokens',await seal(env,t),saved.etag))throw Error('Connection changed. Retry synchronization.');}return t.access_token;}
async function getAPS(path,token){
 const r=await fetch(API+path,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(20000)});
 if(!r.ok){const e=new Error(r.status===429?'Autodesk request limit reached. The previous snapshot is retained.':r.status===403?'Autodesk denied project access. Ask the Account Admin to register the Client ID in Custom Integrations.':r.status===401?'Autodesk authorization expired. Reconnect Autodesk.':'Autodesk review retrieval failed. The previous snapshot is retained.');e.status=r.status;throw e;}
 return r.json();
}
export async function listAPS(path,token,read=getAPS){
 const rows=[],seen=new Set();let offset=0;
 for(let page=0;page<400;page++){
  const d=await read(path+(path.includes('?')?'&':'?')+'limit=50&offset='+offset,token);
  if(!Array.isArray(d.results))throw Error('Invalid Autodesk response.');
  for(const r of d.results){const id=r.id||r.urn;if(!id||seen.has(id))throw Error('Incomplete or duplicate Autodesk page.');seen.add(id);rows.push(r);}
  const total=d.pagination?.totalResults;
  if(total!=null&&(!Number.isInteger(total)||total<0))throw Error('Invalid Autodesk pagination.');
  offset+=d.results.length;
  if(total!=null&&offset===total)return rows;
  if(total!=null&&offset>total)throw Error('Autodesk records changed during synchronization. Retry.');
  if(d.results.length===0){if(total!=null&&offset<total)throw Error('Incomplete Autodesk page.');return rows;}
  if(total==null&&d.results.length<50&&!d.pagination?.nextUrl)return rows;
 }
 throw Error('Autodesk project exceeds the synchronization limit.');
}
function timedStep(r,w){const step=w.steps?.find(s=>s.id===r.currentStepId);return r.status==='OPEN'&&['REVIEWER','APPROVER'].includes(step?.type)&&Number.isInteger(step.duration)&&step.duration>=1&&step.duration<=99?step:null;}
function needsProgress(r,w){return !!timedStep(r,w)||w.steps.some(s=>s.type==='INITIATOR');}
export function currentRoundSubmitted(w,progress){
 if(!Array.isArray(progress))return null;
 const initiators=new Set(w.steps.filter(s=>s.type==='INITIATOR').map(s=>s.id));
 return globalThis.DateRules.latest(progress.filter(p=>p.status==='SUBMITTED'&&initiators.has(p.stepId)).map(p=>p.endTime));
}
export function reviewDeadline(r,w,progress){
 const D=globalThis.DateRules,sourceDue=epoch(r.currentStepDueDate),step=timedStep(r,w);
 const result={due:sourceDue,sourceDue,submitted:currentRoundSubmitted(w,progress),stepStarted:null,stepDuration:step?.duration??null,deadlineBasis:'autodesk'};
 if(!step||!Array.isArray(progress))return result;
 const index=w.steps.findIndex(s=>s.id===step.id),prior=w.steps[index-1];
 if(!prior)return result;
 // Group reviews contain one progress entry per participant (often without IDs).
 // Only SUBMITTED advances a step; claiming and voiding other participants do not.
 const submitted=progress.filter(p=>p.status==='SUBMITTED').map(p=>({...p,time:D.instant(p.endTime)})).filter(p=>p.time!==null);
 const roundStart=result.submitted;
 const start=D.latest(submitted.filter(p=>p.stepId===prior.id&&(roundStart===null||p.time>=roundStart)).map(p=>p.time));
 // A transition during retrieval, or a returned step without a fresh handover,
 // must not be calculated from an earlier pass through that step.
 if(start===null||submitted.some(p=>p.stepId===step.id&&p.time>=start))return result;
 let due=D.addWorkingDays(start,step.duration),basis='working-days';
 // Preserve an explicitly extended calendar deadline when it is later than the
 // working-day allowance. Small provider timestamp differences are not edits.
 if(step.dueDateType==='CALENDAR_DAY'&&sourceDue!==null&&sourceDue>start+step.duration*D.DAY+60000&&sourceDue>due){
  due=sourceDue;if(new Date(due+3*3600000).getUTCDay()===5)due+=D.DAY;basis='working-days-extended';
 }
 return {...result,due,stepStarted:start,deadlineBasis:basis};
}
export function mapFormaReview(r,w,versions,progress){
 if(!r.id||!r.sequenceId||!r.name||!r.status||!w.name||!Array.isArray(w.steps))throw Error('Invalid Autodesk review fields.');
 const step=w.steps.find(s=>s.id===r.currentStepId),next=r.nextActionBy||{},c=next.candidates||{};
 const people=[...(next.claimedBy||[]),...(c.users||[]),...(c.roles||[]),...(c.companies||[])].map(v=>txt(v.name)||txt(v.autodeskId)).filter(Boolean);
 const workflow=txt(w.name),s=workflow.toUpperCase();
 const discipline=/(?:^|_)ARC?(?:_|$)/.test(s)?'Architecture':/(?:^|_)STR?(?:_|$)/.test(s)?'Structure':/(?:^|_)(MECH?|MEC)(?:_|$)/.test(s)?'Mechanical':/(?:^|_)ELEC?(?:_|$)/.test(s)?'Electrical':/(?:^|_)CIV(?:_|$)/.test(s)?'Civil':workflow;
 return {id:String(r.sequenceId),autodeskId:r.id,round:'—',status:txt(r.status).toUpperCase(),name:txt(r.name),workflow,discipline,owner:[...new Set(people)].join(', '),initiator:txt(r.createdBy?.name),approver:txt(r.approvedBy?.name),...reviewDeadline(r,w,progress),workflowSteps:mapWorkflowSteps(r,w,progress),sourceUpdatedAt:epoch(r.updatedAt),stepType:step?.type||null,created:epoch(r.createdAt),finished:epoch(r.finishedAt),step:step?.name||(r.status==='CLOSED'?'Review closed':'Step not supplied'),steps:w.steps.length,progress:'',files:versions.map(f=>({name:txt(f.reviewContent?.name||f.name),path:'',version:txt(f.urn?.match(/[?&]version=(\d+)/)?.[1]),status:txt(f.approveStatus?.label),comments:'',description:''}))};
}
export function mapWorkflowSteps(r,w,progress){
 const current=w.steps.findIndex(s=>s.id===r.currentStepId),roundStart=currentRoundSubmitted(w,progress),returned=r.status==='OPEN'&&w.steps[current]?.type==='INITIATOR';
 return w.steps.map((s,index)=>{
  const events=returned?[]:(progress||[]).filter(p=>p.stepId===s.id&&p.status==='SUBMITTED'&&Number.isFinite(epoch(p.endTime))&&(roundStart===null||epoch(p.endTime)>=roundStart));
  const completedAt=globalThis.DateRules.latest(events.map(p=>p.endTime));
  const prior=w.steps[index-1],startedAt=returned||!prior?null:globalThis.DateRules.latest((progress||[]).filter(p=>p.stepId===prior.id&&p.status==='SUBMITTED'&&(roundStart===null||epoch(p.endTime)>=roundStart)).map(p=>p.endTime));
  let state='unavailable';
  if(current>=0){if(index<current)state='completed';else if(index===current)state=r.status==='OPEN'?'current':r.status==='CLOSED'?'completed':'unavailable';else state=r.status==='OPEN'?'waiting':r.status==='CLOSED'?'not-reached':'unavailable';}
  return {name:txt(s.name)||txt(s.type),type:s.type,state,startedAt:['completed','current'].includes(state)?startedAt:null,completedAt:state==='completed'?(completedAt??(index===current?epoch(r.finishedAt):null)):null,duration:Number.isInteger(s.duration)?s.duration:null};
 });
}
// Progress records have no unique ID and repeated participant entries are valid.
export function appendProgress(target,data){
 if(!Array.isArray(data.results))throw Error('Invalid Autodesk progress response.');
 target.push(...data.results.map(p=>({stepId:p.stepId,status:p.status,endTime:p.endTime})));
 const total=data.pagination?.totalResults;
 if(target.length>10000||total!=null&&(!Number.isInteger(total)||total<0||target.length>total))throw Error('Invalid Autodesk progress pagination.');
 const done=total!=null?target.length===total:data.results.length<50&&!data.pagination?.nextUrl;
 if(!done&&!data.results.length)throw Error('Incomplete Autodesk progress page.');
 return done;
}
async function reviewProgress(path,token){const rows=[];for(let page=0;page<200;page++){const data=await getAPS(path+'/progress?limit=50&offset='+rows.length,token);if(appendProgress(rows,data))return rows;}throw Error('Autodesk progress exceeds the synchronization limit.');}
async function lease(env,duration=600000){const old=await readF(env,'lease');if(old?.value.until>Date.now())return null;const id=crypto.randomUUID();const saved=await env.BUCKET.put(FROOT+'lease',JSON.stringify({id,until:Date.now()+duration}),{onlyIf:old?{etagMatches:old.etag}:new Headers({'If-None-Match':'*'})});return saved?{id,etag:saved.etag}:null;}
async function release(env,l){await putF(env,'lease',{id:l.id,until:0},l.etag);}
export async function syncForma(env,readSnapshot,validate,manual=false){
 if(env.FORMA_BATCHED==='true')return syncFormaBatched(env,readSnapshot,validate,manual);
 if(!configured(env)||!env.BUCKET)throw Error('Autodesk application setup is incomplete.');
 const l=await lease(env);if(!l)return {skipped:true,updating:true,reason:'An update is in progress.'};
 try{
  const state=(await readF(env,'status'))?.value||{};
  const nextAllowed=manual&&!state.error?(state.lastAttemptAt||0)+60000:state.nextAttemptAt||0;
  if(nextAllowed>Date.now())return {skipped:true,retryAfterMs:nextAllowed-Date.now(),reason:'Latest saved update loaded.'};
  await putF(env,'status',{...state,lastAttemptAt:Date.now(),nextAttemptAt:Date.now()+PERIOD});
  const before=await readSnapshot(env),token=await accessToken(env),base='/construction/reviews/v1/projects/'+FORMA_PROJECT;
  const raw=await listAPS(base+'/reviews?sort=sequenceId%20asc',token),reviews=[];let voidCount=0;
  const deadline=Date.now()+180000;
  for(const r of raw){if(Date.now()>deadline)throw Error('Synchronization time limit reached. The previous snapshot is retained.');if(/\bVOID(?:ED)?\b/i.test(r.status)){voidCount++;continue;}const path=base+'/reviews/'+encodeURIComponent(r.id);const w=await getAPS(path+'/workflow',token),files=await listAPS(path+'/versions',token),progress=needsProgress(r,w)?await reviewProgress(path,token):null;reviews.push(mapFormaReview(r,w,files,progress));}
  if(!reviews.length&&before.data.current.reviews.length)throw Error('Autodesk returned no non-void reviews. The previous snapshot is retained for verification.');
  const now=Date.now(),current=validate({schema:1,name:'Autodesk Forma · SB05 Reviews',project:FORMA_PROJECT,source:'forma',reportAt:now,loadedAt:now,reviews:await enrichRoundReviews(env,reviews,now,true),voidCount,uniqueCount:raw.length,warnings:['Forma returns the latest review round. Round number and document comments are not supplied by this connection. Archived reviews are excluded.']});
  const same=JSON.stringify(reviews)===JSON.stringify(before.data.current.reviews),value={revision:before.data.revision+1,current,previous:same?before.data.previous:before.data.current,updatedAt:now};
  const saved=await env.BUCKET.put('sb05/shared-snapshot-v2.json',JSON.stringify(value),{onlyIf:before.etag?{etagMatches:before.etag}:new Headers({'If-None-Match':'*'})});
  if(!saved)throw Error('The shared report changed during synchronization. Retry.');
  await putF(env,'status',{connected:true,lastSuccessAt:now,lastAttemptAt:now,nextAttemptAt:now+PERIOD,error:null});
  return {ok:true,reviewCount:reviews.length,lastSuccessAt:now};
 }catch(e){const old=(await readF(env,'status'))?.value||{};await putF(env,'status',{...old,error:e.message,lastAttemptAt:Date.now(),nextAttemptAt:Date.now()+(e.status===429?900000:PERIOD)});throw e;}finally{await release(env,l);}
}
// One invocation performs at most 20 provider reads. A staged job survives
// between viewer requests or minute ticks; only complete jobs are published.
function appendPage(target,data,max){
 if(!Array.isArray(data.results))throw Error('Invalid Autodesk response.');
 const seen=new Set(target.map(v=>v.id||v.urn));
 for(const value of data.results){const id=value.id||value.urn;if(!id||seen.has(id))throw Error('Incomplete or duplicate Autodesk page.');seen.add(id);target.push(value);}
 if(target.length>max)throw Error('Autodesk project exceeds the synchronization limit.');
 const total=data.pagination?.totalResults;
 if(total!=null&&(!Number.isInteger(total)||total<0||target.length>total))throw Error('Invalid Autodesk pagination.');
 const done=total!=null?target.length===total:data.results.length<50&&!data.pagination?.nextUrl;
 if(!done&&!data.results.length)throw Error('Incomplete Autodesk page.');
 return done;
}
async function syncFormaBatched(env,readSnapshot,validate,manual){
 if(!configured(env)||!env.BUCKET)throw Error('Autodesk application setup is incomplete.');
 const l=await lease(env,120000);if(!l)return {skipped:true,updating:true};
 let job;
 try{
  const state=(await readF(env,'status'))?.value||{};
  job=(await readF(env,'job'))?.value;
  // Restart an older deployment's staged job rather than publishing mixed rules.
  if(job?.timingSchema!==2)job=null;
  // Large projects need more than twenty minute ticks at the free-plan budget.
  if(job?.active&&Date.now()-job.startedAt>3600000)throw Error('The update expired. Retry synchronization.');
  if(job?.active&&job.retryAt>Date.now())return {updating:true,retryAfterMs:job.retryAt-Date.now()};
  if(!job?.active){
   const next=manual&&!state.error?(state.lastAttemptAt||0)+60000:state.nextAttemptAt||0;
   if(next>Date.now())return {skipped:true,retryAfterMs:next-Date.now()};
   const before=await readSnapshot(env),now=Date.now();
   job={active:true,timingSchema:2,startedAt:now,baseEtag:before.etag,raw:[],mapped:[],listDone:false,index:0,pending:null,voidCount:0};
   await putF(env,'status',{...state,lastAttemptAt:now,nextAttemptAt:now+PERIOD,error:null});
  }
  const token=await accessToken(env),base='/construction/reviews/v1/projects/'+FORMA_PROJECT;
  let reads=0;const deadline=Date.now()+40000;
  while(reads<20&&Date.now()<deadline){
   if(!job.listDone){
    const data=await getAPS(base+'/reviews?sort=sequenceId%20asc&limit=50&offset='+job.raw.length,token);reads++;
    job.listDone=appendPage(job.raw,data,20000);continue;
   }
   if(job.index===job.raw.length)break;
   const review=job.raw[job.index];
   if(/\bVOID(?:ED)?\b/i.test(review.status)){job.voidCount++;job.index++;continue;}
   const path=base+'/reviews/'+encodeURIComponent(review.id);
   if(!job.pending){job.pending={workflow:await getAPS(path+'/workflow',token),files:[],progress:[],progressDone:false};reads++;continue;}
   if(!job.pending.progressDone&&needsProgress(review,job.pending.workflow)){
    const data=await getAPS(path+'/progress?limit=50&offset='+job.pending.progress.length,token);reads++;
    job.pending.progressDone=appendProgress(job.pending.progress,data);continue;
   }
   const data=await getAPS(path+'/versions?limit=50&offset='+job.pending.files.length,token);reads++;
   if(appendPage(job.pending.files,data,10000)){
    job.mapped.push(mapFormaReview(review,job.pending.workflow,job.pending.files,job.pending.progress));job.index++;job.pending=null;
   }
  }
  job.retryAt=0;job.transientRetries=0;
  if(!job.listDone||job.index<job.raw.length){await putF(env,'job',job);return {updating:true,skipped:false,retryAfterMs:800};}
  const before=await readSnapshot(env);
  if(before.etag!==job.baseEtag)throw Error('The shared report changed during synchronization. Retry.');
  if(!job.mapped.length&&before.data.current.reviews.length)throw Error('Autodesk returned no non-void reviews. The previous report is retained.');
  const now=Date.now(),current=validate({schema:1,name:'Autodesk Forma · SB05 Reviews',project:FORMA_PROJECT,source:'forma',reportAt:now,loadedAt:now,reviews:await enrichRoundReviews(env,job.mapped,now,true),voidCount:job.voidCount,uniqueCount:job.raw.length,warnings:[]});
  const same=JSON.stringify(current.reviews)===JSON.stringify(before.data.current.reviews);
  const value={revision:before.data.revision+1,current,previous:same?before.data.previous:before.data.current,updatedAt:now};
  const saved=await env.BUCKET.put('sb05/shared-snapshot-v2.json',JSON.stringify(value),{onlyIf:before.etag?{etagMatches:before.etag}:new Headers({'If-None-Match':'*'})});
  if(!saved)throw Error('Another update was saved first. Retry synchronization.');
  await putF(env,'job',{active:false});
  await putF(env,'status',{connected:true,lastSuccessAt:now,lastAttemptAt:job.startedAt,nextAttemptAt:job.startedAt+PERIOD,error:null});
  return {ok:true,reviewCount:current.reviews.length,lastSuccessAt:now};
 }catch(e){
  // Keep the last successful batch when an upstream GET temporarily times out.
  // Invalid data, permissions and concurrent writes still fail atomically.
  const transient=e.name==='TimeoutError'||e.name==='AbortError'||[429,500,502,503,504].includes(e.status);
  if(job?.active&&transient&&(job.transientRetries||0)<3){
   job.transientRetries=(job.transientRetries||0)+1;
   job.retryAt=Date.now()+(e.status===429?60000:10000);
   await putF(env,'job',job);
   return {updating:true,skipped:false,retryAfterMs:job.retryAt-Date.now()};
  }
  await putF(env,'job',{active:false});
  const old=(await readF(env,'status'))?.value||{};
  await putF(env,'status',{...old,error:e.message,lastAttemptAt:Date.now(),nextAttemptAt:Date.now()+(e.status===429?900000:PERIOD)});throw e;
 }finally{await release(env,l);}
}
export async function formaRoutes(request,env,owner,readSnapshot,validate){
 const u=new URL(request.url),path=u.pathname;
 if(!path.startsWith('/api/forma/'))return null;
 if(path==='/api/forma/status'&&request.method==='GET'){
  const state=env.BUCKET?(await readF(env,'status'))?.value||{}:{};
  const job=env.BUCKET?(await readF(env,'job'))?.value:null;
  const lock=env.BUCKET?(await readF(env,'lease'))?.value:null;
  const tokens=env.BUCKET?!!await readF(env,'tokens'):false;
  const roundHistory=(await readF(env,'round-history-status'))?.value||null;
  const roundRequest=(await readF(env,'round-history-request'))?.value||null,roundAccess=!!(await readF(env,'round-history-access'))?.value?.canCreate;
  return fj({configured:configured(env),connected:tokens,roundRequest:roundAccess?roundRequest:{state:'reconnect-required'},roundHistory:roundHistory?{state:roundHistory.state,extractedAt:roundHistory.extractedAt||null,lastSuccessAt:roundHistory.lastSuccessAt||null,error:roundHistory.error||null}:null,projectId:FORMA_PROJECT,lastSuccessAt:state.lastSuccessAt||null,lastAttemptAt:state.lastAttemptAt||null,error:state.error||null,intervalMinutes:5,syncProgress:job?.active?{processed:job.index,total:job.listDone?job.raw.length:null,startedAt:job.startedAt,retryAt:job.retryAt||null,lockUntil:lock?.until||null,currentReview:job.raw[job.index]?.sequenceId||null,filesRead:job.pending?.files.length||0,progressRead:job.pending?.progress.length||0}:null,...(owner?{callbackUrl:u.origin+'/api/forma/callback',schedulerConfigured:!!env.SB05_SYNC_SECRET}: {})});
 }
 if(path==='/api/forma/refresh'&&request.method==='POST'){
  if(![u.origin,'https://emansour07.github.io'].includes(request.headers.get('Origin')))return fj({error:'Refresh is unavailable from this page.'},403);
  if(!configured(env)||!env.BUCKET||!await readF(env,'tokens'))return fj({skipped:true,available:false});
  try{let roundRequest=null;if(u.searchParams.get('history')==='1')roundRequest=await requestRoundRefresh(env);const result=await syncForma(env,readSnapshot,validate,true);return fj({roundRequest,ok:!!result.ok,skipped:!!result.skipped,updating:!!result.updating,lastSuccessAt:result.lastSuccessAt||null,retryAfterMs:result.retryAfterMs||0});}
  catch{return fj({error:'Unable to update right now. Your last saved reviews are still available.'},503);}
 }
 if(path==='/api/forma/sync'&&request.method==='POST'){
  const bearer=request.headers.get('Authorization')||'',service=!!env.SB05_SYNC_SECRET&&await hash(bearer)===await hash('Bearer '+env.SB05_SYNC_SECRET);
  if(!service&&(!owner||request.headers.get('Origin')!==u.origin))return fj({error:'Owner or scheduler authorization required.'},403);
  try{return fj(await syncForma(env,readSnapshot,validate));}catch(e){return fj({error:e.message},503);}
 }
 if(!owner)return fj({error:'Owner access required.'},403);
 if(!configured(env)||!env.BUCKET)return fj({error:'Autodesk application setup is incomplete. Configure the application credentials before connecting.'},503);
 if(env.APS_CALLBACK_URL!==u.origin+'/api/forma/callback')return fj({error:'The Autodesk callback URL does not match this site.'},503);
 if(path==='/api/forma/connect'&&request.method==='POST'){
  if(request.headers.get('Origin')!==u.origin)return fj({error:'Invalid request origin.'},403);
  const state=crypto.randomUUID()+crypto.randomUUID(),key='oauth/'+await hash(state);
  await putF(env,key,{owner:request.headers.get('oai-authenticated-user-id'),expires:Date.now()+600000,used:false,roundCreate:true});
  const params=new URLSearchParams({response_type:'code',client_id:env.APS_CLIENT_ID,redirect_uri:env.APS_CALLBACK_URL,scope:'data:read data:create',state});
  return fj({url:API+'/authentication/v2/authorize?'+params});
 }
 if(path==='/api/forma/callback'&&request.method==='GET'){
  const state=u.searchParams.get('state')||'';if(state.length>200||!state)return fj({error:'Invalid Autodesk sign-in state.'},400);
  const key='oauth/'+await hash(state),stored=await readF(env,key);
  if(!stored||stored.value.used||stored.value.expires<Date.now()||stored.value.owner!==request.headers.get('oai-authenticated-user-id'))return fj({error:'Autodesk sign-in expired. Start again from the dashboard.'},400);
  if(!await putF(env,key,{...stored.value,used:true},stored.etag))return fj({error:'Autodesk sign-in was already processed.'},400);
  if(u.searchParams.has('error'))return new Response(null,{status:303,headers:{Location:'/?forma=cancelled','Cache-Control':'no-store'}});
  const l=await lease(env);if(!l)return fj({error:'A synchronization is running. Retry connecting shortly.'},409);
  try{const code=u.searchParams.get('code');if(!code||code.length>4096)return fj({error:'Invalid Autodesk authorization code.'},400);const token=await tokenRequest(env,{grant_type:'authorization_code',code,redirect_uri:env.APS_CALLBACK_URL});await putF(env,'tokens',await seal(env,token));await putF(env,'round-history-access',{canCreate:stored.value.roundCreate===true&&(!token.scope||token.scope.split(' ').includes('data:create'))});await putF(env,'job',{active:false});await putF(env,'status',{connected:true,error:null,nextAttemptAt:0});return new Response(null,{status:303,headers:{Location:'/?forma=connected','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});}catch(e){return fj({error:e.message},503);}finally{await release(env,l);}
 }
 return fj({error:'Method or route not supported.'},405);
}


export async function refreshRoundHistory(env){if(!configured(env)||!env.BUCKET)return;const token=await accessToken(env);await syncRoundHistorySource(env,path=>getAPS(path,token),{accountId:'e14cd16e-b3b4-411a-91ea-9fcb7c2a73c8',projectId:FORMA_PROJECT});}

async function requestRoundRefresh(env){
 const canCreate=!!(await readF(env,'round-history-access'))?.value?.canCreate;
 return requestRoundExtraction(env,async body=>{
  const token=await accessToken(env),response=await fetch(API+'/data-connector/v1/accounts/e14cd16e-b3b4-411a-91ea-9fcb7c2a73c8/requests',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(20000)});
  if(!response.ok){const error=Error('Unable to request round history.');error.status=response.status;throw error;}return response.json();
 },{projectId:FORMA_PROJECT,canCreate});
}
