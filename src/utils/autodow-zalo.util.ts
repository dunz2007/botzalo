import { execFile } from "child_process";
import { promises as fs } from "fs";
import * as path from "path";
import { promisify } from "util";
import type { API, Message, AttachmentSource } from "zca-js";
import { Logger } from "./logger.util";
import { probeLocalMedia } from "./autodow-media.util";
import { ffmpegCommand, mediaToolEnv } from "./autodow-ffmpeg.util";

const exec = promisify(execFile);
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_THUMB_BYTES = 2 * 1024 * 1024;

export class NativeMediaError extends Error {
  constructor(public readonly stage: string, public readonly detail: string) {
    super(`${stage}: ${detail}`);
    this.name = "NativeMediaError";
  }
}

function errorDetail(error: unknown): string {
  const err = error as { name?: string; code?: unknown; message?: string; stderr?: unknown; killed?: boolean; response?: { status?: number } };
  const code = typeof err?.code === "number" || (typeof err?.code === "string" && /^[A-Z0-9_-]{1,30}$/.test(err.code)) ? String(err.code) : "";
  if (code === "ENOENT") return "ENOENT: không tìm thấy FFmpeg/FFprobe hoặc file cần xử lý (kiểm tra npm install/PATH)";
  if (err?.killed) return "Tiến trình xử lý vượt thời gian";
  // Chỉ lấy thông báo ngắn, không log AxiosError, URL/CDN ký, headers,
  // cookie, đường dẫn file hoặc nguyên lệnh FFmpeg.
  let message = typeof err?.message === "string" ? err.message : "Lỗi không xác định";
  if (typeof err?.stderr === "string" && err.stderr.trim()) message = err.stderr.trim().split(/\r?\n/)[0];
  else if (message.startsWith("Command failed:")) message = "FFmpeg/FFprobe chạy thất bại";
  message = message.replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
    .replace(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>]+/g, "[PATH]")
    .replace(/\b(?:cookie|authorization|apikey|token|signature|imei|password)\s*[=:]\s*[^\s,;]+/gi, "[REDACTED]")
    .replace(/[a-z0-9_=-]{22,}/gi, "[REDACTED]")
    .replace(/[\r\n\t]/g, " ").slice(0, 180);
  return `${code ? "code=" + code + " | " : ""}${typeof err?.response?.status === "number" ? "HTTP=" + err.response.status + " | " : ""}${message}`;
}

async function fileSize(file: string, maxBytes = MAX_BYTES): Promise<number> {
  const stat = await fs.stat(file);
  if (!stat.isFile() || !stat.size || stat.size > maxBytes) throw new Error("File không hợp lệ hoặc vượt giới hạn");
  return stat.size;
}

async function videoMetadata(file: string) {
  const info = await probeLocalMedia(file);
  const video = info.streams?.find((stream: any) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  if (!video) throw new Error("File không có luồng hình ảnh");
  let width = Number(video.width);
  let height = Number(video.height);
  const rotation = Number(video.side_data_list?.find((side: any) => Number.isFinite(Number(side.rotation)))?.rotation ?? video.tags?.rotate ?? 0);
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  const seconds = [video.duration, info.format?.duration].map(Number).find(n => Number.isFinite(n) && n > 0);
  if (!seconds || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Không đọc được metadata video");
  }
  return { width, height, duration: Math.round(seconds * 1000) };
}

function uploadURL(value: unknown): string {
  if (typeof value !== "string") throw new Error("Zalo không trả URL upload");
  try {
    const parsed = new URL(value);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
    return value;
  } catch {
    throw new Error("URL upload không hợp lệ");
  }
}

function findUploadURL(response: unknown, image: boolean): string {
  if (!Array.isArray(response)) throw new Error("Kết quả upload không phải danh sách");
  const keys = image ? ["normalUrl", "hdUrl", "thumbUrl", "url"] : ["fileUrl", "file_url", "url"];
  for (const row of response) {
    if (!row || typeof row !== "object") continue;
    for (const key of keys) {
      try { return uploadURL(row[key]); } catch { /* thử trường kế tiếp */ }
    }
  }
  throw new Error(`Upload ${image ? "thumbnail" : "media"} không trả URL hợp lệ (số kết quả: ${response.length})`);
}

async function asAttachment(file: string, filename: `${string}.${string}`, imageMeta?: { width: number; height: number }): Promise<AttachmentSource> {
  const totalSize = await fileSize(file, imageMeta ? MAX_THUMB_BYTES : MAX_BYTES);
  return { data: await fs.readFile(file), filename, metadata: { totalSize, ...imageMeta } };
}

async function makeThumbnail(file: string, output: string) {
  const command = ffmpegCommand();
  await exec(command, [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-protocol_whitelist", "file", "-i", file, "-map", "0:V:0",
    "-frames:v", "1", "-vf", "scale=640:640:force_original_aspect_ratio=decrease",
    "-q:v", "3", "-threads", "1", output,
  ], { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true, env: mediaToolEnv(command) });
  await fileSize(output, MAX_THUMB_BYTES);
  const info = await probeLocalMedia(output);
  const image = info.streams?.find((s: any) => s.codec_type === "video");
  const width = Number(image?.width), height = Number(image?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Không đọc được kích thước thumbnail");
  }
  return { width, height };
}

async function makeVoice(file: string, output: string) {
  const command = ffmpegCommand();
  await exec(command, [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-protocol_whitelist", "file", "-i", file,
    "-map", "0:a:0", "-vn", "-c:a", "aac", "-profile:a", "aac_low",
    "-b:a", "128k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart",
    "-fs", String(MAX_BYTES + 1024 * 1024), output,
  ], { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true, env: mediaToolEnv(command) });
  await fileSize(output);
}

// Chỉ thử URL gốc đã tải thành công, HTTPS trên CDN chính thức, không dùng URL
// tùy ý từ API. Không dùng với video đã ghép audio (URL gốc sẽ thiếu tiếng).
const trustedVideoCDNs = ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com",
  "tiktokv.com", "fbcdn.net", "cdninstagram.com", "googlevideo.com", "bilivideo.com"];

function trustedNativeSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (!trustedVideoCDNs.some(domain => host === domain || host.endsWith("." + domain))) return null;
    return value;
  } catch { return null; }
}

function clearlyRejected(error: unknown): boolean {
  const err = error as { name?: string; code?: unknown; message?: string };
  // Chỉ thử một URL khác nếu HEAD thất bại trước gửi hoặc máy chủ trả
  // lỗi có mã. Không retry mù một lượt native có thể đã được chấp nhận.
  if (/^Unable to get video content:/i.test(err?.message || "")) return true;
  return /^(ZcaApiError|ZaloApiError)$/.test(err?.name || "") &&
    ((typeof err?.code === "number" && err.code !== 0) || (typeof err?.code === "string" && /^-?\d+$/.test(err.code) && err.code !== "0"));
}

/**
 * Video/voice phát trực tiếp: upload thumbnail và media riêng bằng Buffer
 * và tên file đơn giản (không phụ thuộc đường dẫn hay sharp đọc file local).
 * Luôn gửi native cho MP4/MP3; chỉ caller xử lý xác nhận file khi lỗi.
 */
export async function sendDownloadedMedia(
  api: API,
  event: Message,
  filePath: string,
  caption: string,
  nativeVideoUrl?: string,
): Promise<"video" | "voice" | "attachment"> {
  const extension = path.extname(filePath).toLowerCase();
  const video = extension === ".mp4";
  const voice = extension === ".mp3";
  let work: string | undefined;
  let stage = "api-capability";

  if (video || voice) {
    try {
      if (typeof api.uploadAttachment !== "function" ||
          (video && typeof api.sendVideo !== "function") ||
          (voice && typeof api.sendVoice !== "function")) {
        throw new Error("Phiên bản zca-js đang dùng thiếu uploadAttachment/sendVideo/sendVoice");
      }
      stage = "temp-dir";
      work = await fs.mkdtemp(path.join(path.dirname(filePath), "zalo-native-"));
      if (video) {
        const nativeSource = trustedNativeSource(nativeVideoUrl);
        stage = "ffprobe-video";
        const meta = await videoMetadata(filePath);
        stage = "ffmpeg-thumbnail";
        const thumbnail = path.join(work, "thumb.jpg");
        const thumbMeta = await makeThumbnail(filePath, thumbnail);
        stage = "upload-thumbnail";
        const uploadedThumb = await api.uploadAttachment([await asAttachment(thumbnail, "thumb.jpg", thumbMeta)], event.threadId, event.type);
        const thumbnailUrl = findUploadURL(uploadedThumb, true);
        let videoUrl: string;
        stage = "upload-video";
        try {
          const uploaded = await api.uploadAttachment([await asAttachment(filePath, "video.mp4")], event.threadId, event.type);
          videoUrl = findUploadURL(uploaded, false);
        } catch (error) {
          if (!nativeSource) throw error;
          Logger.warn(`[autodow2] native video upload-video: ${errorDetail(error)}; thử CDN video gốc.`);
          videoUrl = nativeSource;
        }
        stage = "sendVideo";
        try {
          await api.sendVideo({ msg: caption, videoUrl, thumbnailUrl, ...meta }, event.threadId, event.type);
        } catch (error) {
          if (!nativeSource || nativeSource === videoUrl || !clearlyRejected(error)) throw error;
          Logger.warn(`[autodow2] native video sendVideo: ${errorDetail(error)}; thử CDN video gốc.`);
          stage = "sendVideo-source";
          await api.sendVideo({ msg: caption, videoUrl: nativeSource, thumbnailUrl, ...meta }, event.threadId, event.type);
        }
        Logger.info("[autodow2] Native video gửi thành công.");
        return "video";
      }
      if (voice) {
        stage = "ffmpeg-voice";
        const voicePath = path.join(work, "audio.m4a");
        await makeVoice(filePath, voicePath);
        stage = "upload-voice";
        const uploaded = await api.uploadAttachment([await asAttachment(voicePath, "audio.m4a")], event.threadId, event.type);
        const voiceUrl = findUploadURL(uploaded, false);
        if (caption) {
          try {
            await api.sendMessage(caption, event.threadId, event.type);
          } catch {
            Logger.warn("[autodow2] Không gửi được tiêu đề voice.");
          }
        }
        stage = "sendVoice";
        await api.sendVoice({ voiceUrl }, event.threadId, event.type);
        Logger.info("[autodow2] Native voice gửi thành công.");
        return "voice";
      }
    } catch (error) {
      const detail = errorDetail(error);
      Logger.warn(`[autodow2] native ${video ? "video" : "voice"} lỗi ở bước ${stage}: ${detail}`);
      throw new NativeMediaError(stage, detail);
    } finally {
      if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Chỉ ảnh mới được gửi trực tiếp qua attachments.
  if (![".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(extension)) throw new Error("Định dạng media không hỗ trợ");
  await api.sendMessage({
    msg: caption,
    attachments: [filePath],
  }, event.threadId, event.type);
  return "attachment";
}
