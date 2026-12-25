const { ffmpegCommand, ffprobeCommand } = require("../src/utils/autodow-ffmpeg.util");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const axios = require("axios").default;
const { sendDownloadedMedia, NativeMediaError } = require("../src/utils/autodow-zalo.util");
const { downloadMedia } = require("../src/utils/autodow-media.util");
const { default: command } = require("../src/modules/commands/autodow2");

const ffmpegOK = spawnSync(ffmpegCommand(),["-version"],{stdio:"ignore"}).status===0 &&
  spawnSync(ffprobeCommand(),["-version"],{stdio:"ignore"}).status===0;
const event = {threadId:"demo-thread",type:0,data:{msgId:"1",uidFrom:"1234"}};
function dir(t){
  const p=fs.mkdtempSync(path.join(os.tmpdir(),"autodow-native-test-"));
  t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
  return p;
}
function setEnv(t,key,value){
  const old=process.env[key];
  if(value===undefined)delete process.env[key];else process.env[key]=value;
  t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
}
function native(t,fallback=false){
  setEnv(t,"AUTODOW2_NATIVE_MEDIA","true");
  setEnv(t,"AUTODOW2_NATIVE_FALLBACK",String(fallback));
}
function generateVideo(p, withAudio=true){
  const args=["-nostdin","-hide_banner","-loglevel","error","-y",
    "-f","lavfi","-i","color=c=blue:s=160x120:r=15:d=2"];
  if(withAudio)args.push("-f","lavfi","-i","sine=frequency=440:duration=2","-c:a","aac","-shortest");
  else args.push("-an");
  execFileSync(ffmpegCommand(),[...args,"-c:v","libx264","-pix_fmt","yuv420p",p]);
}
function generateAudio(p){
  execFileSync(ffmpegCommand(),["-nostdin","-hide_banner","-loglevel","error","-y",
    "-f","lavfi","-i","sine=frequency=440:duration=2","-c:a","libmp3lame",p]);
}
function streams(p){
  return JSON.parse(execFileSync(ffprobeCommand(),["-v","error","-show_streams","-of","json",p],{encoding:"utf8"})).streams;
}
function inspectAttachment(folder, source) {
  assert.ok(Buffer.isBuffer(source.data));
  assert.equal(source.metadata.totalSize,source.data.length);
  const p=path.join(folder,"check-"+source.filename);
  fs.writeFileSync(p,source.data);
  return streams(p);
}
function uploadResponse(files){
  assert.equal(files.length,1);
  if(files[0].filename.endsWith(".jpg"))return [{fileType:"image",normalUrl:"https://cdn.example.com/thumb.jpg"}];
  if(files[0].filename.endsWith(".mp4"))return [{fileType:"video",fileUrl:"https://cdn.example.com/uploaded.mp4"}];
  return [{fileType:"others",fileUrl:"https://cdn.example.com/voice.m4a"}];
}

test("native MP4 uploads thumbnail/video separately as buffers and calls sendVideo with real metadata", {skip:!ffmpegOK}, async t=>{
  native(t);
  const folder=dir(t), file=path.join(folder,"video.mp4");
  generateVideo(file);
  let sent;const uploads=[];
  const api={
    uploadAttachment:async(files,threadId,type)=>{
      assert.equal(threadId,event.threadId);
      assert.equal(type,event.type);
      assert.equal(files.length,1);
      uploads.push(files[0].filename);
      const streams=inspectAttachment(folder,files[0]);
      if(files[0].filename.endsWith(".jpg")){
        assert.equal(streams[0].codec_name,"mjpeg");
        assert.equal(files[0].metadata.width,streams[0].width);
        assert.equal(files[0].metadata.height,streams[0].height);
      }else assert.ok(streams.some(s=>s.codec_type==="audio"));
      return uploadResponse(files);
    },
    sendVideo:async(options,threadId,type)=>{
      assert.equal(threadId,event.threadId);
      assert.equal(type,event.type);
      sent=options;
    },
    sendMessage:async()=>assert.fail("should use native video"),
  };
  assert.equal(await sendDownloadedMedia(api,event,file,"Test caption"),"video");
  assert.deepEqual(uploads,["thumb.jpg","video.mp4"]);
  assert.deepEqual(sent,{msg:"Test caption", videoUrl:"https://cdn.example.com/uploaded.mp4",
    thumbnailUrl:"https://cdn.example.com/thumb.jpg",width:160,height:120,duration:2000});
  assert.ok(!fs.readdirSync(folder).some(x=>x.startsWith("zalo-native-")));
});

test("native MP3 is converted to real AAC/M4A, sends caption then voice", {skip:!ffmpegOK}, async t=>{
  native(t);
  const folder=dir(t), file=path.join(folder,"song.mp3");
  generateAudio(file);
  const calls=[];
  const api={
    uploadAttachment:async(files,threadId,type)=>{
      assert.equal(threadId,event.threadId);
      assert.equal(type,event.type);
      assert.equal(files[0].filename,"audio.m4a");
      const audio=inspectAttachment(folder,files[0])[0];
      assert.equal(audio.codec_name,"aac");
      return uploadResponse(files);
    },
    sendMessage:async(msg)=>calls.push(["caption",msg]),
    sendVoice:async(options)=>calls.push(["voice",options]),
  };
  assert.equal(await sendDownloadedMedia(api,event,file,"Music"),"voice");
  assert.deepEqual(calls,[["caption","Music"],["voice",{voiceUrl:"https://cdn.example.com/voice.m4a"}]]);
  assert.ok(!fs.readdirSync(folder).some(x=>x.startsWith("zalo-native-")));
});

test("native true and no fallback: rejects with stage instead of sending original file", {skip:!ffmpegOK}, async t=>{
  native(t);
  const folder=dir(t),file=path.join(folder,"video.mp4");
  generateVideo(file);
  const api={
    uploadAttachment:async(files)=>uploadResponse(files),
    sendVideo:async()=>{throw new Error("Mock video error https://cdn.example.com/secret?token=secret");},
    sendMessage:async()=>assert.fail("strict native must not send attachment"),
  };
  await assert.rejects(sendDownloadedMedia(api,event,file,"Title"),err=>
    err instanceof NativeMediaError && err.stage==="sendVideo" && !err.detail.includes("https://"));
  assert.deepEqual(fs.readdirSync(folder),["video.mp4"]);
});

test("old fallback env is ignored: native voice failure never sends MP3", {skip:!ffmpegOK}, async t=>{
  native(t,true);
  const folder=dir(t), file=path.join(folder,"song.mp3");
  generateAudio(file);
  const messages=[];
  const api={
    uploadAttachment:async(files)=>uploadResponse(files),
    sendVoice:async()=>{throw new Error("Mock voice error");},
    sendMessage:async(msg)=>messages.push(msg),
  };
  await assert.rejects(sendDownloadedMedia(api,event,file,"Title"),NativeMediaError);
  assert.deepEqual(messages,["Title"]);
  assert.deepEqual(fs.readdirSync(folder),["song.mp3"]);
});

test("images unchanged and old native=false env cannot bypass confirmation", async t=>{
  native(t);
  const folder=dir(t);
  const jpg=path.join(folder,"img.jpg"), mp4=path.join(folder,"video.mp4");
  fs.writeFileSync(jpg,"mock");fs.writeFileSync(mp4,"mock");
  const calls=[];
  const api={
    sendVideo:async()=>assert.fail("native disabled"),
    uploadAttachment:async()=>assert.fail("native disabled"),
    sendMessage:async(msg)=>calls.push(msg),
  };
  assert.equal(await sendDownloadedMedia(api,event,jpg,"Photo"),"attachment");
  process.env.AUTODOW2_NATIVE_MEDIA="false";
  await assert.rejects(sendDownloadedMedia(api,event,mp4,"Video"),NativeMediaError);
  assert.deepEqual(calls,[{msg:"Photo",attachments:[jpg]}]);
});

test("missing FFprobe identifies exact stage and ENOENT; no attachment", async t=>{
  native(t);
  const folder=dir(t),file=path.join(folder,"video.mp4");
  fs.writeFileSync(file,"mock");
  setEnv(t,"FFPROBE_PATH",path.join(folder,"missing-ffprobe"));
  const api={
    sendVideo:async()=>assert.fail("should fail before native"),
    uploadAttachment:async()=>assert.fail("should fail before upload"),
    sendMessage:async()=>assert.fail("no silent fallback"),
  };
  await assert.rejects(sendDownloadedMedia(api,event,file,"Video"),err=>
    err instanceof NativeMediaError && err.stage==="ffprobe-video" && /ENOENT/.test(err.detail));
});

test("native upload URL is rejected: use trusted TikTok source URL once, still send native", {skip:!ffmpegOK}, async t=>{
  native(t);
  const folder=dir(t),file=path.join(folder,"video.mp4");
  generateVideo(file);
  const source="https://v16.tiktokcdn-us.com/video.mp4?exp=123";
  const calls=[];
  const api={
    uploadAttachment:async(files)=>uploadResponse(files),
    sendVideo:async(options)=>{
      calls.push(options.videoUrl);
      if(calls.length===1) {
        const error=new Error("Invalid video URL");
        error.name="ZcaApiError";error.code=201;
        throw error;
      }
    },
    sendMessage:async()=>assert.fail("no file attachment"),
  };
  assert.equal(await sendDownloadedMedia(api,event,file,"Title",source),"video");
  assert.deepEqual(calls,["https://cdn.example.com/uploaded.mp4",source]);
});

test("does not use untrusted original URL or blindly retry ambiguous native failure", {skip:!ffmpegOK}, async t=>{
  native(t);
  const folder=dir(t),file=path.join(folder,"video.mp4");
  generateVideo(file);
  let calls=0;
  const api={
    uploadAttachment:async(files)=>uploadResponse(files),
    sendVideo:async()=>{
      calls++;
      const e=new Error("Unable to get video content: failed");e.name="ZcaApiError";throw e;
    },
    sendMessage:async()=>assert.fail("no file attachment"),
  };
  await assert.rejects(sendDownloadedMedia(api,event,file,"Title","https://tiktokcdn-us.com.evil.example/video.mp4"),NativeMediaError);
  assert.equal(calls,1);
  api.sendVideo=async()=>{calls++;throw new Error("connection reset");};
  await assert.rejects(sendDownloadedMedia(api,event,file,"Title","https://v16.tiktokcdn-us.com/video.mp4"),NativeMediaError);
  assert.equal(calls,2);
});

test("autodow2 TikTok link with embedded audio sends only video and never downloads soundtrack", {skip:!ffmpegOK}, async t=>{
  native(t);
  setEnv(t,"HEOHONG_API_KEY","test-key");
  const folder=dir(t), video=path.join(folder,"sample.mp4");
  generateVideo(video);
  const requested=[];
  const link="https://vt.tiktok.com/demo/";
  t.mock.method(axios,"get",async url=>{
    requested.push(url);
    if(url==="https://heohong.site/dowall")return {data:{status:true,data:{platform:"tiktokv2",data:{
      found:true,type:"video",info:{title:"Demo"},author:{nickname:"Creator"},
      down:{media:"https://v16.tiktokcdn-us.com/video.mp4",music:{url:"https://cdn.example.com/audio.mp3"}}
    }}}};
    assert.equal(url,"https://v16.tiktokcdn-us.com/video.mp4");
    return {data:fs.readFileSync(video),headers:{"content-type":"video/mp4"}};
  });
  const calls=[];
  const api={
    uploadAttachment:async(files)=>uploadResponse(files),
    sendVideo:async(data)=>calls.push(["video",data]),
    sendVoice:async()=>assert.fail("no extra voice"),
    sendMessage:async()=>assert.fail("no attachment"),
  };
  await command.run(api,{appConfig:{getConfig:()=>"."}},{...event,data:{...event.data,content:".autodow2 "+link}},[link]);
  assert.deepEqual(calls.map(([kind])=>kind),["video"]);
  assert.match(calls[0][1].msg,/Demo/);
  assert.equal(requested.length,2);
});

test("silent video with a separate audio link is merged, not sent as two files", {skip:!ffmpegOK}, async t=>{
  const folder=dir(t), video=path.join(folder,"silent.mp4"), audio=path.join(folder,"sound.mp3");
  generateVideo(video,false);generateAudio(audio);
  const calls=[];
  t.mock.method(axios,"get",async url=>{
    calls.push(url);
    return {data:fs.readFileSync(url.endsWith(".mp4")?video:audio),headers:{"content-type":url.endsWith(".mp4")?"video/mp4":"audio/mpeg"}};
  });
  const result=await downloadMedia({url:"https://cdn.example.com/silent.mp4",type:"video",extension:"mp4",
    companion:{url:"https://cdn.example.com/sound.mp3",type:"audio",extension:"mp3"}},folder,0,10*1024*1024);
  assert.equal(calls.length,2);
  assert.ok(streams(result.filePath).some(s=>s.codec_type==="audio"));
  assert.equal(result.nativeVideoUrl,undefined);
});

test("strict native command reports failed stage to chat rather than sending file", async t=>{
  native(t);
  setEnv(t,"FFPROBE_PATH","/missing/ffprobe-for-test");
  setEnv(t,"HEOHONG_API_KEY","test-key");
  t.mock.method(axios,"get",async url=>{
    if(url==="https://heohong.site/dowall")return {data:{status:true,data:{platform:"tiktokv2",data:{
      type:"video",down:{media:"https://cdn.example.com/video.mp4"}
    }}}};
    return {data:Buffer.from("mock video"),headers:{"content-type":"video/mp4"}};
  });
  const msgs=[];
  const api={
    uploadAttachment:async()=>assert.fail("no upload"),
    sendVideo:async()=>assert.fail("no sendVideo"),
    sendMessage:async(msg)=>{msgs.push(msg);return {message:{msgId:5001}};},
    undo:async()=>{},
  };
  const link="https://vt.tiktok.com/demo/";
  await command.run(api,{appConfig:{getConfig:()=>"."}},{...event,data:{...event.data,content:".autodow2 "+link}},[link]);
  assert.equal(msgs.length,1);
  assert.equal(msgs[0].attachments,undefined);
  assert.match(msgs[0].msg,/ffprobe-video/);
  assert.match(msgs[0].msg,/Thả cảm xúc/);
  await command.anyHandler(api,{}, {type:"reaction",data:{threadId:event.threadId,isGroup:false,data:{uidFrom:"1234",content:{rIcon:"/-strong",rType:3,rMsg:[{gMsgID:"5001",cMsgID:"6001"}]}}}});
  assert.equal(msgs[1].attachments[0].filename,"media.mp4");
});
