const { ffmpegCommand, ffprobeCommand } = require("../src/utils/autodow-ffmpeg.util");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const axios = require("axios").default;
const { offerFileAttachment, handleFileConfirmation, CONFIRM_TTL_MS } = require("../src/utils/autodow-confirm.util");
const { AnyEventTypeEnum } = require("../src/common/enums");
const { default: command } = require("../src/modules/commands/autodow2");

const event = { threadId: "100", type: 1, data: { uidFrom: "1234", msgId: "10" } };
const context = { appConfig: { getConfig: () => "." } };
const reason = { kind: "native-failed", stage: "sendVideo" };
const original = Buffer.from("test-original-file");
function temp(t, ext = ".mp4") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autodow-confirm-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "original" + ext);
  fs.writeFileSync(file, original);
  return file;
}
function fakeAPI() {
  const history = [];
  let next = 8000;
  const api = {
    sendMessage: async (payload, threadId, type) => {
      history.push({ kind: "message", payload, threadId, type });
      return { message: { msgId: ++next }, attachment: [] };
    },
    undo: async (payload, threadId, type) => history.push({ kind: "undo", payload, threadId, type }),
  };
  return { api, history };
}
function reaction(id = "8001", opts = {}) {
  return {
    threadId: opts.threadId ?? "100",
    isGroup: opts.isGroup ?? true,
    data: {
      uidFrom: opts.userId ?? "1234",
      msgId: "99999", // Must not be used as the recall target.
      content: {
        rIcon: opts.icon ?? "/-heart",
        rType: opts.rType ?? 0,
        rMsg: [{ gMsgID: id, cMsgID: "456789", msgType: 0 }],
      },
    },
  };
}
function attachments(history) { return history.filter(c => c.payload?.attachments); }

test("video fallback: only original sender in same thread can confirm; recall prompt and upload exactly once", async t => {
  const { api, history } = fakeAPI();
  const file = temp(t);
  assert.equal(await offerFileAttachment(api, event, file, "Demo", reason), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(history.length, 1);
  assert.match(history[0].payload.msg, /Không gửi được video trực tiếp.*sendVideo/);
  assert.match(history[0].payload.msg, /Thả cảm xúc/);
  assert.equal(attachments(history).length, 0);
  for (const r of [
    reaction("8001", {userId:"9999"}),
    reaction("8001", {threadId:"101"}),
    reaction("8001", {isGroup:false}),
    reaction("8001", {icon:""}),
    reaction("8001", {rType:-1}),
    reaction("8002"),
  ]) await handleFileConfirmation(api, r);
  const other = fakeAPI();
  await handleFileConfirmation(other.api, reaction());
  assert.equal(other.history.length, 0);
  assert.equal(history.length, 1);
  await Promise.all([
    command.anyHandler(api, context, {type:AnyEventTypeEnum.REACTION,data:reaction()}),
    handleFileConfirmation(api, reaction()),
    handleFileConfirmation(api, reaction()),
  ]);
  assert.equal(history.length, 3);
  assert.deepEqual(history[1], {kind:"undo",payload:{msgId:"8001",cliMsgId:"456789"},threadId:"100",type:1});
  const sent = attachments(history);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.attachments[0].filename, "media.mp4");
  assert.deepEqual(sent[0].payload.attachments[0].data, original);
  await handleFileConfirmation(api, reaction());
  assert.equal(history.length, 3);
});

test("expired request never uploads or recalls", async t => {
  const { api, history } = fakeAPI();
  assert.equal(await offerFileAttachment(api, event, temp(t), "Demo", reason), true);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + CONFIRM_TTL_MS + 1000);
  await handleFileConfirmation(api, reaction());
  assert.equal(history.length, 1);
});

test("confirmed upload failure is reported, not automatically retried", async t => {
  const { api, history } = fakeAPI();
  const baseSend = api.sendMessage;
  api.sendMessage = async (...args) => {
    const res = await baseSend(...args);
    if (args[0]?.attachments) throw new Error("upload failed");
    return res;
  };
  assert.equal(await offerFileAttachment(api, event, temp(t, ".mp3"), "Demo", {kind:"voice-success"}), true);
  await handleFileConfirmation(api, reaction());
  assert.equal(history[1].kind, "undo");
  assert.equal(attachments(history).length, 1);
  assert.match(history[3].payload, /Không gửi được file/);
  await handleFileConfirmation(api, reaction());
  assert.equal(history.length, 4);
});

test("recall rejected by Zalo still honors explicit confirmation, without retry", async t => {
  const { api, history } = fakeAPI();
  api.undo = async () => { throw new Error("recall denied"); };
  assert.equal(await offerFileAttachment(api, event, temp(t), "Demo", reason), true);
  await handleFileConfirmation(api, reaction());
  assert.equal(attachments(history).length, 1);
  await handleFileConfirmation(api, reaction());
  assert.equal(attachments(history).length, 1);
});

const ffmpegOK = spawnSync(ffmpegCommand(),["-version"],{stdio:"ignore"}).status===0 &&
  spawnSync(ffprobeCommand(),["-version"],{stdio:"ignore"}).status===0;
test("successful native voice: command offers original MP3, sends it only on reaction and recalls offer", {skip:!ffmpegOK}, async t => {
  const file = temp(t,".mp3");
  execFileSync(ffmpegCommand(), ["-nostdin","-hide_banner","-loglevel","error","-y","-f","lavfi","-i","sine=frequency=440:duration=1","-c:a","libmp3lame",file]);
  const audio = fs.readFileSync(file);
  const old = process.env.HEOHONG_API_KEY;
  process.env.HEOHONG_API_KEY = "test-key";
  t.after(() => { if (old === undefined) delete process.env.HEOHONG_API_KEY; else process.env.HEOHONG_API_KEY=old; });
  const link = "https://soundcloud.com/demo/sample", url = "https://cdn.example.com/audio.mp3";
  let downloads = 0;
  t.mock.method(axios, "get", async request => {
    if (request === "https://heohong.site/dowall") return {data:{status:true,data:{platform:"soundcloud",data:{title:"Demo",author:"Tester",links:[{quality:"128",ext:"mp3",url}]}}}};
    assert.equal(request, url);
    downloads++;
    return {data:audio,headers:{"content-type":"audio/mpeg"}};
  });
  const { api, history } = fakeAPI();
  api.uploadAttachment = async files => {
    assert.equal(files[0].filename, "audio.m4a");
    return [{fileType:"others",fileUrl:"https://cdn.example.com/voice.m4a"}];
  };
  api.sendVoice = async (payload,threadId,type) => history.push({kind:"voice",payload,threadId,type});
  await command.run(api, context, {...event,data:{...event.data,content:".autodow2 "+link}}, [link]);
  assert.deepEqual(history.map(c=>c.kind), ["message","voice","message"]);
  assert.match(history[2].payload.msg, /Đã gửi voice thành công.*MP3/);
  assert.equal(attachments(history).length, 0);
  await command.anyHandler(api, context, {type:AnyEventTypeEnum.REACTION,data:reaction("8002")});
  assert.equal(history[3].kind, "undo");
  assert.equal(history[3].payload.msgId, "8002");
  assert.equal(attachments(history).length, 1);
  assert.equal(attachments(history)[0].payload.attachments[0].filename, "media.mp3");
  assert.deepEqual(attachments(history)[0].payload.attachments[0].data, audio);
  assert.equal(downloads, 1);
});
