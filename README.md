# Lazada Price Hunter

Ứng dụng theo dõi giá Lazada Việt Nam, giao diện tiếng Việt. Một process Node chạy web/API, scheduler, tối đa hai worker logic và một consumer Telegram. Không Redis bắt buộc, không Chromium, không tải ảnh và không tạo worker service riêng.

Kiến trúc bộ quét hiện tại, cache, cơ chế tạm ngắt và thống kê: [SCANNER-ARCHITECTURE.md](SCANNER-ARCHITECTURE.md). Phần này cập nhật các mô tả về nhịp mạng, thứ tự ưu tiên và xử lý xác minh của bản đầu bên dưới.

## Chạy trên máy

1. Cài Node.js 22 trở lên và PostgreSQL 15 trở lên (database phải lưu bền vững).
2. `npm ci`
3. Sao chép `.env.example` thành `.env`. Điền `DATABASE_URL`, `ADMIN_TOKEN`, `TELEGRAM_BOT_TOKEN` và `TELEGRAM_CHAT_ID`. Không đưa `.env` lên Git.
4. Tạo khóa bằng `node scripts/encrypt-cookie.js --generate-key`, đặt kết quả vào `ENCRYPTION_KEY`. Đây là khóa hex 32 byte; giữ nó ổn định qua các lần deploy để giải mã cookie cũ.
5. `npm run build` và `npm test`.
6. `npm start`, mở `http://localhost:3000`. Đăng nhập bằng `ADMIN_TOKEN`. Schema được khởi tạo idempotent; có thể chạy `npm run migrate` riêng.
7. Trong dashboard, bấm **Cập nhật cookie Lazada**, nhập cookie phiên bạn được phép sử dụng, lưu. Cookie được mã hóa AES-256-GCM trong PostgreSQL. Cookie không bao giờ được trả về API/dashboard.
8. Nếu Lazada bị tạm dừng do cần xác minh: xử lý đăng nhập/xác minh trên Lazada, cập nhật cookie mới rồi bấm **Tiếp tục quét**. Ứng dụng không giải CAPTCHA hoặc vượt chặn.

Tạo bot bằng BotFather trên Telegram, nhắn `/start` cho bot trước, lấy chat ID của mình rồi thiết lập hai biến Telegram trên máy chủ. Không gửi bot token vào cuộc trò chuyện ChatGPT hoặc commit vào mã nguồn. Telegram lỗi 400/401/403 giữ trạng thái FAILED để người quản trị sửa cấu hình rồi bấm gửi lại; 429 sử dụng thời gian chờ do Telegram cung cấp.

Có thể kết nối trực tiếp trong dashboard: dán mã bot từ @BotFather → **Kết nối** → kiểm tra nơi nhận → **Lưu** → **Gửi tin nhắn test** ngay trong bảng. Không dùng lệnh xác nhận. Ứng dụng tự nhận diện bot và tìm các cuộc trò chuyện từ cập nhật Telegram; nếu chỉ có một nơi nhận thì tự chọn, nếu có nhiều thì người dùng chọn. Nếu chưa thấy nơi nhận, nhắn một tin bất kỳ vào bot; bảng đang mở tự tìm mỗi 5 giây, hoặc bấm **Tìm nơi nhận**. Có thể nhập Chat ID nếu cập nhật đã được ứng dụng khác đọc hoặc bot đang dùng webhook. Token riêng không chứa Chat ID; không tự chọn người nhận tùy ý hay gửi tin trước khi người dùng lưu. Mã bot được mã hóa trong PostgreSQL và không trả lại qua API. Cấu hình chờ từ giao diện cũ được khôi phục mà không cần nhập lại token. Ứng dụng không xóa webhook của bạn.

## Bản chạy trên Windows đã cấu hình

`scripts/setup-local.ps1` tạo PostgreSQL riêng tại `%LOCALAPPDATA%\LazadaPriceHunter\data`, chỉ nghe trên máy này, và sinh cấu hình bí mật trong `%LOCALAPPDATA%\LazadaPriceHunter\.env`. `LOGIN.txt` trong cùng thư mục riêng chứa mã đăng nhập dashboard. Cấu hình, mã đăng nhập và dữ liệu database đều nằm ngoài OneDrive và ngoài repository. Không xóa thư mục data nếu muốn giữ danh sách săn giá.

Mở lại ứng dụng bằng `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-local.ps1`. Script dùng PostgreSQL đã cài, khởi chạy ứng dụng ẩn và giữ cấu hình cũ. Bản chạy trên máy cần máy bật; triển khai Render vẫn cần tài khoản Render và PostgreSQL ngoài máy. Nguồn bộ PostgreSQL Windows: [EDB PostgreSQL binaries](https://www.enterprisedb.com/download-postgresql-binaries).

`DATABASE_SSL=true` bật xác minh chứng chỉ database; dùng `false` cho PostgreSQL cục bộ không TLS. Không dùng cấu hình tắt xác minh chứng chỉ cho database công khai.

## Deploy Render

`render.yaml` định nghĩa **một Free Web Service duy nhất**. Không tạo Background Worker, Redis hoặc database SQLite. Cung cấp URL PostgreSQL ngoài service qua `DATABASE_URL` (ví dụ một database PostgreSQL bền vững sẵn có), khóa mã hóa, thông tin Telegram và mã quản trị trong Render Environment. Blueprint tạo `ADMIN_TOKEN`; xem giá trị trong Environment để đăng nhập. Có thể nhập cookie qua dashboard sau khi service hoạt động.

Build `npm ci && npm run build`; start `node apps/api/server.js`. Health `/healthz` chỉ kiểm tra HTTP. Readiness `/readyz` trả 503 đến khi schema/database sẵn sàng. Khi database mất kết nối, scheduler giữ công việc trong DB và thử lại. `NODE_OPTIONS=--max-old-space-size=192` giới hạn heap, cùng giám sát RSS/event-loop; không phải cam kết RSS tối đa tuyệt đối.

Render Free ngủ khi không nhận truy cập khoảng 15 phút và filesystem tạm mất sau restart. Vì vậy **không cam kết quét 24/7 hoặc báo giá trong lúc service ngủ**. Khi service thức, sản phẩm quá hạn được lên lịch lại và lease hết hạn được thu hồi. Lịch sử và cookie nằm ngoài filesystem service. Database Free của Render có giới hạn thời gian riêng; chọn database bền vững theo nhu cầu của bạn.

Nguồn: [Render Free](https://render.com/docs/free). CPU/RAM thực tế phụ thuộc gói của tài khoản, cần xác nhận khi deploy. Không dùng keep-alive tự ping để hứa tránh ngủ.

## Thiết kế và hành vi

### Link sản phẩm và affiliate

Telegram có bảng nút cố định dưới ô nhắn tin: Thêm sản phẩm, Quản lý sản phẩm, Menu chính; khi nhập liệu có thêm Hủy thao tác. Các nút gửi nhãn văn bản, được xử lý trước bước nhập giá/link để không bị hiểu thành dữ liệu. Các nút chọn sản phẩm, sửa và chọn chu kỳ trong tin nhắn vẫn hoạt động. Khi lưu/hủy xong, bảng trở lại menu chính. Telegram có thể cho người dùng thu gọn bảng; bấm biểu tượng bàn phím để mở lại. Người đang kết nối được nhận bảng mới một lần khi cập nhật; những người khác nhận bảng khi tương tác với bot, không phát tin cập nhật hàng loạt.

Form thêm/sửa sản phẩm có `affiliate_url` tùy chọn. Giữ nguyên link HTTPS và tham số tracking người dùng nhập; link này chỉ dùng cho thông báo Telegram và nút mở sản phẩm trong menu. Giá vẫn được lấy từ trang sản phẩm Lazada đã chuẩn hóa. Tin cảnh báo đầu tiên và tin nhắc đều ưu tiên link affiliate hiện tại, kể cả cảnh báo đã nằm trong hàng đợi; xóa field sẽ dùng lại link SKU. Menu Telegram có nút sửa link affiliate (nhập `0` để bỏ), giữ nguyên quy trình thêm sản phẩm bốn bước.

Web và Telegram nhận link sản phẩm đầy đủ, link có tham số chia sẻ, link không có tiền tố HTTPS và nội dung chia sẻ chứa URL. Các link rút gọn trên miền Lazada Việt Nam hoặc `s.lazada.com`/`c.lazada.com` được mở tối đa sáu lần chuyển hướng, chỉ theo miền Lazada được chấp nhận và kết thúc ở sản phẩm Việt Nam. Không chạy JavaScript từ trang chia sẻ; hỗ trợ redirect HTTP và khai báo canonical/meta-refresh. Bước mở link dùng cùng bộ điều tiết request, timeout và dừng CAPTCHA. Cache kết quả nhận diện link tối đa 100 mục/một giờ; không cache giá. Link hết hạn, yêu cầu xác minh hoặc chỉ mở được bằng ứng dụng có thể cần người dùng sao chép địa chỉ trang sản phẩm trên web.

### Điều tiết truy cập Lazada

Mọi request HTTP (trang sản phẩm, bảng giá, tìm cửa hàng, làm mới token và retry) dùng chung `LazadaTraffic`. Tối đa một request Lazada đang gửi/đọc phản hồi tại một thời điểm; hai worker logic vẫn có thể chờ/xử lý dữ liệu. Mặc định khoảng cách giữa hai lần bắt đầu request tối thiểu 2 giây (`LAZADA_REQUEST_GAP_MS`), không phải ngưỡng bảo đảm tránh CAPTCHA. Chu kỳ 20 giây của một sản phẩm vẫn gồm cả quét, chờ lượt request và nghỉ; tổng tải nhiều sản phẩm có thể làm lượt sau muộn hơn.

Cookie jar được giữ chung trong cả phiên chạy, cập nhật cookie Lazada trả về và không tạo/reset phiên theo sản phẩm. Các yêu cầu GET cùng URL đang chạy được gộp lại; cache tên cửa hàng giữ 30 giây. Không cache giá cũ để giả một lượt quét mới hoặc phát tin nhắc từ giá chưa được xác nhận lại. Một bảng giá đầy đủ được đọc cho tất cả SKU, không fetch riêng từng phân loại.

429, 502/503/504 và lỗi mạng dùng thời gian chờ tăng dần cho **toàn bộ phiên**: mặc định 5 giây, 10 giây, 20 giây… tối đa 5 phút; tôn trọng `Retry-After` nếu dài hơn. GET vẫn chỉ retry tối đa cấu hình, request bảng giá được queue retry ở cấp công việc. 401/403, chuyển trang và CAPTCHA/challenge dừng ngay tất cả request mới, kể cả truy cập từ API kiểm tra cửa hàng. Trạng thái dừng và thời gian cooldown lưu PostgreSQL, giữ sau khởi động lại. Chỉ thao tác cập nhật cookie/tiếp tục quét của người dùng mới mở lại.

Dashboard có số request trong 60 giây, khoảng cách tối thiểu, hàng chờ, cooldown và lịch sử 30 lượt. Log lưu thời gian, loại request, ID sản phẩm/SKU, mã HTTP, số byte, latency và kết quả; không ghi URL có query, cookie, header, chữ ký, body hoặc token. Giữ khoảng 5.000 lượt gần nhất (dọn mỗi 100 lượt) và tối đa 7 ngày. Không kết luận ngưỡng phát hiện hoặc cơ chế nội bộ Lazada từ các quan sát này.

- Database là source of truth. Jobs chỉ chứa loại, ID, priority, thời gian và lease; không chứa HTML, cookie hoặc danh sách phân loại.
- Priority: quét thủ công 1, sản phẩm đang trong vùng giá 2, lịch định kỳ 3, khám phá cửa hàng 4. Các job đang chạy không bị ngắt; job tiếp theo dùng priority.
- Scheduler một vòng/giây, mỗi lần tối đa 50 sản phẩm đến hạn; không timer riêng cho từng sản phẩm. API quét lại/thêm trả 202 khi enqueue xong.
- Chu kỳ sản phẩm tính từ lúc bắt đầu lượt quét, gồm thời gian quét, lưu kết quả và nghỉ. Chọn 10 giây, quét/lưu mất 1 giây thì nghỉ khoảng 9 giây. Nếu vượt chu kỳ, bỏ qua các mốc đã lỡ và hẹn mốc tiếp theo trong tương lai; không chạy bù dồn hay chồng lượt của cùng sản phẩm. Worker bận, mạng và nhịp scheduler có thể làm lượt sau muộn hơn. Lỗi/quy trình xác minh vẫn dùng thời gian chờ riêng, không cam kết quét đúng chu kỳ khi bị chặn.
- Claim SQL dùng `FOR UPDATE SKIP LOCKED`, lease 60 giây, heartbeat 15 giây. Giới hạn cứng `MAX_CONCURRENT_SCANS` từ 1 đến 2. Worker 2 nghỉ khi RSS >80% giới hạn hoặc event-loop lag lớn; phục hồi sau 5 mẫu ổn định dưới 70%.
- Discovery xử lý một trang rồi trả job về hàng đợi. Mỗi trang có transaction nhập sản phẩm, chống trùng, kế toán tiến độ và lên lịch. Bảng tạm ledger chỉ sống trong thời gian discovery; khi hoàn tất chỉ giữ shop name, keyword, counters và audit nhỏ. Không lên lịch shop nữa.
- Sản phẩm trùng giữ mục tiêu người dùng đã thiết lập; discovery không âm thầm ghi đè giá của sản phẩm cũ.
- Mỗi phân loại được xét riêng. Top-3 chỉ chứa ID/tên/giá/URL còn hàng. Không lưu toàn bộ variation objects vào queue. Trả lỗi `INCOMPLETE_VARIATIONS` nếu một SKU không có giá; không cập nhật giá thấp nhất từ lượt quét thiếu dữ liệu.
- Hai giá trống: không alert. Chỉ giá đáy: giá >= đáy. Chỉ giá trần: giá <= trần. Cả hai: đáy <= giá <= trần. Giá 0 là giá hợp lệ.
- Ngay khi SKU đạt mục tiêu, ghi **một reservation/outbox nhỏ** trước, consumer Telegram gửi độc lập; không chờ scan history hay hoàn tất mọi SKU. Việc ghi reservation DB tối thiểu cần thiết để giữ cảnh báo qua restart.
- Telegram thông báo ngay với top giá **đã quan sát ở thời điểm phát hiện**, không giả vờ đó là top-3 cuối cùng. Dashboard hiển thị top-3 cuối lượt quét. Gửi thông báo cuối cùng sau khi đọc hết SKU sẽ làm chậm cảnh báo đầu tiên; không làm vậy.
- Fingerprint sản phẩm/SKU/giá ngăn gửi lặp. Telegram không cung cấp idempotency key cho `sendMessage`: nếu máy chủ chết sau khi Telegram nhận tin nhưng trước khi cập nhật SENT, có thể gửi lại một lần. Đây là giới hạn at-least-once thực tế, không hứa exactly-once.
- Gửi tin theo nhịp tối thiểu cấu hình (`TELEGRAM_MIN_INTERVAL_MS=1000`) và tôn trọng 429; không hứa vượt giới hạn Telegram. Bot không nhận link sản phẩm đầu vào qua Telegram trong phiên bản này; trường source TELEGRAM dành cho tích hợp bổ sung, không có endpoint giả.
- Mặc định lưu giá thấp nhất mỗi lượt quét và scan history 7 ngày. Cleanup mỗi giờ; cảnh báo đã gửi được nén sau thời gian lưu để giữ dấu chống trùng. Không giữ HTML trong database.
- HTTP keep-alive, tối đa 2 connection Lazada, timeout cho toàn bộ fetch/body, phản hồi đã giải nén giới hạn 2 MiB, retry tối đa 2 lần với lỗi tạm thời. Không retry 401/403/CAPTCHA.
- Dashboard polling 3 giây, page 50 sản phẩm, lịch sử 100 điểm; không tải toàn bộ danh sách hoặc tạo realtime connection theo từng sản phẩm. Khi tab ẩn, bỏ qua polling.

## Lazada adapter: cần kiểm chứng dữ liệu thật

Production dùng HTTP thật tới `www.lazada.vn`, lấy dữ liệu JSON `__moduleData__` chứa `skuBase.skus` và `skuInfos` trên trang sản phẩm. Cửa hàng đọc ID/tên trong HTML, tìm kiếm `q/page/ajax` trên **URL cửa hàng**, chỉ nhập sản phẩm có seller ID trùng và tên khớp keyword. Phân trang bắt buộc có total/pageSize nhất quán, đủ số item mỗi trang, không sản phẩm seller khác; thay đổi pageSize/total giữa các trang gây lỗi thay vì xác nhận hoàn tất. Đây là hợp đồng adapter cần kiểm chứng thực tế; không giả định số đếm kết quả toàn Lazada thuộc cửa hàng. Không có fixture/mocks trong production và không quay về tìm toàn Lazada khi store search không trả dữ liệu.

Những payload công khai này không phải hợp đồng API ổn định của Lazada. Một trang có thể chỉ render dữ liệu bằng JavaScript hoặc yêu cầu chữ ký/tokens không có trong HTTP; adapter sẽ từ chối kết quả chưa đầy đủ, không tạo giá giả hoặc tự thêm browser. Cần chạy một sản phẩm và cửa hàng thật với cookie được phép dùng trước khi xác nhận production. Nếu payload locale thay đổi, điều chỉnh duy nhất `packages/lazada/index.js` và thêm fixture đã loại bỏ cookie/thông tin riêng vào tests. Short links và locale khác `.vn` hiện không được hỗ trợ.

Kiểm thử fixture chứng minh logic/parsing cho hình dạng dữ liệu được hỗ trợ, **không chứng minh endpoint Lazada hiện trả đầy đủ giá**. Bản này đã kiểm tra bằng PostgreSQL 17.11 trên máy với hai kết nối độc lập và khởi động ứng dụng thật. Kiểm tra HTTP công khai ngày 06/10/2026 trên một sản phẩm Lazada nhận được `productOption.skuBase` nhưng không có giá từng SKU; API `mtop.global.detail.web.getDetailInfo` mà trang công khai sử dụng trả `FAIL_SYS_USER_VALIDATE / RGV587_ERROR`. Không vượt bước xác minh, không lấy cookie đăng nhập từ trình duyệt, không ghi giá giả. Cần phiên được phép sử dụng và dữ liệu giá đầy đủ trước khi xác nhận quét thật. Telegram thật và Render chưa được kết nối/triển khai.

## Kiểm thử

`npm test` sử dụng Node test runner và PGlite. Chế độ vận hành bộ nhớ cũng sử dụng PGlite làm bản dữ liệu trong RAM, checkpoint về PostgreSQL bên ngoài; xem [MEMORY-RUNTIME.md](MEMORY-RUNTIME.md). Các fixture hiện có kiểm tra priority, claim duy nhất, lease recovery, discovery theo trang, transaction cleanup, fingerprint, retry, hai worker, early alert, HTTP không retry khi blocked, mã hóa và API 202/auth; chưa xác nhận chế độ checkpoint mới.

PGlite chạy một session SQL. Bài claim đồng thời qua Promise xác nhận hai claim không trùng, nhưng không thay thế test multi-connection lock của PostgreSQL server. Chạy `DATABASE_TEST_URL=... npm run test:postgres` trên database PostgreSQL test riêng để kiểm chứng multi-connection; script dùng schema test riêng và xóa schema đó khi xong. Không đặt database sản xuất vào biến này.

## API

Đăng nhập `POST /api/login {token}` -> cookie HttpOnly/SameSite Strict. Tất cả API khác yêu cầu đăng nhập; không xuất secrets. POST/PATCH kiểm tra Origin và input. Dashboard từ cùng origin. Không có tài khoản công khai/multi-tenant.

- `GET/POST /api/products`, `PATCH/DELETE /api/products/:id`
- `POST /api/products/:id/scan`, `POST /api/products/:id/toggle`
- `GET /api/products/:id/history`
- `POST /api/stores/resolve {url}` (kiểm tra tên theo HTTP, được debounce trong UI)
- `POST /api/stores {url,keyword,min_price,max_price,scan_interval}` -> 202
- `GET /api/stores`, `GET /api/status`, `GET /api/alerts`
- `POST /api/cookie {cookie}`, `POST /api/resume`, `POST /api/alerts/retry`

## Cấu trúc

`apps/web` giao diện static; `apps/api` Express, auth và orchestration; `packages/database` schema/query; `packages/lazada` HTTP và parser; `packages/queue` queue PostgreSQL; `packages/scanner` scheduler/worker/discovery/resource guard; `packages/telegram` Telegram/outbox; `packages/shared` validation/cấu hình/giá.

### Cập nhật kiểm chứng giá ngày 06/10/2026

### Menu Telegram

### Nhắc lại giá đạt ngưỡng

Theo yêu cầu người dùng, giá còn đạt ngưỡng được nhắc lại sau ít nhất 30 giây kể từ tin gửi thành công. Tin nhắc ngắn gồm “GIÁ NGON VẪN CÒN”, tên, giá/phân loại và link trực tiếp. Không lấy lại toàn bộ thông báo dài.

`alert_watch` chỉ lưu các SKU đạt ngưỡng và gắn với mã lượt quét. Chỉ lên lịch nhắc sau một lượt quét thành công xác nhận giá sau thời điểm đến hạn; trước gửi kiểm tra lại trạng thái/giá/ngưỡng. Ngừng nhắc khi SKU mất giá đạt ngưỡng, sản phẩm dừng, lỗi quét hoặc Lazada yêu cầu xác minh. Không tạo yêu cầu lấy giá bổ sung để nhắc. Vì vậy chu kỳ quét dài có thể làm tin nhắc muộn hơn 30 giây. Thời gian gửi và tin nhắc chờ lưu trong PostgreSQL, tiếp tục sau khởi động lại.

Theo lựa chọn của chủ workspace, bot dùng **danh sách chung**. Bot cài `/menu`, `/add`, `/products`, `/cancel`, `/stop` cho mọi cuộc trò chuyện riêng; bất kỳ người dùng Telegram nào mở bot và gửi `/start` đều có menu, có thể thêm/sửa sản phẩm chung và nhận cảnh báo. Không hỗ trợ quản lý từ nhóm. Cookie, mã bot và mã quản trị web không được trả qua menu.

Mỗi người có phiên nhập riêng; trả lời, sửa, xóa tin nhập liệu đều gửi về đúng cuộc trò chuyện đó. `/stop` ngừng nhận cảnh báo nhưng vẫn có thể dùng menu; `/start` bật lại. `telegram_subscribers` lưu đăng ký theo từng bot, `alert_deliveries` lưu kết quả gửi cho từng người để khi retry không gửi lại các người đã nhận. Người chặn bot được bỏ khỏi nhận tin; lỗi của một người không chặn việc gửi cho các người khác. Vẫn áp dụng giới hạn nhịp gửi Telegram, nên nhiều người nhận có thể làm việc phát tin lâu hơn.

Thêm sản phẩm: gửi link → web quét tên/giá qua hàng đợi chung → nhập giá đáy → nhập giá mua được → chọn 10s, 20s, 30s hoặc 1 phút. Dữ liệu nhập dở được lưu trong PostgreSQL. Sản phẩm nháp ẩn khỏi danh sách web, không tạo cảnh báo; hoàn tất mới bật theo dõi và đồng bộ web. Hủy nhập sẽ dọn nháp. Nếu link đã tồn tại, dùng tên/giá gần nhất và cập nhật cấu hình sản phẩm đó khi hoàn tất.

Bot gửi thẻ thông tin có tên, phân loại rẻ nhất, giá hiện tại, giá đáy, giá mua được, chu kỳ và trạng thái. Sau khi lưu/cập nhật thành công, bot xóa các tin nhắn nhập liệu của luồng đó; Telegram có thể từ chối xóa tin quá cũ hoặc thiếu quyền. Menu quản lý phân trang 8 sản phẩm, mỗi sản phẩm là một nút, có nút sửa từng giá/thời gian, quay lại danh sách và menu chính.

Bot đọc cập nhật bằng một vòng polling trong cùng process Node, lưu offset sau xử lý, không tự xóa webhook của ứng dụng khác. Nếu bot đang dùng webhook ở nơi khác, dashboard báo menu chưa hoạt động. Khi Render Free ngủ, menu và bộ quét đều ngừng đến khi service được đánh thức.

Sau kiểm tra công khai nêu trên, phiên cookie được người dùng cung cấp đã lấy thành công dữ liệu `mtop.global.detail.web.getDetailInfo` cho sản phẩm AULA 13378541841. Bộ quét gọi API HTTP này khi HTML thiếu giá, kiểm tra danh sách SKU phải khớp, giới hạn dung lượng và dừng khi cần xác minh. Không thêm browser vào bộ quét. Theo yêu cầu người dùng, giá theo dõi/cảnh báo lấy mức thấp hơn từ `coupon.priceNumber` khi Lazada trả ưu đãi hiển thị; lưu cả giá bán trước ưu đãi và mô tả. Dashboard thật đã ghi đủ 14 SKU, giá thấp nhất có ưu đãi 1.079.993đ, khớp ảnh người dùng; kết quả chi tiết trong `AULA-PRICE-CHECK.md`. Điều kiện thanh toán/ưu đãi chưa được kiểm chứng. Dashboard có đếm ngược từng giây, thời điểm quét gần nhất, trạng thái worker và kiểm tra kết nối Telegram mỗi phút; cookie được đánh giá theo lượt lấy giá thật. Kết quả này xác minh sản phẩm/phiên trên máy hiện tại; chưa chứng minh mọi sản phẩm, tìm cửa hàng hoặc triển khai Render.
