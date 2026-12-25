import { promises as fs, rmSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import type { API, Message, Reaction, ThreadType } from "zca-js";
import { Logger } from "./logger.util";

export const CONFIRM_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_FILES = 20;
const MAX_PENDING_BYTES = 150 * 1024 * 1024;
const MAX_SINGLE_BYTES = 25 * 1024 * 1024;
const MAX_CONFIRM_UPLOADS = 2;

interface PendingFile {
  threadId: string;
  threadType: ThreadType;
  ownerId: string;
  promptId: string;
  folder: string;
  filePath: string;
  filename: string;
  bytes: number;
  expiresAt: number;
  timer?: NodeJS.Timeout;
}

type OfferReason = { kind: "voice-success" } | { kind: "native-failed"; stage: string };
const pending = new WeakMap<API, Map<string, PendingFile>>();
const activeFolders = new Set<string>();
let reservedFiles = 0;
let reservedBytes = 0;
let activeUploads = 0;
const uploadQueue: (() => void)[] = [];

// Khi thoát tiến trình bình thường, xóa cả các file còn chờ.
process.once("exit", () => {
  for (const folder of activeFolders) {
    try { rmSync(folder, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function validId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const id = String(value).trim();
  return /^\d{1,24}$/.test(id) && id !== "0" ? id : null;
}

function stateFor(api: API): Map<string, PendingFile> {
  let state = pending.get(api);
  if (!state) {
    state = new Map();
    pending.set(api, state);
  }
  return state;
}

function keyFor(type: ThreadType, threadId: string, promptId: string): string {
  return `${type}:${threadId}:${promptId}`;
}

async function releaseFolder(folder: string | undefined, bytes: number): Promise<void> {
  try {
    if (folder) {
      await fs.rm(folder, { recursive: true, force: true });
      activeFolders.delete(folder);
    }
  } catch {
    Logger.warn("[autodow2] Không dọn được thư mục file xác nhận.");
  } finally {
    reservedFiles--;
    reservedBytes -= bytes;
  }
}

function drainQueue() {
  while (activeUploads < MAX_CONFIRM_UPLOADS && uploadQueue.length) {
    const start = uploadQueue.shift();
    activeUploads++;
    start();
  }
}

function enqueueUpload(job: () => Promise<void>): Promise<void> {
  return new Promise(resolve => {
    uploadQueue.push(() => {
      Promise.resolve().then(job).catch(() => {
        Logger.warn("[autodow2] Lỗi tác vụ gửi file xác nhận.");
      }).finally(() => {
        activeUploads--;
        resolve();
        drainQueue();
      });
    });
    drainQueue();
  });
}

function promptText(reason: OfferReason, extension: string, title: string): string {
  const label = extension === ".mp4" ? "MP4" : "MP3";
  const first = reason.kind === "voice-success"
    ? "🎧 Đã gửi voice thành công. Bạn có muốn tải file MP3 không?"
    : `❌ Không gửi được ${label === "MP4" ? "video" : "voice"} trực tiếp (${reason.stage}). Bạn có muốn nhận file ${label} thay thế không?`;
  return `${first}${title ? "\n📝 " + title.slice(0, 150) : ""}\n👉 Thả cảm xúc vào tin nhắn này để xác nhận.\n⏳ Chỉ người gửi link có thể xác nhận trong 5 phút.`;
}

/**
 * Chuyển file đã tải vào thư mục riêng, không nằm trong thư mục tải tạm của
 * command. Chỉ gửi tin nhắn hỏi ở đây, chưa bao giờ upload file.
 */
export async function offerFileAttachment(
  api: API,
  event: Message,
  originalFilePath: string,
  title: string,
  reason: OfferReason,
): Promise<boolean> {
  const ownerId = validId(event.data.uidFrom);
  const extension = path.extname(originalFilePath).toLowerCase();
  if (!ownerId || ![".mp3", ".mp4"].includes(extension)) return false;
  let bytes: number;
  try {
    const stat = await fs.stat(originalFilePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SINGLE_BYTES) return false;
    bytes = stat.size;
  } catch {
    return false;
  }

  // Giới hạn tổng dung lượng chờ trên toàn bộ tiến trình, kể cả các upload
  // đã được xác nhận nhưng vẫn trong hàng đợi.
  if (reservedFiles >= MAX_PENDING_FILES || reservedBytes + bytes > MAX_PENDING_BYTES) {
    Logger.warn("[autodow2] Kho file chờ xác nhận đã đầy.");
    return false;
  }
  reservedFiles++;
  reservedBytes += bytes;

  let folder: string | undefined;
  try {
    folder = await fs.mkdtemp(path.join(tmpdir(), "kairo-autodow2-confirm-"));
    activeFolders.add(folder);
    const filename = `media${extension}`;
    const filePath = path.join(folder, filename);
    await fs.rename(originalFilePath, filePath);
    const sent = await api.sendMessage(
      { msg: promptText(reason, extension, title) },
      event.threadId, event.type
    );
    const promptId = validId(sent?.message?.msgId);
    if (!promptId) throw new Error("Không có ID tin nhắn xác nhận");
    const entry: PendingFile = {
      threadId: String(event.threadId),
      threadType: event.type,
      ownerId,
      promptId,
      folder,
      filePath,
      filename,
      bytes,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    };
    const state = stateFor(api);
    const key = keyFor(entry.threadType, entry.threadId, promptId);
    // Không ghi đè một xác nhận khác nếu SDK trả ID bất thường.
    if (state.has(key)) throw new Error("ID xác nhận trùng");
    state.set(key, entry);
    entry.timer = setTimeout(() => {
      if (state.get(key) !== entry) return;
      state.delete(key);
      void releaseFolder(entry.folder, entry.bytes);
    }, CONFIRM_TTL_MS);
    entry.timer.unref?.();
    return true;
  } catch {
    Logger.warn("[autodow2] Không tạo được yêu cầu xác nhận gửi file.");
    await releaseFolder(folder, bytes);
    return false;
  }
}

/**
 * SDK zca-js gửi rMsg.gMsgID (ID tin nhắn được thả cảm xúc) và cMsgID
 * (client ID cần cho api.undo). Không dùng msgId của sự kiện reaction.
 */
export async function handleFileConfirmation(api: API, event: Reaction): Promise<void> {
  const state = pending.get(api);
  const reaction = event?.data?.content;
  const ownerId = validId(event?.data?.uidFrom);
  if (!state || !ownerId || !reaction || typeof reaction.rIcon !== "string" ||
      !reaction.rIcon.trim() || Number(reaction.rType) === -1 || !Array.isArray(reaction.rMsg)) return;

  const threadType = (event.isGroup ? 1 : 0) as ThreadType;
  const threadId = String(event.threadId);
  const jobs: Promise<void>[] = [];
  for (const target of reaction.rMsg) {
    const promptId = validId(target?.gMsgID);
    if (!promptId) continue;
    const key = keyFor(threadType, threadId, promptId);
    const entry = state.get(key);
    if (!entry || entry.ownerId !== ownerId) continue;
    // Claim trước await: reaction trùng/lặp hoặc đồng thời không thể gửi 2 lần.
    state.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    if (Date.now() >= entry.expiresAt) {
      jobs.push(releaseFolder(entry.folder, entry.bytes));
      continue;
    }
    const cliMsgId = validId(target?.cMsgID);
    jobs.push(enqueueUpload(async () => {
      try {
        // Chỉ thu hồi đúng tin nhắn hỏi của bot đã lưu; không thu hồi voice,
        // video, hoặc tin nhắn do người dùng gửi.
        if (cliMsgId && typeof api.undo === "function") {
          try {
            await api.undo({ msgId: entry.promptId, cliMsgId }, entry.threadId, entry.threadType);
          } catch {
            Logger.warn("[autodow2] Zalo từ chối thu hồi tin nhắn xác nhận.");
          }
        } else {
          Logger.warn("[autodow2] Không thể thu hồi tin nhắn xác nhận: thiếu API hoặc client ID.");
        }
        const data = await fs.readFile(entry.filePath);
        if (data.length !== entry.bytes) throw new Error("File xác nhận không còn hợp lệ");
        await api.sendMessage({
          msg: "",
          attachments: [{
            data,
            filename: entry.filename as `${string}.${string}`,
            metadata: { totalSize: data.length },
          }],
        }, entry.threadId, entry.threadType);
      } catch {
        Logger.warn("[autodow2] Không gửi được file đã xác nhận.");
        try {
          await api.sendMessage("❌ Không gửi được file. Vui lòng gửi lại link để thử lại.", entry.threadId, entry.threadType);
        } catch { /* không gửi lặp */ }
      } finally {
        await releaseFolder(entry.folder, entry.bytes);
      }
    }));
  }
  await Promise.all(jobs);
}
