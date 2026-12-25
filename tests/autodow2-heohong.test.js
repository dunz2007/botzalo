const { ffmpegCommand, ffprobeCommand } = require("../src/utils/autodow-ffmpeg.util");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const axios = require("axios").default;
const { default: command, findSupportedLink } = require("../src/modules/commands/autodow2");
const { normalizeHeohongResponse, selectMedia } = require("../src/utils/autodow-heohong.util");
const { downloadMedia } = require("../src/utils/autodow-media.util");

const yt = "https://www.youtube.com/watch?v=abc";
const sc = "https://on.soundcloud.com/abc";
const fb = "https://www.facebook.com/reel/123";
const tt = "https://www.tiktok.com/@demo/photo/123";
const apiEnvelope = (platform, data, input_url) => ({
  status: true, message: "Lấy siêu dữ liệu và đường dẫn tải xuống thành công!",
  processed_time: 2.5, data: { input_url, resolved_url: input_url, platform, data },
});
const scHigh = "https://cdn.example.com/aac_160k/playlist.m3u8?expires=123&Signature=fake";
const scLow = "https://cdn.example.com/aac_96k/playlist.m3u8?expires=123&Signature=fake";
const scFixture = apiEnvelope("soundcloud", { status: 200, success: true, data: {
  title: "Sample song", author: "Sample author", duration: 358,
  thumbnail: "https://cdn.example.com/thumbnail.jpg",
  links: [{ quality: "hls", ext: "m3u8", url: scLow }, { quality: "hls", ext: "m3u8", url: scHigh }],
}}, sc);
const fbUrl = (name, tag) => "https://cdn.example.com/" + name + ".mp4?efg=" + Buffer.from(JSON.stringify({vencode_tag:tag})).toString("base64url");
const high = fbUrl("hd", "dash_h264-basic-gen2_720p");
const low = fbUrl("sd", "dash_h264-basic-gen2_360p");
const fbAudio = fbUrl("audio", "dash_ln_heaac_vbr3_audio");
const fbImage = "https://cdn.example.com/pic.jpg";
const fbFixture = apiEnvelope("facebook", {
  title: "Sample reel", owner: {name:"Sample owner",id:"123"}, is_public:true,
  attachments:[
    {type:"video",url:low,quality:"sd",index:2},
    {type:"video",url:high,quality:"hd",index:1},
    {type:"video",url:high,quality:"hd",index:3},
    {type:"video",url:fbAudio,quality:"sd",index:4},
    {type:"image",url:fbImage,index:1},
  ],
}, fb);
const photo1 = "https://cdn.example.com/first.jpeg";
const photo2 = "https://cdn.example.com/second.jpeg";
const music = "https://cdn.example.com/music/?mime_type=audio_mpeg";
const ttFixture = apiEnvelope("tiktokv2", {
  found:true, provider:"tikwm", type:"photo", info:{title:"Sample photos", duration:0},
  author:{nickname:"TikTok creator",username:"user",avatar:"https://cdn.example.com/avatar.jpg"},
  down:{media:photo1,cover:"https://cdn.example.com/cover.webp",images:[photo1,photo2],music:{title:"Music",url:music,author:"Artist"}},
}, tt);

test("SoundCloud nested schema: title, author, one highest bitrate HLS and fallback", () => {
  const info = normalizeHeohongResponse(scFixture);
  assert.equal(info.title, "Sample song");
  assert.equal(info.author, "Sample author");
  const selected = selectMedia(info.medias, info.platform);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].url, scHigh);
  assert.equal(selected[0].extension, "m3u8");
  assert.equal(selected[0].alternatives[0].url, scLow);
});
test("Facebook schema: detects DASH audio mislabel, chooses HD, deduplicates video, keeps image", () => {
  const info = normalizeHeohongResponse(fbFixture);
  assert.equal(info.author, "Sample owner");
  const output = selectMedia(info.medias, info.platform);
  assert.deepEqual(output.map(m=>m.url),[high,fbImage]);
  assert.equal(output[0].companion.url, fbAudio);
  assert.equal(output[0].alternatives[0].url, low);
  assert.equal(output[0].alternatives[0].companion.url, fbAudio);
  assert.equal(info.medias.find(x=>x.url===fbAudio).type,"audio");
});
test("TikTok photo schema: two distinct images, music MP3, no cover or repeated media", () => {
  const info = normalizeHeohongResponse(ttFixture);
  assert.equal(info.author, "TikTok creator");
  const output = selectMedia(info.medias,info.platform);
  assert.deepEqual(output.map(m=>[m.type,m.url]), [["image",photo1],["image",photo2],["audio",music]]);
  assert.equal(output[2].extension, "mp3");
});
test("TikTok photo fallback and video media schema", () => {
  const photo = normalizeHeohongResponse(apiEnvelope("tiktokv2", {found:true,type:"photo",down:{media:photo1}},tt));
  assert.equal(photo.medias[0].type, "image");
  const video = normalizeHeohongResponse(apiEnvelope("tiktokv2", {found:true,type:"video", down:{media:"https://cdn.example.com/video.mp4", music:{url:music}}},tt));
  assert.deepEqual(video.medias.map(m=>m.type),["video","audio"]);
  const chosen = selectMedia(video.medias,video.platform);
  assert.deepEqual(chosen.map(m=>m.type),["video"]);
  assert.equal(chosen[0].companion.url,music);
});
test("fails closed on unsuccessful/private responses and recognizes new platforms", () => {
  assert.equal(normalizeHeohongResponse({status:false}),null);
  assert.equal(normalizeHeohongResponse(apiEnvelope("soundcloud",{success:false,data:{links:[]}},sc)),null);
  assert.equal(normalizeHeohongResponse(apiEnvelope("facebook",{is_public:false,attachments:[]},fb)),null);
  assert.equal(findSupportedLink(sc).platform,"SOUNDCLOUD");
  assert.equal(findSupportedLink("https://vt.tiktok.com/abc/").platform,"TIKTOK");
  assert.equal(findSupportedLink("https://tiktok.com.example/abc"),null);
});

function makeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kairo-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const ffmpegOK = spawnSync(ffmpegCommand(),["-version"],{stdio:"ignore"}).status===0 &&
  spawnSync(ffprobeCommand(),["-version"],{stdio:"ignore"}).status===0;
function ffmpeg(args) { execFileSync(ffmpegCommand(),["-nostdin","-hide_banner","-loglevel","error","-y",...args]); }
function probe(file) {
  return JSON.parse(execFileSync(ffprobeCommand(),["-v","error","-show_streams","-of","json",file],{encoding:"utf8"})).streams;
}
function response(buffer, mime, url) {
  return {data:buffer,headers:{"content-type":mime},request:{res:{responseUrl:url}}};
}
function setKey(t) {
  const old = process.env.HEOHONG_API_KEY;
  process.env.HEOHONG_API_KEY = "test-key";
  t.after(()=>{
    if(old===undefined)delete process.env.HEOHONG_API_KEY;else process.env.HEOHONG_API_KEY=old;
  });
}
function mockBot(t, link, envelope, getCDN, beforeSend) {
  setKey(t);
  const calls = [];
  t.mock.method(axios,"get",async(url,opts)=>{
    calls.push(url);
    if (url==="https://heohong.site/dowall") {
      assert.deepEqual(opts.params,{url:link,apikey:"test-key"});
      return {data:envelope};
    }
    assert.equal(opts.params,undefined);
    assert.equal(opts.headers,undefined);
    return getCDN(url,opts);
  });
  const messages=[];
  const event={data:{content:".autodow2 "+link,msgId:"1",uidFrom:"1234"},threadId:"group",type:1,isSelf:false};
  const api={sendMessage:async(payload,thread,type)=>{
    assert.equal(thread,"group");
    assert.equal(type,1);
    const attachment=payload.attachments?.[0];
    if (attachment && beforeSend) {
      if(typeof attachment==="string") beforeSend(attachment);
      else {
        const temp=fs.mkdtempSync(path.join(os.tmpdir(),"check-confirmed-"));
        try {
          const file=path.join(temp,attachment.filename);
          fs.writeFileSync(file,attachment.data);
          beforeSend(file);
        } finally { fs.rmSync(temp,{recursive:true,force:true}); }
      }
    }
    messages.push(payload);
    return {message:{msgId:1000+messages.length}};
  },undo:async()=>{}};
  const context={appConfig:{getConfig:()=>"."}};
  const confirmAll=async()=>{
    const ids=messages.map((m,i)=>m.msg?.includes("Thả cảm xúc")?1001+i:null).filter(Boolean);
    for (const id of ids) await command.anyHandler(api,context,{type:"reaction",data:{threadId:"group",isGroup:true,data:{uidFrom:"1234",content:{rIcon:"/-heart",rType:5,rMsg:[{gMsgID:String(id),cMsgID:String(id+1000)}]}}}});
  };
  return {calls,messages,event,api,context,confirmAll};
}

test("SoundCloud: genuine local HLS segments converted to one playable MP3", {skip:!ffmpegOK}, async t=>{
  const dir=makeDir(t);
  const playlist=path.join(dir,"playlist.m3u8");
  ffmpeg(["-f","lavfi","-i","sine=frequency=440:duration=3","-c:a","aac","-b:a","160k",
    "-f","hls","-hls_time","1","-hls_playlist_type","vod","-hls_segment_filename",path.join(dir,"seg-%d.ts"),playlist]);
  const f=mockBot(t,sc,scFixture,url=>{
    const parsed=new URL(url);
    const base=path.basename(parsed.pathname);
    assert.ok(parsed.pathname.startsWith("/aac_160k/"));
    return response(fs.readFileSync(path.join(dir,base)),base.endsWith("m3u8")?"application/vnd.apple.mpegurl":"video/mp2t",url);
  },file=>{
    assert.ok(file.endsWith(".mp3"));
    assert.equal(probe(file)[0].codec_name,"mp3");
  });
  await command.run(f.api,f.context,f.event,[sc]);
  assert.equal(f.messages.length,1);
  assert.match(f.messages[0].msg,/Sample song/);
  assert.ok(f.calls.includes(scHigh));
  assert.ok(!f.calls.includes(scLow));
  assert.equal(f.messages[0].attachments,undefined);
  await f.confirmAll();
  assert.equal(f.messages[1].attachments[0].filename,"media.mp3");
});

test("Facebook: genuine separate MP4 video and audio are merged with playable audio", {skip:!ffmpegOK}, async t=>{
  const dir=makeDir(t);
  const videoFile=path.join(dir,"video.mp4");
  const audioFile=path.join(dir,"audio.mp4");
  ffmpeg(["-f","lavfi","-i","color=c=blue:s=160x120:r=15:d=2","-an","-c:v","libx264","-pix_fmt","yuv420p",videoFile]);
  ffmpeg(["-f","lavfi","-i","sine=frequency=440:duration=2","-vn","-c:a","aac",audioFile]);
  const f=mockBot(t,fb,fbFixture,url=>{
    if(url===high)return response(fs.readFileSync(videoFile),"video/mp4",url);
    if(url===fbAudio)return response(fs.readFileSync(audioFile),"video/mp4",url);
    if(url===fbImage)return response(Buffer.from("mock image"),"image/jpeg",url);
    throw new Error("Unexpected CDN URL");
  },file=>{
    if(file.endsWith(".mp4")){
      const streams=probe(file);
      assert.ok(streams.some(s=>s.codec_type==="video"));
      assert.ok(streams.some(s=>s.codec_type==="audio" && s.codec_name==="aac"));
    }else assert.ok(file.endsWith(".jpg"));
  });
  await command.run(f.api,f.context,f.event,[fb]);
  assert.equal(f.messages.length,2);
  assert.equal(f.calls.filter(x=>x===high).length,1);
  assert.ok(!f.calls.includes(low));
  assert.ok(f.calls.includes(fbAudio));
  assert.match(f.messages[0].msg,/Thả cảm xúc/);
  await f.confirmAll();
  assert.equal(f.messages[2].attachments[0].filename,"media.mp4");
});

test("TikTok: sends both photos and music to the same conversation", async t=>{
  const f=mockBot(t,tt,ttFixture,url=>response(Buffer.from("mock media"),url===music?"audio/mpeg":"image/jpeg",url));
  await command.run(f.api,f.context,f.event,[tt]);
  assert.deepEqual(f.messages.filter(m=>m.attachments).map(m=>path.extname(m.attachments[0])),[".jpg",".jpg"]);
  assert.match(f.messages.at(-1).msg,/Thả cảm xúc/);
  await f.confirmAll();
  assert.equal(f.messages.at(-1).attachments[0].filename,"media.mp3");
  assert.deepEqual(f.calls.slice(1),[photo1,photo2,music]);
});

test("HLS refuses a private-IP segment; no request made to it", async t=>{
  const dir=makeDir(t);
  const calls=[];
  t.mock.method(axios,"get",async(url)=>{
    calls.push(url);
    return response(Buffer.from("#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1/secret\n#EXT-X-ENDLIST\n"),"application/vnd.apple.mpegurl",url);
  });
  await assert.rejects(downloadMedia({url:scHigh,type:"audio",extension:"m3u8"},dir,0,1024*1024));
  assert.deepEqual(calls,[scHigh]);
});

test("video fallback uses SD when HD fails", async t=>{
  const dir=makeDir(t);
  const calls=[];
  t.mock.method(axios,"get",async(url)=>{
    calls.push(url);
    if(url==="https://cdn.example.com/hd.mp4")throw new Error("Expired");
    return response(Buffer.from("mock video"),"video/mp4",url);
  });
  const media = {type:"video",extension:"mp4",url:"https://cdn.example.com/hd.mp4",alternatives:[{type:"video",extension:"mp4",url:"https://cdn.example.com/sd.mp4"}]};
  const result=await downloadMedia(media,dir,0,1024*1024);
  assert.ok(fs.existsSync(result.filePath));
  assert.equal(calls.length,2);
});

test("missing FFmpeg is a clear typed error", async t=>{
  const dir=makeDir(t);
  t.mock.method(axios,"get",async(url)=>response(Buffer.from("mock audio"),"audio/mp4",url));
  const old=process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH=path.join(dir,"nonexistent-ffmpeg");
  t.after(()=>{if(old===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=old;});
  await assert.rejects(downloadMedia({type:"audio",extension:"m4a",url:"https://cdn.example.com/audio.m4a"},dir,0,1024*1024),{code:"FFMPEG_MISSING"});
});

test("HLS master and fMP4 init segment: chooses high bitrate and rewrites relative URIs", {skip:!ffmpegOK}, async t=>{
  const dir=makeDir(t);
  ffmpeg(["-f","lavfi","-i","sine=frequency=440:duration=2","-c:a","aac","-b:a","160k",
    "-f","hls","-hls_time","1","-hls_playlist_type","vod","-hls_segment_type","fmp4",
    "-hls_segment_filename",path.join(dir,"seg-%d.m4s"),path.join(dir,"playlist.m3u8")]);
  const master="https://cdn.example.com/master.m3u8";
  const calls=[];
  t.mock.method(axios,"get",async(url)=>{
    calls.push(url);
    if(url===master)return response(Buffer.from("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=96000\nlow/playlist.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=160000\nhigh/playlist.m3u8\n"),"application/vnd.apple.mpegurl",url);
    const parsed=new URL(url);
    assert.ok(parsed.pathname.startsWith("/high/"));
    return response(fs.readFileSync(path.join(dir,path.basename(parsed.pathname))),"application/octet-stream",url);
  });
  const result=await downloadMedia({url:master,type:"audio",extension:"m3u8"},dir,0,1024*1024);
  assert.equal(probe(result.filePath)[0].codec_name,"mp3");
  assert.ok(calls.includes("https://cdn.example.com/high/init.mp4"));
  assert.ok(!calls.some(url=>url.includes("/low/")));
});
