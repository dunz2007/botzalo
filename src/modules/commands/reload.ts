import { requireAdmin } from "../../utils/admin-access.util";
import { API, Message } from "zca-js";
import { BotContext, CommandModule, GroupCommands } from "../../common/types";
import { RoleBotEnum, RoleUserEnum } from "../../common/enums";

export default {
  config: {
    name: "reload",
    version: "1.0.0",
    credits: "Hung dep trai",
    description: "Tải lại các lệnh của bot (admin)",
    tag: "Quản lý",
    usage: "reload",
    countDown: 1,
    roleUser: RoleUserEnum.ADMIN,
    roleBot: RoleBotEnum.FREE,
    self: false, // Chỉ admin từ tài khoản khác được phép
  },

  run: async (
    api: API,
    context: BotContext,
    event: Message,
    args: string[]
  ) => {
    if (!(await requireAdmin(api, context, event))) return;
    await context.handlerManager.reloadHandlers();
    api.sendMessage(
      {
        msg: "✅ Đã tải lại tất cả các lệnh thành công!!",
        quote: event.data,
      },
      event.threadId,
      event.type
    );
  },
} as GroupCommands;
