import assert from 'node:assert/strict';
import test from 'node:test';
import {handleCoach} from '../src/lib/server/coach.ts';
import {connectDatabase,addAccount,callRpc} from './support/database.mjs';

test('the saved API pipeline interoperates with the real private conversation migration',async()=>{
 const db=await connectDatabase();
 const user='81000000-0000-4000-8000-000000000001',other='81000000-0000-4000-8000-000000000002',chat='82000000-0000-4000-8000-000000000001';
 const config={projectUrl:'https://integration-fixture.supabase.co',publishableKey:'public-fixture',serviceKey:'service-fixture'};
 let generations=0,reservations=0;const prompts=[];
 try {
  await addAccount(db,{id:user,email:'history-integration@example.test'});await addAccount(db,{id:other,email:'other-history@example.test'});
  const send=async(input,init={})=>{
   const name=new URL(input).pathname.split('/').at(-1);
   if(name==='user')return Response.json({id:user});
   if(name==='coach_reserve'){reservations++;return Response.json({ok:true,remaining:0,limit:1,resets_at:'2040-01-01T00:00:00Z'});}
   const headers=new Headers(init.headers),args=JSON.parse(init.body||'{}');
   const session=headers.get('apikey')===config.serviceKey?{role:'service_role'}:{role:'authenticated',id:user};
   try{return Response.json(await callRpc(db,session,name,args));}
   catch(error){return Response.json({code:error.code,message:error.message},{status:error.code==='42501'?403:400});}
  };
  const ai={async run(model,input){prompts.push(input.messages);return{response:`Saved reply ${++generations}.`};}};
  const question=(n,text)=>new Request('https://routinee.site/api/coach',{method:'POST',headers:{authorization:'Bearer integration-session','content-type':'application/json'},body:JSON.stringify({message:text,conversation_id:chat,request_id:`83000000-0000-4000-8000-${String(n).padStart(12,'0')}`,language:'en',history:[]})});
  const first=await handleCoach(question(1,'First private question'),config,ai,send);assert.equal(first.status,200,await first.clone().text());
  const second=await handleCoach(question(2,'Continue the conversation'),config,ai,send);assert.equal(second.status,200,await second.clone().text());
  assert.ok(prompts[1].some(message=>message.content==='First private question'));assert.ok(prompts[1].some(message=>message.content==='Saved reply 1.'));
  const saved=await callRpc(db,{role:'authenticated',id:user},'coach_chat',{p_chat:chat});assert.equal(saved.turns.length,2);assert.equal(saved.turns[1].result.reply,'Saved reply 2.');
  assert.deepEqual(Object.keys(saved.turns[1].result.context).sort(),['from','limited','timezone','to']);
  const cached=await handleCoach(question(1,'First private question'),config,ai,send);assert.equal(cached.status,200);assert.equal(generations,2);assert.equal(reservations,2);
  await assert.rejects(callRpc(db,{role:'authenticated',id:other},'coach_chat',{p_chat:chat}),error=>error.code==='42501');
  await callRpc(db,{role:'authenticated',id:user},'coach_chat_pin',{p_chat:chat,p_pinned:true,p_expected_user:user});assert.equal((await callRpc(db,{role:'authenticated',id:user},'coach_chats'))[0].pinned,true);
  await callRpc(db,{role:'authenticated',id:user},'coach_chat_delete',{p_chat:chat,p_expected_user:user});
  const late=await handleCoach(question(3,'Must not recreate the deleted chat'),config,ai,send);assert.equal(late.status,409);assert.equal(generations,2);assert.deepEqual(await callRpc(db,{role:'authenticated',id:user},'coach_chats'),[]);
 } finally {await db.close();}
});
