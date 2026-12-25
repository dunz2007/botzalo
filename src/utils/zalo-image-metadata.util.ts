import sharp from "sharp";
import { promises as fs } from "fs";

// zca-js >= 2.0 delegates metadata extraction to the caller. Keep the
// sharp-powered behavior that the previous SDK provided internally.
export async function getZaloImageMetadata(filePath: string): Promise<{ width: number; height: number; size: number } | null> {
  const [metadata, stat] = await Promise.all([sharp(filePath).metadata(), fs.stat(filePath)]);
  if (!metadata.width || !metadata.height || !stat.isFile()) return null;
  return { width: metadata.width, height: metadata.height, size: stat.size };
}
