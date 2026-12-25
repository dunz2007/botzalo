import { writeFileSync, unlinkSync, chmodSync } from "fs";
import { API, LoginQRCallbackEvent, LoginQRCallbackEventType, Zalo } from "zca-js";
import { QrLoginRegistry } from "./qr-login-state";
import { Logger } from "../utils/logger.util";

type GotLoginInfo = Extract<LoginQRCallbackEvent, { type: LoginQRCallbackEventType.GotLoginInfo }>["data"];
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// SDK exceptions can include raw responses, URLs, and other secrets.
// Return only allowlisted diagnostic descriptions, never the raw exception.
export function safeLoginDiagnostic(error: unknown): string {
  const e = error as { message?: string; code?: unknown; cause?: {code?: unknown} } | null;
  const message = e?.message;
  const known: Record<string, string> = {
    "Can't login": "Zalo chưa cấp phiên đăng nhập (kiểm tra yêu cầu xác nhận bổ sung trên ứng dụng)",
    "Can't get account info": "Zalo chưa trả được thông tin tài khoản sau xác nhận QR",
    "Cannot get session, login failed": "Zalo không cấp được phiên sau xác nhận QR",
    "Cannot get API login version": "SDK không lấy được phiên bản đăng nhập",
    "Cannot get scan result": "SDK không nhận được kết quả quét QR",
    "Cannot get confirm result": "SDK không nhận được kết quả xác nhận QR",
    "Unable to login with QRCode": "SDK chưa hoàn tất đăng nhập QR",
    "Đăng nhập thất bại": "API Zalo chưa xác thực được phiên",
    "Khởi tạo ngữ cảnh thất bại.": "SDK không tạo được phiên API",
    "Không nhận được thông tin phiên đăng nhập.": "SDK thiếu dữ liệu phiên hợp lệ",
    "Không thể thực hiện đăng nhập QR. Kiểm tra kết nối và khởi động lại bot.": "Đã hết số lần thử đăng nhập; xem các cảnh báo theo từng bước phía trên",
    "fetch failed": "Kết nối mạng tới dịch vụ thất bại",
  };
  if (typeof message === "string" && Object.prototype.hasOwnProperty.call(known, message)) {
    return known[message];
  }
  const code = e?.code ?? e?.cause?.code;
  const safeCodes = ["SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE", "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_READONLY", "SQLITE_FULL", "SQLITE_IOERR", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"];
  if (typeof code === "string" && safeCodes.includes(code)) return code;
  if (typeof message === "string" && message.startsWith("Failed to fetch login info:")) return "SDK không lấy được thông tin đăng nhập API";
  if (typeof message === "string" && message.startsWith("Failed to fetch server info:")) return "SDK không lấy được thông tin máy chủ Zalo";
  return "Lỗi chưa phân loại (đã ẩn dữ liệu nhạy cảm)";
}

function removeQrFile(file: string): void {
  try { unlinkSync(file); } catch { /* file may already be gone */ }
}

function saveQrLocally(file: string, data: Buffer): void {
  // Only the local operator can read the file. No older deletion timer may
  // delete a newer QR. The file is removed on scan, expiry, error or success.
  writeFileSync(file, data, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

/**
 * Handle SDK expiry using its abort action, then create a fresh login attempt.
 * Ignore callbacks from an old attempt even when the SDK's old timer fires.
 * Never serialize cookie / GotLoginInfo into the QR registry.
 */
export async function loginQrWithAutoRefresh(
  zalo: Pick<Zalo, "loginQR">,
  options: { userAgent?: string; qrPath: string },
  accountId: string,
  registry: QrLoginRegistry,
  sleep: (ms: number) => Promise<void> = pause,
): Promise<{ api: API; loginInfo: GotLoginInfo }> {
  let failures = 0;
  while (true) {
    let active = true;
    let renewal = false;
    let loginInfo: GotLoginInfo | undefined;
    let generatedAt = 0;
    let stage = "tạo QR";
    registry.set(accountId, "starting");
    try {
      const api = await zalo.loginQR(options, (event: LoginQRCallbackEvent) => {
        if (!active || renewal) return;
        switch (event.type) {
          case LoginQRCallbackEventType.QRCodeGenerated: {
            stage = "chờ quét QR";
            generatedAt = Date.now();
            const png = registry.showQr(accountId, event.data.image, generatedAt);
            try {
              saveQrLocally(options.qrPath, png);
              Logger.info(`📱 [${accountId}] Đã tạo QR mới tại ${options.qrPath} (hoặc mở trang web QR).`);
            } catch {
              Logger.warn("Không lưu được ảnh QR local; có thể sử dụng trang QR nếu đã bật.");
            }
            break;
          }
          case LoginQRCallbackEventType.QRCodeScanned:
            stage = "xác nhận QR và lấy phiên";
            Logger.info(`📱 [${accountId}] Đã quét QR, đang chờ Zalo xác nhận phiên.`);
            removeQrFile(options.qrPath);
            registry.set(accountId, "scanned");
            break;
          case LoginQRCallbackEventType.QRCodeExpired:
          case LoginQRCallbackEventType.QRCodeDeclined:
            renewal = true;
            removeQrFile(options.qrPath);
            registry.set(accountId, "refreshing");
            Logger.info(`⏳ [${accountId}] QR đã hết hạn hoặc bị từ chối, tự tạo mã mới.`);
            // In zca-js 2.4.0 abort rejects and clears internal timers.
            // The next iteration owns its own SDK context.
            event.actions.abort();
            break;
          case LoginQRCallbackEventType.GotLoginInfo:
            stage = "xác thực phiên API Zalo";
            Logger.info(`🔐 [${accountId}] Đã nhận dữ liệu phiên, đang xác thực kết nối API.`);
            loginInfo = event.data;
            removeQrFile(options.qrPath);
            registry.set(accountId, "connecting");
            break;
        }
      });
      if (renewal) {
        // Defensive guard against a stale success after expiry/decline.
        throw new Error("QR đã hết hạn.");
      }
      if (!loginInfo || !Array.isArray(loginInfo.cookie) || !loginInfo.cookie.length ||
          !loginInfo.imei || !loginInfo.userAgent) {
        throw new Error("Không nhận được thông tin phiên đăng nhập.");
      }
      return { api, loginInfo };
    } catch (error) {
      active = false;
      removeQrFile(options.qrPath);
      registry.set(accountId, "refreshing");
      // Zalo can reject an old QR before the SDK's timeout. An explicit
      // expiry after a real waiting interval is not an installation error.
      const rejectedQr = generatedAt > 0 &&
        (error as Error)?.message === "Unable to login with QRCode";
      if (renewal || (rejectedQr && Date.now() - generatedAt >= 50_000)) {
        failures = 0;
        await sleep(1000);
        continue;
      }
      // Bound non-expiry/instant SDK failures (e.g. unavailable upstream)
      // without retrying indefinitely on a broken connection.
      failures++;
      Logger.warn(`⚠️ [${accountId}] Lỗi bước ${stage} (lần ${failures}/3): ${safeLoginDiagnostic(error)}.`);
      if (failures >= 3) {
        registry.set(accountId, "error");
        throw new Error("Không thể thực hiện đăng nhập QR. Kiểm tra kết nối và khởi động lại bot.");
      }
      await sleep(failures * 2000);
    } finally {
      active = false;
      removeQrFile(options.qrPath);
    }
  }
}
