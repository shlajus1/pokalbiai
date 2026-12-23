// Paleidžia tests/run.sh: node nusiskundimai.js <laikinas katalogas> <valid|scan|send|native>
const {chromium,devices}=require('playwright');const [,,S,part]=process.argv;
const ok=(c,m)=>console.log(c?'ok  ':'FAIL',m);const U='http://localhost:8123/nusiskundimai/';
const pick=(p,t)=>p.locator('.chips label',{hasText:t}).first().click();
const fill=async p=>{await p.fill('#client','Autoaibė | Plungė');await p.fill('#order','to26-123456');await p.fill('#place','Plungė, "A&B" g. 1');await pick(p,'Prekių trūkumas');await p.fill('#code0','4771234567893');await p.fill('#qty0','6');await p.fill('#desc','Užsakyta 10, gauta 4 & <b>');await pick(p,'Pristatyti');};
const T={
async valid(p){await p.screenshot({path:S+'/1.png'});await p.click('text=Paruošti laišką');ok(await p.locator('.err').count()==6,'6 errors');await p.screenshot({path:S+'/2.png'});
 await pick(p,'Kita');await p.click('text=Paruošti laišką');ok(await p.locator('.err').count()==6,'Kita needs text');
 await fill(p);await p.click('#addItem');await p.fill('#code1','ABC');await p.click('text=Paruošti laišką');ok(await p.locator('.err').count()==1,'qty missing blocked');
 await p.setViewportSize({width:320,height:640});await p.emulateMedia({colorScheme:'dark'});await p.screenshot({path:S+'/5.png'});ok(await p.evaluate(()=>document.documentElement.scrollWidth<=320),'no hscroll 320');},
async native(p){await p.addInitScript(()=>{window.Native={send:(...a)=>window.sent=a,copy:t=>window.copied=t}});await p.reload();await p.waitForSelector(".prod");await fill(p);await p.setInputFiles("#photoInput",[S+"/bar.png",S+"/p2.jpg"]);await p.waitForFunction(()=>document.querySelectorAll("#photos img").length==2);await p.click("text=Paruošti laišką");ok(!await p.locator("#copyPhotos").isVisible()&&await p.locator("#photoAuto").isVisible(),"native: auto attach text");await p.click("#openMail");await p.waitForFunction(()=>window.sent);const r=await p.evaluate(()=>[sent[0],sent[1],JSON.parse(sent[3]).map(x=>x.slice(0,4))]);ok(r[0]=="ks@getz.lt"&&r[2].length==2&&r[2].every(x=>x=="/9j/"),"native send "+JSON.stringify(r));ok(await p.evaluate(()=>onBack())&&!await p.evaluate(()=>onBack()),"native back");},
async scan(p){await p.click('[data-scan]');await p.waitForFunction(()=>document.getElementById('code0').value,null,{timeout:12000}).catch(async()=>console.log(await p.textContent('#scanMsg')));
 ok(await p.inputValue('#code0')=='4771234567893','scan '+await p.inputValue('#code0'));ok(!await p.evaluate(()=>document.getElementById('video').srcObject),'camera released');
 await p.evaluate(()=>{document.querySelector('[data-scan]').click();document.getElementById('closeScan').click()});await p.waitForTimeout(1500);ok(!await p.evaluate(()=>document.getElementById('video').srcObject),'camera released on early cancel');},
async send(p,x){await fill(p);await p.setInputFiles('#photoInput',[S+'/bar.png',S+'/p2.jpg',S+'/p2.jpg']);await p.waitForFunction(()=>document.querySelectorAll('#photos img').length==3);
 await p.click('text=Paruošti laišką');await p.screenshot({path:S+'/3.png'});
 const u=new URL(await p.getAttribute('#openMail','href'));console.log(u.pathname+'\n'+u.searchParams.get('subject')+'\n'+u.searchParams.get('body'));
 await p.click('#copyPhotos');await p.waitForFunction(()=>/ukopij/.test(document.getElementById('toast').textContent));console.log(await p.textContent('#toast'));
 console.log('clip',await p.evaluate(async()=>{const i=(await navigator.clipboard.read())[0];const q=await i.getType('image/png');const m=await createImageBitmap(q);return[i.types,q.size,m.width,m.height]}));
 await p.evaluate(()=>document.getElementById('openMail').addEventListener('click',e=>e.preventDefault()));
 await p.click('#openMail');await p.waitForTimeout(700);await p.reload();ok(await p.locator('#sendDlg').isVisible()&&(await p.textContent('#sendTitle')).startsWith('Ar'),'asks after reload');
 await p.click('#markSent');await p.waitForSelector('article');await p.reload();await p.waitForSelector('.prod');
 ok(await p.inputValue('#client')=='','draft cleared');ok(await p.textContent('#openCount')=='1','registered, count 1');
 await p.fill('#order','TO26-123456');ok(await p.locator('#dup').isVisible(),'dup');
 await p.click('nav >> text=Registras');await p.click('article summary');await p.screenshot({path:S+'/4.png'});await p.click('[data-a=done]');await p.waitForSelector('article .done');ok(1,'done');
 await p.evaluate(()=>navigator.serviceWorker.ready);await x.setOffline(true);await p.reload();await p.waitForSelector('.prod');ok(1,'offline');}};
(async()=>{const b=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-video-capture='+S+'/bar.mjpeg']});
const x=await b.newContext({...devices['iPhone 13'],defaultBrowserType:undefined,permissions:['camera','clipboard-read','clipboard-write'],locale:'lt-LT'});x.setDefaultTimeout(5000);
const p=await x.newPage();p.on('pageerror',e=>console.log('PAGEERR',e.message));p.on('console',m=>m.type()=='error'&&console.log('CONSOLE',m.text()));
try{await p.goto(U);await p.waitForSelector('.prod');await T[part](p,x)}catch(e){console.log('FAIL',part,e.message.slice(0,400))}await b.close()})()
