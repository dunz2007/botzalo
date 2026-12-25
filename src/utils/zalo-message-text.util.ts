// Tách từ theo mọi khoảng trắng, gồm cả xuống dòng do ứng dụng chia sẻ link.
export function commandTokens(content: unknown): string[] {
  if (typeof content === "string") return content.trim().split(/\s+/).filter(Boolean);
  if (!content || typeof content !== "object") return [];
  const data = content as Record<string, unknown>;
  const text = [data['title'], data['text'], data['message'], data['caption'], data['description']].find(
    (item): item is string => typeof item === "string" && !!item.trim()
  );
  return text ? commandTokens(text) : [];
}

// Link Zalo có thể nằm trong content.href thay vì trong content.title.
export function messageLinkText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";
  const data = content as Record<string, unknown>;
  const fields = ["title", "text", "message", "caption", "description", "href", "url", "link"];
  const values = fields.map(key => data[key]);
  let params = data['params'];
  if (typeof params === "string" && params.length <= 65536) {
    try { params = JSON.parse(params); } catch { params = null; }
  }
  if (params && typeof params === "object") {
    const extra = params as Record<string, unknown>;
    for (const key of ["href", "url", "link"]) values.push(extra[key]);
  }
  return values.filter((item): item is string => typeof item === "string").join("\n");
}
