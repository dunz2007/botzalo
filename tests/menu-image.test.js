const { test } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { collectMenuRows, renderMenuImages } = require("../src/utils/menu-image.util");
const { default: menu } = require("../src/modules/commands/menu");

function makeCommands() {
  return new Map([
    ["menu", menu],
    ["autodow2", { config: { roleUser: "ALL", description: "Tải ảnh và video", usage: "autodow2 <link>" } }],
    ["acc", { config: { roleUser: "ADMIN", description: "Quản lý tài khoản", usage: "acc help" } }],
    ["agent", { config: { roleUser: "ADMIN", description: "AI Agent", usage: "agent <yêu cầu>" } }],
    ["reload", { config: { roleUser: "ADMIN", description: "Tải lại lệnh", usage: "reload" } }],
  ]);
}
function fixture(t, sender = "1111111111111111101", isSelf = false, content = ".menu") {
  const before = process.env.BOT_ADMIN_IDS;
  process.env.BOT_ADMIN_IDS = "1111111111111111101,2222222222222222201";
  t.after(() => {
    if (before === undefined) delete process.env.BOT_ADMIN_IDS;
    else process.env.BOT_ADMIN_IDS = before;
  });
  const messages = [];
  const api = { getOwnId: () => "2222222222222222201", sendMessage: async (...args) => { messages.push(args); } };
  const context = {
    appConfig: { getConfig: key => key === "prefix" ? "." : [] },
    handlerManager: { getCommands: makeCommands },
  };
  const event = { isSelf, threadId: "demo-thread", type: 1, data: { uidFrom: sender, content } };
  return { api, context, event, messages };
}
test("menu rows use configured prefix, include real descriptions, and hide admin-only commands", () => {
  const publicRows = collectMenuRows(makeCommands(), "!", false);
  assert.deepEqual(publicRows.map(x => x.command), ["!autodow2", "!menu"]);
  assert.equal(publicRows[0].usage, "!autodow2 <link>");
  assert.equal(publicRows[1].usage, "");
  const adminRows = collectMenuRows(makeCommands(), ".", true);
  assert.deepEqual(adminRows.map(x => x.command), [".acc", ".agent", ".autodow2", ".menu", ".reload"]);
});
test("render Vietnamese text and literal markup into a real PNG", async () => {
  const rows = [{ command: ".abc", description: "Tiếng Việt: Ảnh <b> & ký tự", usage: ".abc <yêu cầu> & thử" }];
  const [image] = await renderMenuImages(rows, false);
  const metadata = await sharp(image.data).metadata();
  assert.equal(metadata.format, "png");
  assert.equal(metadata.width, image.width);
  assert.equal(metadata.height, image.height);
  assert.ok(image.data.length > 10000);
});
test("long command lists paginate without exceeding ordinary image size", async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    command: ".example" + i,
    description: "Một mô tả dài với nhiều từ tiếng Việt. ".repeat(5),
    usage: ".example" + i + " <nội dung>",
  }));
  const pages = await renderMenuImages(rows, false);
  assert.ok(pages.length > 1);
  assert.ok(pages.every(page => page.width === 1080 && page.height <= 1730));
});
test("menu command sends PNG buffer directly, no caption/text list or temporary file", async t => {
  const f = fixture(t);
  await menu.run(f.api, f.context, f.event, []);
  assert.equal(f.messages.length, 1);
  const [payload, thread, threadType] = f.messages[0];
  assert.equal(thread, f.event.threadId);
  assert.equal(threadType, f.event.type);
  assert.equal(payload.msg, "");
  const [file] = payload.attachments;
  assert.match(file.filename, /\.png$/);
  const metadata = await sharp(file.data).metadata();
  assert.equal(metadata.format, "png");
  assert.deepEqual(file.metadata, { totalSize: file.data.length, width: metadata.width, height: metadata.height });
  const [adminImage] = await renderMenuImages(collectMenuRows(makeCommands(), ".", true), true);
  assert.deepEqual(file.data, adminImage.data);
});
test("menu for normal users, self messages, and link previews does not reveal admin rows", async t => {
  const [publicImage] = await renderMenuImages(collectMenuRows(makeCommands(), ".", false), false);
  for (const [sender, self, content] of [
    ["9999999999999999911", false, ".menu"],
    ["2222222222222222201", true, ".menu"],
    ["1111111111111111101", false, { title: ".menu" }],
  ]) {
    const f = fixture(t, sender, self, content);
    await menu.run(f.api, f.context, f.event, []);
    assert.equal(f.messages.length, 1);
    assert.deepEqual(f.messages[0][0].attachments[0].data, publicImage.data);
  }
});
test("if image upload fails, send a concise error instead of a command list", async t => {
  const f = fixture(t);
  const original = f.api.sendMessage;
  f.api.sendMessage = async (...args) => {
    if (args[0]?.attachments) throw new Error("mock send failure");
    await original(...args);
  };
  await menu.run(f.api, f.context, f.event, []);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0][0], /Không tạo hoặc gửi được ảnh menu/);
});
