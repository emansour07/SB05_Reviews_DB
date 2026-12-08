// Data Connector supplies explicit round numbers; Reviews progress supplies submission events.
export const ROUND_HISTORY_KEY='sb05/forma/round-history-v1';
export const ROUND_REQUEST_KEY='sb05/forma/round-history-request';
export function historyJobInProject(job,projectId){
 if(job.projectId===projectId)return true;
 let ids=job.projectIdList;
 if(typeof ids==='string'){try{ids=JSON.parse(ids);}catch{return false;}}
 return Array.isArray(ids)&&ids.includes(projectId);
}
export async function requestRoundExtraction(env,create,{projectId,canCreate,now=Date.now()}){
 if(!canCreate)return {state:'reconnect-required'};
 const object=await env.BUCKET.get(ROUND_REQUEST_KEY),old=object?await object.json():{};
 // Shared across every viewer: at most 23 manual jobs/day, leaving room for the daily job.
 if(old.nextRequestAt>now)return old;
 const value={state:'requesting',requestedAt:now,nextRequestAt:now+65*60000};
 if(!await env.BUCKET.put(ROUND_REQUEST_KEY,JSON.stringify(value),object?{onlyIf:{etagMatches:object.etag}}:{onlyIf:new Headers({'If-None-Match':'*'})}))return {state:'requesting'};
 try{
  const result=await create({description:'SB05 dashboard Refresh',scheduleInterval:'ONE_TIME',effectiveFrom:new Date(now).toISOString(),serviceGroups:['reviews'],projectIdList:[projectId],sendEmail:false});
  if(!result?.id)throw Error('Invalid extraction response.');
  value.state='pending';value.requestId=result.id;
 }catch(e){value.state=e.status===403?'reconnect-required':'error';}
 // A network failure may have created a job: retain cooldown to avoid duplicates.
 await env.BUCKET.put(ROUND_REQUEST_KEY,JSON.stringify(value));return value;
}
// One-time historical backfill, verified against Forma's Initiator progress UI on
// 2026-12-08. IDs join the exact numbered note records in the extract; no other
// note is promoted to a submission. See ROUND_HISTORY.md for evidence and limits.
const VERIFIED_INITIATOR_NOTES={
 '218235491':{review:'371edea6-56f0-4850-a0a2-c8f54df3907a',round:2,time:'2026-11-15 08:23:22.12'},
 '219275132':{review:'147056a8-e547-4356-afd7-c645a96c8609',round:2,time:'2026-12-01 13:29:34.173'},
 '219379481':{review:'147056a8-e547-4356-afd7-c645a96c8609',round:3,time:'2026-12-02 14:41:27.55'}
};
export function parseHistoryCSV(text){
 const rows=[];let row=[],field='',quoted=false,closed=false;
 text=String(text).replace(/^\uFEFF/,'');
 for(let i=0;i<text.length;i++){const c=text[i];
  if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
  if(c==='"'){if(field||closed)throw Error('Invalid history CSV quoting.');quoted=true;continue;}
  if(c===','||c==='\n'||c==='\r'){row.push(field);field='';closed=false;if(c!==','){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(Boolean))rows.push(row);row=[];}continue;}
  if(closed)throw Error('Invalid history CSV field.');field+=c;
 }
 if(quoted)throw Error('Incomplete history CSV.');if(field||row.length){row.push(field);if(row.some(Boolean))rows.push(row);}
 const headers=rows.shift()||[];if(!headers.length||new Set(headers).size!==headers.length)throw Error('Invalid history CSV headers.');
 return {headers,rows:rows.map(r=>{if(r.length!==headers.length)throw Error('Incomplete history CSV row.');return Object.fromEntries(headers.map((h,i)=>[h,r[i]]));})};
}
export function historyTime(value){
 if(!value)return null;
 // Autodesk's extract data dictionary specifies SQL timestamps in UTC.
 const s=String(value).trim();if(!/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(s))throw Error('Invalid round history timestamp.');
 const t=Date.parse(s.replace(' ','T')+(/(?:Z|[+-]\d\d:\d\d)$/.test(s)?'':'Z'));if(!Number.isFinite(t))throw Error('Invalid round history timestamp.');return t;
}
export function buildRoundHistory(reviewCSV,noteCSV,{projectId,accountId,jobId,extractedAt},previous={}){
 const reviews=parseHistoryCSV(reviewCSV),notes=parseHistoryCSV(noteCSV);
 for(const field of ['id','sequence_id','bim360_project_id','bim360_account_id','current_round_num','started_at','updated_at'])if(!reviews.headers.includes(field))throw Error('Review history schema changed: '+field);
 for(const field of ['review_id','bim360_project_id','bim360_account_id','round_num','created_at'])if(!notes.headers.includes(field))throw Error('Review notes schema changed: '+field);
 const records={};
 for(const row of reviews.rows){if(row.bim360_project_id!==projectId||row.bim360_account_id!==accountId)continue;
  const number=Number(row.current_round_num);if(!Number.isInteger(number)||number<1||number>1000||!row.id||records[row.id])throw Error('Invalid or duplicate review round.');
  records[row.id]={id:row.sequence_id,number,firstSubmitted:historyTime(row.started_at),updatedAt:historyTime(row.updated_at),notes:[],verified:{...(previous.records?.[row.id]?.verified||{})},observed:{...(previous.records?.[row.id]?.observed||{})}};
 }
 if(!Object.keys(records).length)throw Error('No SB05 round history in this extract.');
 for(const row of notes.rows){if(row.bim360_project_id!==projectId||row.bim360_account_id!==accountId)continue;const r=records[row.review_id];if(!r)continue;
  const number=Number(row.round_num),t=historyTime(row.created_at);if(!Number.isInteger(number)||number<1||number>r.number)throw Error('Invalid numbered review note.');
  if(t!==null&&!r.notes.some(n=>n[0]===t&&n[1]===number))r.notes.push([t,number]);
  const verified=VERIFIED_INITIATOR_NOTES[row.id];
  if(projectId==='3a53d588-cf1e-451a-8083-4febcfb07486'&&verified?.review===row.review_id&&verified.round===number&&historyTime(verified.time)===t)r.verified[number]={submitted:t,noteId:row.id};
 }
 return {schema:1,jobId,extractedAt,records};
}
export function applyReviewRoundHistory(review,history,reportAt){
 if(!review.autodeskId)return review;
 const h=history?.records?.[review.autodeskId];if(!h||h.id!==review.id)return {...review,round:'—',reviewRounds:[]};
 const rounds=new Map();
 if(Number.isFinite(h.firstSubmitted)&&h.firstSubmitted<=reportAt)rounds.set(1,{number:1,submitted:h.firstSubmitted,source:'forma-data-connector:started_at'});
 for(const [n,entry] of Object.entries(h.verified||{}))if(Number.isFinite(entry.submitted)&&entry.submitted<=reportAt)rounds.set(Number(n),{number:Number(n),submitted:entry.submitted,source:'forma-progress-ui:verified-note',noteId:entry.noteId});
 for(const [n,t] of Object.entries(h.observed||{}))if(Number.isFinite(t)&&t<=reportAt)rounds.set(Number(n),{number:Number(n),submitted:t,source:'forma-progress:submitted'});
 // A note timestamp is only a join key. Never treat an unmatched note as a submission.
 const matches=new Set((h.notes||[]).filter(([t])=>t===review.submitted&&t<=reportAt).map(([,n])=>n));
 if(review.submitted===h.firstSubmitted&&Number.isFinite(review.submitted))matches.add(1);
 let round='—';
 if(matches.size===1){round=[...matches][0];rounds.set(round,{number:round,submitted:review.submitted,source:'forma-progress:submitted'});}
 else if(Number.isFinite(review.sourceUpdatedAt)&&review.sourceUpdatedAt<=h.updatedAt&&h.updatedAt<=reportAt){round=h.number;
  if(review.stepType==='INITIATOR'&&review.submitted===null)rounds.set(round,{number:round,submitted:null,submissionStatus:'not-submitted',source:'forma-progress:initiator'});
 }
 const reviewRounds=[...rounds.values()].sort((a,b)=>a.number-b.number);
 const submitted=Number.isFinite(review.submitted)?review.submitted:reviewRounds.reduce((t,r)=>Number.isFinite(r.submitted)?Math.max(t??0,r.submitted):t,null);
 return {...review,round,reviewRounds,submitted,roundHistoryAt:history.extractedAt};
}
export async function enrichRoundReviews(env,reviews,reportAt,save=false){
 const stored=await env.BUCKET.get(ROUND_HISTORY_KEY);if(!stored)return reviews;
 const history=await stored.json(),result=reviews.map(r=>applyReviewRoundHistory(r,history,reportAt));let changed=false;
 if(save)for(const r of result){const h=history.records[r.autodeskId];if(!h)continue;for(const entry of r.reviewRounds||[])if(entry.source==='forma-progress:submitted'&&h.observed[entry.number]!==entry.submitted){h.observed[entry.number]=entry.submitted;changed=true;}}
 if(changed)await env.BUCKET.put(ROUND_HISTORY_KEY,JSON.stringify(history),{onlyIf:{etagMatches:stored.etag}});
 return result;
}
export async function syncRoundHistorySource(env,read,{accountId,projectId}){
 const statusKey='sb05/forma/round-history-status',oldObject=await env.BUCKET.get(statusKey),old=oldObject?await oldObject.json():{};
 const requestObject=await env.BUCKET.get(ROUND_REQUEST_KEY),request=requestObject?await requestObject.json():null;
 const pending=request?.state==='pending',interval=pending?60000:300000;
 if(old.nextCheckAt>Date.now()&&(!pending||(old.checkedAt||0)+interval>Date.now()))return;
 const status={...old,checkedAt:Date.now(),nextCheckAt:Date.now()+interval};
 // Reserve this poll before I/O so simultaneous minute ticks cannot duplicate it.
 if(!await env.BUCKET.put(statusKey,JSON.stringify(status),oldObject?{onlyIf:{etagMatches:oldObject.etag}}:{onlyIf:new Headers({'If-None-Match':'*'})}))return;
 try{
  const base='/data-connector/v1/accounts/'+accountId;
  const jobs=await read(base+'/jobs?sort=desc&limit=20&offset=0&projectId='+projectId);
  if(!Array.isArray(jobs.results))throw Error('Invalid Data Connector job list.');
  // Follow the exact request, including jobs absent from the legacy project filter.
  const requestedJobs=pending?await read(base+'/requests/'+encodeURIComponent(request.requestId)+'/jobs?sort=desc&limit=20&offset=0'):null;
  if(pending&&!Array.isArray(requestedJobs.results))throw Error('Invalid extraction request job list.');
  const requestedJob=requestedJobs?.results.find(j=>j.requestId===request.requestId);
  if(requestedJob)await env.BUCKET.put(ROUND_REQUEST_KEY,JSON.stringify({...request,jobStatus:requestedJob.status,state:requestedJob.status==='complete'&&requestedJob.completionStatus!=='success'?'error':'pending'}),{onlyIf:{etagMatches:requestObject.etag}});
  const job=requestedJob?.status==='complete'&&requestedJob.completionStatus==='success'?requestedJob:jobs.results.find(j=>j.status==='complete'&&j.completionStatus==='success'&&historyJobInProject(j,projectId));
  if(!job){status.state='awaiting-extract';status.error=null;return;}
  const cached=await env.BUCKET.get(ROUND_HISTORY_KEY),previous=cached?await cached.json():{};
  if(previous.jobId===job.id){status.state='connected';status.error=null;return;}
  const extractedAt=historyTime(job.startedAt||job.createdAt);if(extractedAt===null)throw Error('Missing extraction date.');
  if(previous.extractedAt>extractedAt){status.state='connected';return;}
  const listing=await read(base+'/jobs/'+encodeURIComponent(job.id)+'/data-listing');
  const texts=[];
  for(const name of ['reviews_reviews.csv','reviews_workflow_notes.csv']){
   const f=Array.isArray(listing)?listing.find(f=>f.name===name):null;if(!f)throw Error('The latest extraction does not include Reviews history.');
   if(Number(f.size)>1800000)throw Error('Review history exceeds the supported extract size.');
   const data=await read(base+'/jobs/'+encodeURIComponent(job.id)+'/data/'+name),url=new URL(data.signedUrl);
   if(url.protocol!=='https:'||!url.hostname.endsWith('.amazonaws.com'))throw Error('Unexpected Autodesk download host.');
   const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('Unable to download review history.');
   const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,text='';
   for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1800000){await reader.cancel();throw Error('Review history download is too large.');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();texts.push(text);
  }
  const history=buildRoundHistory(texts[0],texts[1],{accountId,projectId,jobId:job.id,extractedAt},previous);
  const snapshot=await env.BUCKET.get('sb05/shared-snapshot-v2.json');
  if(snapshot){const data=await snapshot.json();for(const s of [data.previous,data.current])if(s)for(const r of s.reviews){const result=applyReviewRoundHistory(r,history,s.reportAt),h=history.records[r.autodeskId];if(h)for(const e of result.reviewRounds||[])if(e.source==='forma-progress:submitted')h.observed[e.number]=e.submitted;}}
  const saved=await env.BUCKET.put(ROUND_HISTORY_KEY,JSON.stringify(history),cached?{onlyIf:{etagMatches:cached.etag}}:{onlyIf:new Headers({'If-None-Match':'*'})});
  if(!saved)throw Error('Round history changed during download. It will retry.');
  const demandObject=await env.BUCKET.get(ROUND_REQUEST_KEY),demand=demandObject?await demandObject.json():null;
  if(demand?.state==='pending'&&extractedAt>=demand.requestedAt)await env.BUCKET.put(ROUND_REQUEST_KEY,JSON.stringify({...demand,state:'complete',completedAt:Date.now()}),{onlyIf:{etagMatches:demandObject.etag}});
  status.state='connected';status.error=null;status.lastSuccessAt=Date.now();status.extractedAt=extractedAt;status.reviewCount=Object.keys(history.records).length;
 }catch(e){status.state='error';status.error=e.message;}
 finally{await env.BUCKET.put(statusKey,JSON.stringify(status));}
}
