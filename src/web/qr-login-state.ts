export const QR_SDK_WINDOW_MS = 100_000; // zca-js beta.25 waits up to 100s

export type QrStatus = "queued" | "starting" | "waiting-scan" | "scanned" | "refreshing" | "connecting" | "ready" | "error";
export interface QrState {
  id: string;
  status: QrStatus;
  image?: string;
  expiresAt?: number;
}

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export class QrLoginRegistry {
  private readonly states = new Map<string, QrState>();

  set(id: string, status: QrStatus): void {
    // Every state transition removes the previous QR from memory immediately.
    this.states.set(id, { id, status });
  }

  showQr(id: string, base64: string, now = Date.now()): Buffer {
    if (typeof base64 !== "string" || base64.length > 1024 * 1024) throw new Error("QR không hợp lệ.");
    const cleaned = base64.replace(/^data:image\/png;base64,/, "");
    const buffer = Buffer.from(cleaned, "base64");
    if (buffer.length <= pngMagic.length || !buffer.subarray(0, pngMagic.length).equals(pngMagic)) {
      throw new Error("QR không phải ảnh PNG hợp lệ.");
    }
    this.states.set(id, { id, status: "waiting-scan", image: buffer.toString("base64"), expiresAt: now + QR_SDK_WINDOW_MS });
    return buffer;
  }

  snapshot(now = Date.now()): QrState[] {
    for (const [id, s] of this.states) {
      if (s.expiresAt && s.expiresAt <= now) this.set(id, "refreshing");
    }
    return [...this.states.values()].map(s => ({...s}));
  }
}

export const qrLoginRegistry = new QrLoginRegistry();
