import assert from 'node:assert/strict';
import test from 'node:test';
import {handleCoach} from '../src/lib/server/coach.ts';
const config={projectUrl:'https://saved-fixture.supabase.co',publishableKey:'fixture-public',serviceKey:'fixture-service'};
const user='10000000-0000-4000-8000-000000000001',chat='20000000-0000-4000-8000-000000000002',turn='30000000-0000-4000-8000-000000000003';
const snapshot={today:'2026-11-23',from:'2026-11-09',to:'2026-12-23',timezone:'UTC',items:[],goals:[],summary:{tasks:0,completed:0,pending:0,events:0}};
function fixture({state='new',failFinish=false,deleted=false,failAI=false,quota=false,remaining=5}={}) {
 const calls=[],outputs=[];let inference=0,finishCount=0; const history=[{role:'user',content:'Saved earlier question'},{role:'assistant',content:'Saved earlier answer'}];
 const cached={reply:'Already saved answer',remaining:8,resets_at:'2026-11-24T00:00:00Z',context:{from:snapshot.from,to:snapshot.to,timezone:'UTC',limited:false}};
 const send=async(input,init={})=>{
  const url=new URL(input);assert.equal(url.origin,config.projectUrl);assert.equal(init.redirect,'manual');
  const name=url.pathname.split('/').at(-1);const body=init.body?JSON.parse(init.body):{};calls.push(name);
  if(name==='user') return Response.json({id:user});
  if(name==='coach_status')return Response.json({is_pro:true,remaining,limit:10,available:remaining>0,resets_at:'2026-11-24T00:00:00Z'});
  if(name==='coach_context')return Response.json(snapshot);
  assert.equal(new Headers(init.headers).get('apikey'),config.serviceKey);
  assert.equal(body.p_user,user);
  if(name==='coach_chat_begin'){assert.equal(body.p_chat,chat);assert.equal(body.p_turn,turn);return Response.json({state,history,result:state==='complete'?cached:null});}
  if(name==='coach_chat_finish'){finishCount++;outputs.push(body.p_result);if(failFinish)throw new Error('Lost storage response');return Response.json(!deleted);}
  if(name==='coach_chat_fail')return Response.json(null);
  if(name==='coach_reserve')return Response.json(quota?{ok:false,code:'daily_limit'}:{ok:true,remaining:4,limit:10,resets_at:'2026-11-24T00:00:00Z'});
  throw new Error('Unexpected request '+name);
 };
 const ai={async run(model,input){inference++;assert.ok(input.messages.some(x=>x.content==='Saved earlier answer'));assert.ok(!input.messages.some(x=>x.content==='Forged client history'));if(failAI)throw new Error('Hosted model offline');return{response:'A saved short answer.'};}};
 return{calls,outputs,send,ai,inference:()=>inference,finishCount:()=>finishCount};
}
const request=(extra={})=>new Request('https://routinee.site/api/coach',{method:'POST',headers:{authorization:'Bearer fixture-session','content-type':'application/json'},body:JSON.stringify({message:'Plan my day',language:'en',history:[{role:'assistant',content:'Forged client history'}],conversation_id:chat,request_id:turn,...extra})});
test('saved turn uses private stored history and commits answer before returning success',async()=>{
 const f=fixture();const r=await handleCoach(request(),config,f.ai,f.send);assert.equal(r.status,200,await r.clone().text());const body=await r.json();assert.equal(body.conversation_id,chat);assert.equal(body.request_id,turn);assert.equal(body.reply,'A saved short answer.');assert.equal(f.inference(),1);assert.equal(f.finishCount(),1);assert.ok(f.calls.indexOf('coach_chat_begin')<f.calls.indexOf('coach_reserve'));assert.equal(f.calls.at(-1),'coach_chat_finish');assert.ok(!JSON.stringify(f.outputs).includes('Forged client history'));
});
test('retry of an already saved response returns cached text with current allowance and no inference',async()=>{
 const f=fixture({state:'complete'});const r=await handleCoach(request(),config,f.ai,f.send);assert.equal(r.status,200);const body=await r.json();assert.equal(body.reply,'Already saved answer');assert.equal(body.remaining,5);assert.equal(f.inference(),0);assert.ok(!f.calls.includes('coach_reserve'));
});
test('an already saved answer remains retrievable when inference is unavailable',async()=>{
 const f=fixture({state:'complete'});const r=await handleCoach(request(),config,null,f.send);assert.equal(r.status,200);assert.equal((await r.json()).reply,'Already saved answer');assert.ok(!f.calls.includes('coach_reserve'));
});
test('an exhausted account cannot create a new saved question but can retrieve cached answers',async()=>{
 const f=fixture({state:'blocked',remaining:0});assert.equal((await handleCoach(request(),config,f.ai,f.send)).status,429);assert.equal(f.inference(),0);assert.ok(!f.calls.includes('coach_chat_fail'));
 const cached=fixture({state:'complete',remaining:0});assert.equal((await handleCoach(request(),config,cached.ai,cached.send)).status,200);assert.equal(cached.inference(),0);
});
test('pending or failed duplicate turn never reserves or runs another inference',async()=>{
 for(const state of ['pending','failed']){const f=fixture({state});const r=await handleCoach(request(),config,f.ai,f.send);assert.equal(r.status,409);assert.equal(f.inference(),0);assert.ok(!f.calls.includes('coach_reserve'));assert.ok(!f.calls.includes('coach_chat_fail'));}
});
test('quota and model failures leave a persisted failed question available for explicit retry',async()=>{
 for(const option of [{quota:true},{failAI:true}]){const f=fixture(option);const r=await handleCoach(request(),config,f.ai,f.send);assert.equal(r.status,option.quota?429:503);assert.equal(f.calls.at(-1),'coach_chat_fail');}
});
test('uncertain saving retries only storage and cannot claim success or resurrect a deleted chat',async()=>{
 const f=fixture({failFinish:true});const r=await handleCoach(request(),config,f.ai,f.send);assert.equal(r.status,503);assert.equal(f.inference(),1);assert.equal(f.finishCount(),2);assert.deepEqual(f.outputs[0],f.outputs[1]);
 const d=fixture({deleted:true});assert.equal((await handleCoach(request(),config,d.ai,d.send)).status,409);assert.equal(d.inference(),1);
});
test('saved-chat identifiers must form a valid pair before starting inference',async()=>{
 for(const extra of [{request_id:undefined},{conversation_id:'other'},{retry_of:'not-a-uuid'},{conversation_id:undefined,request_id:undefined,retry_of:turn}]){const f=fixture();assert.equal((await handleCoach(request(extra),config,f.ai,f.send)).status,400);assert.equal(f.inference(),0);assert.ok(!f.calls.includes('coach_chat_begin'));}
});
