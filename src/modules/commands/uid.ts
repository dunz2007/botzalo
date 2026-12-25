import type { GroupCommands } from "../../common/types";
import { RoleBotEnum, RoleUserEnum } from "../../common/enums";
import { normalizeUid } from "../../utils/admin-access.util";

export default {
  config: {
    name: "uid",
    version: "1.0.0",
    credits: "KAIROZLBOT",
    description: "Xem UID Zalo của người gửi lệnh",
    tag: "Tiện ích",
    usage: "uid",
    countDown: 1,
    roleUser: RoleUserEnum.ALL,
    roleBot: RoleBotEnum.FREE,
    self: false,
  },
  run: async (api, context, event) => {
    const uid = normalizeUid(event.data.uidFrom);
    await api.sendMessage(uid ? "👤 UID Zalo của bạn: " + uid : "❌ Không đọc được UID.", event.threadId, event.type);
  },
} as GroupCommands;
