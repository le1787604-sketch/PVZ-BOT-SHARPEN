# Chế độ Chrome trên máy

Bản trước chế độ trình duyệt: Git tag `before-browser-mode-20261007` (705ada5).

Chạy `powershell -File scripts/start-browser-local.ps1` khi PostgreSQL trên máy đang hoạt động. Cấu hình và phiên Chrome được lưu riêng trong `%LOCALAPPDATA%/LazadaPriceHunter`, không đưa lên GitHub. Bot dùng Chrome thông thường hiển thị cửa sổ; người dùng đăng nhập và tự xác minh nếu cần. Sau khi có dữ liệu giá hợp lệ, bấm **Tiếp tục quét** trên dashboard.

Chế độ này chỉ hỗ trợ link sản phẩm Lazada trực tiếp. Cookie HTTP và phiên Chrome độc lập. Hiện chưa hỗ trợ link rút gọn hoặc tìm sản phẩm trong cửa hàng bằng trình duyệt.

Chu kỳ 20 giây là mục tiêu từ đầu lượt quét này đến đầu lượt sau, gồm quét và nghỉ. Nếu trang tải lâu hoặc ngân sách chung 12 lần điều hướng/phút không đủ, bot bỏ lượt đã lỡ và chờ lượt tiếp theo. Với 6 sản phẩm, không bảo đảm mỗi sản phẩm có giá mới đúng 20 giây. Một điều hướng trình duyệt còn phát sinh nhiều yêu cầu tài nguyên nền; bộ đếm BROWSER_NAV đếm điều hướng do bot, không đếm toàn bộ request của Chrome. Số RAM trên dashboard chỉ là tiến trình Node, chưa gồm Chrome.

Chỉ đọc đầy đủ dữ liệu giá và tồn kho của tất cả SKU từ trang hoặc phản hồi tự nhiên của trang. Không tự gọi lại API giá qua HTTP khi dữ liệu trình duyệt thiếu, không báo giá cũ như giá mới. Khi bị chặn, dừng toàn bộ lượt quét và giữ cửa sổ để xác minh thủ công; không tự click CAPTCHA, đổi dấu vân tay hoặc cài stealth plugin.

Để quay về HTTP: dừng đúng tiến trình `apps/api/server.js` của ứng dụng, đóng cửa sổ Chrome riêng của bot rồi chạy `scripts/start-local.ps1`. Dữ liệu PostgreSQL vẫn giữ nguyên. Nếu cần phục hồi mã nguồn chính xác, dùng tag trên; không chạy `git reset --hard` khi có thay đổi chưa lưu.

## Scheduler gọi script

`SCAN_ENGINE=browser-script` nối hàng đợi SCAN với `node scripts/check-lazada.js LINK --provided-url --snapshot`. Chế độ CLI thông thường vẫn trả `{ok,variations,stored}`; `--snapshot` bổ sung giá, tồn kho, hình ảnh, tên, thời điểm và thời gian đọc trang. Parent kiểm tra JSON, product ID, tuổi snapshot và tất cả giá/tồn kho trước khi dùng ScanWorker lưu vào PostgreSQL và gửi Telegram như trước.

CookiePool, encryption, trạng thái, API quản lý Sessions và cơ chế dừng từng phiên giữ nguyên. Chrome được gắn với ID phiên và slot worker; cookie chỉ truyền trong môi trường riêng của child process khi profile được khởi tạo hoặc cookie cập nhật, không truyền bằng command line hay in ra log. Profile riêng dưới thư mục runtime. Cookie hợp lệ vẫn là điều kiện chọn phiên; chuyển chế độ không tự mở lại phiên đã bị chặn.

Có tối đa 2 tiến trình script/Chrome song song, dùng chung ngân sách khởi động 12 lượt/phút và cách nhau ít nhất 5 giây. Scheduler không nhận lượt mới khi child báo chờ xác minh. Sau khi bạn giải thủ công, script tự kiểm tra lại DOM trước khi trả dữ liệu. Các lượt chờ người dùng bị loại khỏi mẫu hiệu năng. Sau ít nhất 5 mẫu, p95 thời gian đọc trang trên 45 giây giảm xuống 1 worker; khi cửa sổ 10 mẫu cải thiện thì trở lại 2, đồng thời vẫn có giới hạn RAM/CPU của Node. Dashboard chỉ hiển thị RAM Node, chưa gồm Chrome.

Cách chạy mỗi lượt hiện khởi động rồi đóng Chrome, nên có chi phí khởi động. Chưa bảo đảm 20 giây với 6 hay nhiều sản phẩm. Bộ đếm BROWSER_NAV chỉ đếm lượt script, không đếm các tài nguyên tự tải của trình duyệt. Chế độ này không dùng HTTP để giải link rút gọn hoặc tìm sản phẩm cửa hàng.

## Sửa lỗi thời hạn lượt quét

Chu kỳ sản phẩm (hiện 20 giây) chỉ điều khiển lịch đến hạn. Scheduler không còn hủy script khi đạt 20 giây hoặc trừ thời gian chờ ngân sách vào thời hạn script. `BROWSER_SCAN_TIMEOUT_MS` mặc định 90000 là giới hạn độc lập cho tiến trình bị treo, tính từ lúc khởi động child. Bản này vẫn khởi động/đóng Chrome mỗi lượt; chưa triển khai browser worker tồn tại lâu dài. Lượt tải chậm có thể hoàn tất sau 20 giây; hàng đợi không chạy chồng cùng sản phẩm và bỏ các mốc đã lỡ. Không bảo đảm nhận giá mới mỗi 20 giây.
