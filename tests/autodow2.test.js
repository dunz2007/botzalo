// Chạy: node -r ts-node/register --test tests/autodow2.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const axios = require("axios").default;
const { default: command, findSupportedLink, selectMedia } = require("../src/modules/commands/autodow2");

const link = "https://www.youtube.com/watch?v=abc&t=2";
const video = (quality, id) => ({ type: "video", extension: "mp4", quality, url: "https://cdn.example.com/" + id });
const image = { type: "image", extension: "png", url: "https://cdn.example.com/pic" };
const audio = { type: "audio", extension: "mp3", url: "https://cdn.example.com/song" };

function fixture(content, type = 1, isSelf = false) {
  const messages = [];
  const event = { data: { content, msgId: "1", uidFrom: "1234" }, threadId: "123", type, isSelf };
  const api = {
    getOwnId: () => "bot-id",
    sendMessage: async (payload, threadId, threadType) => {
      for (const filePath of payload.attachments || []) {
        if (typeof filePath === "string") assert.ok(fs.existsSync(filePath));
        else assert.ok(Buffer.isBuffer(filePath.data));
      }
      messages.push({ payload, threadId, type: threadType });
      return { message: { msgId: 1000 + messages.length } };
    },
    undo: async () => {},
  };
  const context = {
    appConfig: { getConfig: () => "." },
    db: {
      account: {
        findOne: async () => ({ isActive: true, role: "FREE", expirationDate: new Date(Date.now() + 60000) }),
      },
    },
  };
  return { messages, event, api, context };
}

function mockAxios(t, medias, failUrl) {
  const calls = [];
  t.mock.method(axios, "get", async (url, options) => {
    calls.push({ url, options });
    if (url.includes("heohong.site/dowall")) {
      assert.equal(options.params.apikey, "test-key");
      assert.equal(options.params.url, link);
      assert.equal(options.headers, undefined);
      return { data: { status: true, data: { platform: "youtube", data: { author: "Test", title: "Media", medias } } } };
    }
    if (url === failUrl) throw new Error("mock download error");
    const type = url.endsWith("pic") ? "image/png" : url.endsWith("song") ? "audio/mpeg" : "video/mp4";
    return { data: Buffer.from("mock-media"), headers: { "content-type": type } };
  });
  return calls;
}

function setEnv(t, auto = "true", key = "test-key") {
  const oldKey = process.env.HEOHONG_API_KEY;
  const oldAuto = process.env.AUTODOW2_AUTO;
  if (key) process.env.HEOHONG_API_KEY = key;
  else delete process.env.HEOHONG_API_KEY;
  process.env.AUTODOW2_AUTO = auto;
  t.after(() => {
    if (oldKey === undefined) delete process.env.HEOHONG_API_KEY;
    else process.env.HEOHONG_API_KEY = oldKey;
    if (oldAuto === undefined) delete process.env.AUTODOW2_AUTO;
    else process.env.AUTODOW2_AUTO = oldAuto;
  });
}

test("recognizes actual platform domains, multiple links and query strings", () => {
  assert.deepEqual(findSupportedLink("hello https://other.example " + link + "."), { url: link, platform: "YOUTUBE" });
  assert.equal(findSupportedLink("https://youtube.com.evil.example/something"), null);
  assert.equal(findSupportedLink("https://evil.example/?q=https://youtube.com"), null);
  assert.equal(findSupportedLink("https://evil.example/facebook.com"), null);
  assert.equal(findSupportedLink("https://www.facebook.com@evil.example/"), null);
  assert.equal(findSupportedLink(null), null);
  assert.equal(findSupportedLink("https://fb.watch/abc").platform, "FACEBOOK");
});

test("selects numeric quality, Douyin non-watermarked HD, skips separate MP3 with video", () => {
  const list = [video("720p", "low"), video("1080p", "high"), image, image, audio];
  assert.deepEqual(selectMedia(list, "YOUTUBE").map(x => x.url), [
    "https://cdn.example.com/high", image.url
  ]);
  const clean = video("HD No Watermark", "clean");
  assert.equal(selectMedia([...list, clean], "DOUYIN")[0].url, clean.url);
  assert.deepEqual(selectMedia(null, "YOUTUBE"), []);
});

test("manual command prompts for failed video, sends image and confirms file only after reaction", async t => {
  setEnv(t);
  const calls = mockAxios(t, [video("720p", "low"), video("1080p", "high"), image, audio]);
  const f = fixture(".autodow2 " + link, 0);
  await command.run(f.api, f.context, f.event, [link]);
  assert.equal(calls.length, 3);
  assert.match(f.messages[0].payload.msg, /Thả cảm xúc/);
  assert.equal(f.messages.length, 2);
  assert.equal(f.messages[0].payload.attachments, undefined);
  assert.match(f.messages[1].payload.attachments[0], /\.png$/);
  assert.ok(!fs.existsSync(f.messages[1].payload.attachments[0]));
  await command.anyHandler(f.api, f.context, { type:"reaction", data:{threadId:"123",isGroup:false,
    data:{uidFrom:"1234",content:{rIcon:"/-strong",rType:3,rMsg:[{gMsgID:"1001",cMsgID:"2001"}]}}} });
  assert.equal(f.messages[2].payload.attachments[0].filename,"media.mp4");
  assert.equal(f.messages[2].payload.attachments[0].data.toString(),"mock-media");
  for (const m of f.messages) {
    assert.equal(m.threadId, "123");
    assert.equal(m.type, 0);
  }
});

test("automatic handler recognizes Zalo link previews and uses group thread type", async t => {
  setEnv(t);
  mockAxios(t, [image]);
  const f = fixture({ title: "Watch this", href: link, description: "A video" });
  await command.anyHandler(f.api, f.context, { type: "message", data: f.event });
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].type, 1);
  assert.match(f.messages[0].payload.msg, /tự động tải/);
});

test("auto skips own messages, prefixed commands, unsupported links and non-message events", async t => {
  setEnv(t);
  const calls = mockAxios(t, [image]);
  for (const [body, self, type] of [[link, true, "message"], [".autodow2 " + link, false, "message"], ["https://not-supported.example", false, "message"], [link, false, "reaction"]]) {
    const f = fixture(body, 1, self);
    await command.anyHandler(f.api, f.context, { type, data: f.event });
    assert.equal(f.messages.length, 0);
  }
  assert.equal(calls.length, 0);
});

test("auto respects disabled flag, account expiry and missing API key", async t => {
  setEnv(t, "false");
  const calls = mockAxios(t, [image]);
  const f = fixture(link);
  await command.anyHandler(f.api, f.context, { type: "message", data: f.event });
  process.env.AUTODOW2_AUTO = "true";
  f.context.db.account.findOne = async () => ({ isActive: true, role: "FREE", expirationDate: new Date(0) });
  await command.anyHandler(f.api, f.context, { type: "message", data: f.event });
  delete process.env.HEOHONG_API_KEY;
  await command.run(f.api, f.context, f.event, [link]);
  assert.equal(calls.length, 0);
  assert.match(f.messages[0].payload.msg, /HEOHONG_API_KEY/);
});

test("continues when one attachment fails; reports partial success", async t => {
  setEnv(t);
  mockAxios(t, [video("1080p", "high"), image, audio], image.url);
  const f = fixture(link);
  await command.run(f.api, f.context, f.event, [link]);
  assert.equal(f.messages.filter(x => x.payload.attachments).length, 0);
  assert.match(f.messages[0].payload.msg, /Thả cảm xúc/);
  assert.match(f.messages.at(-1).payload.msg, /0\/2/);
  await command.anyHandler(f.api, f.context, {type:"reaction",data:{threadId:"123",isGroup:true,data:{uidFrom:"1234",content:{rIcon:"/-heart",rType:5,rMsg:[{gMsgID:"1001",cMsgID:"2001"}]}}}});
  assert.equal(f.messages.at(-1).payload.attachments[0].filename,"media.mp4");
});

test("blocks literal private media IP and sends no request to it", async t => {
  setEnv(t);
  const calls = mockAxios(t, [{ ...image, url: "http://127.0.0.1/secret" }]);
  const f = fixture(link);
  await command.run(f.api, f.context, f.event, [link]);
  assert.equal(calls.length, 1);
  assert.match(f.messages[0].payload.msg, /Không tải\/gửi được/);
});

test("cooldown prevents repeat download on same account and conversation", async t => {
  setEnv(t);
  const calls = mockAxios(t, [image]);
  const f = fixture(link);
  await command.run(f.api, f.context, f.event, [link]);
  await command.run(f.api, f.context, f.event, [link]);
  assert.equal(calls.length, 2);
  assert.match(f.messages.at(-1).payload.msg, /đang bận/);
});
