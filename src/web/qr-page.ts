export const QR_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KAIROZLBOT · Đăng nhập Zalo</title>
<link rel="stylesheet" href="/login.css">
<script src="/login.js" defer></script>
</head>
<body>
<main>
<header>
  <div class="brand"><span class="logo">K</span><div><strong>KAIROZLBOT</strong><small>Quản lý đăng nhập</small></div></div>
  <span id="connection" role="status" class="online">Đang kết nối</span>
</header>
<section class="hero">
  <h1>Đăng nhập Zalo</h1>
  <p>Quét QR bằng Zalo trên điện thoại và xác nhận đăng nhập. Mã hết hạn sẽ tự đổi.</p>
</section>
<section id="accounts" aria-live="polite"><article class="card"><p>Đang khởi tạo bot…</p></article></section>
<p class="foot">Chỉ quét mã của bot bạn quản lý. Không chia sẻ mã QR hoặc mật khẩu truy cập.</p>
</main>
</body>
</html>`;

export const QR_CSS = `
:root{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#172b42;background:#f3f6fa;line-height:1.5}
*{box-sizing:border-box}
body{margin:0;padding:28px 16px 48px}
main{max-width:690px;margin:0 auto}
header{display:flex;align-items:center;justify-content:space-between;padding:12px 2px 20px;border-bottom:1px solid #dce4ed;gap:12px}
.brand{display:flex;align-items:center;gap:11px}
.logo{display:grid;place-items:center;width:42px;height:42px;border-radius:12px;background:#0068ff;color:#fff;font-weight:800;font-size:23px}
.brand strong{font-size:15px;letter-spacing:.03em;display:block}
.brand small{display:block;color:#627387;font-size:12px}
.online{font-size:12px;color:#27703d;background:#e5f3e9;padding:5px 10px;border-radius:30px;white-space:nowrap}
.online.offline{color:#9a5700;background:#fff0d5}
.hero{margin:28px 0 18px}
h1{font-size:clamp(25px,6vw,36px);letter-spacing:-.04em;margin:0 0 6px}
p{margin:0;color:#5c6b7b}
#accounts{display:grid;gap:14px}
.card{background:#fff;border:1px solid #e0e7ef;border-radius:18px;padding:22px;box-shadow:0 5px 20px #17355408;text-align:center}
.card-head{display:flex;justify-content:space-between;align-items:center;gap:10px;text-align:left;margin-bottom:20px}
.account{font-size:13px;color:#61738a;word-break:break-all}
.status{font-size:12px;font-weight:650;color:#805018;background:#fff4de;padding:5px 10px;border-radius:30px;text-align:center}
.status.ready{color:#176438;background:#e5f6ea}
.status.error{color:#a32828;background:#ffeaea}
.qr-frame{margin:0 auto 18px;background:#fff;border:1px solid #e1e8f0;border-radius:14px;padding:12px;max-width:252px;aspect-ratio:1;display:grid;place-items:center}
.qr-frame img{display:block;width:100%;height:auto;image-rendering:auto}
.card h2{font-size:20px;margin:0 0 5px}
.card p{font-size:14px}
.foot{font-size:12px;text-align:center;margin-top:20px}
@media(max-width:400px){.card{padding:16px}.brand small{display:none}}
`;

export const QR_JS = `
"use strict";
const container = document.getElementById("accounts");
const connection = document.getElementById("connection");
const messages = {
 queued:["Đang chờ","Tài khoản sẽ được khởi tạo theo thứ tự."],
 starting:["Đang tạo QR","Vui lòng đợi mã mới."],
 "waiting-scan":["Chờ quét QR","Mở Zalo trên điện thoại và quét ảnh bên dưới."],
 scanned:["Đã quét","Xác nhận đăng nhập trên ứng dụng Zalo."],
 refreshing:["Đang làm mới","Mã cũ đã hết hạn hoặc bị từ chối. Đang tạo mã mới."],
 connecting:["Đang đăng nhập","Bot đang hoàn tất phiên đăng nhập."],
 ready:["Đang hoạt động","Đăng nhập thành công. Bạn có thể đóng trang này."],
 error:["Chưa kết nối","Không thể đăng nhập. Kiểm tra log riêng của dịch vụ và khởi động lại nếu cần."]
};
function el(tag, cls, text) {
 const e=document.createElement(tag); if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;
}
let lastKey = "";
let expiryTimer;
function show(rows, serverNow) {
 const key=JSON.stringify(rows);
 if (key===lastKey && container.querySelector("[data-countdown]")) {
   for(const label of container.querySelectorAll("[data-countdown]")) {
     const end=Number(label.dataset.countdown);
     label.textContent=Math.max(0,Math.ceil((end-serverNow)/1000))+" giây · Tự làm mới khi hết hạn";
   }
   return;
 } else if(key===lastKey) { return; }
 lastKey=key;
 container.replaceChildren();
 if (!rows.length) {const c=el("article","card"); c.append(el("p","","Chưa có tài khoản đang khởi tạo. Kiểm tra cấu hình tài khoản và nhật ký khởi động."));container.append(c);return;}
 rows.forEach(row => {
   const card=el("article","card"), head=el("div","card-head");
   const info=messages[row.status]||messages.starting;
   head.append(el("span","account",row.id),el("span","status "+(row.status==="ready"?"ready":row.status==="error"?"error":""),info[0]));
   card.append(head);
   if(row.status==="waiting-scan" && row.image && row.expiresAt>serverNow) {
     const frame=el("div","qr-frame"), img=el("img");
     img.alt="Mã QR đăng nhập Zalo";img.src="data:image/png;base64,"+row.image;frame.append(img);card.append(frame);
     const countdown=el("p","",Math.max(0,Math.ceil((row.expiresAt-serverNow)/1000))+" giây · Tự làm mới khi hết hạn");
     countdown.dataset.countdown=String(row.expiresAt);
     card.append(el("h2","","Quét mã để đăng nhập"),countdown);
   } else {
     card.append(el("h2","",info[0]),el("p","",info[1]));
   }
   container.append(card);
 });
}
function armExpiry(rows,serverNow) {
 clearTimeout(expiryTimer);
 const expiries=rows.filter(r=>r.status==="waiting-scan" && r.expiresAt>serverNow).map(r=>r.expiresAt);
 if(!expiries.length)return;
 const end=Math.min(...expiries);
 expiryTimer=setTimeout(()=>{
   show(rows.map(r=>r.expiresAt && r.expiresAt<=end?{id:r.id,status:"refreshing"}:r),end);
 },Math.max(0,end-serverNow));
}
async function poll(){
 try{
  const res=await fetch("/api/qr",{cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(8000)});
  if(!res.ok)throw new Error("status");
  const result=await res.json(); show(result.accounts,result.serverNow); armExpiry(result.accounts,result.serverNow);
  connection.textContent="Đã kết nối"; connection.className="online";
 }catch{
  // Never leave an old QR visible after loss of authorization or connection.
  clearTimeout(expiryTimer); lastKey=""; container.replaceChildren(el("article","card","Không thể cập nhật. Cần kết nối lại."));
  connection.textContent="Mất kết nối"; connection.className="online offline";
 }finally{setTimeout(poll,1200);}
}
poll();
`;
