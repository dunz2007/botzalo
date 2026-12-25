import { createServer, IncomingMessage, Server } from "http";
import { createHash, timingSafeEqual } from "crypto";
import { QrLoginRegistry } from "./qr-login-state";
import { QR_HTML, QR_CSS, QR_JS } from "./qr-page";

export const MIN_QR_WEB_PASSWORD = 12;
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest();

function validPassword(password: string): boolean {
  return password.trim().length >= MIN_QR_WEB_PASSWORD && !/[\r\n]/.test(password);
}

function ipKey(req: IncomingMessage): string {
  // Do not accept a spoofable forwarded-for header as proof of identity.
  return req.socket.remoteAddress || "unknown";
}

export function createQrWebServer(registry: QrLoginRegistry, password: string): Server {
  const enabled = validPassword(password);
  const secret = enabled ? hash("admin:" + password) : undefined;
  const failures = new Map<string,{count:number;until:number}>();

  return createServer((req,res) => {
    res.setHeader("Cache-Control", "no-store, private, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const send = (code:number, type:string, data:string) => {
      res.statusCode=code; res.setHeader("Content-Type", type+"; charset=utf-8");
      res.end(req.method==="HEAD" ? undefined : data);
    };
    const route = req.url?.split("?")[0] || "/";
    if(req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow","GET, HEAD");
      return send(405, "text/plain", "Method not allowed");
    }
    if(route === "/healthz")return send(200,"text/plain","OK");
    if(route === "/"){ res.statusCode=302; res.setHeader("Location","/login"); return res.end(); }
    if(!["/login","/login.css","/login.js","/api/qr"].includes(route))return send(404,"text/plain","Not found");
    // When deployed without a strong password, never serve the QR, HTML,
    // or API. /healthz remains public and contains no account information.
    if(!enabled)return send(503,"text/plain","Trang QR chưa được bật. Đặt QR_WEB_PASSWORD đủ 12 ký tự và khởi động lại.");

    const now=Date.now(), key=ipKey(req);
    for(const [k,v] of failures)if(v.until<=now) failures.delete(k);
    const record = failures.get(key);
    if(record && record.count>=10) {
      res.setHeader("Retry-After",String(Math.ceil((record.until-now)/1000)));
      return send(429,"text/plain","Quá nhiều lần nhập sai. Hãy đợi rồi thử lại.");
    }
    const auth = req.headers.authorization;
    let matches=false;
    if(auth && auth.length<=4096 && /^Basic /i.test(auth)) {
      const decoded=Buffer.from(auth.slice(6),"base64").toString("utf8");
      matches=timingSafeEqual(hash(decoded),secret!);
    }
    if(!matches) {
      if(auth) {
        if(!record && failures.size>=512) {
          res.setHeader("Retry-After","60");
          return send(429,"text/plain","Hãy thử lại sau.");
        }
        failures.set(key,record?{count:record.count+1,until:record.until}:{count:1,until:now+60000});
      }
      res.setHeader("WWW-Authenticate",'Basic realm="KAIROZLBOT QR", charset="UTF-8"');
      return send(401,"text/plain","Đăng nhập với tên admin và QR_WEB_PASSWORD.");
    }
    failures.delete(key);
    if(route==="/login")return send(200,"text/html",QR_HTML);
    if(route==="/login.css")return send(200,"text/css",QR_CSS);
    if(route==="/login.js")return send(200,"application/javascript",QR_JS);
    return send(200,"application/json",JSON.stringify({serverNow:now,accounts:registry.snapshot(now)}));
  });
}

export async function startQrWebServer(registry: QrLoginRegistry, env = process.env): Promise<Server | null> {
  const platformPort = env["PORT"]?.trim();
  const password = env["QR_WEB_PASSWORD"] || "";
  if(!platformPort && !password) return null;
  const rawPort = platformPort || env["QR_WEB_PORT"]?.trim() || "3000";
  if(!/^\d+$/.test(rawPort)||Number(rawPort)<1||Number(rawPort)>65535)throw new Error("PORT không hợp lệ.");
  // Render supplies PORT; the dashboard health check must reach 0.0.0.0.
  // A local optional web UI binds to loopback only unless PORT is explicit.
  const host = platformPort ? "0.0.0.0" : "127.0.0.1";
  const server=createQrWebServer(registry,password);
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(Number(rawPort),host,()=>{server.removeListener("error",reject);resolve();});
  });
  return server;
}
