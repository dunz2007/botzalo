require("reflect-metadata");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DataSource } = require("typeorm");
const { Account } = require("../src/database/entities/Account");
const { AccountBootstrapState } = require("../src/database/entities/AccountBootstrapState");
const { bootstrapAccounts } = require("../src/database/services/account-bootstrap.service");

const sample = JSON.parse(fs.readFileSync(path.join(__dirname,"../src/configs/account.json"),"utf8"));
const sampleAccount = sample[0];
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kairo-bootstrap-test-"));
  const dbPath = path.join(dir,"bot.sqlite");
  const file = path.join(dir,"account.json");
  const db = new DataSource({
    type:"sqlite", database:dbPath, synchronize:true, logging:false,
    entities:[Account,AccountBootstrapState],
  });
  await db.initialize();
  t.after(async () => {
    if (db.isInitialized) await db.destroy();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const write = records => fs.writeFileSync(file,JSON.stringify(records));
  const accounts = () => db.getRepository(Account);
  const state = () => db.getRepository(AccountBootstrapState);
  const run = () => bootstrapAccounts(db,file);
  return {db,file,write,accounts,state,run};
}

test("fresh SQLite database imports the shipped QR sample; saved login and ID survive restart", async t=>{
  const f = await setup(t);
  f.write(sample);
  assert.deepEqual(await f.run(),{status:"imported",count:1});
  let record = await f.accounts().findOneByOrFail({accountId:sampleAccount.accountId});
  assert.equal(record.loginMethod,"qr");
  assert.equal(record.cookie,null);
  assert.equal(record.role,"ADMIN");
  assert.equal(record.isActive,true);
  assert.equal(record.expirationDate,null);
  assert.deepEqual(JSON.parse(record.zaloConfig),sampleAccount.zaloConfig);
  assert.deepEqual(JSON.parse(record.proxyConfig),sampleAccount.proxyConfig);
  assert.equal(await f.state().count(),1);

  // Simulate normal QR login updating the stored ID and session.
  const storedCookie=JSON.stringify([{name:"test-cookie",value:"test-value"}]);
  await f.accounts().update({id:record.id},{
    accountId:"1234567890",loginMethod:"cookie",cookie:storedCookie,
    imei:"test-device",userAgent:"Test agent",
  });
  await f.db.destroy();
  await f.db.initialize();
  assert.deepEqual(await f.run(),{status:"already-completed",count:0});
  assert.equal(await f.accounts().count(),1);
  record = await f.accounts().findOneByOrFail({accountId:"1234567890"});
  assert.equal(record.cookie,storedCookie);
  assert.equal(record.loginMethod,"cookie");

  // Deliberate deletion is not undone by a subsequent startup.
  await f.accounts().delete({id:record.id});
  assert.deepEqual(await f.run(),{status:"already-completed",count:0});
  assert.equal(await f.accounts().count(),0);
});

test("pre-existing inactive account is never replaced or reactivated, even if sample is malformed",async t=>{
  const f=await setup(t);
  await f.accounts().save(f.accounts().create({
    accountId:"existing",loginMethod:"qr",role:"ADMIN",isActive:false
  }));
  fs.writeFileSync(f.file,"invalid json");
  assert.deepEqual(await f.run(),{status:"existing-accounts",count:0});
  const saved=await f.accounts().findOneByOrFail({accountId:"existing"});
  assert.equal(saved.isActive,false);
  assert.equal(await f.accounts().count(),1);
  await f.accounts().delete({accountId:"existing"});
  f.write(sample);
  assert.deepEqual(await f.run(),{status:"already-completed",count:0});
  assert.equal(await f.accounts().count(),0);
});

test("missing or empty config can be populated and retried; malformed file does not mark completion",async t=>{
  const f=await setup(t);
  assert.deepEqual(await f.run(),{status:"missing-file",count:0});
  f.write([]);
  assert.deepEqual(await f.run(),{status:"empty-file",count:0});
  fs.writeFileSync(f.file,"not JSON secret marker test");
  await assert.rejects(f.run(), error=>/JSON hợp lệ/.test(error.message) && !error.message.includes("secret marker"));
  assert.equal(await f.state().count(),0);
  assert.equal(await f.accounts().count(),0);
  f.write(sample);
  assert.deepEqual(await f.run(),{status:"imported",count:1});
});

test("duplicate and unsafe account IDs reject the whole batch",async t=>{
  const f=await setup(t);
  for(const second of [{...sampleAccount},{...sampleAccount,accountId:"../bad"},{...sampleAccount,accountId:"other",role:"WRONG"}]){
    f.write([sampleAccount,second]);
    await assert.rejects(f.run(),/cấu hình tài khoản thứ 2 không hợp lệ/);
    assert.equal(await f.state().count(),0);
    assert.equal(await f.accounts().count(),0);
  }
});

test("multiple valid accounts preserve explicit disabled status, role, expiry, and optional cookie config",async t=>{
  const f=await setup(t);
  const expires="2030-01-01T00:00:00.000Z";
  const cookie=[{name:"test",value:"fake-cookie"}];
  f.write([sampleAccount,{
    accountId:"second",loginMethod:"cookie",isActive:false,role:"PRO",
    expirationDate:expires,cookie,imei:"test-imei",userAgent:"Test agent"
  }]);
  assert.deepEqual(await f.run(),{status:"imported",count:2});
  const row=await f.accounts().findOneByOrFail({accountId:"second"});
  assert.equal(row.isActive,false);
  assert.equal(row.role,"PRO");
  assert.equal(row.expirationDate.toISOString(),expires);
  assert.deepEqual(JSON.parse(row.cookie),cookie);
  assert.equal(row.imei,"test-imei");
});

test("failure while writing the completion marker rolls back imported accounts",async t=>{
  const f=await setup(t);
  f.write(sample);
  await f.db.query("CREATE TRIGGER fail_bootstrap BEFORE INSERT ON account_bootstrap_state BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  await assert.rejects(f.run(),/Không thể thiết lập tài khoản/);
  assert.equal(await f.accounts().count(),0);
  assert.equal(await f.state().count(),0);
  await f.db.query("DROP TRIGGER fail_bootstrap");
  assert.deepEqual(await f.run(),{status:"imported",count:1});
});
