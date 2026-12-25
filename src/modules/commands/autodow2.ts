import { promises as fs } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import type { API, Message } from "zca-js";
import type { BotContext, GroupCommands, IAnyEvent } from "../../common/types";
import { AnyEventTypeEnum, RoleBotEnum, RoleUserEnum } from "../../common/enums";
import { Logger } from "../../utils/logger.util";
import { fetchMediaData, selectMedia } from "../../utils/autodow-heohong.util";
import { downloadMedia, parseURL, MediaDownloadError } from "../../utils/autodow-media.util";
import { sendDownloadedMedia, NativeMediaError } from "../../utils/autodow-zalo.util";
import { offerFileAttachment, handleFileConfirmation } from "../../utils/autodow-confirm.util";
export { selectMedia } from "../../utils/autodow-heohong.util";

// Giữ nguyên danh sách nền tảng của module gốc; chỉ so khớp hostname.
const platforms: Record<string, string> = {
  "facebook.com": "FACEBOOK", "fb.watch": "FACEBOOK",
  "tiktok.com": "TIKTOK", "soundcloud.com": "SOUNDCLOUD", "snd.sc": "SOUNDCLOUD",
  "youtube.com": "YOUTUBE", "youtu.be": "YOUTUBE",
  "douyin.com": "DOUYIN", "capcut.com": "CAPCUT", "threads.net": "THREADS",
  "espn.com": "ESPN", "imdb.com": "IMDB", "imgur.com": "IMGUR",
  "ifunny.co": "IFUNNY", "izlesene.com": "IZLESENE", "reddit.com": "REDDIT",
  "x.com": "TWITTER | X", "twitter.com": "TWITTER | X",
  "vimeo.com": "VIMEO", "snapchat.com": "SNAPCHAT", "bilibili.com": "BILIBILI",
  "dailymotion.com": "DAILYMOTION", "sharechat.com": "SHARECHAT",
  "likee.com": "LIKEE", "linkedin.com": "LINKEDIN", "tumblr.com": "TUMBLR",
  "hipi.in": "HIPI", "telegram.org": "TELEGRAM", "getstickerpack.com": "GETSTICKERPACK",
  "bitchute.com": "BITCHUTE", "febspot.com": "FEBSPOT", "9gag.com": "9GAG",
  "oke.ru": "OKE.RU", "rumble.com": "RUMBLE", "streamable.com": "STREAMABLE",
  "ted.com": "TED", "sohu.com": "SOHU.TV", "xvideos.com": "XVIDEOS", "xnxx.com": "XNXX",
  "xhslink.com": "XIAOHONGSHU", "ixigua.com": "IXIGUA", "weibo.com": "WEIBO",
  "sina.com": "SINA", "mixcloud.com": "MIXCLOUD", "bandcamp.com": "BANDCAMP",
  "spotify.com": "SPOTIFY", "zingmp3.vn": "ZINGMP3", "instagram.com": "INSTAGRAM",
  "kuaishou.com": "KUAISHOU", "pinterest.com": "PINTEREST", "pin.it": "PINTEREST",
  "miaopai.com": "MIAOPAI", "meipai.com": "MEIPAI", "xiaoying.com": "XIAOYING",
  "nationalvideo.com": "NATIONAL VIDEO", "yingke.com": "YINGKE", "kwai.com": "KWAI",
  "akillitv.com": "AKILLI TV", "blogger.com": "BLOGGER", "blutv.com": "BLUTV",
  "buzzfeed.com": "BUZZFEED", "chingari.com": "CHINGARI", "flickr.com": "FLICKR",
  "gaana.com": "GAANA", "mxtakatak.com": "MXTAKATAK", "periscope.tv": "PERISCOPE",
  "puhutv.com": "PUHUTV", "vk.com": "VK", "twitch.tv": "TWITCH",
  "memedroid.com": "MEMEDROID",
};

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_ACTIVE = 2;
const COOLDOWN_MS = 3000;

interface Link {
  url: string;
  platform: string;
}

interface BotState {
  active: number;
  busy: Set<string>;
  lastUsed: Map<string, number>;
}

const states = new WeakMap<API, BotState>();

export function findSupportedLink(text: unknown): Link | null {
  if (typeof text !== "string") return null;
  const urls = text.match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const raw of urls) {
    const url = parseURL(raw.replace(/[)\]}>.,!?;]+$/g, ""));
    if (!url) continue;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    for (const [domain, platform] of Object.entries(platforms)) {
      if (host === domain || host.endsWith("." + domain)) return { url: url.href, platform };
    }
  }
  return null;
}

function messageText(event: Message): string {
  const content = event.data.content;
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";
  // Zalo có thể gửi link dưới dạng preview thay vì tin nhắn text.
  return [content.title, content.href, content.description]
    .filter((item) => typeof item === "string")
    .join(" ");
}

function stateFor(api: API): BotState {
  let state = states.get(api);
  if (!state) {
    state = { active: 0, busy: new Set(), lastUsed: new Map() };
    states.set(api, state);
  }
  return state;
}

async function sendText(api: API, event: Message, msg: string) {
  try {
    // Một số phiên bản ZCA-JS không hỗ trợ quote của một số link preview (webchat).
    await api.sendMessage(
      typeof event.data.content === "string" ? { msg, quote: event.data } : { msg },
      event.threadId, event.type
    );
  } catch {
    Logger.warn("[autodow2] Không gửi được tin nhắn phản hồi.");
  }
}

async function processLink(api: API, event: Message, link: Link, automatic: boolean) {
  const key = process.env["HEOHONG_API_KEY"]?.trim();
  if (!key) {
    if (!automatic) await sendText(api, event, "⚠️ Chưa cấu hình HEOHONG_API_KEY trong file .env.");
    return;
  }

  const state = stateFor(api);
  const conversation = `${event.type}:${event.threadId}`;
  const now = Date.now();
  for (const [id, used] of state.lastUsed) {
    if (now - used >= COOLDOWN_MS) state.lastUsed.delete(id);
  }
  if (state.active >= MAX_ACTIVE || state.busy.has(conversation) || state.lastUsed.has(conversation)) {
    if (!automatic) await sendText(api, event, "⏳ Bot đang bận tải media. Vui lòng thử lại sau.");
    return;
  }
  state.active++;
  state.busy.add(conversation);
  state.lastUsed.set(conversation, now);

  let dir: string | undefined;
  try {
    const data = await fetchMediaData(link.url, key, link.platform);
    const selected = selectMedia(data?.medias, data?.platform || link.platform);
    if (!selected.length) {
      if (!automatic) await sendText(api, event, "❌ Không tìm thấy media có thể tải từ link này.");
      return;
    }

    dir = await fs.mkdtemp(path.join(tmpdir(), "kairo-autodow2-"));
    let totalBytes = 0;
    let sent = 0;
    let missingFFmpeg = false;
    let offered = 0;
    let unhandledNativeFailure: NativeMediaError | undefined;
    const author = typeof data.author === "string" ? data.author.slice(0, 200) : "N/A";
    const title = typeof data.title === "string" ? data.title.slice(0, 500) : "N/A";
    const caption = `[ ${link.platform} ] - Download\n\n👤 Tên Kênh: ${author || "N/A"}\n📝 Tiêu Đề: ${title || "N/A"}\n──────────────────\n${automatic ? "📺 Đây là tính năng tự động tải khi phát hiện link." : "📺 Tải media theo yêu cầu."}`;

    // Gửi từng file: một ảnh/video lỗi không làm mất các file đã tải thành công.
    for (const [index, media] of selected.slice(0, MAX_FILES).entries()) {
      const remaining = MAX_TOTAL_BYTES - totalBytes;
      if (remaining <= 0) break;
      let filePath: string | undefined;
      try {
        const downloaded = await downloadMedia(media, dir, index, Math.min(MAX_FILE_BYTES, remaining));
        filePath = downloaded.filePath;
        totalBytes += downloaded.size;
        const delivery = await sendDownloadedMedia(api, event, filePath, sent === 0 ? caption : "", downloaded.nativeVideoUrl);
        sent++;
        if (delivery === "voice") {
          // Voice đã phát thành công: hỏi thêm có muốn nhận MP3 thật không.
          const accepted = await offerFileAttachment(api, event, filePath, title, { kind: "voice-success" });
          if (!accepted) {
            Logger.warn("[autodow2] Không giữ được MP3 để xác nhận.");
            await sendText(api, event, "⚠️ Đã gửi voice, nhưng không tạo được yêu cầu tải MP3. Vui lòng gửi lại link nếu cần nhận file.");
          }
        }
      } catch (error) {
        if (error instanceof MediaDownloadError && error.code === "FFMPEG_MISSING") missingFFmpeg = true;
        if (error instanceof NativeMediaError) {
          // Chỉ đề nghị file nếu file thật đã tải xuống. Không tự động gửi.
          if (filePath && await offerFileAttachment(api, event, filePath, title, { kind: "native-failed", stage: error.stage })) {
            offered++;
          } else {
            unhandledNativeFailure ||= error;
          }
        }
        // Không log AxiosError hoặc URL vì có thể chứa API key/token.
        Logger.warn("[autodow2] Bỏ qua file không tải/gửi được.");
      } finally {
        if (filePath) await fs.unlink(filePath).catch(() => undefined);
      }
    }
    if (missingFFmpeg) {
      await sendText(api, event, "⚠️ Media này cần FFmpeg để chuyển MP3 hoặc ghép âm thanh vào MP4. Hãy chạy npm install để cài FFmpeg đi kèm bot hoặc cấu hình FFMPEG_PATH.");
    }
    if (unhandledNativeFailure) {
      await sendText(api, event, `❌ Không gửi được media trực tiếp (bước: ${unhandledNativeFailure.stage}) và không tạo được yêu cầu nhận file. Vui lòng thử lại.`);
    }
    if (sent === 0 && offered === 0) {
      if (!missingFFmpeg && !unhandledNativeFailure) await sendText(api, event, "❌ Không tải/gửi được media. File có thể quá lớn hoặc link đã hết hạn.");
    } else if (sent + offered < selected.length) {
      await sendText(api, event, `⚠️ Đã gửi ${sent}/${selected.length} media. ${offered ? "Có " + offered + " yêu cầu chờ xác nhận. " : ""}Media còn lại lỗi hoặc vượt giới hạn tải.`);
    }
  } catch {
    Logger.warn("[autodow2] Lỗi khi xử lý media.");
    if (!automatic) await sendText(api, event, "❌ Không thể tải media. Kiểm tra link, API key hoặc thử lại sau.");
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    state.active--;
    state.busy.delete(conversation);
    state.lastUsed.set(conversation, Date.now());
  }
}

const command: GroupCommands = {
  config: {
    name: "autodow2",
    version: "2.8.4",
    credits: "Lemon (chuyển đổi sang KAIROZLBOT)",
    description: "Tự động tải video, ảnh, MP3 từ link mạng xã hội",
    tag: "Tiện ích",
    usage: "autodow2 <link> hoặc gửi link trực tiếp",
    countDown: 3,
    roleUser: RoleUserEnum.ALL,
    roleBot: RoleBotEnum.FREE,
    self: true,
  },

  onLoad: async () => {
    if (!process.env["HEOHONG_API_KEY"]?.trim()) Logger.warn("[autodow2] Chưa cấu hình HEOHONG_API_KEY.");
    Logger.info("[autodow2] v2.8.4 | Native video/voice | Chỉ gửi file khi có reaction xác nhận.");
  },

  run: async (api, context, event, args) => {
    const link = findSupportedLink(args.join(" ")) || findSupportedLink(messageText(event));
    if (!link) {
      const prefix = context.appConfig.getConfig("prefix") || "!";
      await sendText(api, event, `💡 Cách dùng: ${prefix}autodow2 <link mạng xã hội được hỗ trợ>`);
      return;
    }
    await processLink(api, event, link, false);
  },

  anyHandler: async (api: API, context: BotContext, event: IAnyEvent) => {
    if (event.type === AnyEventTypeEnum.REACTION) {
      // Dùng luồng anyHandler có sẵn để bắt reaction, không đổi core.
      await handleFileConfirmation(api, event.data);
      return;
    }
    if (event.type !== AnyEventTypeEnum.MESSAGE || event.data.isSelf) return;
    if (/^(false|0|off)$/i.test(process.env["AUTODOW2_AUTO"]?.trim() || "")) return;
    if (!process.env["HEOHONG_API_KEY"]?.trim()) return;
    const message = event.data;
    const text = messageText(message);
    const prefix = context.appConfig.getConfig("prefix") || "!";
    // Lệnh có prefix đã được MessageListener xử lý; tránh tải 2 lần.
    if (text.trimStart().startsWith(prefix)) return;
    const link = findSupportedLink(text);
    if (!link) return;
    try {
      // anyHandler không đi qua checkPermissions của bot, nên kiểm tra tài khoản tại đây.
      const account = await context.db?.account.findOne({ accountId: api.getOwnId() });
      if (!account || !account.isActive) return;
      if (account.role !== RoleBotEnum.ADMIN && account.expirationDate &&
          new Date(account.expirationDate).getTime() < Date.now()) return;
      await processLink(api, message, link, true);
    } catch {
      Logger.warn("[autodow2] Không xử lý được sự kiện tự động.");
    }
  },
};

export default command;
