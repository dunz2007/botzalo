const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {LoginQRCallbackEventType:T}=require("zca-js");
const {QrLoginRegistry,QR_SDK_WINDOW_MS}=require("../src/web/qr-login-state");
const {createQrWebServer,startQrWebServer}=require("../src/web/qr-web-server");
const {loginQrWithAutoRefresh}=require("../src/web/qr-auto-login");

const password="test-password-2026";
const auth={Authorization:"Basic "+Buffer.from("admin:"+password).toString("base64")};
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wl2EAAAAASUVORK5CYII=","base64");
const image=png.toString("base64");
const image2=Buffer.concat([png,Buffer.from("test generation 2")]).toString("base64");
const fakeCredentials={cookie:[{name:"test",value:"fake-cookie-do-not-serve"}],imei:"fake-imei",userAgent:"fake-agent"};
async function serve(t,registry,pass=password) {
 const s=createQrWebServer(registry,pass);
 await new Promise(r=>s.listen(0,"127.0.0.1",r));
 t.after(()=>new Promise(r=>{s.close(r);s.closeAllConnections();}));
 return "http://127.0.0.1:"+s.address().port;
}
const silentSleep=async()=>{};
const actions={abort(){},retry(){},async saveToFile(){}};
function makeFile(t){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),"kairo-qr-test-"));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 return path.join(d,"qr.png");
}
test("public health and authenticated UI: no anonymous QR, cookies, or cached QR response",async t=>{
 const state=new QrLoginRegistry();
 state.showQr("bot_01",image);
 const base=await serve(t,state);
 assert.equal((await fetch(base+"/healthz")).status,200);
 for (const route of ["/login","/api/qr","/login.css","/login.js"]) {
   const r=await fetch(base+route);
   assert.equal(r.status,401);
   assert.match(r.headers.get("www-authenticate"),/Basic/);
   assert.ok(!(await r.text()).includes(image));
 }
 const page=await fetch(base+"/login",{headers:auth});
 assert.equal(page.status,200);
 assert.match(await page.text(),/Đăng nhập Zalo/);
 assert.match(page.headers.get("content-security-policy"),/frame-ancestors 'none'/);
 const api=await fetch(base+"/api/qr",{headers:auth});
 assert.match(api.headers.get("cache-control"),/no-store/);
 const result=await api.json();
 assert.deepEqual(result.accounts.map(s=>s.status),["waiting-scan"]);
 assert.equal(result.accounts[0].image,image);
 assert.ok(!JSON.stringify(result).includes("fake-cookie"));
 for(const s of ["scanned","connecting","ready","error"]) {
   state.set("bot_01",s);
   const data=await (await fetch(base+"/api/qr",{headers:auth})).json();
   assert.equal(data.accounts[0].status,s);
   assert.equal(data.accounts[0].image,undefined);
 }
 assert.equal((await fetch(base+"/src/database/bot.sqlite",{headers:auth})).status,404);
 assert.equal((await fetch(base+"/api/qr",{method:"POST",headers:auth})).status,405);
});
test("unset/weak password locks all QR routes but health still works",async t=>{
 for(const weak of ["","123456"]){
  const state=new QrLoginRegistry();state.showQr("bot_01",image);
  const base=await serve(t,state,weak);
  for(const route of ["/login","/api/qr"]){
   const res=await fetch(base+route,{headers:auth});
   assert.equal(res.status,503);assert.ok(!(await res.text()).includes(image));
  }
  assert.equal((await fetch(base+"/healthz")).status,200);
 }
});
test("wrong password is rate-limited and password in query string never authenticates",async t=>{
 const state=new QrLoginRegistry();state.showQr("bot_01",image);
 const base=await serve(t,state);
 assert.equal((await fetch(base+"/api/qr?password="+password)).status,401);
 const wrong={Authorization:"Basic "+Buffer.from("admin:wrong").toString("base64")};
 for(let i=0;i<10;i++)assert.equal((await fetch(base+"/api/qr",{headers:wrong})).status,401);
 assert.equal((await fetch(base+"/api/qr",{headers:wrong})).status,429);
 assert.equal((await fetch(base+"/healthz")).status,200);
});
test("registry hides stale QR even before SDK expiry notification",()=>{
 const s=new QrLoginRegistry(),now=1000;
 s.showQr("bot_01",image,now);
 assert.equal(s.snapshot(now+QR_SDK_WINDOW_MS-1)[0].image,image);
 assert.deepEqual(s.snapshot(now+QR_SDK_WINDOW_MS),[{id:"bot_01",status:"refreshing"}]);
 assert.throws(()=>s.showQr("bot_01","not png"),/QR/);
 s.showQr("bot_01",image2,now+QR_SDK_WINDOW_MS);
 assert.equal(s.snapshot(now+QR_SDK_WINDOW_MS)[0].image,image2);
});
test("QR expiry renews SDK attempt, stale callbacks cannot erase new QR, scan hides it",async t=>{
 const state=new QrLoginRegistry(),file=makeFile(t);
 let attempts=0,oldCallback,oldActions;
 const expectedApi={getOwnId:()=>"1234"};
 const zalo={loginQR:async(opts,cb)=>{
   attempts++;
   if(attempts===1){
    oldCallback=cb;
    return new Promise((resolve,reject)=>{
      oldActions={...actions,abort(){reject(new Error("Unable to login with QRCode"));}};
      cb({type:T.QRCodeGenerated,data:{image},actions:oldActions});
      assert.deepEqual(fs.readFileSync(file),png);
      assert.equal(state.snapshot()[0].image,image);
      cb({type:T.QRCodeExpired,data:null,actions:oldActions});
      assert.equal(state.snapshot()[0].status,"refreshing");
      assert.equal(fs.existsSync(file),false);
    });
   }
   cb({type:T.QRCodeGenerated,data:{image:image2},actions});
   assert.equal(state.snapshot()[0].image,image2);
   oldCallback({type:T.QRCodeExpired,data:null,actions:oldActions});
   assert.equal(state.snapshot()[0].image,image2);
   assert.equal(fs.readFileSync(file).toString("base64"),image2);
   cb({type:T.QRCodeScanned,data:{display_name:"test"},actions});
   assert.equal(state.snapshot()[0].status,"scanned");
   assert.equal(state.snapshot()[0].image,undefined);
   cb({type:T.GotLoginInfo,data:fakeCredentials,actions:null});
   return expectedApi;
 }};
 const result=await loginQrWithAutoRefresh(zalo,{qrPath:file},"bot_01",state,silentSleep);
 assert.equal(attempts,2);
 assert.equal(result.api,expectedApi);
 assert.deepEqual(result.loginInfo,fakeCredentials);
 assert.equal(state.snapshot()[0].status,"connecting");
 assert.ok(!JSON.stringify(state.snapshot()).includes("fake-cookie"));
 assert.equal(fs.existsSync(file),false);
});
test("SDK refusal regenerates, unexpected failures stop after bounded retries",async t=>{
 const state=new QrLoginRegistry(),file=makeFile(t);
 let calls=0;
 const zalo={loginQR:async(_,cb)=>{
    calls++;
    if(calls===1) return new Promise((resolve,reject)=>{
      const a={...actions,abort(){reject(new Error("declined"));}};
      cb({type:T.QRCodeGenerated,data:{image},actions:a});
      cb({type:T.QRCodeDeclined,data:{code:"test"},actions:a});
    });
    throw new Error("upstream failed");
 }};
 await assert.rejects(loginQrWithAutoRefresh(zalo,{qrPath:file},"bot_01",state,silentSleep),/Không thể thực hiện đăng nhập QR/);
 assert.equal(calls,4);
 assert.equal(state.snapshot()[0].status,"error");
 assert.equal(fs.existsSync(file),false);
});
test("Render port binds public HTTP; local disabled without password",async t=>{
 const state=new QrLoginRegistry();
 assert.equal(await startQrWebServer(state,{}),null);
 await assert.rejects(startQrWebServer(state,{PORT:"abc"}),/PORT/);
 const temp=require("node:http").createServer();
 await new Promise(r=>temp.listen(0,"127.0.0.1",r));const port=temp.address().port;
 await new Promise(r=>temp.close(r));
 const server=await startQrWebServer(state,{PORT:String(port),QR_WEB_PASSWORD:password});
 t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
 assert.equal(server.address().address,"0.0.0.0");
 assert.equal((await fetch("http://127.0.0.1:"+port+"/healthz")).status,200);
});
