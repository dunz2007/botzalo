# KAIROZLBOT 🤖

**Cài đặt lần đầu:** Xem [HUONG_DAN_CAI_DAT.txt](HUONG_DAN_CAI_DAT.txt). Bot tự nhập `src/configs/account.json` mẫu khi chạy `npm start` lần đầu với database trống; không cần Account CLI. File mẫu QR không chứa bí mật và được phép commit lên GitHub; nếu thiếu file, bot vẫn có mẫu QR dự phòng tích hợp.

**Render:** Đặt `QR_WEB_PASSWORD` (ít nhất 12 ký tự) và các API key trong Environment, dùng Build Command `npm install`, Start Command `npm start`, Health Check Path `/healthz`. Mở `/login` trên URL HTTPS (username `admin`, password là giá trị `QR_WEB_PASSWORD`). Bot tự tạo QR mới khi mã hết hạn và web tự cập nhật. Tham khảo mục 10 của hướng dẫn về Persistent Disk và giới hạn Render Free.

Bot Zalo thông minh được xây dựng bằng TypeScript với thư viện ZCA-JS, hỗ trợ AI tích hợp và quản lý nhiều tài khoản.

**Cập nhật SDK QR:** Sử dụng `zca-js@2.4.0` thay cho beta.25 để nhận bản
sửa xử lý cookie/phiên đăng nhập; khai báo `sharp` và hàm đọc metadata ảnh
cho API mới. Log phân biệt lỗi lấy phiên, kết nối API và lưu database mà
không in cookie hoặc nội dung phản hồi nhạy cảm. Nếu Zalo yêu cầu xác
nhận bảo mật bổ sung, hoàn thành trên ứng dụng chính thức.

## ✨ Tính năng chính

- 🤖 **AI Chat tích hợp**: Gemini AI với khả năng xử lý thông minh
- � **Quản lý nhiều tài khoản**: Chạy đồng thời nhiều bot
- 🔐 **Đăng nhập linh hoạt**: Cookie và QR Code
- 🌐 **Hỗ trợ Proxy**: HTTP, HTTPS, SOCKS4, SOCKS5
- 🗄️ **Database SQLite**: Lưu trữ cấu hình và dữ liệu
- 📊 **Hệ thống quyền**: FREE, PRO, ADMIN
- 🎨 **Canvas Processing**: Xử lý hình ảnh
- 📝 **Command System**: Cấu trúc modular dễ mở rộng

## �🚀 Cài đặt

1. Giải nén source, vào thư mục gốc có `package.json` rồi cài dependencies:
   ```bash
   npm install
   ```
2. Mở file `.env` đã có sẵn và điền API key. Không cần tạo thêm file. File
   `src/configs/account.json` QR mẫu đã có sẵn.
3. Chạy:
   ```bash
   npm start
   ```
   Bot tự build và nhập account.json lần thiết lập database đầu tiên.
   Database đã có tài khoản sẽ không bị sửa, tài khoản mẫu không được
   nhập lại sau khi đã thiết lập thành công. Khi thiếu cả file riêng và mẫu,
   bot dùng mẫu QR tích hợp; cấu hình rỗng/lỗi cần được sửa. Quét QR tại
   `src/common/assets/cache/qr_bot_01.png`.

## 🤖 Quản lý tài khoản

### Các tính năng hỗ trợ:
- ✅ **Nhiều phương thức đăng nhập**: Cookie và QR Code
- ✅ **Proxy riêng biệt**: Mỗi tài khoản có thể sử dụng proxy khác nhau
- ✅ **Database quản lý**: SQLite với TypeORM
- ✅ **CLI quản lý**: Tool dòng lệnh để quản lý tài khoản

### Sử dụng Account CLI (quản lý tài khoản sau khi thiết lập, không bắt buộc lần đầu):

CLI đọc/ghi `src/configs/account.private.json` (được Git bỏ qua). Không ghi cookie,
IMEI, userAgent, proxy riêng vào `account.json`. Khi nâng cấp bản cũ mà
`account.json` có dữ liệu thật/cấu hình tùy chỉnh, hãy sao lưu và đổi tên thành
`account.private.json` trước khi chép bản mới. Đặt lại `account.json` bằng mẫu QR
đi kèm. Nếu file bí mật đã từng được commit, chỉ thêm vào .gitignore không xóa
được lịch sử; phải xử lý lịch sử Git và thay thế phiên đăng nhập đã lộ.

```bash
# Quản lý tài khoản qua CLI
npm run acc-cli

# Hoặc trong bot chat
/acc add     # Thêm tài khoản mới
/acc list    # Xem danh sách tài khoản
/acc runner  # Xem bot đang chạy
/acc stop <id>  # Dừng bot theo ID
```

### Các loại proxy hỗ trợ:
- `http://username:password@host:port`
- `https://username:password@host:port`  
- `socks4://username:password@host:port`
- `socks5://username:password@host:port`

## 🔐 Thiết lập đăng nhập

Bot hỗ trợ 2 phương thức đăng nhập:

### Phương thức 1: Đăng nhập bằng QR Code (Khuyến nghị)

1. Để nguyên file `src/configs/account.json` mẫu đã có sẵn.
2. Chạy `npm start`: bot tự thiết lập tài khoản trong database mới.
3. Mở ảnh `src/common/assets/cache/qr_bot_01.png` và quét QR bằng Zalo.
4. Bot lưu thông tin đăng nhập vào database; lần sau chỉ cần chạy
   `npm start` nếu phiên còn hiệu lực.

### Phương thức 2: Đăng nhập bằng Cookie

#### Bước 1: Lấy thông tin cần thiết

1. Mở trình duyệt và đăng nhập vào [Zalo Web](https://chat.zalo.me/)
2. Mở DevTools (F12) và vào tab Console
3. Lấy IMEI:
   ```javascript
   localStorage.getItem('z_uuid') || localStorage.getItem('sh_z_uuid')
   ```
4. Lấy User Agent:
   ```javascript
   navigator.userAgent
   ```
5. Export cookie bằng extension [J2TEAM Cookies](https://chromewebstore.google.com/detail/j2team-cookies/okpidcojinmlaakglciglbpcpajaibco)

#### Bước 2: Cấu hình database

1. Với database chưa thiết lập, cấu hình tài khoản đăng nhập cookie trong
   `src/configs/account.private.json` (khai báo cookie, IMEI và userAgent hợp lệ),
   sau đó chạy `npm start`.
2. Với database đã thiết lập, thêm hoặc cập nhật tài khoản bằng
   `npm run acc-cli`. Không chia sẻ dữ liệu đăng nhập cho người khác.

## 📝 Sử dụng

### Development:
```bash
npm run dev        # Chạy với ts-node
npm run dev:w      # Watch mode với ts-node-dev
```

### Production:
```bash
npm start          # Tự build TypeScript rồi chạy bot (chỉ chạy nếu build thành công)
# Nếu chỉ muốn chạy lại bản đã build: node dist/main.js
```

### Quản lý tài khoản:
```bash
npm run acc-cli    # CLI tool quản lý tài khoản
```

## 🎯 Danh sách lệnh

Prefix mặc định là dấu chấm `.`.

### Người dùng thông thường

- `.uid` — Xem UID Zalo của chính người gửi.
- `.menu` — Gửi ảnh PNG hai cột (lệnh | mô tả và cách dùng). Ẩn lệnh quản lý với người dùng thường, tự phân trang khi danh sách dài; không cần cài thêm thư viện.
- `.ai <câu hỏi>` — Chat Gemini (không thực thi thao tác quản lý; cần cấu hình AI).
- `.4k` — Upscale ảnh (đang phát triển).
- `.autodow2 <chữ và link>` — Tải media, hoặc gửi tin nhắn bất kỳ có URL hỗ trợ khi bật AUTODOW2_AUTO.

### Chỉ admin được cấu hình

Nhắn `.uid` **từ tài khoản Zalo cá nhân khác tài khoản đăng nhập bot**, rồi đặt UID trả về trong `.env` (hoặc Environment trên Render):

```env
BOT_ADMIN_IDS=UID_ZALO_ADMIN
```

Nhiều UID phân cách bằng dấu phẩy. Nếu biến trống, dùng danh sách chuỗi UID trong `src/configs/config.json` → `admins`; mặc định danh sách trống. Không tự cấp admin theo role bot, trưởng nhóm, phó nhóm hoặc tin tự gửi của bot. Chỉ tin nhắn văn bản thật từ UID cho phép mới có quyền quản lý. Khởi động lại sau khi thay đổi cấu hình.

- `.reload` — Tải lại toàn bộ handler.
- `.agent <yêu cầu>` hoặc `agent <yêu cầu>` — AI Agent có khả năng thực thi API và truy vấn database. Chỉ admin được cấp quyền và bot có role ADMIN; chỉ chủ phiên được reply tiếp. Agent không phải sandbox: chỉ cấp quyền cho người quản trị tin cậy.
- `.acc add` — Thêm tài khoản mới bằng QR.
- `.acc list` — Hiển thị danh sách tài khoản.
- `.acc runner` — Xem bot đang chạy.
- `.acc stop <id>` — Dừng bot theo ID.
- `.acc stopall` — Dừng tất cả bot.
- `.acc reload <id>` — Nạp lại tài khoản bot.
- `.acc delete <id>` — Xóa tài khoản.
- `.acc extend <id> <days>` — Gia hạn tài khoản.
- `.acc role <id> <role>` — Thiết lập role bot (FREE/PRO/ADMIN).
- `.acc help` — Hướng dẫn sử dụng.

Các giới hạn role bot (FREE/PRO/ADMIN) và thời hạn sử dụng vẫn được áp dụng.

## 🛠 Cấu trúc dự án

```
src/
├── main.ts                 # Entry point
├── account-cli.ts          # CLI tool quản lý tài khoản
├── common/                 # Shared utilities
│   ├── constants/          # Hằng số
│   ├── enums/             # Enums
│   ├── helpers/           # Helper functions
│   ├── services/          # Services (AI, Chat)
│   └── types/             # TypeScript types
├── configs/               # Cấu hình
│   ├── app.config.ts      # App configuration
│   ├── database.config.ts # Database setup
│   └── zalo.config.ts     # Zalo bot configuration
├── database/              # Database layer
│   ├── entities/          # TypeORM entities
│   └── services/          # Database services
├── handlers/              # Event và command handlers
├── modules/               # Bot modules
│   ├── commands/          # Lệnh bot
│   └── events/            # Event listeners
└── utils/                 # Utilities
```

## 🔧 Tùy chỉnh

### Thêm lệnh mới

1. **Tạo file lệnh** trong `src/modules/commands/`:

```typescript
import { API, Message } from "zca-js";
import { BotContext, CommandModule } from "../../common/types";
import { RoleBotEnum, RoleUserEnum } from "../../common";

export default {
  config: {
    name: "tenlệnh",
    version: "1.0.0",
    credits: "Your Name",
    description: "Mô tả lệnh",
    tag: "Category",
    usage: "cách sử dụng",
    countDown: 5, // Cooldown giây
    roleUser: RoleUserEnum.ALL,
    roleBot: RoleBotEnum.FREE,
    self: true,
  },

  run: async (api: API, context: BotContext, event: Message, args: string[]) => {
    // Logic xử lý lệnh
    api.sendMessage("Hello World!", event.threadId);
  },
} as CommandModule;
```

2. **Bot sẽ tự động load** lệnh mới khi khởi động

### Thêm event listener

1. **Tạo file event** trong `src/modules/events/`:

```typescript
import { API } from "zca-js";
import { BotContext, GroupEvents } from "../../common/types";

export default {
  config: {
    name: "eventname",
    version: "1.0.0",
    credits: "Your Name",
    description: "Event description",
    tag: "core",
  },

  handlerEvent: async (api: API, context: BotContext, event: any) => {
    // Xử lý event
  },
} as GroupEvents;
```

## 📚 API Classes

### KairoZLBot
Bot chính với các phương thức:
- `loginWithCookie(loginData)` - Đăng nhập bằng cookie
- `loginWithQR(options)` - Đăng nhập bằng QR code  
- `autoLogin()` - Tự động chọn phương thức đăng nhập
- `setupListeners()` - Thiết lập event listeners
- `start()` - Bắt đầu bot
- `stop()` - Dừng bot
- `getAccountInfo()` - Lấy thông tin tài khoản

### MultiAccountBotManager
Quản lý nhiều bot:
- `addBot(config)` - Thêm bot mới
- `removeBot(accountId)` - Xóa bot
- `getAllBots()` - Lấy danh sách bot
- `stopAll()` - Dừng tất cả bot

### DatabaseManager
Quản lý database SQLite:
- `account` - Service quản lý tài khoản
- `isConnected` - Kiểm tra kết nối

## 🔌 Dependencies chính

- **zca-js**: Thư viện Zalo Chat API
- **@google/generative-ai**: Gemini AI integration
- **typeorm**: ORM cho SQLite
- **canvas**: Xử lý hình ảnh
- **axios**: HTTP client
- **chalk**: Terminal styling

## ⚠️ Lưu ý quan trọng

- ⚠️ **Tuân thủ ToS**: Việc sử dụng bot có thể vi phạm điều khoản sử dụng của Zalo
- 🔒 **Bảo mật tài khoản**: Tài khoản có thể bị khóa nếu sử dụng không đúng cách
- 🎓 **Mục đích**: Chỉ sử dụng cho mục đích học tập và thử nghiệm
- 📋 **Trách nhiệm**: Tác giả không chịu trách nhiệm về việc tài khoản bị khóa

## 🔗 Tài liệu tham khảo

- [ZCA-JS Documentation](https://tdung.gitbook.io/zca-js)
- [ZCA-JS GitHub](https://github.com/Khoa31102001/zca-js)
- [TypeORM Documentation](https://typeorm.io/)
- [Gemini AI Documentation](https://ai.google.dev/)

## 🤝 Đóng góp

1. Fork dự án
2. Tạo feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit thay đổi (`git commit -m 'Add some AmazingFeature'`)
4. Push to branch (`git push origin feature/AmazingFeature`)
5. Mở Pull Request

## 📄 License

MIT License - xem file [LICENSE](LICENSE) để biết thêm chi tiết.

## 👤 Tác giả

- **Hung071203** - *Initial work* - [GitHub](https://github.com/hung071203)

> ⭐ Nếu dự án hữu ích, hãy cho một star nhé!
### Tải media tự động — autodow2 v2.8.5 (Heohong)

Module `src/modules/commands/autodow2.ts` được HandlerManager nạp tự động
qua bộ lắng nghe hỗ trợ nội dung chia sẻ nhiều dòng. API metadata: `https://heohong.site/dowall`.
API key cũ AZIG không còn được sử dụng.

1. Điền khóa API Heohong vào file `.env` có sẵn ở thư mục gốc:
   ```env
   HEOHONG_API_KEY=YOUR_HEOHONG_API_KEY
   AUTODOW2_AUTO=true
   # FFMPEG_PATH=/usr/bin/ffmpeg
   # FFPROBE_PATH=/usr/bin/ffprobe
   ```
2. Chạy `npm install` (hoặc `yarn install`) tại thư mục gốc bot.
   Dependencies `ffmpeg-static` và `ffprobe-static` cài binary theo hệ điều hành
   và kiến trúc được hỗ trợ. Không cần cài FFmpeg/FFprobe hệ thống hoặc thêm PATH.
   Cần kết nối npm registry và nguồn tải binary của ffmpeg-static khi cài lần đầu.
   Không dùng `--ignore-scripts` vì FFmpeg cần script cài binary.
   Không sao chép node_modules giữa Windows/Linux hoặc kiến trúc khác nhau.
   Nếu package binary không có hoặc không dùng được trên máy, có thể dùng bản
   hệ thống phù hợp và khai báo `FFMPEG_PATH`, `FFPROBE_PATH` nếu cần.
3. Kiểm tra binary (không cần sửa PATH) và chạy bot:
   ```bash
   node -e "console.log(require('ffmpeg-static')); console.log(require('ffprobe-static').path)"
   npm start
   ```
4. Gửi tin nhắn chứa link từ tài khoản khác để tự tải, kể cả nội dung chia sẻ
   có tiêu đề, nhiều dòng, hashtag hoặc preview. Hoặc dùng `.autodow2 <chữ và link>`.
   Bot chọn URL nền tảng được hỗ trợ đầu tiên; không tải lặp đường dẫn cùng một
   sự kiện. Tin tự gửi của bot không kích hoạt tự tải để tránh vòng lặp.
   (Thay dấu `.` bằng prefix đã cấu hình.) Chỉ tải nội dung được phép sử dụng.

#### Cấu trúc API được xử lý

- Facebook: `data.data.attachments`; chọn video HD trước SD, bỏ URL trùng,
  nhận diện audio-only qua metadata `efg` trong URL. Nếu có video DASH rời tiếng
  và track audio đi kèm, ghép với FFmpeg thành MP4 có tiếng. Gửi các ảnh đính kèm.
- SoundCloud: `data.data.data.links` (wrapper lồng); chọn HLS bitrate cao
  nhất dựa vào URL (ví dụ aac_160k trước aac_96k), tải playlist VOD/segment và
  chuyển thành MP3 128 kbps. Không gửi file .m3u8 giả đuôi MP3.
- TikTok: `data.data.down.images`, `down.media`, `down.music.url`; gửi
  toàn bộ ảnh khác nhau trong bài (tối đa 10 file), kèm MP3 nhạc nền nếu có.
  Không gửi lặp ảnh cover/avatar. Nếu có video MP4, không gửi MP3 riêng.
  Video đã có tiếng thì giữ nguyên; nếu thiếu tiếng và API trả track âm thanh
  trực tiếp, dùng FFprobe phát hiện và FFmpeg ghép vào MP4.
- Các nền tảng khác trong danh sách cũ: hỗ trợ thử các response có
  `links`, `attachments`, `medias` hoặc `down.media` tương thích;
  chưa xác nhận các schema riêng của chúng.

Giới hạn: tối đa 10 file/link, 25 MiB/file, tổng 60 MiB file đầu ra/link,
2 lượt tải đồng thời/tài khoản và nghỉ 3 giây mỗi cuộc trò chuyện.
Thử tối đa 3 chất lượng nếu link lỗi; mỗi file có hạn xử lý 120 giây.
HLS VOD được tải bằng HTTP agent kiểm tra DNS/IP công khai và chuyển đổi offline;
tối đa 600 request/playlist, không hỗ trợ live HLS, DRM hay định dạng lạ.
Ảnh không cần FFmpeg. Để xem video/nghe âm thanh trong khung chat,
bot dùng FFmpeg/FFprobe tạo thumbnail, đọc metadata và chuyển MP3 thành M4A
(AAC), upload lên Zalo rồi gọi `api.sendVideo`/`api.sendVoice`. MP3 không
hiển thị dưới dạng trình phát nhạc riêng mà dưới dạng tin nhắn thoại.
Tách upload thumbnail và media, dùng Buffer + metadata thay vì đường dẫn file.
Nếu Zalo từ chối URL upload video một cách rõ ràng, bot có thể thử URL video
gốc HTTPS trên CDN đã biết (chỉ video không bị chỉnh sửa; URL gốc có thể hết hạn).
Video/voice luôn ưu tiên gửi trực tiếp; không tự động gửi MP4/MP3 dạng file.
- Nếu gửi trực tiếp lỗi nhưng đã tải được file, bot hỏi có muốn nhận file
  thay thế không. Nếu gửi voice thành công, bot cũng hỏi có muốn tải MP3 không.
- Chỉ người gửi link hoặc lệnh mới có thể thả cảm xúc bất kỳ (không tính
  thao tác gỡ cảm xúc) vào đúng tin nhắn hỏi để xác nhận trong 5 phút.
- Khi xác nhận, bot thu hồi tin nhắn hỏi và gửi file đã tải; không tải lại.
  Nếu Zalo từ chối thu hồi, bot vẫn gửi file theo yêu cầu đã xác nhận.
  Reaction trùng lặp không gửi lại file.
- File chờ tự xóa sau khi gửi, hết hạn hoặc tiến trình thoát bình thường;
  giới hạn 20 file/150 MiB cho toàn bộ tiến trình, tối đa 2 lượt gửi file xác nhận
  đồng thời. Các yêu cầu chờ không còn hiệu lực khi khởi động lại bot.
- Hai biến cũ `AUTODOW2_NATIVE_MEDIA` và `AUTODOW2_NATIVE_FALLBACK`
  không còn tác dụng; có thể xóa khỏi .env. Không cần biến cấu hình mới.
Khả năng phát trực tiếp phụ thuộc vào Zalo, đặc biệt với voice dài.
Log có bước lỗi (ffprobe-video, ffmpeg-thumbnail, upload-thumbnail,
upload-video, sendVideo, sendVideo-source, ffmpeg-voice, upload-voice,
sendVoice) và thông báo đã loại URL/token; kiểm tra `npm ls ffmpeg-static ffprobe-static zca-js` và binary bằng lệnh trên khi cần hỗ trợ.
Nếu thiếu FFmpeg, bot báo lỗi khi tải media bắt buộc chuyển đổi; chạy lại npm install hoặc chỉ định binary riêng. Chỉ tải/chia sẻ nội dung có quyền sử dụng.

Bot bỏ qua tin nhắn tự gửi, không gửi cookie Zalo hoặc API key xuống CDN,
không log cấu hình nhạy cảm và tự xóa file tạm. Đặt `AUTODOW2_AUTO=false`
để tắt tự động nhưng vẫn dùng lệnh thủ công.

Chạy test (chưa cần đăng nhập Zalo):
```bash
node -r ts-node/register --test tests/*.test.js
```
Các test chuyển đổi media thực tế dùng binary npm hoặc bản FFmpeg/FFprobe đã cấu hình; không cần thêm PATH nếu đã cài dependency.
