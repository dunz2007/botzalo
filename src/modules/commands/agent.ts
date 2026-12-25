import type { API, Message } from "zca-js";
import type { BotContext, GroupCommands, HandlerConfig } from "../../common/types";
import { RoleBotEnum, RoleUserEnum } from "../../common/enums";
import { AgentService } from "../../common/services/agent.service";
import { normalizeUid, requireAdmin } from "../../utils/admin-access.util";

const agentName = "agent";

async function askAgent(api: API, context: BotContext, event: Message, history = []) {
  try {
    const agentService = new AgentService(api, context, agentName, history);
    const response = await agentService.processRequest(JSON.stringify(event));
    const sent = await api.sendMessage({ msg: response.response, quote: event.data }, event.threadId, event.type);
    if (response.success && sent?.message?.msgId) {
      context.handlerReply?.set(`${event.threadId}_${String(sent.message.msgId)}`, {
        name: agentName,
        msgId: String(sent.message.msgId),
        threadType: event.type,
        threadId: event.threadId,
        quote: event.data,
        data: { history: response.history || [], adminUid: normalizeUid(event.data.uidFrom) },
      });
    }
  } catch {
    await api.sendMessage("❌ Không xử lý được yêu cầu AI Agent. Kiểm tra cấu hình AI.", event.threadId, event.type);
  }
}

async function run(api: API, context: BotContext, event: Message, args: string[]) {
  if (!(await requireAdmin(api, context, event))) return;
  if (!args.length) {
    const prefix = context.appConfig.getConfig("prefix") || ".";
    await api.sendMessage(`💡 Cách dùng: ${prefix}agent <yêu cầu quản lý> hoặc agent <yêu cầu>`, event.threadId, event.type);
    return;
  }
  await askAgent(api, context, event);
}

export default {
  config: {
    name: agentName,
    version: "2.1.0",
    credits: "Hung dep trai",
    description: "AI Agent thực hiện thao tác quản lý Zalo/database (chỉ admin)",
    tag: "AI",
    usage: "agent <yêu cầu> (hoặc reply phản hồi của Agent)",
    countDown: 1,
    roleUser: RoleUserEnum.ADMIN,
    roleBot: RoleBotEnum.ADMIN,
    self: false,
  },
  run,
  noPrefix: run,
  handlerReply: async (api: API, context: BotContext, event: Message, args: string[], handler: HandlerConfig) => {
    if (!(await requireAdmin(api, context, event))) return;
    // Không cho người khác chiếm lịch sử phiên kể cả khi họ cũng là admin.
    if (handler.data?.adminUid !== normalizeUid(event.data.uidFrom)) {
      await api.sendMessage("⛔ Phiên AI Agent này thuộc admin khác hoặc đã hết hiệu lực. Hãy dùng lệnh agent mới.", event.threadId, event.type);
      return;
    }
    if (args.length) await askAgent(api, context, event, handler.data?.history || []);
  },
} as GroupCommands;
