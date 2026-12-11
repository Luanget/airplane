import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname,join} from 'node:path';
import {chromium} from 'playwright-core';
import {freshData,STORAGE_KEY} from '../finance-storage.mjs';
import {THREADS_KEY} from '../ai/threads.mjs';

const baseline=process.env.AIRPLANE_BASELINE;
const screenshots=process.env.AIRPLANE_SCREENSHOTS;
const shellCache=root=>'airplane-shell:/:'+readFileSync(join(root,'sw.js'),'utf8').match(/SW_VERSION = '([^']+)'/)[1];
if(screenshots)mkdirSync(screenshots,{recursive:true});
let serving=baseline??'.';
const allowed=root=>new Set(['sw.js',...Array.from(readFileSync(join(root,'sw.js'),'utf8')
 .split('const assets')[0].matchAll(/'\.\/([^']+)'/g),match=>match[1])]);
const mime={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.png':'image/png',
 '.webmanifest':'application/manifest+json'};
const server=createServer((req,res)=>{
 let file=new URL(req.url,'http://localhost').pathname.slice(1);
 if(!file||file.endsWith('/'))file+='index.html';
 if(!allowed(serving).has(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',mime[extname(file)]??'text/plain');
 res.setHeader('Cache-Control','no-store');
 res.end(readFileSync(join(serving,file)));
});
await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
const origin='http://127.0.0.1:'+server.address().port;
const markdown=[
 '## 今日营养与账目','',
 '已核对 **午餐摄入**，晚餐计划保留。','',
 '| 食物 | 热量 kcal | 蛋白质 g | 碳水 g | 脂肪 g | 钠 mg |',
 '| --- | ---: | ---: | ---: | ---: | ---: |',
 '| 鸡胸肉 | 168 | 31 | 0 | 4.2 | 74 |',
 '| 牛奶 | 102 | 6.8 | 9.2 | 4.0 | 95 |',
 '| 午餐合计 | 270 | 37.8 | 9.2 | 8.2 | 169 |','',
 '1. 饮食',
 '   - 午餐已记录',
 '   - 晚餐保留原计划',
 '2. 财务',
 '   - 食品采购已核对',
 '   - 本次支出 **¥39.60**','',
 '```json','{"stock": 2, "meal": "午餐"}','```','',
 '[查看资料](https://example.org/guide)'
].join('\n');
const notes=['二'.repeat(20),'周末采购：牛奶、鸡蛋、芹菜、豆腐、荞麦面。'.repeat(14).slice(0,200),
 ('\n<说明>👩‍🍳长英文'+ 'A'.repeat(1000)).slice(0,1000)];
const finance=freshData();
finance.transactions=notes.map((note,i)=>({id:'summary-'+i,type:'expense',amount:[12,39.6,105.82][i],
 categoryId:finance.categories.find(row=>row.type==='expense').id,categoryName:['餐饮','食品采购','日常支出'][i],
 note,time:'12:0'+i,date:new Date().toLocaleDateString('en-CA'),...(i===1?{receiptKey:'test-receipt',receiptMerchant:'演示商店'}:{})}));
const fixture={active:'ui-format',threads:[{id:'ui-format',title:'排版验收',messages:[
 {role:'user',text:'核对午餐营养和采购账目。',carry:true},
 {role:'assistant',text:markdown,carry:true}
]}]};
const mobile=(width,colorScheme='light')=>({viewport:{width,height:760},deviceScaleFactor:2,
 isMobile:true,hasTouch:true,colorScheme});
let browser;
async function createContext(width,theme){
 const context=await browser.newContext(mobile(width,theme));
 await context.addInitScript(({book,ledger,THREADS_KEY,STORAGE_KEY})=>{
  const viewport=window.visualViewport;
  const resize=(height,offsetTop=0,width=innerWidth,offsetLeft=0)=>{
   Object.defineProperties(viewport,{height:{value:height??innerHeight,configurable:true},offsetTop:{value:offsetTop,configurable:true},
    width:{value:width,configurable:true},offsetLeft:{value:offsetLeft,configurable:true}});
   viewport.dispatchEvent(new Event('resize'));
   viewport.dispatchEvent(new Event('scroll'));
  };
  window.resizeKeyboardViewport=resize;
  if(!localStorage.getItem(THREADS_KEY))localStorage.setItem(THREADS_KEY,JSON.stringify(book));
  if(!localStorage.getItem(STORAGE_KEY))localStorage.setItem(STORAGE_KEY,JSON.stringify(ledger));
 },{book:fixture,ledger:finance,THREADS_KEY,STORAGE_KEY});
 return context;
}
async function screenshot(page,name,clip){
 if(!screenshots)return;
 await page.screenshot({path:join(screenshots,name+'.png'),animations:'disabled',clip});
}
async function waitChat(page){
 await page.waitForFunction(()=>typeof document.querySelector('.chat-composer')?.onsubmit==='function');
}
const noOverflow=page=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||['/usr/bin/google-chrome','/usr/bin/chromium'].find(existsSync),headless:true});
 if(baseline){
  const old=await createContext(390,'light'),page=await old.newPage();
  await page.goto(origin+'/assistant/');await waitChat(page);
  await page.locator('.chat-message.assistant').first().waitFor();
  assert.match(await page.locator('.chat-bubble.assistant').first().textContent(),/\*\*午餐摄入\*\*/);
  await page.locator(".chat-thread").evaluate(el=>{el.scrollTop=0;});
  await screenshot(page,'01-chat-before');
  await page.goto(origin+'/');
  await page.locator('[data-open-tx="summary-1"]').first().waitFor();
  await page.locator('[data-open-tx=summary-1]').first().evaluate(el=>el.scrollIntoView({block:'center'}));
  await screenshot(page,'03-finance-before');
  await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
  const initial=await page.evaluate(async(name)=>{
   return await caches.has(name)?(await (await caches.open(name)).keys()).length:0;
  },shellCache(baseline));
  assert.ok(initial>0,'initial 0.9.23 cache was not populated');
  serving='.';
  await page.evaluate(async()=>{
   const registration=await navigator.serviceWorker.ready;
   await registration.update();
   const until=Date.now()+10000;
   while(!registration.waiting&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
   if(!registration.waiting)throw Error('Updated shell did not reach waiting state');
   const claimed=new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
   registration.waiting.postMessage({type:'SKIP_WAITING'});
   await claimed;
  });
  const cache=shellCache('.');
  const updatedAssets=await page.evaluate(async(name)=>{
   const keys=await caches.keys();
   const fresh=await caches.open(name);
   const read=async path=>(await fresh.match(new URL(path,location.origin).href))?.text()??'';
   return [keys,...await Promise.all([read('/ai/chat.mjs'),read('/assistant/workspace.css'),read('/vendor/markdown-it.min.mjs')])];
  },cache);
  assert.ok(updatedAssets[0].includes(cache),JSON.stringify(updatedAssets[0]));
  assert.match(updatedAssets[1],/import \{markdownStream,renderMarkdown\}/);
  assert.match(updatedAssets[2],/\.markdown-table/);
  assert.match(updatedAssets[3],/markdown-it/);
  await old.setOffline(true);
  await page.goto(origin+'/assistant/');await waitChat(page);
  await page.locator('.markdown-table th').first().waitFor({timeout:6000}).catch(async error=>{
   const debug=await page.evaluate(()=>({version:document.querySelector('[data-version]')?.textContent,
    last:document.querySelector('.chat-transcript')?.textContent.slice(0,80),
    pathname:location.pathname,controller:navigator.serviceWorker.controller?.state}));
   throw Error(JSON.stringify(debug),{cause:error});
  });
  assert.equal(await page.locator('.markdown-table th').count(),6);
  await page.goto(origin+'/');
  assert.equal((await page.locator('[data-open-tx="summary-1"] .tx-sub').first().textContent()).endsWith('…'),true);
  await old.close();
  console.log('PASS pre-Markdown upgrade replaces cache including Markdown engine, CSS and finance rendering; offline history intact');
 }
 for(const width of [375,390,430])for(const theme of ['light','dark']){
  const context=await createContext(width,theme),page=await context.newPage();
  await page.goto(origin+'/assistant/');await waitChat(page);
  const heading=page.getByRole('heading',{name:'今日营养与账目'});
  await heading.waitFor();
  assert.equal(await page.locator('.markdown-table th').count(),6);
  assert.equal(await page.locator('.markdown-reply strong').first().textContent(),'午餐摄入');
  assert.equal(await page.locator('.markdown-reply ol ul li').count(),4);
  assert.match(await page.locator('.markdown-reply pre code').textContent(),/stock/);
  assert.equal(await page.getByRole('link',{name:'查看资料'}).getAttribute('rel'),'noopener noreferrer');
  assert.ok(await noOverflow(page));
  const table=page.locator('.markdown-table');
  const horizontal=await table.evaluate(el=>{
   const label=el.querySelector('td'),original=label.textContent;
   label.textContent='合成测试加长列以校验局部横向滚动'.repeat(2);
   el.scrollLeft=1000;
   const sizes=[el.scrollLeft,el.scrollWidth,el.clientWidth,document.documentElement.scrollWidth];
   label.textContent=original;
   return sizes;
  });
  assert.ok(horizontal[0]>0&&horizontal[1]>horizontal[2]&&horizontal[3]<=width+1,JSON.stringify(horizontal));
  if(width===390&&theme==='light'){
   await table.evaluate(el=>{el.closest('.chat-thread').scrollTop=0;});
   await screenshot(page,'06-chat-table-scrolled');
  }
  await table.evaluate(el=>{el.scrollLeft=0;el.closest('.chat-thread').scrollTop=0;});
  if(width===390)await screenshot(page,theme==='light'?'02-chat-after':'05-chat-dark');
  const options=page.getByLabel('附件和本轮权限',{exact:true});
  assert.equal(await page.locator('.composer-menu').isVisible(),false);
  await options.click();
  await page.getByText('添加照片',{exact:true}).waitFor();
  assert.equal(await page.getByText('体检附件',{exact:true}).isVisible(),true);
  assert.equal(await page.getByRole('checkbox',{name:'允许本轮查询本机数据'}).isChecked(),true);
  if(width===390&&theme==='dark')await screenshot(page,'09-compact-chat-options');
  await page.mouse.click(2,190);
  await page.locator('.composer-menu').waitFor({state:'hidden'});
  assert.equal(await page.locator('.assistant-conversation > .assistant-toolbar').count(),0);
  const rail=await page.locator('.composer-row').evaluate(row=>{
   const [add,input,send]=[row.querySelector('summary'),row.querySelector('textarea'),row.querySelector('[type=submit]')]
    .map(el=>el.getBoundingClientRect());
   return Math.max(add.bottom,input.bottom,send.bottom)-Math.min(add.top,input.top,send.top);
  });
  assert.ok(rail<=46,'idle composer must fit in one row');
  const textbox=page.getByRole('textbox',{name:'消息'});
  await textbox.focus();
  assert.equal(await textbox.evaluate(el=>{
   const style=getComputedStyle(el);
   const frame=getComputedStyle(el.closest('.composer-row'));
   return style.outlineStyle==='none'&&frame.boxShadow.includes('inset')&&style.fontSize==='16px';
  }),true);
  await page.setViewportSize({width,height:470});
  assert.equal(await textbox.evaluate(el=>document.activeElement===el&&
   el.getBoundingClientRect().bottom<=window.innerHeight+1),true);
  assert.ok(await noOverflow(page));
  await page.setViewportSize({width,height:760});
  await page.evaluate(()=>{
   document.querySelector('[data-status]').textContent='OpenAI 拒绝了请求参数（HTTP 400，参数 input[27].encrypted_content）';
   document.querySelector('[data-retry-request]').hidden=false;
   resizeKeyboardViewport(285,72);
  });
  await page.waitForFunction(()=>{
   const field=document.querySelector('.chat-composer textarea'),box=field.getBoundingClientRect();
   const send=document.querySelector('.chat-composer [type=submit]').getBoundingClientRect();
   const composer=field.closest('form').getBoundingClientRect();
   const {offsetTop,height}=visualViewport;
   return document.activeElement===field&&box.height>=44&&box.height<=70&&box.top>=offsetTop&&
    send.bottom<=composer.bottom+1&&composer.bottom<=offsetTop+height+1;
  },null,{timeout:2000});
  await textbox.fill('补记昨天的饮食，保留这条尚未发送的草稿。\n'.repeat(25));
  await page.evaluate(()=>resizeKeyboardViewport(245,104,innerWidth-28,14));
  await page.waitForFunction(()=>{
   const composer=document.querySelector('.chat-composer').getBoundingClientRect();
   const send=document.querySelector('.chat-composer [type=submit]').getBoundingClientRect();
   const field=document.querySelector('.chat-composer textarea').getBoundingClientRect();
   return send.bottom<=composer.bottom+1&&composer.bottom<=visualViewport.offsetTop+visualViewport.height+1&&
    field.height<=68&&field.left>=visualViewport.offsetLeft&&field.right<=visualViewport.offsetLeft+visualViewport.width&&
    send.right<=visualViewport.offsetLeft+visualViewport.width;
  },null,{timeout:2000});
  if(width===390&&theme==='dark'){
   await page.evaluate(()=>resizeKeyboardViewport(350,72));
   await page.waitForFunction(()=>document.querySelector('.assistant-shell').clientHeight===350);
   await page.evaluate(()=>{
    document.querySelector('[data-status]').textContent='';
    document.querySelector('[data-retry-request]').hidden=true;
   });
   const draft=await textbox.inputValue();
   await textbox.fill('补记昨天的午餐');
   await screenshot(page,'07-iphone-keyboard',{x:0,y:72,width,height:350});
   await textbox.fill(draft);
  }
  await textbox.blur();
  await page.evaluate(()=>resizeKeyboardViewport(null));
  assert.match(await textbox.inputValue(),/^补记昨天的饮食/);
  await page.goto(origin+'/');
  if(width===390&&theme==='light'){
   await page.locator('[data-open-tx=summary-1]').first().evaluate(el=>el.scrollIntoView({block:'center'}));
   await screenshot(page,'04-finance-after');
  }
  for(const [i,note] of notes.entries()){
   const row=page.locator('[data-open-tx="summary-'+i+'"]').first();
   const sub=await row.locator('.tx-sub').textContent();
   assert.equal(sub.endsWith('…'),i>0);
   assert.ok(Array.from(sub).length<25);
   assert.ok(await row.evaluate(el=>el.querySelector('.tx-money').getBoundingClientRect().right<=el.getBoundingClientRect().right));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
   await row.click();
   assert.equal(await page.locator('#txNote').inputValue(),note);
   await page.getByRole('button',{name:'取消',exact:true}).click();
  }
  await context.close();
 }
 console.log('PASS six-column mobile Markdown, nested lists, code, focus, draft and send during keyboard resize/pan, and 20/200/1000-character notes at 375/390/430px in both themes');

 const waitingContext=await createContext(390,'dark'),waitingPage=await waitingContext.newPage();
 await waitingPage.clock.install();
 await waitingContext.addInitScript(()=>{
  const request=window.fetch.bind(window);
  window.waitingRequests=0;
  window.fetch=(url,options)=>{
   if(url!=='https://api.openai.com/v1/responses')return request(url,options);
   window.waitingRequests++;
   return new Promise((resolve,reject)=>{
    options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
   });
  };
 });
 await waitingPage.goto(origin+'/assistant/');await waitChat(waitingPage);
 await waitingPage.evaluate(async()=>{
  await (await import('/ai/keys.mjs')).importKey('sk-synthetic-waiting-scroll-only');
  const book=(await import('/ai/threads.mjs')).threadBook(localStorage);
  for(let i=1;i<=6;i++)book.append('assistant','先前的回复 '+i+'\n\n'+('这是用于校验阅读位置的合成聊天记录。'.repeat(9)));
 });
 await waitingPage.reload();await waitChat(waitingPage);
 const waitingTextbox=waitingPage.getByRole('textbox',{name:'消息'});
 const waitingThread=waitingPage.locator('.chat-thread');
 const latest=()=>waitingThread.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop);
 await waitingTextbox.fill('检查等待时对话能否保持在这条消息附近');
 await waitingPage.evaluate(()=>resizeKeyboardViewport(285,72));
 await waitingPage.locator('.assistant-keyboard').waitFor();
 await waitingThread.evaluate(el=>{el.scrollTop=el.scrollHeight;});
 await waitingTextbox.evaluate(el=>el.addEventListener('blur',()=>{
  // The mobile viewport can reset while the keyboard closes, before submit.
  document.querySelector('.chat-thread').scrollTop=0;
 },{once:true}));
 await waitingPage.getByRole('button',{name:'发送',exact:true}).click();
 await waitingPage.evaluate(()=>resizeKeyboardViewport(null));
 await waitingPage.waitForFunction(()=>window.waitingRequests===1);
 await waitingPage.locator('.assistant-keyboard').waitFor({state:'detached'});
 assert.ok(await latest()<=2,'the new message moved out of view while waiting for the first response');
 await waitingPage.clock.fastForward(61000);
 await waitingPage.getByText('等待 OpenAI 开始回复超时。原消息仍在，可以重试。',{exact:true}).waitFor();
 assert.ok(await latest()<=2,'the latest message moved out of view on timeout');
 await waitingPage.getByRole('button',{name:'继续未完成任务',exact:true}).click();
 await waitingPage.waitForFunction(()=>window.waitingRequests===2);
 assert.ok(await latest()<=2,'the latest message moved out of view on retry');
 const earlier=await waitingThread.evaluate(el=>el.scrollTop=Math.min(el.scrollTop-80,36));
 assert.ok(earlier>0,'fixture must leave room to read older messages');
 await waitingPage.clock.fastForward(61000);
 await waitingPage.getByText('等待 OpenAI 开始回复超时。原消息仍在，可以重试。',{exact:true}).waitFor();
 assert.ok(Math.abs(await waitingThread.evaluate(el=>el.scrollTop)-earlier)<=1,'timeout interrupted reading older messages');
 await waitingPage.evaluate(()=>{
  let hidden=false;
  Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
  window.changeTestVisibility=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
 });
 await waitingThread.evaluate(el=>{el.scrollTop=96;});
 await waitingPage.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await waitingPage.evaluate(()=>{
  changeTestVisibility(true);
  document.querySelector('.chat-thread').scrollTop=0;
  changeTestVisibility(false);
 });
 await waitingPage.waitForFunction(()=>Math.abs(document.querySelector('.chat-thread').scrollTop-96)<=1,null,{timeout:2000});
 await waitingThread.evaluate(el=>{el.scrollTop=el.scrollHeight;});
 await waitingPage.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await waitingPage.evaluate(()=>{
  changeTestVisibility(true);
  const thread=document.querySelector('.chat-thread');
  thread.scrollTop=0;
  // Resume can finish its viewport layout a frame after visibility changes.
  requestAnimationFrame(()=>{thread.scrollTop=0;window.didResetOnResume=true;});
  changeTestVisibility(false);
 });
 await waitingPage.waitForFunction(()=>{
  const thread=document.querySelector('.chat-thread');
  return window.didResetOnResume&&thread.scrollHeight-thread.clientHeight-thread.scrollTop<=2;
 },null,{timeout:2000});
 await waitingThread.evaluate(el=>{el.scrollTop=124;});
 await waitingPage.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await waitingPage.reload();await waitChat(waitingPage);
 await waitingPage.waitForFunction(()=>Math.abs(document.querySelector('.chat-thread').scrollTop-124)<=1,null,{timeout:2000});
 await waitingContext.close();
 console.log('PASS send after keyboard reset, waiting and retry keep the latest message visible; background return and reload restore the reading position');

 const recovery=await createContext(390,'dark'),recoveryPage=await recovery.newPage();
 await recovery.addInitScript(()=>{
  const original=window.fetch.bind(window);
  window.fetch=(url,options)=>{
   if(url!=='https://api.openai.com/v1/responses')return original(url,options);
   const request=JSON.parse(options.body),input=request.input.at(-1).content;
   const first=Array.isArray(input)&&input.some(row=>row.type==='input_image');
   const attempts=Number(sessionStorage.getItem('recovery-attempts')??0)+1;
   sessionStorage.setItem('recovery-attempts',String(attempts));
   if(first){
    sessionStorage.setItem('photo-retry',JSON.stringify({input,auth:options.headers.Authorization}));
    if(attempts===1)return Promise.reject(new TypeError('fixture offline'));
    if(attempts===2)return Promise.resolve(new Response(JSON.stringify({error:{code:'invalid_api_key'}}),{status:401}));
   }
   const encoder=new TextEncoder();
   return Promise.resolve(new Response(new ReadableStream({start(controller){
    const emit=event=>controller.enqueue(encoder.encode('data: '+JSON.stringify(event)+'\n\n'));
    let closed=false;
    options.signal.addEventListener('abort',()=>{if(!closed){closed=true;controller.error(options.signal.reason);}},{once:true});
    window.recoveryStream={
     delta:delta=>emit({type:'response.output_text.delta',output_index:0,content_index:0,delta}),
     finish:text=>{
      emit({type:'response.completed',response:{status:'completed',output:[{type:'message',role:'assistant',
       content:[{type:'output_text',text}]}]}});closed=true;controller.close();
     }
    };
   }}),{headers:{'Content-Type':'text/event-stream'}}));
  };
 });
 await recoveryPage.goto(origin+'/assistant/');await waitChat(recoveryPage);
 await recoveryPage.evaluate(async()=>{await (await import('/ai/keys.mjs')).importKey('sk-synthetic-attachment-only');});
 const image=Buffer.from(await recoveryPage.evaluate(()=>document.createElement('canvas').toDataURL('image/png').split(',')[1]),'base64');
 await recoveryPage.locator('[name=image]').setInputFiles({name:'合成照片.png',mimeType:'image/png',buffer:image});
 await recoveryPage.getByRole('button',{name:'发送',exact:true}).click();
 const recoveryStatus=recoveryPage.locator('[data-status]'),recover=()=>recoveryPage.getByRole('button',{name:'继续未完成任务',exact:true});
 await recoveryStatus.filter({hasText:'请检查网络后继续原任务'}).waitFor();
 const originalRequest=await recoveryPage.evaluate(()=>sessionStorage.getItem('photo-retry'));
 assert.equal(await recoveryPage.locator('#assistant-settings-sheet').isVisible(),false);
 assert.equal(await recoveryPage.locator('[data-request-key]').isVisible(),false);
 await recoveryPage.reload();await waitChat(recoveryPage);await recover().click();
 await recoveryStatus.filter({hasText:'OpenAI 未接受这个 Key'}).waitFor();
 assert.equal(await recoveryPage.locator('#assistant-settings-sheet').isVisible(),false);
 assert.equal(await recoveryPage.locator('[data-request-key]').isVisible(),true);
 assert.equal(await recoveryPage.evaluate(()=>sessionStorage.getItem('photo-retry')),originalRequest);
 await recover().click();
 await recoveryPage.waitForFunction(()=>Boolean(window.recoveryStream));
 await recoveryPage.evaluate(()=>recoveryStream.delta('第一段已收到'));
 await recoveryPage.getByText('第一段已收到',{exact:true}).waitFor();
 await recoveryPage.getByRole('button',{name:'新对话',exact:true}).click();
 await recoveryPage.evaluate(()=>recoveryStream.delta('，离开后收到第二段'));
 await recoveryPage.locator('[data-toggle-threads]').click();
 await recoveryPage.locator('[data-thread-list] button').first().click();
 await recoveryPage.getByText('第一段已收到，离开后收到第二段',{exact:true}).waitFor();
 await recoveryPage.reload();await waitChat(recoveryPage);
 await recoveryPage.getByText('第一段已收到，离开后收到第二段',{exact:true}).waitFor();
 await recover().click();await recoveryPage.waitForFunction(()=>Boolean(window.recoveryStream));

 const recoveryBox=recoveryPage.getByRole('textbox',{name:'消息'});
 await recoveryBox.fill('发错的排队消息');
 await recoveryPage.getByRole('button',{name:'发送',exact:true}).click();
 await recoveryPage.getByRole('button',{name:/取消排队的消息：发错的排队消息/}).click();
 await recoveryStatus.filter({hasText:'已取消排队'}).waitFor();
 assert.equal(await recoveryBox.inputValue(),'发错的排队消息');
 await recoveryBox.fill('更正后的消息');
 await recoveryPage.getByRole('button',{name:'发送',exact:true}).click();
 await recoveryPage.getByRole('button',{name:'取消本条',exact:true}).click();
 await recoveryPage.getByText('已取消这条任务。',{exact:true}).waitFor();
 await recoveryPage.waitForFunction(()=>Number(sessionStorage.getItem('recovery-attempts'))===5);
 assert.equal(await recoveryPage.getByText('发错的排队消息',{exact:true}).count(),0);
 await recoveryPage.evaluate(()=>recoveryStream.finish('更正后的消息已收到'));
 await recoveryPage.getByText('更正后的消息已收到',{exact:true}).waitFor();
 await recovery.close();
 console.log('PASS attachment resume retains its photo and key; live reply survives thread switch and reload; cancellations unblock the next message');

 const context=await createContext(390,'light'),page=await context.newPage();
 const badRequests=[];
 await context.route('**/external-markdown.png',route=>{badRequests.push(route.request().url());return route.abort();});
 const unsafe='[JS](JaVaScRiPt:alert%281%29) [编码](jav&#97;script:evil) [data](data:text/html,evil)\n\n'+
  '<svg onload="window.markdownPwned=true"></svg><script>window.markdownPwned=true</script>\n\n'+
  '![外部图片](https://example.org/external-markdown.png)';
 await context.addInitScript(()=>{
  const fetchRequest=window.fetch.bind(window);
  window.fetch=(url,options)=>{
   if(url!=='https://api.openai.com/v1/responses')return fetchRequest(url,options);
   const encoder=new TextEncoder();
   return Promise.resolve(new Response(new ReadableStream({start(controller){
    const emit=event=>controller.enqueue(encoder.encode('data: '+JSON.stringify(event)+'\n\n'));
    window.replyFixture={
     delta:delta=>emit({type:'response.output_text.delta',output_index:0,content_index:0,delta}),
     end:text=>{
      emit({type:'response.completed',response:{status:'completed',output:[{type:'message',role:'assistant',
       content:[{type:'output_text',text}]}]}});controller.close();
     }
    };
   }}),{headers:{'Content-Type':'text/event-stream'}}));
  };
 });
 await page.goto(origin+'/assistant/');await waitChat(page);
 await page.evaluate(async()=>{await (await import('/ai/keys.mjs')).importKey('sk-synthetic-format-browser-only');});
 const send=async text=>{
  await page.getByRole('textbox',{name:'消息'}).fill(text);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.waitForFunction(()=>window.replyFixture);
 };
 const first=markdown.split('1. 饮食')[0].replace('今日营养与账目','实时营养表')
  .replace('| 鸡胸肉 |','| 供应商营养标签中的合成原味鸡胸肉示例 |');
 await send('测试流式排版和中断恢复');
 await page.evaluate(text=>window.replyFixture.delta(text),first);
 const live=page.locator('.agent-live');
 await live.getByRole('heading',{name:'实时营养表'}).waitFor();
 await page.evaluate(()=>{
  const row=document.querySelector('.agent-live');
  window.streamingHeading=row.querySelector('h2');window.streamingTable=row.querySelector('.markdown-table');
  window.streamingTable.scrollLeft=60;
  document.querySelector('.chat-thread').scrollTop=5;
 });
 const second='1. 饮食\n   - **补记完成**\n\n';
 await page.evaluate(text=>window.replyFixture.delta(text),second);
 await live.getByText('补记完成',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>{
  const row=document.querySelector('.agent-live');
  return [window.streamingHeading===row.querySelector('h2'),window.streamingTable===row.querySelector('.markdown-table'),
   window.streamingTable.scrollLeft,document.querySelector('.chat-thread').scrollTop];
 }),[true,true,60,5]);
 await page.reload();await waitChat(page);
 await page.locator('[data-pending-reply]').getByRole('heading',{name:'实时营养表'}).waitFor();
 await page.getByRole('button',{name:/继续未完成任务|重试这条消息/}).click();
 await page.waitForFunction(()=>window.replyFixture);
 const final=first+second+unsafe;
 await page.evaluate(text=>window.replyFixture.delta(text),final);
 await live.getByText('外部图片',{exact:false}).waitFor();
 const runningDetails=page.locator('.execution-details').filter({hasText:'本次执行详情'});
 await runningDetails.locator('summary').first().click();
 await runningDetails.locator('.execution-detail-body p').first().waitFor();
 await page.evaluate(()=>{
  const thread=document.querySelector('.chat-thread');
  window.reusedReply=document.querySelector('.agent-live');
  window.reusedExecution=document.querySelector('.execution-details[open]');
  thread.scrollTop=thread.scrollHeight;
  // Reproduce a viewport reset after the final DOM update, separately from streaming.
  const observer=new MutationObserver(()=>{
   observer.disconnect();
   requestAnimationFrame(()=>{thread.scrollTop=0;window.didResetAfterCompletion=true;});
  });
  observer.observe(window.reusedReply,{attributes:true,attributeFilter:['data-completed-task']});
 });
 await page.evaluate(text=>window.replyFixture.end(text),final);
 await live.waitFor({state:'detached'});
 await page.waitForFunction(()=>{
  const thread=document.querySelector('.chat-thread');
  return window.didResetAfterCompletion&&thread.scrollHeight-thread.clientHeight-thread.scrollTop<=2;
 });
 assert.deepEqual(await page.evaluate(()=>{
  const thread=document.querySelector('.chat-thread'),details=window.reusedExecution;
  return [details.isConnected,details.open,thread.scrollHeight-thread.clientHeight-thread.scrollTop<=2];
 }),[true,true,true],'completion must preserve the open execution panel and the latest message');
 const completed=page.locator('.chat-bubble.assistant').last();
 assert.equal(await completed.locator('script,svg,img,a').count(),0);
 assert.equal(await page.evaluate(()=>window.markdownPwned),undefined);
 assert.equal(await page.evaluate(()=>window.reusedReply.isConnected),true);
 assert.deepEqual(badRequests,[]);
 await page.evaluate(async({THREADS_KEY,final})=>{
  const {exportAiArchive,restoreAiArchive}=await import('/ai/archive.mjs');
  const archive=await exportAiArchive({finance:localStorage});
  if(archive.threads[0].messages.at(-1).text!==final)throw Error('raw Markdown changed');
  localStorage.removeItem(THREADS_KEY);
  await restoreAiArchive({finance:localStorage},JSON.parse(JSON.stringify(archive)));
 },{THREADS_KEY,final});
 await page.reload();await waitChat(page);
 await page.getByRole('heading',{name:'实时营养表'}).waitFor();
 assert.equal(await page.locator('.chat-bubble.assistant').last().locator('.markdown-table th').count(),6);
 await send('检查任务结束时不要拉走正在看的旧消息');
 const longReply=('这是一段用于校验结束位置的合成回复。'.repeat(30)+'\n\n').repeat(3);
 await page.evaluate(text=>window.replyFixture.delta(text),longReply);
 await live.getByText(/用于校验结束位置/).first().waitFor();
 const historyTop=await page.evaluate(()=>{
  const thread=document.querySelector('.chat-thread');
  thread.scrollTop=60;
  return thread.scrollTop;
 });
 assert.equal(historyTop,60);
 await page.evaluate(text=>window.replyFixture.end(text),longReply);
 await live.waitFor({state:'detached'});
 assert.equal(await page.locator('.chat-thread').evaluate(el=>el.scrollTop),historyTop);
 await page.goto(origin+'/');
 await page.evaluate(async()=>{
  const {readState,saveState}=await import('/health/storage.mjs'),health=await readState();
  health.local.agentReceipts=[{id:'test-receipt',date:'2026-11-21',merchant:'演示商店',total:3960,financeIds:['summary-1'],
   lines:[{name:'合成牛奶',quantity:2,unit:'盒',packAmount:250,packUnit:'mL',net:15.8}]}];
  await saveState(health,health.revision??0);
 });
 await page.locator('[data-open-tx="summary-1"]').first().click();
 await page.getByText('采购明细',{exact:true}).click();
 await page.getByText('2 盒 · 250 mL/件 · 实付 ¥15.80',{exact:true}).waitFor();
 await page.getByRole('button',{name:'取消',exact:true}).click();
 await page.locator('[data-open-tx="summary-2"]').first().click();
 const handwritten='\n'+notes[2]+'\n';
 await page.locator('#txNote').fill(handwritten);
 await page.getByRole('button',{name:'保存修改'}).click();
 await page.locator('#txNote').waitFor({state:'detached'});
 assert.equal(await page.evaluate(({STORAGE_KEY})=>JSON.parse(localStorage.getItem(STORAGE_KEY)).transactions.find(row=>row.id==='summary-2').note,{STORAGE_KEY}),handwritten);
 await context.close();
 console.log('PASS Markdown and open execution details preserve the viewport at completion, with reload and archive recovery, safe rendering and finance note regression');
 const photoContext=await createContext(390,'light'),photoPage=await photoContext.newPage();
 const photoRequests=[];
 await photoContext.route('https://api.openai.com/v1/responses',async route=>{
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization,content-type'};
  if(route.request().method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
  const input=route.request().postDataJSON();
  assert.equal(input.text.format.name,'photo_meal_estimate');
  assert.equal(input.model,'gpt-6.2-sol');
  assert.equal(input.reasoning.effort,'medium');
  assert.match(input.instructions,/可修改的单点估算/);
  assert.match(input.instructions,/合成偏好：说明酱汁用量/);
  assert.equal(input.input.length,1);
  const parts=input.input[0].content;
  const images=parts.filter(part=>part.type==='input_image');
  assert.deepEqual(parts.filter(part=>part.type==='input_text').map(part=>part.text),
   images.map((_,index)=>'图片 '+(index+1)));
  assert.ok(images.every(part=>part.detail==='high'));
  assert.equal(input.tools,undefined);
  assert.equal(input.store,false);
  photoRequests.push(images.length);
  await route.fulfill({headers,json:{status:'completed',output:[{type:'message',content:[{type:'output_text',
   text:JSON.stringify({name:'合成鸡肉饭',note:'按照片估计酱汁用量',
    order:{merchant:'合成餐饮店',dishes:['鸡肉饭（少饭）']},
    items:[
     {name:'米饭',amount:150,unit:'g',basisAmount:100,source:'label',images:[1],
      nutrients:{kcal:130,protein:3,carbs:28,fat:.3,sodium:9}},
     {name:'鸡肉和酱汁',amount:1,unit:'份',basisAmount:1,source:'estimate',images:[images.length],
      nutrients:{kcal:285,protein:23,carbs:3,fat:18,sodium:null}}
    ]})}]}]}});
 });
 await photoPage.goto(origin+'/health/');
 await photoPage.waitForFunction(()=>typeof document.querySelector('#quick-meal-photo')?.onchange==='function');
 const orderImage=await photoPage.evaluate(async()=>{
  await (await import('/ai/keys.mjs')).importKey('sk-synthetic-health-photo-only');
  const {SKILLS_KEY}=await import('/ai/skills.mjs');
  localStorage.setItem(SKILLS_KEY,JSON.stringify({overrides:{photos:{steps:'合成偏好：说明酱汁用量'}}}));
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d');ctx.fillStyle='#efe9db';ctx.fillRect(0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/png').split(',')[1];
 });
 const quick=photoPage.locator('#quick-meal-photo'),sheet=photoPage.locator('#quick-photo-sheet');
 const order={name:'合成订单截图.png',mimeType:'image/png',buffer:Buffer.from(orderImage,'base64')};
 const food={name:'合成餐食.png',mimeType:'image/png',buffer:image};
 const photoResult=()=>sheet.getByRole('button',{name:'确认已吃并记录',exact:true}).waitFor();
 const ledger=()=>photoPage.evaluate(async()=>{
  const {readState}=await import('/health/storage.mjs'),state=await readState();
  return {foods:state.local.foods,moves:state.local.stockMoves.length};
 });
 const before=await ledger();
 await quick.setInputFiles([order,food]);await photoResult();
 assert.equal(await sheet.locator('[name=kcal]').inputValue(),'480');
 await sheet.getByText('识别到的菜品和估算依据',{exact:true}).click();
 await sheet.getByText(/合成餐饮店.*鸡肉饭（少饭）/).waitFor();
 await sheet.getByText(/米饭.*150 g.*195 kcal/).waitFor();
 await screenshot(photoPage,'08-health-photo-estimate');
 assert.deepEqual(await ledger(),before);
 await sheet.getByRole('button',{name:'没吃',exact:true}).click();
 await sheet.waitFor({state:'hidden'});
 assert.deepEqual(await ledger(),before);
 await quick.setInputFiles(order);await photoResult();
 await sheet.getByLabel('补照片',{exact:true}).setInputFiles([food,{...order,name:'重复订单截图.png'}]);
 await sheet.getByText('依据 2 张照片',{exact:true}).waitFor();
 await photoResult();
 await sheet.locator('[name=kcal]').fill('420');
 await sheet.getByRole('button',{name:'确认已吃并记录',exact:true}).click();
 await sheet.waitFor({state:'hidden'});
 const after=await ledger();
 assert.equal(after.foods.length,before.foods.length+1);
 assert.equal(after.foods.at(-1).nutrition.kcal,420);
 assert.equal(after.foods.at(-1).nutrition.sodium,null);
 assert.equal(after.moves,before.moves);
 assert.deepEqual(photoRequests,[2,1,2]);
 await photoContext.close();
 console.log('PASS multi-photo order and food evidence on Sol, exact image deduplication on supplement, estimated total and manual ledger confirmation');
}finally{
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
}
