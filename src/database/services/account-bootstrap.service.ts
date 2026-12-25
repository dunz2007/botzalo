import { promises as fs } from "fs";
import * as path from "path";
import type { DataSource, EntityManager } from "typeorm";
import { Account } from "../entities/Account";
import { AccountBootstrapState } from "../entities/AccountBootstrapState";
import { RoleBotEnum } from "../../common/enums";

const BOOTSTRAP_KEY = "account-json-v1";

// Keep this safe QR-only fallback identical to the tracked account.json sample.
// A deployment missing the template can still initialize a brand new database.
const DEFAULT_QR_ACCOUNTS = [{
  accountId: "bot_01",
  loginMethod: "qr",
  isActive: true,
  role: RoleBotEnum.ADMIN,
  exprirationDate: null,
  zaloConfig: { selfListen: true, checkUpdate: false, logging: true },
  proxyConfig: { enabled: false },
}];

export type AccountBootstrapResult =
  | { status: "imported"; count: number }
  | { status: "already-completed" | "existing-accounts" | "missing-file" | "empty-file"; count: 0 };

class BootstrapConfigError extends Error {}

type JsonObject = Record<string, unknown>;
const isObject = (x: unknown): x is JsonObject => !!x && typeof x === "object" && !Array.isArray(x);
const nonempty = (x: unknown): x is string => typeof x === "string" && !!x.trim();

function invalid(index: number, field: string): never {
  // Không đưa giá trị của cookie, proxy, IMEI hoặc các trường nhạy cảm vào log.
  throw new BootstrapConfigError(`account.json: cấu hình tài khoản thứ ${index + 1} không hợp lệ ở trường ${field}.`);
}

function parseRecords(raw: unknown): Partial<Account>[] {
  if (!Array.isArray(raw)) throw new BootstrapConfigError("account.json phải là một mảng tài khoản JSON.");
  const ids = new Set<string>();
  return raw.map((item, index) => {
    if (!isObject(item)) invalid(index, "account");
    const id = item["accountId"];
    // ID được dùng để tạo tên file QR, do đó không chấp nhận dấu phân cách đường dẫn.
    if (typeof id !== "string" || !/^[A-Za-z0-9_.-]{1,100}$/.test(id) || ids.has(id)) invalid(index, "accountId");
    ids.add(id);
    const loginMethod = item["loginMethod"];
    if (loginMethod !== "qr" && loginMethod !== "cookie") invalid(index, "loginMethod");
    const role = item["role"] ?? RoleBotEnum.FREE;
    if (!Object.values(RoleBotEnum).includes(role as RoleBotEnum)) invalid(index, "role");
    if (item["isActive"] !== undefined && typeof item["isActive"] !== "boolean") invalid(index, "isActive");
    for (const field of ["zaloConfig", "proxyConfig"] as const) {
      if (item[field] != null && !isObject(item[field])) invalid(index, field);
    }
    if (item["proxyConfig"] && isObject(item["proxyConfig"])) {
      if (item["proxyConfig"]["enabled"] !== undefined && typeof item["proxyConfig"]["enabled"] !== "boolean") invalid(index, "proxyConfig.enabled");
      if (item["proxyConfig"]["enabled"] === true && !nonempty(item["proxyConfig"]["url"])) invalid(index, "proxyConfig.url");
    }
    if (item["userAgent"] != null && !nonempty(item["userAgent"])) invalid(index, "userAgent");
    if (item["imei"] != null && !nonempty(item["imei"])) invalid(index, "imei");
    if (loginMethod === "cookie") {
      const cookie = item["cookie"];
      const hasCookie = (Array.isArray(cookie) && cookie["length"] > 0) ||
        (isObject(cookie) && nonempty(cookie["url"]) && Array.isArray(cookie["cookies"]) && cookie["cookies"].length > 0);
      if (!hasCookie) invalid(index, "cookie");
      if (!nonempty(item["imei"])) invalid(index, "imei");
      if (!nonempty(item["userAgent"])) invalid(index, "userAgent");
    }

    // Hỗ trợ chính tả cũ exprirationDate trong CLI và expirationDate chuẩn.
    // Khi không cung cấp: giữ mặc định 24 giờ của entity Account.
    const expires = item["expirationDate"] !== undefined ? item["expirationDate"] : item["exprirationDate"];
    let expirationDate: Date | null = new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (expires === null) expirationDate = null;
    else if (expires !== undefined) {
      if (typeof expires !== "string") invalid(index, "expirationDate");
      expirationDate = new Date(expires);
      if (Number.isNaN(expirationDate.getTime())) invalid(index, "expirationDate");
    }
    return {
      accountId: id,
      loginMethod,
      role: role as RoleBotEnum,
      isActive: item["isActive"] !== false,
      zaloConfig: item["zaloConfig"] ? JSON.stringify(item["zaloConfig"]) : null,
      proxyConfig: item["proxyConfig"] ? JSON.stringify(item["proxyConfig"]) : null,
      // Không giữ cookie cũ nếu mẫu chọn đăng nhập bằng QR.
      cookie: loginMethod === "cookie" ? JSON.stringify(item["cookie"]) : null,
      imei: loginMethod === "cookie" ? item["imei"] as string : null,
      userAgent: nonempty(item["userAgent"]) ? item["userAgent"] : null,
      expirationDate,
    };
  });
}

/** Read JSON without exposing credential values from an invalid private file. */
async function readConfigFile(filePath: string): Promise<unknown> {
  let file: string;
  try {
    file = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new BootstrapConfigError("Không đọc được cấu hình tài khoản.");
  }
  try { return JSON.parse(file.replace(/^\uFEFF/, "")); }
  catch { throw new BootstrapConfigError("File cấu hình tài khoản không phải JSON hợp lệ."); }
}

function assertPublicQrSample(raw: unknown): void {
  if (!Array.isArray(raw)) return; // parseRecords generates the normal validation error.
  for (const account of raw) {
    if (!isObject(account)) continue;
    // The tracked file is a QR-only template. Custom/credential configuration
    // belongs in account.private.json, which remains excluded from Git.
    if (account["loginMethod"] !== "qr" ||
        ["cookie", "imei", "userAgent"].some(key => key in account) ||
        (isObject(account["proxyConfig"]) &&
          (account["proxyConfig"]["enabled"] === true || "url" in account["proxyConfig"]))) {
      throw new BootstrapConfigError("account.json chỉ dành cho mẫu QR không chứa thông tin đăng nhập. Chuyển cấu hình riêng sang account.private.json và không commit file đó.");
    }
  }
}

async function markCompleted(manager: EntityManager): Promise<void> {
  await manager.getRepository(AccountBootstrapState).insert({
    key: BOOTSTRAP_KEY, completedAt: new Date(),
  });
}

/**
 * Chỉ bootstrap một lần trong vòng đời database. Transaction bảo đảm không
 * nhập dở dang, không ghi đè tài khoản cũ và giữ cả dấu mốc khi đổi/xóa ID.
 * Ưu tiên cấu hình riêng ngoài Git; nếu thiếu mẫu QR mặc định thì dùng mẫu tích hợp.
 * Cấu hình được chỉ định rõ nhưng thiếu/rỗng/lỗi không đánh dấu hoàn tất.
 */
export async function bootstrapAccounts(
  dataSource: DataSource,
  filePath?: string,
  configDirectory = path.join(process.cwd(), "src", "configs"),
): Promise<AccountBootstrapResult> {
  try {
    return await dataSource.transaction(async manager => {
      const state = manager.getRepository(AccountBootstrapState);
      const accounts = manager.getRepository(Account);
      if (await state.findOneBy({ key: BOOTSTRAP_KEY })) {
        return { status: "already-completed", count: 0 };
      }
      if (await accounts.count() > 0) {
        // Tính cả tài khoản đã tắt: không phải database mới.
        await markCompleted(manager);
        return { status: "existing-accounts", count: 0 };
      }
      let raw: unknown;
      if (filePath !== undefined) {
        raw = await readConfigFile(filePath);
        if (raw === undefined) return { status: "missing-file", count: 0 };
      } else {
        // Never fall back after a malformed or deliberately empty private file.
        // Only ENOENT permits the safe default.
        raw = await readConfigFile(path.join(configDirectory, "account.private.json"));
        if (raw === undefined) {
          raw = await readConfigFile(path.join(configDirectory, "account.json"));
          if (raw === undefined) raw = DEFAULT_QR_ACCOUNTS;
          assertPublicQrSample(raw);
        }
      }
      const records = parseRecords(raw);
      if (!records.length) return { status: "empty-file", count: 0 };

      // Đã chủ động xác định expirationDate (kể cả null); không để hook
      // BeforeInsert cũ ghi đè thời hạn được khai báo trong mẫu.
      await accounts.save(accounts.create(records), { listeners: false });
      await markCompleted(manager);
      return { status: "imported", count: records.length };
    });
  } catch (error) {
    if (error instanceof BootstrapConfigError) throw error;
    throw new Error("Không thể thiết lập tài khoản trong database. Kiểm tra quyền ghi file SQLite hoặc thử lại.");
  }
}
