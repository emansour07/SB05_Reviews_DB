import assert from 'node:assert/strict';
import {parseHistoryCSV,historyTime,buildRoundHistory,applyReviewRoundHistory,syncRoundHistorySource,ROUND_HISTORY_KEY} from './round-history.mjs';
const projectId='project',accountId='account',t=Date.parse;
assert.equal(historyTime('2026-12-06 10:46:02.156'),t('2026-12-06T10:46:02.156Z'));
assert.equal(historyTime(''),null);assert.throws(()=>historyTime('6 Dec 2026'),/timestamp/);
assert.deepEqual(parseHistoryCSV('\uFEFFa,b\r\n"one, two","line\nwith ""quotes"""\r\n').rows,[{a:'one, two',b:'line\nwith "quotes"'}]);
assert.throws(()=>parseHistoryCSV('a,b\n"unterminated'),/Incomplete/);
const reviews='id,sequence_id,bim360_project_id,bim360_account_id,current_round_num,started_at,updated_at\nr,201,project,account,2,2026-11-30 13:18:39.502,2026-12-08 12:00:00\nother,201,elsewhere,account,9,2026-11-01 00:00:00,2026-12-08 12:00:00';
const notes='review_id,bim360_project_id,bim360_account_id,round_num,created_at\nr,project,account,2,2026-12-06 10:46:02.156\nr,project,account,1,2026-12-01 12:45:00';
const meta={projectId,accountId,jobId:'job',extractedAt:t('2026-12-08T13:00:00Z')};
const history=buildRoundHistory(reviews,notes,meta),review={id:'201',autodeskId:'r',created:0,submitted:t('2026-12-06T10:46:02.156Z')};
let out=applyReviewRoundHistory(review,history,t('2026-12-08T14:00:00Z'));
assert.equal(out.round,2);assert.equal(out.reviewRounds[0].submitted,t('2026-11-30T13:18:39.502Z'));assert.equal(out.reviewRounds[1].submitted,review.submitted);
assert.equal(history.records.other,undefined);
assert.equal(applyReviewRoundHistory({...review,submitted:t('2026-12-09T10:00:00Z')},history,t('2026-12-09T11:00:00Z')).round,'—','New unnumbered submission must not reuse a stale round number');
const pending=applyReviewRoundHistory({...review,submitted:null,sourceUpdatedAt:t('2026-12-08T12:00:00Z'),stepType:'INITIATOR'},history,t('2026-12-08T14:00:00Z'));
assert.equal(pending.round,2);assert.equal(pending.reviewRounds[1].submissionStatus,'not-submitted');
assert.equal(pending.submitted,history.records.r.firstSubmitted,'Returned round does not reset age before submission');
const conflict=structuredClone(history);conflict.records.r.notes.push([review.submitted,1]);assert.equal(applyReviewRoundHistory(review,conflict,t('2026-12-08T14:00:00Z')).round,'—');
class Bucket{map=new Map();async get(k){const o=this.map.get(k);return o?{etag:o.etag,json:async()=>JSON.parse(o.body)}:null;}async put(k,body,opt={}){const o=this.map.get(k);if(opt.onlyIf?.etagMatches&&o?.etag!==opt.onlyIf.etagMatches)return null;if(opt.onlyIf instanceof Headers&&o)return null;const etag=crypto.randomUUID();this.map.set(k,{etag,body});return {etag};}}
const env={BUCKET:new Bucket()},nativeFetch=globalThis.fetch;
const read=async path=>path.includes('data-listing')?[{name:'reviews_reviews.csv',size:reviews.length},{name:'reviews_workflow_notes.csv',size:notes.length}]:path.includes('/data/')?{signedUrl:'https://extract.s3.amazonaws.com/'+path.split('/').at(-1)}:{results:[{id:'job',projectId,status:'complete',completionStatus:'success',startedAt:'2026-12-08T13:00:00Z'}]};
globalThis.fetch=async(url,opt)=>{assert.equal(opt.redirect,'manual');assert.equal(opt.headers,undefined);return new Response(url.pathname.endsWith('reviews_reviews.csv')?reviews:notes);};
try{
 await syncRoundHistorySource(env,read,{projectId,accountId});assert.equal((await (await env.BUCKET.get(ROUND_HISTORY_KEY)).json()).jobId,'job');
 const before=env.BUCKET.map.get(ROUND_HISTORY_KEY).body;
 await env.BUCKET.put('sb05/forma/round-history-status',JSON.stringify({nextCheckAt:0}));
 await syncRoundHistorySource(env,async()=>{throw Error('Provider unavailable');},{projectId,accountId});assert.equal(env.BUCKET.map.get(ROUND_HISTORY_KEY).body,before,'Failure preserves verified history');
}finally{globalThis.fetch=nativeFetch;}
console.log('PASS CSV parsing, UTC dates, numbered-event joins, stale/conflicting history, project isolation, source download and failure retention.');
