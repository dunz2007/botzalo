import axios from "axios";

export interface Media {
  url: string;
  type: "video" | "image" | "audio";
  extension?: string;
  quality?: string;
  // Phân biệt audio-only bị Facebook đánh dấu video và video DASH rời tiếng.
  audioTrack?: boolean;
  separateVideo?: boolean;
  companion?: Media;
  alternatives?: Media[];
}

export interface MediaData {
  author: string;
  title: string;
  platform: string;
  medias: Media[];
}

const ENDPOINT = "https://heohong.site/dowall";

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function object(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

const knownExtensions = ["mp4", "m4a", "aac", "mp3", "m3u8", "jpg", "jpeg", "png", "webp", "gif"];
function extensionOf(url: string): string {
  try {
    const parsed = new URL(url);
    const ext = parsed.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
    if (ext && knownExtensions.includes(ext)) return ext;
    const mime = parsed.searchParams.get("mime_type") || "";
    if (/^audio[_/]mpeg$/i.test(mime)) return "mp3";
    return "";
  } catch {
    return "";
  }
}

function facebookTag(url: string): string {
  try {
    const efg = new URL(url).searchParams.get("efg");
    if (!efg || efg.length > 8192) return "";
    const decoded = JSON.parse(Buffer.from(efg, "base64url").toString("utf8"));
    return str(decoded.vencode_tag).toLowerCase();
  } catch {
    return "";
  }
}

function normalizeItem(input: unknown, forcedType?: Media["type"], platform?: string): Media | null {
  const item = typeof input === "string" ? { url: input } : object(input);
  const url = str(item["url"]);
  if (!/^https?:\/\//i.test(url)) return null;
  let extension = (str(item["extension"]) || str(item["ext"]) || extensionOf(url)).toLowerCase();
  let type = forcedType || str(item["type"]).toLowerCase();
  if (["photo", "picture"].includes(type)) type = "image";
  if (["music", "sound"].includes(type)) type = "audio";
  if (!type) {
    if (["mp3", "m4a", "aac", "m3u8"].includes(extension)) type = "audio";
    else if (extension === "mp4") type = "video";
    else if (["jpg", "jpeg", "png", "webp", "gif"].includes(extension)) type = "image";
  }
  const tag = platform === "facebook" ? facebookTag(url) : "";
  const audioTrack = type === "audio" && platform === "facebook" ||
    platform === "facebook" && /(?:^|[_-])audio(?:$|[_-])|heaac|aac/.test(tag);
  if (audioTrack) {
    type = "audio";
    extension = extension || "mp4";
  }
  if (!["video", "image", "audio"].includes(type)) return null;
  if (!extension) {
    if (type === "video") extension = "mp4";
    else if (type === "audio") extension = "mp3";
    else extension = "jpg";
  }
  return {
    url, type: type as Media["type"], extension, quality: str(item["quality"]),
    ...(audioTrack ? { audioTrack: true } : {}),
    ...(type === "video" && /^dash[_-]/.test(tag) ? { separateVideo: true } : {}),
  };
}

function authorName(value: unknown): string {
  const author = object(value);
  return str(value) || str(author["nickname"]) || str(author["name"]) ||
    str(author["username"]) || str(author["title"]);
}

function hasMedia(payload: Record<string, any>): boolean {
  return ["medias", "attachments", "links", "down"].some(key => payload[key] !== undefined);
}

// Heohong data.data có thể là payload trực tiếp (Facebook, TikTok)
// hoặc wrapper status/success/data lồng thêm (SoundCloud).
export function normalizeHeohongResponse(raw: unknown, fallbackPlatform = ""): MediaData | null {
  const response = object(raw);
  if (response["status"] !== true) return null;
  const outer = object(response["data"]);
  const platform = str(outer["platform"]).toLowerCase() || fallbackPlatform.toLowerCase();
  if (!outer["data"]) return null;
  let payload = object(outer["data"]);
  for (let depth = 0; depth < 4; depth++) {
    if (payload["success"] === false || payload["found"] === false || payload["status"] === false) return null;
    if (hasMedia(payload) || !payload["data"]) break;
    payload = object(payload["data"]);
  }
  if (payload["is_public"] === false) return null;

  const info = object(payload["info"]);
  const down = object(payload["down"]);
  const medias: Media[] = [];
  const add = (item: unknown, type?: Media["type"]) => {
    const media = normalizeItem(item, type, platform);
    if (media) medias.push(media);
  };
  for (const key of ["medias", "attachments", "links"]) {
    if (Array.isArray(payload[key])) {
      for (const item of payload[key]) add(item);
    }
  }

  // TikTok photo: lấy toàn bộ down.images, không lấy lại down.media/cover.
  const photo = str(payload["type"]).toLowerCase() === "photo" ||
    (Array.isArray(down["images"]) && down["images"].length > 0);
  if (photo) {
    if (Array.isArray(down["images"]) && down["images"].length > 0) {
      for (const img of down["images"]) add(img, "image");
    } else if (Array.isArray(down["media"])) {
      for (const img of down["media"]) add(img, "image");
    } else {
      add(down["media"], "image");
    }
  } else {
    // Video TikTok: ưu tiên URL media chính; cho phép provider trả mảng.
    if (Array.isArray(down["media"])) {
      for (const video of down["media"]) add(video, "video");
    } else {
      add(down["media"], "video");
    }
    if (Array.isArray(down["videos"])) {
      for (const video of down["videos"]) add(video, "video");
    }
  }
  // Audio có thể dùng để ghép video thiếu tiếng hoặc gửi riêng cho bài ảnh/nhạc.
  add(down["music"], "audio");

  const title = str(payload["title"]) || str(info["title"]) || str(payload["description"]) ||
    str(object(down["music"])["title"]);
  const author = authorName(payload["author"]) || authorName(payload["owner"]) ||
    authorName(info["author"]) || authorName(object(down["music"])["author"]);
  return { title, author, platform, medias };
}

function qualityScore(quality: unknown): number {
  const value = typeof quality === "string" ? quality.toUpperCase() : "";
  if (/\b8K\b/.test(value)) return 4320;
  if (/\b4K\b|UHD/.test(value)) return 2160;
  const dimension = value.match(/\d{3,5}\s*[X×]\s*(\d{3,5})/);
  if (dimension) return Number(dimension[1]);
  const resolution = value.match(/(\d{3,4})\s*P?\b/);
  if (resolution) return Number(resolution[1]);
  if (/FHD|FULL HD/.test(value)) return 1080;
  if (/HD/.test(value)) return 720;
  if (/SD/.test(value)) return 480;
  return 0;
}

function audioScore(media: Media): number {
  // Mẫu SC có aac_160k và aac_96k trong pathname, quality đều là hls.
  const match = media.url.match(/(?:aac|mp3|opus)[_-](\d{2,4})k\b/i);
  return match ? Number(match[1]) : qualityScore(media.quality);
}

export function selectMedia(medias: unknown, platform: string): Media[] {
  if (!Array.isArray(medias)) return [];
  const seen = new Set<string>();
  const valid: Media[] = medias.filter((item: Media) => {
    if (!item || typeof item.url !== "string" || !["video", "image", "audio"].includes(item.type) || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
  const normalizedPlatform = platform.toLowerCase();
  const videos = valid.filter(item => item.type === "video" && item.extension === "mp4");
  videos.sort((a, b) => {
    if (normalizedPlatform === "douyin") {
      const clean = (m: Media) => Number(/\bHD\s+No\s+Watermark\b/i.test(m.quality || ""));
      const preference = clean(b) - clean(a);
      if (preference) return preference;
    }
    return qualityScore(b.quality) - qualityScore(a.quality);
  });
  const audioCandidates = valid.filter(item => item.type === "audio" &&
    ["mp3", "m4a", "aac", "m3u8", "mp4"].includes(item.extension || ""));
  // Audio DASH ghi nhãn rõ có ưu tiên cao nhất; còn lại chỉ ghép nếu ffprobe
  // xác nhận video không có âm thanh. Không gửi MP3 riêng khi có video.
  const directAudio = audioCandidates.filter(item => item.extension !== "m3u8");
  const companion = directAudio.filter(item => item.audioTrack).sort((a, b) => audioScore(b) - audioScore(a))[0] ||
    directAudio.sort((a, b) => audioScore(b) - audioScore(a))[0];
  const videoCandidates = videos.map(item => ({
    ...item, ...(companion ? { companion } : {}),
  }));
  const best = videoCandidates.shift();
  const selected: Media[] = [];
  if (best) selected.push({ ...best, alternatives: videoCandidates });
  selected.push(...valid.filter(item => item.type === "image"));
  if (best) return selected; // Video có tiếng sẵn hoặc được ghép; không gửi nhạc riêng.
  const audio = audioCandidates;
  if (normalizedPlatform === "soundcloud" && audio.length) {
    audio.sort((a, b) => audioScore(b) - audioScore(a));
    const first = audio.shift()!;
    selected.push({ ...first, alternatives: audio });
  } else {
    selected.push(...audio);
  }
  return selected;
}

export async function fetchMediaData(url: string, key: string, fallbackPlatform: string): Promise<MediaData | null> {
  const { data } = await axios.get(ENDPOINT, {
    params: { url, apikey: key },
    timeout: 30000,
    maxContentLength: 3 * 1024 * 1024,
    maxRedirects: 0,
    // Không chuyển cookie đăng nhập Zalo hoặc query API key xuống CDN.
  });
  return normalizeHeohongResponse(data, fallbackPlatform);
}
