import sharp from "sharp";
import path from "path";
import { ASSETDIR } from "../common/constants/app.constant";
import type { CommandModule } from "../common/types";
import { isPublicRole } from "./admin-access.util";

export interface MenuRow {
  command: string;
  description: string;
  usage: string;
}
export interface MenuImage {
  data: Buffer;
  width: number;
  height: number;
}

// Tên và mô tả lấy trực tiếp từ các lệnh hiện đang được nạp.
export function collectMenuRows(commands: Map<string, CommandModule>, prefix: string, admin: boolean): MenuRow[] {
  return [...commands.entries()]
    .filter(([, module]) => admin || isPublicRole(module.config.roleUser))
    .map(([name, module]) => {
      const config = module.config;
      const command = prefix + name;
      const rawUsage = (config.usage || "").trim();
      let usage = rawUsage;
      // Usage trong config thường bỏ prefix; bổ sung đúng prefix hiện tại.
      if (rawUsage === name || rawUsage.startsWith(name + " ")) usage = prefix + rawUsage;
      else if (rawUsage && !rawUsage.startsWith(prefix)) usage = command + " " + rawUsage;
      return {
        command,
        description: config.description?.trim() || "Chưa có mô tả.",
        usage: usage === command ? "" : usage,
      };
    })
    .sort((a, b) => a.command.localeCompare(b.command, "vi"));
}

const WIDTH = 1080;
const PAD = 44;
const LEFT = 298;
const CONTENT_X = PAD + LEFT + 28;
const MAX_HEIGHT = 1730;
const TABLE_Y = 196;
const HEAD_HEIGHT = 66;
const FOOTER_HEIGHT = 60;
const FONT_DIR = path.join(ASSETDIR, "fonts");

interface TextLayer {
  data: Buffer;
  width: number;
  height: number;
}

function escapeMarkup(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

// Dùng font đóng gói kèm Sharp/Pango để hiển thị đúng dấu tiếng Việt
// trên Linux/Render/Windows, không cần canvas hay dịch vụ tạo ảnh ngoài.
async function textLayer(text: string, size: number, color: string, width: number, bold = false): Promise<TextLayer> {
  const result = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text || " ")}</span>`,
      font: `DejaVu Sans${bold ? " Bold" : ""} ${size}`,
      fontfile: path.join(FONT_DIR, bold ? "DejaVuSans-Bold.ttf" : "DejaVuSans.ttf"),
      width,
      dpi: 72,
      rgba: true,
      wrap: "word-char",
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { data: result.data, width: result.info.width, height: result.info.height };
}

interface LayoutRow {
  command: TextLayer;
  description: TextLayer;
  usage?: TextLayer;
  height: number;
}

// Bảo vệ bộ nhớ nếu sau này một module có mô tả bất thường.
function limited(text: string, length: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= length ? clean : chars.slice(0, length - 1).join("") + "…";
}

async function prepareRow(row: MenuRow): Promise<LayoutRow> {
  const command = await textLayer(limited(row.command, 100), 32, "#1756ab", LEFT - 56, true);
  const rightWidth = WIDTH - CONTENT_X - PAD - 24;
  const description = await textLayer(limited(row.description, 400), 30, "#172a44", rightWidth, true);
  const usage = row.usage ? await textLayer("Cách dùng: " + limited(row.usage, 220), 25, "#425a77", rightWidth) : undefined;
  const rightHeight = description.height + (usage ? 14 + usage.height : 0);
  return { command, description, usage, height: Math.max(94, command.height + 40, rightHeight + 44) };
}

export async function renderMenuImages(rows: MenuRow[], admin: boolean): Promise<MenuImage[]> {
  if (!rows.length) return [];
  // Tách trang để ảnh dài không quá khó đọc trên điện thoại.
  const pages: LayoutRow[][] = [];
  let current: LayoutRow[] = [];
  let used = TABLE_Y + HEAD_HEIGHT + FOOTER_HEIGHT;
  for (const row of rows) {
    const item = await prepareRow(row);
    if (current.length && used + item.height > MAX_HEIGHT) {
      pages.push(current);
      current = [];
      used = TABLE_Y + HEAD_HEIGHT + FOOTER_HEIGHT;
    }
    current.push(item);
    used += item.height;
  }
  if (current.length) pages.push(current);
  const output: MenuImage[] = [];
  for (const [index, items] of pages.entries()) {
    const footerHeight = pages.length > 1 ? FOOTER_HEIGHT : 36;
    const height = TABLE_Y + HEAD_HEIGHT + items.reduce((sum, item) => sum + item.height, 0) + footerHeight;
    const tableBottom = height - footerHeight;
    let sky = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}">
      <rect width="${WIDTH}" height="${height}" fill="#edf3fa"/>
      <rect x="0" y="0" width="${WIDTH}" height="174" fill="#102844"/>
      <rect x="0" y="0" width="12" height="174" fill="#38bdf8"/>
      <defs><clipPath id="table"><rect x="${PAD}" y="${TABLE_Y}" width="${WIDTH-PAD*2}" height="${tableBottom-TABLE_Y}" rx="18"/></clipPath></defs>
      <g clip-path="url(#table)">
      <rect x="${PAD}" y="${TABLE_Y}" width="${WIDTH - PAD * 2}" height="${tableBottom - TABLE_Y}" rx="18" fill="#ffffff"/>
      <path d="M ${PAD+18} ${TABLE_Y} H ${WIDTH-PAD-18} Q ${WIDTH-PAD} ${TABLE_Y} ${WIDTH-PAD} ${TABLE_Y+18} V ${TABLE_Y+HEAD_HEIGHT} H ${PAD} V ${TABLE_Y+18} Q ${PAD} ${TABLE_Y} ${PAD+18} ${TABLE_Y}" fill="#dce9fc"/>
    `;
    const overlays: sharp.OverlayOptions[] = [];
    const put = (layer: TextLayer, left: number, top: number) => {
      overlays.push({ input: layer.data, left, top: Math.round(top) });
    };
    const headerBrand = await textLayer("KAIROZLBOT", 23, "#91d6ff", 520, true);
    const headerTitle = await textLayer("MENU LỆNH", 52, "#ffffff", 650, true);
    const headerRole = await textLayer(admin ? "QUẢN TRỊ VIÊN" : "NGƯỜI DÙNG", 23, "#d5e7fa", 320, true);
    put(headerBrand, PAD, 26);
    put(headerTitle, PAD, 70);
    put(headerRole, WIDTH - PAD - headerRole.width, 32);
    const count = await textLayer(`${rows.length} lệnh`, 29, "#ffffff", 250);
    put(count, WIDTH - PAD - count.width, 91);
    const leftHeading = await textLayer("LỆNH", 26, "#174779", LEFT - 56, true);
    const rightHeading = await textLayer("MÔ TẢ / CÁCH DÙNG", 26, "#174779", WIDTH - CONTENT_X - PAD - 24, true);
    put(leftHeading, PAD + 28, TABLE_Y + (HEAD_HEIGHT - leftHeading.height) / 2);
    put(rightHeading, CONTENT_X, TABLE_Y + (HEAD_HEIGHT - rightHeading.height) / 2);

    let y = TABLE_Y + HEAD_HEIGHT;
    for (const [rowIndex, item] of items.entries()) {
      // Hai ô rõ ràng; phần lệnh nền xanh nhẹ, phần mô tả nền trắng.
      sky += `<rect x="${PAD}" y="${y}" width="${LEFT}" height="${item.height}" fill="${rowIndex % 2 ? "#eff5fd" : "#f4f8ff"}"/>
        <rect x="${PAD+LEFT}" y="${y}" width="${WIDTH-PAD*2-LEFT}" height="${item.height}" fill="${rowIndex % 2 ? "#f9fbfe" : "#ffffff"}"/>
        <path d="M ${PAD} ${y} H ${WIDTH-PAD}" stroke="#d8e3f0" stroke-width="1.5"/>
      `;
      put(item.command, PAD + 28, y + (item.height - item.command.height) / 2);
      const stack = item.description.height + (item.usage ? 14 + item.usage.height : 0);
      const top = y + (item.height - stack) / 2;
      put(item.description, CONTENT_X, top);
      if (item.usage) put(item.usage, CONTENT_X, top + item.description.height + 14);
      y += item.height;
    }
    sky += `<path d="M ${PAD+LEFT} ${TABLE_Y} V ${tableBottom}" stroke="#d8e3f0" stroke-width="1.5"/></g>
      <rect x="${PAD}" y="${TABLE_Y}" width="${WIDTH-PAD*2}" height="${tableBottom-TABLE_Y}" rx="18" fill="none" stroke="#c7d7ec" stroke-width="2"/>
    </svg>`;
    if (pages.length > 1) {
      const footer = await textLayer(`Trang ${index + 1}/${pages.length}`, 23, "#546b88", WIDTH - PAD * 2);
      put(footer, PAD, tableBottom + (footerHeight - footer.height) / 2);
    }
    const data = await sharp(Buffer.from(sky)).composite(overlays).png().toBuffer();
    output.push({ data, width: WIDTH, height });
  }
  return output;
}
