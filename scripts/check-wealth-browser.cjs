// Isolated local test. Start a fixture build on 127.0.0.1:3847 only, with the loopback Supabase URL below.
if(process.env.NEXT_PUBLIC_SUPABASE_URL!=='http://127.0.0.1:54321') throw Error('Fixture configuration required')
const http=require('node:http'),assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright-core')
const id='11111111-1111-4111-8111-111111111111'
const user={id,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}}
const db=http.createServer((req,res)=>{
 const path=req.url.split('?')[0]
 res.setHeader('Content-Type','application/json')
 if(path.startsWith('/auth/v1/user'))return res.end(JSON.stringify(user))
 let data=path.endsWith('/user_risk_profile')?[{onboarded_at:new Date().toISOString()}]:path.endsWith('/assets')?[{name:'Test cash',current_value:12500,category:'cash'}]:path.endsWith('/user_ui_prefs')?[{mode:'simple',ui_mode:'simple'}]:[]
 res.setHeader('Content-Range',data.length?'0-0/1':'*/0')
 res.end(JSON.stringify(req.headers.accept?.includes('object')?data[0]??null:data))
})
db.listen(54321,'127.0.0.1',async()=>{
let browser
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
 const base='http://127.0.0.1:3847'
 const page=await browser.newPage()
 page.setDefaultTimeout(6000)
 page.on('pageerror',e=>console.log('APP ERROR',e.message.slice(0,120)))
 await page.goto(base+'/plan',{waitUntil:'domcontentloaded',timeout:30000})
 assert.match(page.url(),/login/)
 const session={user,access_token:'fixture-access',expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'fixture-refresh',token_type:'bearer'}
 await page.context().addCookies([{name:'sb-127-auth-token',value:'base64-'+Buffer.from(JSON.stringify(session)).toString('base64url'),url:base}])
 for(const width of [390,1440]){
  await page.setViewportSize({width,height:900})
  await page.goto(base+'/plan',{waitUntil:'domcontentloaded',timeout:30000})
  console.log(width,page.url(),(await page.locator('body').innerText()).slice(0,130))
  await page.getByText('Your money plan',{exact:true}).waitFor()
  assert.ok((await page.locator('body').innerText()).includes('$12,500.00'))
  await page.getByText('Hide plan',{exact:true}).click()
  assert.equal(await page.getByText('Your money plan',{exact:true}).isVisible(),false)
  await page.getByText('Show plan',{exact:true}).click()
  await page.getByText('Compare tax lots',{exact:true}).click()
  await page.getByPlaceholder('1000,700,5,25').fill('1000,700,5,25')
  await page.getByText(/Lot 1 .*73.75/).waitFor()
  await page.getByText('Compare tax lots',{exact:true}).click()
  await page.getByRole('button',{name:'Tax reserve',exact:true}).click()
  for(const [i,n] of ['2000','500','1000','200'].entries())await page.locator('input[type=number]:visible').nth(i).fill(n)
  await page.getByText('Use in cash plan').click()
  assert.equal(await page.getByLabel('Additional tax reserve').inputValue(),'1300.00')
  await page.getByRole('button',{name:'Business',exact:true}).click()
  assert.equal(await page.getByLabel('Additional tax reserve').inputValue(),'')
  await page.getByRole('button',{name:'Performance',exact:true}).click()
  await page.getByText('Review consecutive monthly statements').click()
  await page.getByLabel('Monthly CSV').fill('month,opening,closing,deposits,withdrawals,benchmark_pct\n2026-01,100,120,0,0,10\n2026-02,120,214,100,0,0')
  await page.getByText('2 consecutive months',{exact:false}).waitFor()
  await page.getByText('Business records and Bright OS',{exact:true}).click()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  console.log('PASS',width)
  await page.goto(base+'/dashboard',{waitUntil:'domcontentloaded',timeout:30000})
  console.log('dashboard',page.url(),(await page.locator('body').innerText()).slice(0,280))
  await page.getByText('Plan your next dollar',{exact:true}).waitFor()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  console.log('Dashboard PASS',width)
 }
} catch(e){console.error(e.message);process.exitCode=1}finally{await browser?.close();db.closeAllConnections();db.close()}
})
