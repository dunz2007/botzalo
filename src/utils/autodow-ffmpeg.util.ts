import { accessSync, constants, statSync } from "fs";
import * as path from "path";

// Ưu tiên cấu hình thủ công, sau đó binary cài bằng npm, cuối cùng PATH.
// require lúc cần để vẫn hỗ trợ máy cũ/chưa có dependency hoặc kiến trúc
// không được package binary hỗ trợ.
function installedExecutable(value: unknown): string | undefined {
  if (typeof value !== "string" || !path.isAbsolute(value)) return undefined;
  try {
    if (!statSync(value).isFile()) return undefined;
    accessSync(value, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return value;
  } catch {
    return undefined;
  }
}

function bundledFFmpeg(): string | undefined {
  try { return installedExecutable(require("ffmpeg-static")); }
  catch { return undefined; }
}

function bundledFFprobe(): string | undefined {
  // ffprobe-static có thể process.exit trên một số platform không hỗ trợ.
  if (!["win32", "linux", "darwin"].includes(process.platform) ||
      (process.platform === "darwin" && !["x64", "arm64"].includes(process.arch))) return undefined;
  try { return installedExecutable(require("ffprobe-static")?.path); }
  catch { return undefined; }
}

export function ffmpegCommand(): string {
  return process.env["FFMPEG_PATH"]?.trim() || bundledFFmpeg() || "ffmpeg";
}

export function ffprobeCommand(): string {
  const configured = process.env["FFPROBE_PATH"]?.trim();
  if (configured) return configured;
  // Nếu người dùng chỉ định bản FFmpeg riêng, dùng FFprobe đi kèm nếu có.
  const customFFmpeg = process.env["FFMPEG_PATH"]?.trim();
  if (customFFmpeg && path.dirname(customFFmpeg) !== ".") {
    const sibling = path.resolve(path.dirname(customFFmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
    const executable = installedExecutable(sibling);
    if (executable) return executable;
  }
  return bundledFFprobe() || "ffprobe";
}

/**
 * Binary static trên Linux không nên nạp các module gconv động của glibc
 * trên host: một số bản crash khi đọc metadata DVB/MPEG-TS. Chỉ thay đổi
 * môi trường của tiến trình con dùng ffmpeg/ffprobe-static; bản do người dùng
 * tự chỉ định hoặc tìm qua PATH giữ nguyên môi trường.
 */
export function mediaToolEnv(command: string): NodeJS.ProcessEnv {
  const bundled = process.platform === "linux" &&
    (command === bundledFFmpeg() || command === bundledFFprobe());
  return bundled ? { ...process.env, GCONV_PATH: "" } : process.env;
}
