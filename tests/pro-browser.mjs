import assert from 'node:assert/strict';

const password='Pro-browser-123!';
async function signup(page,origin,name,email) {
  await page.goto(origin);
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await page.getByLabel('Display name',{exact:true}).fill(name);
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.locator('form').getByRole('button',{name:'Create account',exact:true}).click();
  await page.getByRole('heading',{name:'Today',exact:true}).waitFor();
}
export async function checkPro(browser,origin,fixture) {
 const ownerContext=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'});
 const memberContext=await browser.newContext({viewport:{width:320,height:812},timezoneId:'UTC',reducedMotion:'reduce'});
 const owner=await ownerContext.newPage(), member=await memberContext.newPage();
 try {
  await signup(owner,origin,'Pro owner','study-owner@example.test');
  assert.equal(await owner.getByRole('link',{name:'Study',exact:true}).count(),0,'retired Study is absent from navigation');
  const tools=owner.locator('details.home-tools');
  assert.equal(await tools.getAttribute('open'),null,'planning tools start collapsed');
  assert.equal(await owner.getByRole('button',{name:'Replan today',exact:true}).isVisible(),false);
  assert.equal(await owner.getByRole('heading',{name:'No events in the next 30 days',exact:true}).count(),0,'Home avoids an empty calendar card');
  await tools.locator('summary').click();
  await owner.locator('main').getByRole('link',{name:'Focus session',exact:true}).waitFor();
  await tools.locator('summary').click();
  await owner.getByRole('link',{name:'Pro management',exact:true}).filter({visible:true}).click();
  await owner.getByRole('heading',{name:'Owner statistics',exact:true}).waitFor();
  await owner.getByRole('region',{name:'Owner statistics',exact:true}).getByText('Verified members',{exact:true}).waitFor();
  assert.doesNotMatch(await owner.locator('main').innerText(),/PDF|Most opened study files/);
  await owner.getByLabel('Number of codes',{exact:true}).fill('2');
  await owner.getByLabel('Label (optional)',{exact:true}).fill('Classmates');
  await owner.getByRole('button',{name:'Generate codes',exact:true}).click();
  const first=owner.getByRole('textbox',{name:'Code 1',exact:true}); await first.waitFor();
  const code=await first.inputValue(), revoked=await owner.getByRole('textbox',{name:'Code 2',exact:true}).inputValue();
  await owner.getByRole('button',{name:`Revoke code ending in ${revoked.slice(-4)}`,exact:true}).click();
  await owner.getByText('Revoked',{exact:true}).waitFor();
  await signup(member,origin,'Pro member','pro-member@example.test');
  assert.deepEqual(await member.locator('.bottom-nav a').allTextContents(),['Home','Goals','Calendar','Boards','AI coach']);
  assert.equal(await member.getByRole('link',{name:'Study',exact:true}).count(),0);
  await member.goto(origin+'/study');
  await member.waitForURL(origin+'/');
  await member.getByRole('heading',{name:'Today',exact:true}).waitFor();
  await member.goto(origin+'/review');
  await member.getByRole('region',{name:'Pro weekly insights',exact:true}).getByText('See Pro plan',{exact:true}).waitFor();
  assert.equal(await member.getByRole('region',{name:'Pro weekly insights',exact:true}).getByText('focus minutes',{exact:true}).count(),0);
  for(const path of ['/api/study/materials','/api/study/materials/40000000-0000-4000-8000-000000000001/file']) {
   const response=await member.request.fetch(origin+path,{method:path.endsWith('/file')?'GET':'POST',data:'untrusted upload'});
   assert.equal(response.status(),410);
  }
  await member.goto(origin+'/pro');
  await member.getByRole('heading',{name:'Owner access required',exact:true}).waitFor();
  assert.equal(await member.getByRole('heading',{name:'Owner statistics',exact:true}).count(),0);
  await member.getByRole('link',{name:'Settings',exact:true}).filter({visible:true}).click();
  const plan=member.getByRole('region',{name:'Pro plan',exact:true});
  await plan.getByText('Free',{exact:true}).waitFor();
  assert.doesNotMatch(await plan.innerText(),/PDF|library/i);
  await plan.getByLabel('Pro code',{exact:true}).fill(revoked);
  await plan.getByRole('button',{name:'Redeem code',exact:true}).click();
  await plan.getByRole('alert').waitFor();
  await plan.getByLabel('Pro code',{exact:true}).fill(code);
  await plan.getByRole('button',{name:'Redeem code',exact:true}).click();
  await plan.getByRole('status').filter({hasText:'Pro is active until'}).waitFor();
  await member.goto(origin+'/review');
  const insights=member.getByRole('region',{name:'Pro weekly insights',exact:true});
  await insights.getByText('One step for next week',{exact:true}).waitFor();
  await insights.getByText('focus minutes',{exact:true}).waitFor();
  await insights.getByRole('button',{name:'Last 4 weeks',exact:true}).click();
  await insights.getByText('4-week totals',{exact:true}).waitFor();
  assert.equal(await insights.locator('.pro-trend-week').count(),4);
  const today=new Date().toISOString().slice(0,10);
  const shift=(days)=>{const date=new Date(`${today}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);};
  await member.goto(origin+'/goals');
  await member.getByRole('button',{name:'Add goal',exact:true}).click();
  await member.getByLabel('Goal title',{exact:true}).fill('Exam chapters');
  await member.getByLabel('Target',{exact:true}).fill('20');
  await member.getByLabel('Unit',{exact:true}).fill('chapters');
  await member.getByLabel('Current value',{exact:true}).fill('4');
  await member.getByLabel('Target date (optional)',{exact:true}).fill(shift(42));
  await member.getByRole('button',{name:'Save goal',exact:true}).click();
  const checkpoints=member.getByRole('region',{name:'Weekly checkpoints for Exam chapters',exact:true});
  await checkpoints.getByText('Weekly checkpoints',{exact:true}).waitFor();
  await checkpoints.getByText('Needed each week',{exact:true}).waitFor();
  assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await member.goto(origin+'/');
  for(const [title,day] of [['Tomorrow load',shift(1)],['Missed review',shift(-1)]]) {
   await member.getByRole('button',{name:'Add task',exact:true}).click();
   await member.getByLabel('Title',{exact:true}).fill(title);
   await member.getByLabel('Date',{exact:true}).fill(day);
   await member.getByLabel('Deadline',{exact:true}).fill('17:15');
   await member.getByRole('button',{name:'Save task',exact:true}).click();
   await member.getByRole('dialog').waitFor({state:'hidden'});
  }
  await member.locator('details.home-tools > summary').click();
  await member.getByRole('button',{name:'Replan today',exact:true}).click();
  const replan=member.getByRole('dialog',{name:'Replan today'});
  await replan.getByText('Pro suggests a lighter deadline day for overdue tasks.',{exact:true}).waitFor();
  await replan.getByText(/Suggested lighter day:/).waitFor();
  const proposed=replan.getByRole('button',{name:/Move Missed review to/});
  assert.match(await proposed.innerText(),/Move to/);
  await proposed.click();
  await replan.getByText(/Missed review moved to/).waitFor();
  await owner.getByRole('button',{name:'Refresh statistics',exact:true}).click();
  await owner.getByRole('region',{name:'Owner statistics',exact:true}).getByText('Pro member',{exact:true}).waitFor();
  await member.goto(origin+'/settings');
  await fixture.expireStudyPro('pro-member@example.test');
  await member.reload(); await plan.getByText('Free',{exact:true}).waitFor();
  await plan.getByLabel('Pro code',{exact:true}).fill(code);
  await plan.getByRole('button',{name:'Redeem code',exact:true}).click();
  await plan.getByRole('status').filter({hasText:'This code has already been applied.'}).waitFor();
  assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log('Pro codes, owner statistics, mobile navigation and retired Study routes passed.');
 } finally {await Promise.all([ownerContext.close(),memberContext.close()]);}
}
