import { API, GroupEvent, Message, Reaction, Undo } from "zca-js";
import {
  BotContext,
  CommandModule,
  CommandConfig,
  IAnyEvent,
  NoPrefixModule,
} from "../common/types";
import { HandlerManager } from "./handler.manager";
import { RoleBotEnum } from "../common/enums";
import { isPublicRole, requireAdmin } from "../utils/admin-access.util";
import { commandTokens } from "../utils/zalo-message-text.util";

export class SetupListeners {
  private api: API;
  private botContext: BotContext;
  private handlerManager: HandlerManager;
  private cooldownMap: Map<string, number> = new Map();

  constructor(api: API, botContext: BotContext) {
    this.api = api;
    this.botContext = botContext;
    this.handlerManager = botContext.handlerManager;
  }

  async OnLoad() {
    const onLoadModules = this.handlerManager.getOnLoads();
    onLoadModules.forEach((module) => {
      module.onLoad(this.api, this.botContext);
    });
  }

  async EventListener(event: GroupEvent) {
    const eventModules = this.handlerManager.getEvents();
    eventModules.forEach((module) => {
      module.handlerEvent(this.api, this.botContext, event);
    });
  }

  async AnyEventListener(event: IAnyEvent) {
    const anyModules = this.handlerManager.getAnyHandlers();
    anyModules.forEach((module) => {
      module.anyHandler(this.api, this.botContext, event);
    });
  }

  async ReplyListener(event: Message) {
    const replyModules = this.handlerManager.getReplies();
    const threadId = event.threadId;
    const args = commandTokens(event.data.content);
    const prefix = this.botContext.appConfig.getConfig("prefix") || ".";
    if (args[0]?.startsWith(prefix) || this.handlerManager.getNoPrefix().has(args[0])) return;
    const quotedId = event.data.quote?.globalMsgId;
    if (!quotedId) return;
    const key = `${threadId}_${String(quotedId)}`;
    const handlerReply = this.botContext.handlerReply?.get(key);
    if (!handlerReply) return;
    const handler = replyModules.get(handlerReply.name);
    if (!handler || (event.isSelf && handler.config.self === false)) return;
    if (!(await this.checkPermissions(handler, event))) return;
    await handler.handlerReply(this.api, this.botContext, event, args, handlerReply);
  }

  async ReactionListener(event: Reaction) {
    const reactionModules = this.handlerManager.getReactions();
    // const handlerReaction = this.botContext.handlerReaction.find(
    //   (reaction) => reaction.msgId == String(event.data.content.rMsg[0].gMsgID)
    // );

    const key = `${event.threadId}_${String(event.data.content.rMsg[0].gMsgID)}`;
    const handlerReaction = this.botContext.handlerReaction.get(key);

    if (handlerReaction && reactionModules.has(handlerReaction.name)) {
      reactionModules
        .get(handlerReaction.name)
        .handlerReaction(this.api, this.botContext, event, handlerReaction);
    }
  }

  async UndoListener(event: Undo) {
    const undoModules = this.handlerManager.getUndos();
    // const handlerUndo = this.botContext.handlerUndo.find(
    //   (undo) => undo.msgId == String(event.data.content.globalMsgId)
    // );

    const key = `${event.threadId}_${String(event.data.content.globalMsgId)}`;
    const handlerUndo = this.botContext.handlerUndo.get(key);

    if (handlerUndo && undoModules.has(handlerUndo.name)) {
      undoModules
        .get(handlerUndo.name)
        .handlerUndo(this.api, this.botContext, event, handlerUndo);
    }
  }

  async MessageListener(msg: Message) {
    const commandModules = this.handlerManager.getCommands();
    const noPrefixModules = this.handlerManager.getNoPrefix();

    const prefix = this.botContext.appConfig.getConfig("prefix") || ".";
    const args = commandTokens(msg.data.content);

    if (args.length === 0) return;

    if (args.length === 1 && args[0] === prefix) {
      this.api.sendMessage(
        `❌ Bạn chưa nhập tên lệnh sau dấu "${prefix}"`,
        msg.threadId
      );
      return;
    }

    const firstWord = args[0];
    const commandName = firstWord.startsWith(prefix)
      ? firstWord.slice(prefix.length)
      : firstWord;

    const isPrefixCommand =
      firstWord.startsWith(prefix) && commandModules.has(commandName);
    const isNoPrefixCommand =
      !firstWord.startsWith(prefix) && noPrefixModules.has(commandName);

    if (isPrefixCommand) {
      const module = commandModules.get(commandName)!;
      await this.executeCommand(module, commandName, args.slice(1), msg, true);
    } else if (isNoPrefixCommand) {
      const module = noPrefixModules.get(commandName)!;
      await this.executeCommand(module, commandName, args.slice(1), msg, false);
    }
  }

  private async executeCommand(
    module: CommandModule | NoPrefixModule,
    commandName: string,
    args: string[],
    msg: Message,
    isPrefix: boolean
  ) {
    if (msg.isSelf && module.config.self === false) return;
    if (!(await this.checkPermissions(module, msg))) return;

    const threadId = msg.threadId;
    const now = Date.now();
    const cooldownKey = `${commandName}`;

    const lastUsed = this.cooldownMap.get(cooldownKey) || 0;
    const remaining = module.config.countDown * 1000 - (now - lastUsed);
    if (remaining > 0) {
      const seconds = Math.ceil(remaining / 1000);
      this.api.sendMessage(
        `⏳ Vui lòng chờ ${seconds}s trước khi dùng lại lệnh "${commandName}"`,
        threadId, msg.type
      );
      return;
    }

    this.cooldownMap.set(cooldownKey, now);

    if (isPrefix && "run" in module) {
      await module.run(this.api, this.botContext, msg, args);
    } else if (!isPrefix && "noPrefix" in module) {
      await module.noPrefix(this.api, this.botContext, msg, args);
    }
  }

  async checkPermissions(module: { config: CommandConfig }, event: Message) {
    const { roleUser, roleBot } = module.config;
    if (!isPublicRole(roleUser) && !(await requireAdmin(this.api, this.botContext, event))) return false;

    const account = await this.botContext.db?.account.findOne({ accountId: this.api.getOwnId() });
    const send = (msg: string) => this.api.sendMessage(msg, event.threadId, event.type);
    if (!account || !account.isActive) {
      await send("❌ Tài khoản bot không tồn tại hoặc chưa được kích hoạt.");
      return false;
    }

    const roleHierarchy: Record<RoleBotEnum, number> = {
      [RoleBotEnum.ADMIN]: 3,
      [RoleBotEnum.PRO]: 2,
      [RoleBotEnum.FREE]: 1,
    };
    if (account.role !== RoleBotEnum.ADMIN && account.expirationDate &&
        new Date(account.expirationDate).getTime() < Date.now()) {
      await send("❌ Bot đã hết hạn sử dụng. Vui lòng gia hạn để tiếp tục sử dụng bot.");
      return false;
    }
    if (!roleHierarchy[account.role] || !roleHierarchy[roleBot] ||
        roleHierarchy[account.role] < roleHierarchy[roleBot]) {
      await send(`❌ Bot cần quyền ${roleBot} để sử dụng lệnh này.`);
      return false;
    }
    return true;
  }
}
