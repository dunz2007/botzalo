import axios from "axios";
import { promises as fs } from "fs";
import * as path from "path";
import { lookup } from "dns";
import { BlockList, isIP, LookupFunction } from "net";
import { Agent as HttpAgent } from "http";
import { Agent as HttpsAgent } from "https";
import { spawn, execFile } from "child_process";
import { promisify } from "util";
import type { Media } from "./autodow-heohong.util";
import { ffmpegCommand, ffprobeCommand, mediaToolEnv } from "./autodow-ffmpeg.util";
export { ffprobeCommand } from "./autodow-ffmpeg.util";

// Chặn địa chỉ nội bộ trong URL tải file do dịch vụ bên ngoài trả về.
// Dùng DNS lookup ngay trên kết nối và kiểm tra lại mọi lần chuyển hướng.
const blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as [string, number][]) blocked.addSubnet(address, bits, "ipv4");
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { family: 4, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const allowed = addresses.filter(({ address }) => !blocked.check(address, "ipv4"));
    if (!allowed.length) return callback(new Error("Địa chỉ media không công khai"), "", 4);
    if (options.all) return callback(null, allowed);
    return callback(null, allowed[0].address, 4);
  });
};
const httpAgent = new HttpAgent({ lookup: publicLookup });
const httpsAgent = new HttpsAgent({ lookup: publicLookup });

export function parseURL(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function validateMediaURL(raw: string): URL {
  const url = parseURL(raw);
  if (!url || isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error("URL media không hợp lệ");
  }
  return url;
}


export class MediaDownloadError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

const MAX_HLS_REQUESTS = 600;
const MAX_PLAYLIST_BYTES = 1024 * 1024;
const JOB_TIMEOUT = 120000;

interface DownloadResult {
  filePath: string;
  size: number;
  // Chỉ đặt cho video nguyên gốc, không đặt sau khi remux/ghép tiếng.
  nativeVideoUrl?: string;
}

const exec = promisify(execFile);

export async function probeLocalMedia(file: string): Promise<any> {
  const command = ffprobeCommand();
  const { stdout } = await exec(command, [
    "-v", "error", "-protocol_whitelist", "file", "-show_streams", "-show_format", "-of", "json", file,
  ], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, env: mediaToolEnv(command) });
  return JSON.parse(stdout);
}

interface RemoteResult {
  bytes: Buffer;
  mime: string;
  finalUrl: string;
}

async function getRemote(raw: string, maxBytes: number, deadline: number): Promise<RemoteResult> {
  if (maxBytes <= 0 || deadline <= Date.now()) throw new Error("Vượt giới hạn tải");
  const url = validateMediaURL(raw);
  const timeout = Math.max(1, Math.min(45000, deadline - Date.now()));
  const response = await axios.get<ArrayBuffer>(url.href, {
    responseType: "arraybuffer",
    timeout,
    signal: AbortSignal.timeout(timeout),
    maxContentLength: maxBytes,
    maxRedirects: 3,
    proxy: false,
    httpAgent,
    httpsAgent,
    beforeRedirect: (options) => {
      validateMediaURL(`${options["protocol"]}//${options["hostname"]}${options["port"] ? ":" + options["port"] : ""}`);
    },
  });
  const bytes = Buffer.from(response.data);
  if (!bytes.length || bytes.length > maxBytes) throw new Error("File rỗng hoặc vượt giới hạn");
  const mime = String(response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (mime === "text/html" || mime === "application/json") throw new Error("Không phải file media");
  const finalUrl = validateMediaURL(response.request?.res?.responseUrl || url.href).href;
  return { bytes, mime, finalUrl };
}

function mediaExtension(media: Media, mime: string): string {
  const generic = mime === "" || mime === "application/octet-stream" || mime === "binary/octet-stream";
  if (media.type === "video" && (mime === "video/mp4" || generic)) return "mp4";
  if (media.type === "audio") {
    if (["audio/mpeg", "audio/mp3", "audio/x-mp3"].includes(mime)) return "mp3";
    if (["audio/mp4", "audio/m4a", "audio/x-m4a", "video/mp4"].includes(mime)) return "m4a";
    if (["audio/aac", "audio/x-aac"].includes(mime)) return "aac";
    if (generic && ["mp3", "m4a", "aac", "mp4"].includes(media.extension || "")) {
      return media.extension === "mp4" ? "m4a" : media.extension!;
    }
  }
  if (media.type === "image") {
    const extensions: Record<string, string> = {
      "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
    };
    if (extensions[mime]) return extensions[mime];
    if (generic && ["jpg", "jpeg", "png", "gif", "webp"].includes(media.extension || "")) return media.extension!;
  }
  throw new Error("Định dạng media không hỗ trợ");
}

async function saveDirect(media: Media, dir: string, name: string, maxBytes: number, deadline: number): Promise<DownloadResult> {
  const response = await getRemote(media.url, maxBytes, deadline);
  const extension = mediaExtension(media, response.mime);
  const filePath = path.join(dir, `${name}.${extension}`);
  await fs.writeFile(filePath, response.bytes);
  return { filePath, size: response.bytes.length, ...(media.type === "video" ? { nativeVideoUrl: response.finalUrl } : {}) };
}

// Chỉ sử dụng FFmpeg với các file do bot tải vào thư mục tạm. Không truyền
// URL từ API vào FFmpeg, tránh playlist/redirect truy cập mạng nội bộ.
function runFFmpeg(args: string[], deadline: number, output: string, maxBytes: number): Promise<void> {
  if (deadline <= Date.now()) return Promise.reject(new Error("Hết thời gian tải"));
  return new Promise((resolve, reject) => {
    const command = ffmpegCommand();
    const child = spawn(command, [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      ...args, "-fs", String(maxBytes + 1024 * 1024), output,
    ], { stdio: "ignore", windowsHide: true, env: mediaToolEnv(command) });
    const timer = setTimeout(() => child.kill("SIGKILL"), Math.max(1, deadline - Date.now()));
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT"
        ? new MediaDownloadError("FFMPEG_MISSING", "Không tìm thấy FFmpeg (chạy npm install hoặc cấu hình FFMPEG_PATH)")
        : new Error("Không chạy được FFmpeg"));
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("FFmpeg không xử lý được file"));
    });
  });
}

async function resultFile(filePath: string, maxBytes: number): Promise<DownloadResult> {
  const stat = await fs.stat(filePath);
  if (!stat.size || stat.size > maxBytes) throw new Error("File chuyển đổi vượt giới hạn");
  return { filePath, size: stat.size };
}

interface HlsState {
  dir: string;
  bytesLeft: number;
  requests: number;
  deadline: number;
  resources: Map<string, string>;
}

function hlsURL(uri: string, base: string): string {
  if (uri.includes("{$")) throw new Error("HLS variable không hỗ trợ");
  return validateMediaURL(new URL(uri, base).href).href;
}

async function hlsFetch(url: string, state: HlsState, maxBytes = state.bytesLeft): Promise<RemoteResult> {
  if (++state.requests > MAX_HLS_REQUESTS) throw new Error("Playlist quá nhiều segment");
  const result = await getRemote(url, Math.min(maxBytes, state.bytesLeft), state.deadline);
  state.bytesLeft -= result.bytes.length;
  return result;
}

function hlsExtension(url: string, kind: "segment" | "map" | "key"): string {
  if (kind === "key") return "key";
  if (kind === "map") return "mp4";
  const ext = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  return ext && ["aac", "ts", "m4s", "mp4", "m4a", "mp3", "cmfa", "cmfv"].includes(ext) ? ext : "aac";
}

async function hlsResource(uri: string, base: string, state: HlsState, kind: "segment" | "map" | "key"): Promise<string> {
  const url = hlsURL(uri, base);
  const cacheKey = `${kind}:${url}`;
  const existing = state.resources.get(cacheKey);
  if (existing) return existing;
  const result = await hlsFetch(url, state, kind === "key" ? 1024 : state.bytesLeft);
  if (kind === "key" && result.bytes.length !== 16) throw new Error("Khóa AES-128 không hợp lệ");
  const name = `part-${state.resources.size}.${hlsExtension(url, kind)}`;
  await fs.writeFile(path.join(state.dir, name), result.bytes);
  state.resources.set(cacheKey, name);
  return name;
}

function attribute(line: string, key: string): string {
  return new RegExp(`(?:^|[:,])${key}=(?:"([^"]*)"|([^,]*))`, "i").exec(line)?.slice(1).find(v => v !== undefined) || "";
}

// Tải playlist VOD/master và tài nguyên qua HTTP agent có kiểm tra IP,
// ghi playlist local chỉ với segment/key/map local. FFmpeg không dùng mạng.
async function localPlaylist(url: string, state: HlsState, depth = 0): Promise<string> {
  if (depth > 3) throw new Error("Playlist lồng quá sâu");
  const response = await hlsFetch(url, state, MAX_PLAYLIST_BYTES);
  const lines = response.bytes.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") throw new Error("Playlist HLS không hợp lệ");
  const base = response.finalUrl;
  const variants: { url: string, bitrate: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("#EXT-X-STREAM-INF:")) {
      const next = lines[i + 1];
      if (next && !next.startsWith("#")) {
        variants.push({ url: hlsURL(next, base), bitrate: Number(attribute(lines[i], "BANDWIDTH")) || 0 });
      }
    }
  }
  if (variants.length) {
    variants.sort((a, b) => b.bitrate - a.bitrate);
    return localPlaylist(variants[0].url, state, depth + 1);
  }
  if (!lines.includes("#EXT-X-ENDLIST")) throw new Error("Chỉ hỗ trợ playlist HLS VOD hoàn chỉnh");
  const rewritten: string[] = [];
  for (const line of lines) {
    if (!line.startsWith("#")) {
      rewritten.push(await hlsResource(line, base, state, "segment"));
      continue;
    }
    if (line.startsWith("#EXT-X-KEY:") || line.startsWith("#EXT-X-MAP:")) {
      const key = line.startsWith("#EXT-X-KEY:");
      if (key) {
        const method = attribute(line, "METHOD");
        if (method === "NONE") {
          rewritten.push("#EXT-X-KEY:METHOD=NONE");
          continue;
        }
        if (method !== "AES-128" || (attribute(line, "KEYFORMAT") && attribute(line, "KEYFORMAT") !== "identity")) {
          throw new Error("HLS sử dụng cơ chế mã hóa không hỗ trợ");
        }
      }
      const uri = attribute(line, "URI");
      if (!uri) throw new Error("Thiếu URI của playlist");
      const local = await hlsResource(uri, base, state, key ? "key" : "map");
      // Chỉ giữ đúng URI nội bộ và thuộc tính cần thiết (không giữ tag tùy ý).
      if (key) {
        const iv = attribute(line, "IV");
        if (iv && !/^0x[0-9a-f]{32}$/i.test(iv)) throw new Error("IV không hợp lệ");
        rewritten.push(`#EXT-X-KEY:METHOD=AES-128,URI="${local}"${iv ? ",IV=" + iv : ""}`);
      } else {
        const range = attribute(line, "BYTERANGE");
        if (range && !/^\d+(?:@\d+)?$/.test(range)) throw new Error("BYTERANGE không hợp lệ");
        rewritten.push(`#EXT-X-MAP:URI="${local}"${range ? ',BYTERANGE="' + range + '"' : ""}`);
      }
      continue;
    }
    if (/^#EXT(?:M3U$|INF:|(?:-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|BYTERANGE)):|(?:-X-(?:DISCONTINUITY|INDEPENDENT-SEGMENTS|ENDLIST))$)/.test(line)) rewritten.push(line);
  }
  const filePath = path.join(state.dir, "local.m3u8");
  await fs.writeFile(filePath, rewritten.join("\n") + "\n");
  return filePath;
}

async function downloadCandidate(media: Media, dir: string, maxBytes: number, deadline: number): Promise<DownloadResult> {
  if (media.extension === "m3u8" && media.type === "audio") {
    const state: HlsState = { dir, bytesLeft: maxBytes, requests: 0, deadline, resources: new Map() };
    const input = await localPlaylist(media.url, state);
    const output = path.join(dir, "audio.mp3");
    await runFFmpeg([
      "-protocol_whitelist", "file,crypto", "-allowed_extensions", "ALL", "-f", "hls", "-i", input,
      "-vn", "-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", "128k",
    ], deadline, output, maxBytes);
    return resultFile(output, maxBytes);
  }
  const source = await saveDirect(media, dir, "source", maxBytes, deadline);
  if (media.type === "video" && media.companion) {
    // Với video TikTok/YouTube đã có tiếng, không tải thêm soundtrack.
    // Facebook DASH có track riêng đã xác nhận thì ghép trực tiếp.
    let needsAudio = media.separateVideo === true;
    if (!needsAudio) {
      try {
        const info = await probeLocalMedia(source.filePath);
        needsAudio = Array.isArray(info.streams) && info.streams.some((stream: any) => stream.codec_type === "video" && !stream.disposition?.attached_pic) &&
          !info.streams.some((stream: any) => stream.codec_type === "audio");
      } catch {
        // Không có ffprobe hoặc không đọc được: giữ video gốc, không đoán và thay tiếng.
      }
    }
    if (!needsAudio) return source;
    const audio = await saveDirect(media.companion, dir, "companion", maxBytes - source.size, deadline);
    const output = path.join(dir, "video.mp4");
    await runFFmpeg([
      "-protocol_whitelist", "file", "-i", source.filePath,
      "-protocol_whitelist", "file", "-i", audio.filePath,
      "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac",
      "-b:a", "128k", "-movflags", "+faststart", "-shortest",
    ], deadline, output, maxBytes);
    return resultFile(output, maxBytes);
  }
  if (media.type === "audio" && !source.filePath.endsWith(".mp3")) {
    const output = path.join(dir, "audio.mp3");
    await runFFmpeg([
      "-protocol_whitelist", "file", "-i", source.filePath, "-vn",
      "-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", "128k",
    ], deadline, output, maxBytes);
    return resultFile(output, maxBytes);
  }
  return source;
}

// Thử chất lượng tốt nhất trước; link hết hạn/lỗi thì thử tối đa 2 phương án khác.
// Mỗi ứng viên dùng thư mục riêng, xóa toàn bộ file sau khi xử lý.
export async function downloadMedia(media: Media, dir: string, index: number, maxBytes: number): Promise<DownloadResult> {
  const deadline = Date.now() + JOB_TIMEOUT;
  const candidates = [media, ...(media.alternatives || [])].slice(0, 3);
  let last: unknown;
  for (const [attempt, candidate] of candidates.entries()) {
    const work = await fs.mkdtemp(path.join(dir, `item-${index}-${attempt}-`));
    try {
      const result = await downloadCandidate(candidate, work, maxBytes, deadline);
      const ext = path.extname(result.filePath);
      const filePath = path.join(dir, `media-${index + 1}${ext}`);
      await fs.rename(result.filePath, filePath);
      return { filePath, size: result.size, nativeVideoUrl: result.nativeVideoUrl };
    } catch (error) {
      last = error;
      if (error instanceof MediaDownloadError && error.code === "FFMPEG_MISSING") break;
      if (deadline <= Date.now()) break;
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  throw last || new Error("Không tải được media");
}
