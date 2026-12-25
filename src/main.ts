import "reflect-metadata";
import "dotenv/config";
import type { Server } from "http";
import { KairoZLBot, MultiAccountBotManager } from "./configs/zalo.config";
import { initializeDatabase, closeDatabase } from "./configs/database.config";
import { DatabaseManager } from "./database/database.manager";
import { ListenerManager } from "./handlers/listener.manager";
import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { AppConfig } from "./configs/app.config";
import { Logger } from "./utils/logger.util";
import { Account } from "./database";
import { CACHEDIR } from "./common";
import { LoginQRCallbackEvent } from "zca-js";
import { BotContext } from "./common/types";
import { HandlerManager } from "./handlers/handler.manager";
import { bootstrapAccounts } from "./database/services/account-bootstrap.service";
import { qrLoginRegistry } from "./web/qr-login-state";
import { MIN_QR_WEB_PASSWORD, startQrWebServer } from "./web/qr-web-server";

dotenv.config();

let qrWebServer: Server | null = null;

async function startBot() {
  try {
    // Render phải mở cổng ngay cả trong thời gian chờ quét QR.
    qrWebServer = await startQrWebServer(qrLoginRegistry);
    if (qrWebServer) {
      const local = !process.env["PORT"]?.trim();
      const port = (qrWebServer.address() as { port: number }).port;
      Logger.info(local ? `🌐 Trang đăng nhập QR: http://127.0.0.1:${port}/login` : `🌐 Web QR đã lắng nghe cổng ${port}, mở /login trên URL HTTPS của dịch vụ.`);
      if ((process.env["QR_WEB_PASSWORD"] || "").trim().length < MIN_QR_WEB_PASSWORD) {
        Logger.warn("⚠️ Trang QR đang khóa. Đặt QR_WEB_PASSWORD ít nhất 12 ký tự rồi khởi động lại.");
      }
    }
    // Kiểm tra và tạo thư mục lưu trữ QR nếu chưa tồn tại
    const cacheDir = CACHEDIR
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
      Logger.info(`📁 Đã tạo thư mục cache: ${cacheDir}`);
    } else {
      Logger.info(
        `📁 Thư mục cache đã tồn tại: ${cacheDir}, tiến hành xóa tất cả file bên trong`
      );

      const files = fs.readdirSync(cacheDir);
      for (const file of files) {
        const filePath = path.join(cacheDir, file);
        const stat = fs.statSync(filePath);

        if (stat.isFile()) {
          fs.unlinkSync(filePath);
          Logger.info(`🗑️ Đã xóa file: ${filePath}`);
        } else if (stat.isDirectory()) {
          fs.rmSync(filePath, { recursive: true, force: true });
          Logger.info(`🗑️ Đã xóa thư mục con: ${filePath}`);
        }
      }
    }

    //Khởi tạo database
    Logger.info("🗄️ Đang khởi tạo database connection...");
    const db: DatabaseManager = await initializeDatabase();

    if (db.isConnected) {
      Logger.info("✅ Database đã được khởi tạo thành công");
    } else {
      Logger.info("⚠️ Database chưa được cấu hình, sử dụng chế độ no-database");
    }

    // Chỉ nhập cấu hình tài khoản (mẫu QR hoặc file riêng) khi database mới.
    // acc-cli vẫn dùng được khi quản trị viên muốn thêm tài khoản về sau.
    const accountBootstrap = await bootstrapAccounts(db.connection);
    if (accountBootstrap.status === "imported") {
      Logger.success(`✅ Đã tự động thêm ${accountBootstrap.count} tài khoản từ cấu hình vào database.`);
    } else if (accountBootstrap.status === "missing-file" || accountBootstrap.status === "empty-file") {
      Logger.warn("⚠️ Database chưa có tài khoản. Hãy kiểm tra account.private.json hoặc account.json rồi chạy lại bot.");
    } else {
      Logger.info("ℹ️ Đã thiết lập tài khoản trước đó, giữ nguyên database hiện tại.");
    }

    // Khởi tạo AppConfig
    const botConfig = new AppConfig();
    await botConfig.initialize();
    Logger.info("✅ AppConfig đã được khởi tạo thành công");

    // Kiểu tra bộ nhớ đã dùng
    const logMemoryUsage = botConfig.getConfig("logMemoryUsage");
    if (logMemoryUsage?.enabled) {
      setInterval(() => {
        const used = process.memoryUsage();
        Logger.info("Memory Usage:");
        Logger.info(`  RSS       : ${(used.rss / 1024 / 1024).toFixed(2)} MB`);
        Logger.info(
          `  Heap Total: ${(used.heapTotal / 1024 / 1024).toFixed(2)} MB`
        );
        Logger.info(
          `  Heap Used : ${(used.heapUsed / 1024 / 1024).toFixed(2)} MB`
        );
        Logger.info(
          `  External  : ${(used.external / 1024 / 1024).toFixed(2)} MB`
        );
      }, logMemoryUsage?.interval || 60000); // Kiểm tra mỗi 10 giây
    } else {
      Logger.info("ℹ️ Tính năng logMemoryUsage đã bị tắt trong cấu hình.");
    }

    // Khởi tạo MultiAccountBotManager
    const botManager = new MultiAccountBotManager(db);
    const accounts = await db.account.getActiveAccounts();
    if (accounts.length === 0) Logger.warn("⚠️ Không có tài khoản đang hoạt động trong database.");

    //Load HandlerManager
    const handlerManager = new HandlerManager();
    await handlerManager.loadGroupCommands();
    await handlerManager.loadGroupEvents();

    const botContext: BotContext = {
      db,
      appConfig: botConfig,
      botManager,
      handlerManager,
    }

    for (const account of accounts) qrLoginRegistry.set(account.accountId, "queued");
    for (const account of accounts) {
      qrLoginRegistry.set(account.accountId, "connecting");
      try {
        const started = await createBot(account, botContext, cacheDir);
        qrLoginRegistry.set(account.accountId, started ? "ready" : "error");
      } catch {
        qrLoginRegistry.set(account.accountId, "error");
        Logger.error("❌ Không thể khởi động một tài khoản. Kiểm tra cấu hình, kết nối Zalo và database.");
        // Giữ trang web hoạt động để khách nhìn thấy trạng thái lỗi.
        if (!qrWebServer) throw new Error("Không thể đăng nhập tài khoản.");
      }
    }
  } catch (error) {
    Logger.error("❌ Lỗi khởi động bot:", error);
    qrWebServer?.close();
    process.exit(1);
  }
}

export async function createBot(
  account: Partial<Account>,
  botContext: BotContext,
  cacheDir: string,
  callback?: (event: LoginQRCallbackEvent) => void
) {
  let cookie: any;
  if (account.loginMethod === "cookie") {
    try {
      cookie = JSON.parse(account.cookie);
    } catch (error) {
      Logger.error(
        `❌ Cookie không hợp lệ cho tài khoản ${account.accountId}, tiến hành bỏ qua.`
      );
      return false;
    }
  }
  // Thêm bot mới
  await botContext.botManager.addBot({
    accountId: account.accountId,
    loginMethod: account.loginMethod as "cookie" | "qr",
    zaloConfig: account.zaloConfig && JSON.parse(account.zaloConfig),
    proxyConfig: account.proxyConfig && JSON.parse(account.proxyConfig),
    // Cookie login data
    cookie,
    imei: account.imei,
    userAgent: account.userAgent,
    // QR login data
    qrPath: cacheDir + `/qr_${account.accountId}.png`,
  }, callback);

  // Khởi tạo HandlerManager cho bot
  const bot = botContext.botManager.getBot(account.accountId);

  if (bot) {
    // Khởi tạo và thiết lập ListenerManager với database context
    const listenerManager = new ListenerManager(bot, botContext);
    await listenerManager.setupListeners();

    // Bắt đầu bot
    bot.start();

    Logger.success(`✅ [${account.accountId}] đã sẵn sàng!`);
    return true;
  } else {
    Logger.error(`❌ Không tìm thấy bot với ID ${account.accountId}`);
    return false;
  }
}

// Xử lý thoát ứng dụng
process.on("SIGINT", async () => {
  Logger.info("\n🛑 Đang thoát ứng dụng...");
  qrWebServer?.close();
  await closeDatabase();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  Logger.info("\n🛑 Đang thoát ứng dụng...");
  qrWebServer?.close();
  await closeDatabase();
  process.exit(0);
});

startBot();
