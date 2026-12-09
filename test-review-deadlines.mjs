import assert from 'node:assert/strict';
import {reviewDeadline,appendProgress,mapFormaReview,currentRoundSubmitted,mapWorkflowSteps} from './forma.mjs';
import D from './date-rules.js';
import C from './core.js';
const t=Date.parse;
const w={name:'B8_STR',steps:[{id:'i',name:'Initiator',type:'INITIATOR'},{id:'r',name:'Reviewer',type:'REVIEWER',duration:2,dueDateType:'CALENDAR_DAY'},{id:'a',name:'Approver',type:'APPROVER',duration:1,dueDateType:'CALENDAR_DAY'}]};
const review={id:'review',sequenceId:250,name:'Example',status:'OPEN',currentStepId:'r',currentStepDueDate:'2026-12-05T09:14:00+03:00',createdAt:'2026-12-03T09:14:00+03:00'};
const p=[{stepId:'i',status:'SUBMITTED',endTime:review.createdAt},{stepId:'r',status:'CLAIMED',endTime:null}];
let result=reviewDeadline(review,w,p);
assert.equal(result.due,t('2026-12-06T09:14:00+03:00'));
assert.equal(result.stepStarted,t(review.createdAt));
assert.equal(result.submitted,t(review.createdAt));
assert.equal(result.stepDuration,2);
assert.equal(result.sourceDue,t(review.currentStepDueDate));
assert.equal(D.workingDays(result.stepStarted,result.due),2);
assert.equal(C.urgency({...review,...result},t('2026-12-05T12:00:00+03:00')),'Due within 2 working days');
assert.equal(C.urgency({...review,...result},result.due+1),'Overdue');
assert.notEqual(C.urgency({...review,...result},result.due),'Overdue');
assert.equal(reviewDeadline({...review,currentStepDueDate:null},w,p).due,result.due,'Missing source due is recovered from the actual handover');
assert.equal(reviewDeadline({...review,status:'CLOSED',currentStepDueDate:null},w,p).due,null);
assert.equal(reviewDeadline(review,w,[]).due,t(review.currentStepDueDate),'Unknown timing retains source, never an invented allowance');
assert.equal(reviewDeadline({...review,currentStepDueDate:null},w,[]).due,null);
assert.equal(reviewDeadline(review,{...w,steps:w.steps.map(s=>({...s,duration:undefined}))},p).due,t(review.currentStepDueDate));

const approver={...review,currentStepId:'a',currentStepDueDate:'2026-12-04T16:00:00+03:00'};
const submitted={stepId:'r',status:'SUBMITTED',endTime:'2026-12-03T16:00:00+03:00'};
result=reviewDeadline(approver,w,[...p,submitted,{stepId:'r',status:'VOID',endTime:'2026-12-03T16:00:00.700+03:00'}]);
assert.equal(result.stepStarted,t(submitted.endTime),'Voided parallel participants do not reset the clock');
assert.equal(result.due,t('2026-12-05T16:00:00+03:00'));
assert.equal(result.stepDuration,1,'Approver keeps its one-day allowance');
assert.equal(D.workingDays(result.stepStarted,result.due),1);
// Group completion is the latest submitted response, regardless of response order.
assert.equal(reviewDeadline(approver,w,[submitted,...p,{...submitted,endTime:'2026-12-03T17:00:00+03:00'}]).stepStarted,t('2026-12-03T17:00:00+03:00'));
const secondRound={stepId:'i',status:'SUBMITTED',endTime:'2026-12-07T10:00:00+03:00'};
assert.equal(currentRoundSubmitted(w,[secondRound,...p,submitted]),t(secondRound.endTime),'Submission uses latest initiation, not the order of records');
assert.equal(reviewDeadline({...review,status:'CLOSED',currentStepDueDate:null},w,[...p,secondRound]).submitted,t(secondRound.endTime),'Closed reviews retain latest-round submission');
assert.equal(reviewDeadline(review,w,[...p,submitted,secondRound]).due,t('2026-12-09T10:00:00+03:00'),'A new round starts from its latest initiation');
assert.equal(reviewDeadline(approver,w,[...p,submitted,secondRound]).stepStarted,null,'Previous round handovers cannot start a later round');
assert.equal(reviewDeadline(review,w,[...p,submitted]).stepStarted,null,'A step that advanced during retrieval must not reuse an old handover');
const extended=reviewDeadline({...review,currentStepDueDate:'2026-12-11T14:00:00+03:00'},w,p);
assert.equal(extended.due,t('2026-12-12T14:00:00+03:00'),'Preserve extensions and move Friday deadlines to Saturday');
assert.equal(extended.deadlineBasis,'working-days-extended');
assert.equal(reviewDeadline(review,{...w,steps:w.steps.map(s=>({...s,dueDateType:'WORKDAY'}))},p).due,t('2026-12-06T09:14:00+03:00'),'Use the agreed Saudi week rather than double-counting provider weekends');
// Fractional days, local midnight, Friday starts, year boundary and multiple weekends.
for(const [start,days,end] of [
 ['2026-12-03T09:14:00+03:00',2,'2026-12-06T09:14:00+03:00'],
 ['2026-12-04T03:17:00+03:00',2,'2026-12-07T00:00:00+03:00'],
 ['2026-12-03T00:00:00+03:00',1,'2026-12-05T00:00:00+03:00'],
 ['2026-12-03T18:00:00+03:00',0.5,'2026-12-05T06:00:00+03:00'],
 ['2026-12-31T09:00:00+03:00',2,'2027-01-03T09:00:00+03:00'],
 ['2026-12-03T09:00:00+03:00',14,'2026-12-20T09:00:00+03:00']]){
 const due=D.addWorkingDays(start,days);assert.equal(due,t(end));assert.equal(D.workingDays(start,due),days);assert.notEqual(new Date(due+10800000).getUTCDay(),5);
}
assert.equal(D.addWorkingDays(null,2),null);assert.equal(D.addWorkingDays('invalid',2),null);assert.equal(D.addWorkingDays(review.createdAt,-1),null);
const progress=[];assert.equal(appendProgress(progress,{results:[p[1],p[1]],pagination:{totalResults:3}}),false);
assert.equal(appendProgress(progress,{results:[p[0]],pagination:{totalResults:3}}),true);
assert.equal(progress.length,3,'Participant duplicates are valid progress records');
assert.throws(()=>appendProgress([],{results:[],pagination:{totalResults:1}}),/Incomplete/);
assert.throws(()=>appendProgress([],{results:[p[0]],pagination:{totalResults:0}}),/pagination/);
const mapped=mapFormaReview(review,w,[],p);assert.equal(mapped.deadlineBasis,'working-days');assert.equal(mapped.due,t('2026-12-06T09:14:00+03:00'));
console.log('PASS step deadlines: reviewer/approver allowances, Friday boundaries, missing due recovery, extensions, current rounds, transitions and paginated group progress.');

const schedule=mapWorkflowSteps(approver,w,[...p,submitted]);
assert.deepEqual(schedule.map(s=>s.state),['completed','completed','current']);
assert.equal(schedule[1].completedAt,t(submitted.endTime));
assert.deepEqual(mapWorkflowSteps(review,w,p).map(s=>s.state),['completed','current','waiting']);
const returnedSteps=mapWorkflowSteps({...review,currentStepId:'i'},w,[...p,submitted]);
assert.deepEqual(returnedSteps.map(s=>s.state),['current','waiting','waiting']);
assert.equal(returnedSteps[1].completedAt,null,'Returned round must not show previous completion');
assert.deepEqual(mapWorkflowSteps({...review,status:'CLOSED'},w,p).map(s=>s.state),['completed','completed','not-reached'],'Early closure must not mark a later approver complete');
const partial=mapWorkflowSteps(review,w,[...p,submitted]);assert.equal(partial[1].state,'current');assert.equal(partial[1].completedAt,null,'One participant submitting does not complete the active group step');
console.log('PASS workflow step schedule: current, completed, waiting, returned, group and early-closed steps.');

assert.equal(schedule[1].startedAt,t(review.createdAt));
assert.equal(schedule[2].startedAt,t(submitted.endTime));
assert.equal(schedule[1].duration,2);assert.equal(schedule[2].duration,1);
assert.equal(returnedSteps[1].startedAt,null);
assert.equal(mapWorkflowSteps(review,w,[...p,submitted,secondRound])[1].startedAt,t(secondRound.endTime));
const closedSteps=mapWorkflowSteps({...approver,status:'CLOSED',finishedAt:'2026-12-05T10:00:00+03:00'},w,[...p,submitted]);
assert.equal(closedSteps[2].completedAt,t('2026-12-05T10:00:00+03:00'));
assert.equal(D.workingDays(closedSteps[2].startedAt,closedSteps[2].completedAt),0.75,'Actual approver time excludes Friday');
console.log('PASS per-step benchmarks and actual interval boundaries.');

const overallReview={status:'OPEN',stepType:'REVIEWER',submitted:t('2026-12-06T23:31:00+03:00'),due:t('2026-12-08T23:31:00+03:00'),workflowSteps:[{type:'REVIEWER',duration:2},{type:'APPROVER',duration:1}]};
assert.equal(C.urgency(overallReview,t('2026-12-09T12:00:00+03:00')),'Overdue');
assert.equal(C.overallTiming(overallReview,t('2026-12-09T12:00:00+03:00')).label,'Within overall allowance');
assert.equal(C.overallTiming(overallReview,t('2026-12-09T23:31:01+03:00')).label,'Overall overdue');
assert.equal(C.overallTiming({...overallReview,status:'CLOSED',finished:t('2026-12-09T12:00:00+03:00')},t('2026-12-20')).label,'Completed within allowance');
assert.equal(C.overallTiming({...overallReview,stepType:'INITIATOR'},Date.now()).label,'Awaiting submission');
assert.equal(C.overallTiming({...overallReview,workflowSteps:[{type:'REVIEWER',duration:null}]},Date.now()).label,'Timing unavailable');
assert.equal(C.overallTiming({...overallReview,submitted:t('2026-12-03T09:00:00+03:00')},t('2026-12-06T09:00:00+03:00')).due,t('2026-12-07T09:00:00+03:00'),'Overall allowance excludes Friday');
console.log('PASS distinct step/overall timing, closed duration, missing allowances, resubmission and Friday exclusion.');
