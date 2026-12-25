const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const os=require("node:os");
const sharp=require("sharp");
const {safeLoginDiagnostic}=require("../src/web/qr-auto-login");
const {getZaloImageMetadata}=require("../src/utils/zalo-image-metadata.util");

// Exercise the actual installed SDK request implementation without network,
// not a mock of the cookie parser. The old beta split at a comma in Expires.
test("zca-js preserves repeated Set-Cookie headers and an Expires date with comma", async()=>{
 const dir=path.dirname(require.resolve("zca-js"));
 const {createContext}=require(path.join(dir,"context.cjs"));
 const {request}=require(path.join(dir,"utils.cjs"));
 const ctx=createContext();
 ctx.userAgent="Test user agent";
 ctx.options.logging=false;
 ctx.options.polyfill=async()=>{
   const headers=new Headers();
   headers.append("set-cookie","sample_one=test-one; Domain=.zalo.me; Path=/; Expires=Wed, 18 Mar 2037 12:00:00 GMT");
   headers.append("set-cookie","sample_two=test-two; Domain=.zalo.me; Path=/; HttpOnly");
   return new Response("{}",{headers});
 };
 await request(ctx,"https://chat.zalo.me/test");
 const cookies=ctx.cookie.toJSON().cookies;
 assert.equal(cookies.length,2);
 assert.equal(cookies.find(c=>c.key==="sample_one").expires,"2037-03-18T12:00:00.000Z");
 assert.equal(cookies.find(c=>c.key==="sample_two").httpOnly,true);
});

test("image metadata adapter preserves SDK image upload dimensions and size",async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kairo-sharp-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,"test.png");
 await sharp({create:{width:12,height:7,channels:3,background:"white"}}).png().toFile(file);
 const meta=await getZaloImageMetadata(file);
 assert.deepEqual(meta,{width:12,height:7,size:fs.statSync(file).size});
 // SDK image metadata extraction calls the supplied adapter.
 const sdkDir=path.dirname(require.resolve("zca-js"));
 const {createContext}=require(path.join(sdkDir,"context.cjs"));
 const {getImageMetaData}=require(path.join(sdkDir,"utils.cjs"));
 const ctx=createContext(); ctx.options.imageMetadataGetter=getZaloImageMetadata;
 assert.deepEqual(await getImageMetaData(ctx,file),{fileName:"test.png",totalSize:meta.size,width:12,height:7});
});

test("login diagnostics classify known errors without printing response secrets",()=>{
 assert.match(safeLoginDiagnostic(new Error("Can't login")),/Zalo chưa cấp phiên/);
 assert.equal(safeLoginDiagnostic({message:"SQL statement and cookie=private secret",code:"SQLITE_CONSTRAINT"}),"SQLITE_CONSTRAINT");
 assert.match(safeLoginDiagnostic(new Error("Failed to fetch server info: private secret")),/thông tin máy chủ/);
 assert.ok(!safeLoginDiagnostic(new Error("Response: private secret")).includes("private secret"));
});
