const { test } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios").default;
const { SetupListeners } = require("../src/handlers/setup-listener.manager");
const { isAdminMessage, configuredAdminIds } = require("../src/utils/admin-access.util");
const { commandTokens, messageLinkText } = require("../src/utils/zalo-message-text.util");
const { default: agent } = require("../src/modules/commands/agent");
const { default: reload } = require("../src/modules/commands/reload");
const { default: uid } = require("../src/modules/commands/uid");
const { AgentService } = require("../src/common/services/agent.service");
const { default: autodow, findSupportedLink } = require("../src/modules/commands/autodow2");

const ADMIN = "1111111111111111101";
const OTHER_ADMIN = "1111111111111111102";
const USER = "9999999999999999911";
const BOT = "2222222222222222201";
const soundLink = "https://on.soundcloud.com/ExampleShareToken";
const shared = "Listen to Example Track [ DJ Test ] mix 2021 by example on #SoundCloud\n" + soundLink;
function env(t, key, value) {
  const old = process.env[key];
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
}
function fixture(t, options = {}) {
  env(t, "BOT_ADMIN_IDS", options.env);
  const messages = [];
  const calls = [];
  const account = { isActive: true, role: "ADMIN" };
  const commands = new Map();
  const noPrefix = new Map();
  const replies = new Map();
  const manager = {
    getCommands: () => commands, getNoPrefix: () => noPrefix, getReplies: () => replies,
    reloadHandlers: async () => calls.push("reload"),
  };
  const api = {
    getOwnId: () => BOT,
    sendMessage: async (payload, threadId, type) => {
      messages.push({ payload, threadId, type });
      return { message: { msgId: String(messages.length + 100) } };
    },
  };
  const context = {
    appConfig: { getConfig: key => key === "prefix" ? "." : key === "admins" ? (options.admins ?? [ADMIN, OTHER_ADMIN]) : undefined },
    db: { account: { findOne: async () => account } },
    handlerManager: manager, handlerReply: new Map(),
  };
  const listener = new SetupListeners(api, context);
  function event(content, sender = USER, isSelf = false) {
    return { data: { content, uidFrom: sender, msgId: "1" }, threadId: "group-thread", type: 1, isSelf };
  }
  return { messages, calls, api, context, listener, commands, noPrefix, replies, event, account };
}
function msg(f, index = -1) {
  const value = f.messages.at(index)?.payload;
  return typeof value === "string" ? value : value?.msg;
}

test("admin allowlist keeps full numeric UID, env overrides config, fail closed for self and previews", t => {
  const f = fixture(t, { env: OTHER_ADMIN + ", invalid, 0", admins: [ADMIN, BOT] });
  assert.deepEqual([...configuredAdminIds(f.context)], [OTHER_ADMIN]);
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", ADMIN)), false);
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", OTHER_ADMIN)), true);
  assert.equal(isAdminMessage(f.api, f.context, f.event({ title: ".reload" }, OTHER_ADMIN)), false);
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", OTHER_ADMIN, true)), false);
  process.env.BOT_ADMIN_IDS = BOT;
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", BOT)), false);
  process.env.BOT_ADMIN_IDS = "invalid";
  assert.equal(configuredAdminIds(f.context).size, 0);
});

test("blank env uses configured UID list, empty list grants nobody", t => {
  const f = fixture(t, { env: "", admins: [] });
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", ADMIN)), false);
  f.context.appConfig.getConfig = key => key === "admins" ? [ADMIN] : ".";
  assert.equal(isAdminMessage(f.api, f.context, f.event(".reload", ADMIN)), true);
});

function loadAccountCommand(t) {
  const modules = {
    [require.resolve("../src/main")]: { createBot: async () => { throw new Error("Unexpected bot start"); } },
    [require.resolve("../src/common/helpers")]: { renderTextImage: async () => {} },
  };
  for (const [id, exports] of Object.entries(modules)) {
    const previous = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    t.after(() => { if (previous) require.cache[id] = previous; else delete require.cache[id]; });
  }
  const moduleId = require.resolve("../src/modules/commands/account-manager");
  delete require.cache[moduleId];
  t.after(() => { delete require.cache[moduleId]; });
  return require(moduleId).default;
}

test("actual acc command checks permissions even when invoked directly, before stopall", async t => {
  const f = fixture(t);
  const acc = loadAccountCommand(t);
  const exit = t.mock.method(process, "exit", () => { throw new Error("unexpected process exit"); });
  assert.equal(acc.config.roleUser, "ADMIN");
  await acc.run(f.api, f.context, f.event(".acc stopall"), ["stopall"]);
  await acc.run(f.api, f.context, f.event(".acc stopall", BOT, true), ["stopall"]);
  assert.equal(exit.mock.callCount(), 0);
  assert.match(msg(f), /Chỉ admin/);
  await acc.run(f.api, f.context, f.event(".acc help", ADMIN), ["help"]);
  assert.match(msg(f), /Danh sách lệnh/);
});

test("central command permissions block normal users even with bot role ADMIN and don't consume cooldown", async t => {
  const f = fixture(t);
  f.commands.set("reload", reload);
  f.commands.set("acc", loadAccountCommand(t));
  await f.listener.MessageListener(f.event(".acc stopall"));
  await f.listener.MessageListener(f.event(".reload"));
  await f.listener.MessageListener(f.event({ title: ".reload" }, ADMIN));
  assert.deepEqual(f.calls, []);
  assert.match(msg(f), /Chỉ admin/);
  await f.listener.MessageListener(f.event(".reload", ADMIN));
  await f.listener.MessageListener(f.event(".acc help", ADMIN));
  assert.deepEqual(f.calls, ["reload"]);
  assert.match(msg(f), /Danh sách lệnh/);
  assert.equal(f.messages[0].type, 1);
});

test("direct reload requires admin; own messages cannot execute", async t => {
  const f = fixture(t, { admins: [ADMIN, BOT] });
  await reload.run(f.api, f.context, f.event(".reload"), []);
  await reload.run(f.api, f.context, f.event(".reload", BOT, true), []);
  assert.deepEqual(f.calls, []);
  await reload.run(f.api, f.context, f.event(".reload", ADMIN), []);
  assert.deepEqual(f.calls, ["reload"]);
});

test("public uid works without admin configuration", async t => {
  const f = fixture(t, { admins: [] });
  f.commands.set("uid", uid);
  await f.listener.MessageListener(f.event(".uid"));
  assert.match(msg(f), new RegExp(USER));
});

test("Agent requires admin for prefix, no-prefix, direct calls and replies, binds history to original UID", async t => {
  const f = fixture(t);
  f.commands.set("agent", agent);
  f.noPrefix.set("agent", agent);
  f.replies.set("agent", agent);
  const mock = t.mock.method(AgentService.prototype, "processRequest", async () => ({ success: true, response: "fake agent response", history: [] }));
  await f.listener.MessageListener(f.event(".agent quản lý"));
  await f.listener.MessageListener(f.event("agent quản lý"));
  await agent.run(f.api, f.context, f.event(".agent quản lý"), ["quản lý"]);
  await agent.noPrefix(f.api, f.context, f.event("agent quản lý"), ["quản lý"]);
  assert.equal(mock.mock.callCount(), 0);
  await f.listener.MessageListener(f.event(".agent\nquản lý", ADMIN));
  assert.equal(mock.mock.callCount(), 1);
  const [replyKey, handler] = [...f.context.handlerReply][0];
  assert.equal(handler.data.adminUid, ADMIN);
  function reply(sender) {
    const ev = f.event("tiếp tục", sender);
    ev.data.quote = { globalMsgId: replyKey.split("_")[1] };
    return ev;
  }
  await f.listener.ReplyListener(reply(USER));
  await agent.handlerReply(f.api, f.context, reply(USER), ["tiếp tục"], handler);
  await f.listener.ReplyListener(reply(OTHER_ADMIN));
  assert.equal(mock.mock.callCount(), 1);
  assert.match(msg(f), /Phiên AI Agent/);
  await f.listener.ReplyListener(reply(ADMIN));
  assert.equal(mock.mock.callCount(), 2);
  // Unconditionally reject stale history without its owner.
  await agent.handlerReply(f.api, f.context, reply(ADMIN), ["tiếp tục"], { ...handler, data: { history: [] } });
  assert.equal(mock.mock.callCount(), 2);
});

test("Agent service rejects unprivileged requests before analysis/code, including wrapped events", async t => {
  const f = fixture(t);
  const svc = new AgentService(f.api, f.context, "agent");
  const mock = t.mock.method(svc, "analyzeUserRequest", async () => ({ data: { response: "ok", code: "" } }));
  for (const event of [f.event("agent test"), f.event({ title: ".agent test" }, ADMIN), f.event("agent test", BOT, true)]) {
    assert.equal((await svc.processRequest(JSON.stringify(event))).success, false);
    assert.equal((await svc.processRequest(JSON.stringify({ type: "message", data: event }))).success, false);
  }
  assert.equal(mock.mock.callCount(), 0);
  assert.equal((await svc.processRequest(JSON.stringify(f.event("agent test", ADMIN)))).success, true);
  assert.equal(mock.mock.callCount(), 1);
});

test("admin UID does not override the bot account's role or active state", async t => {
  const f = fixture(t);
  f.commands.set("agent", agent);
  const mock = t.mock.method(AgentService.prototype, "processRequest", async () => ({ success: true, response: "ok" }));
  f.account.role = "FREE";
  await f.listener.MessageListener(f.event(".agent test", ADMIN));
  assert.match(msg(f), /Bot cần quyền ADMIN/);
  f.account.role = "ADMIN"; f.account.isActive = false;
  await f.listener.MessageListener(f.event(".agent test", ADMIN));
  assert.match(msg(f), /chưa được kích hoạt/);
  assert.equal(mock.mock.callCount(), 0);
});

test("extracts supported link in copied SoundCloud share text, preview href and params", () => {
  assert.deepEqual(commandTokens(".autodow2\n\t" + shared).slice(0, 2), [".autodow2", "Listen"]);
  for (const content of [shared, ".autodow2\n" + shared, { title: "Listen to Example Track", href: soundLink }, { title: "Share", params: JSON.stringify({ url: soundLink }) }, { title: "Share", description: shared }]) {
    assert.deepEqual(findSupportedLink(messageLinkText(content)), { url: soundLink, platform: "SOUNDCLOUD" });
  }
  assert.equal(findSupportedLink(soundLink + "\u200bextra").url, soundLink);
  assert.equal(findSupportedLink("https://soundcloud.com.fake.example"), null);
});

test("manual and automatic listener routes recognize mixed text and preview URLs without duplicate calls", async t => {
  env(t, "HEOHONG_API_KEY", "test-key");
  env(t, "AUTODOW2_AUTO", "true");
  // Only metadata fixture. Never fetch the track or any real remote media.
  const requests = t.mock.method(axios, "get", async (url, options) => {
    assert.equal(url, "https://heohong.site/dowall");
    assert.equal(options.params.url, soundLink);
    return { data: { status: false } };
  });
  for (const content of [".autodow2 " + shared, ".autodow2\n" + shared, shared, ".unknown " + shared, { title: ".autodow2 Listen to Example Track", href: soundLink }, { title: "Listen to Example Track", href: soundLink }, { title: "Share", params: JSON.stringify({ url: soundLink }) }]) {
    const f = fixture(t);
    f.commands.set("autodow2", autodow);
    const e = f.event(content);
    const before = requests.mock.callCount();
    await Promise.all([f.listener.MessageListener(e), autodow.anyHandler(f.api, f.context, { type: "message", data: e })]);
    assert.equal(requests.mock.callCount() - before, 1, JSON.stringify(content));
    assert.match(msg(f), /Không tìm thấy media|Không thể tải media/);
  }
});
