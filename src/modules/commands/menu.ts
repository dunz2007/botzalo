import type { API, Message } from "zca-js";
import type { BotContext, CommandModule } from "../../common/types";
import { RoleBotEnum, RoleUserEnum } from "../../common";
import { isAdminMessage } from "../../utils/admin-access.util";
import { collectMenuRows, renderMenuImages } from "../../utils/menu-image.util";
import { Logger } from "../../utils/logger.util";

export default {
  config: {
    name: "menu",
    version: "1.1.0",
    credits: "Hung dep trai",
    description: "Hiển thị danh sách lệnh bằng hình ảnh",
    tag: "Utility",
    usage: "menu",
    countDown: 10,
    roleUser: RoleUserEnum.ALL,
    roleBot: RoleBotEnum.ADMIN,
    self: true,
  },

  run: async (api: API, context: BotContext, event: Message) => {
    const commands = context.handlerManager?.getCommands();
    if (!commands || commands.size === 0) {
      await api.sendMessage("Không tìm thấy lệnh nào trong hệ thống.", event.threadId, event.type);
      return;
    }
    try {
      const admin = isAdminMessage(api, context, event);
      const prefix = context.appConfig.getConfig("prefix") || ".";
      const rows = collectMenuRows(commands, prefix, admin);
      if (!rows.length) {
        await api.sendMessage("Không có lệnh nào khả dụng.", event.threadId, event.type);
        return;
      }

      // Gửi PNG native bằng Buffer có kích thước ảnh; không tạo file cache,
      // không gửi danh sách dạng text và không cần người dùng xác nhận.
      const pages = await renderMenuImages(rows, admin);
      for (const [index, image] of pages.entries()) {
        await api.sendMessage({
          msg: "",
          attachments: [{
            data: image.data,
            filename: `menu-${index + 1}.png`,
            metadata: { totalSize: image.data.length, width: image.width, height: image.height },
          }],
        }, event.threadId, event.type);
      }
    } catch {
      Logger.warn("[menu] Không thể tạo hoặc gửi ảnh menu.");
      try {
        await api.sendMessage("❌ Không tạo hoặc gửi được ảnh menu. Vui lòng thử lại.", event.threadId, event.type);
      } catch { /* Không gửi lặp khi kết nối Zalo lỗi. */ }
    }
  },
} as CommandModule;
