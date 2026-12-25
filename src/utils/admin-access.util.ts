import type { API, Message } from "zca-js";
import type { BotContext } from "../common/types";
import { RoleUserEnum } from "../common/enums";

// Zalo UID có thể dài hơn giới hạn số nguyên an toàn của JavaScript.
export function normalizeUid(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== "string") return null;
  const uid = value.trim();
  return /^[1-9][0-9]{0,24}$/.test(uid) ? uid : null;
}

export function configuredAdminIds(context: BotContext): Set<string> {
  const env = process.env["BOT_ADMIN_IDS"]?.trim();
  const config = context.appConfig.getConfig("admins");
  const entries: unknown[] = env ? env.split(/[,\s]+/) : Array.isArray(config) ? config : [];
  return new Set(entries.map(normalizeUid).filter((uid): uid is string => uid !== null));
}

export function isAdminMessage(api: API, context: BotContext, event: Message): boolean {
  // Không cấp quyền cho tin tự gửi của bot (kể cả AI sinh ra) hay title của link preview.
  if (event?.isSelf !== false || typeof event?.data?.content !== "string") return false;
  const uid = normalizeUid(event.data.uidFrom);
  const ownId = normalizeUid(api.getOwnId?.());
  return !!uid && !!ownId && uid !== ownId && configuredAdminIds(context).has(uid);
}

export function isPublicRole(role: RoleUserEnum): boolean {
  return role === RoleUserEnum.ALL || role === RoleUserEnum.USER;
}

export async function requireAdmin(api: API, context: BotContext, event: Message): Promise<boolean> {
  if (isAdminMessage(api, context, event)) return true;
  // Tránh vòng lặp khi lời phản hồi của bot có chứa lệnh.
  if (event?.isSelf !== true) {
    await api.sendMessage("⛔ Chỉ admin đã được cấu hình BOT_ADMIN_IDS mới được sử dụng lệnh này.", event.threadId, event.type);
  }
  return false;
}
