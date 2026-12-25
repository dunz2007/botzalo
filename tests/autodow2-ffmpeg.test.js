const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ffmpegCommand, ffprobeCommand, mediaToolEnv } = require("../src/utils/autodow-ffmpeg.util");

function configure(t, values = {}) {
  for (const key of ["FFMPEG_PATH", "FFPROBE_PATH"]) {
    const original = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

test("explicit FFmpeg/FFprobe environment paths override npm packages", t => {
  configure(t, {FFMPEG_PATH:"custom-ffmpeg", FFPROBE_PATH:"custom-ffprobe"});
  assert.equal(ffmpegCommand(), "custom-ffmpeg");
  assert.equal(ffprobeCommand(), "custom-ffprobe");
  assert.equal(mediaToolEnv("custom-ffmpeg"), process.env);
});

test("FFprobe beside explicitly configured FFmpeg is preferred when executable", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autodow-ffmpeg-test-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const probe = path.join(dir, process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  fs.writeFileSync(probe, "test", {mode:0o755});
  configure(t, {FFMPEG_PATH:path.join(dir,process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")});
  assert.equal(ffprobeCommand(), probe);
});

test("missing npm binaries fall back to system PATH", t => {
  configure(t);
  const original = Module._load;
  t.mock.method(Module,"_load", function(request,...args) {
    if (request === "ffmpeg-static" || request === "ffprobe-static") throw new Error("not installed");
    return original.call(this,request,...args);
  });
  assert.equal(ffmpegCommand(),"ffmpeg");
  assert.equal(ffprobeCommand(),"ffprobe");
});

test("npm binaries are selected and execute without FFmpeg or FFprobe on PATH", t => {
  configure(t);
  let ffmpeg, ffprobe;
  try {
    if (!["win32","linux","darwin"].includes(process.platform) ||
       (process.platform === "darwin" && !["x64","arm64"].includes(process.arch))) {
      t.skip("unsupported platform for static binary packages"); return;
    }
    ffmpeg=require("ffmpeg-static");
    ffprobe=require("ffprobe-static").path;
    if (!ffmpeg || !fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe)) {
      t.skip("npm binaries missing or unavailable"); return;
    }
  } catch { t.skip("npm dependencies not installed"); return; }
  assert.equal(ffmpegCommand(),ffmpeg);
  assert.equal(ffprobeCommand(),ffprobe);
  for (const executable of [ffmpeg,ffprobe]) {
    assert.ok(path.isAbsolute(executable));
    if (process.platform === "linux") assert.equal(mediaToolEnv(executable).GCONV_PATH,"");
    const result = spawnSync(executable,["-version"],{
      env:{...mediaToolEnv(executable),PATH:""},encoding:"utf8",windowsHide:true
    });
    assert.equal(result.status,0,result.stderr || result.error?.message);
    assert.match(result.stdout,/version/i);
  }
});
