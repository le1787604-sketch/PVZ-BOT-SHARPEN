# Bộ quét Lazada — cập nhật 07/10/2026

## Vị trí mã nguồn

- `packages/lazada/traffic.js`: một đường mạng dùng chung, khoảng cách giữa yêu cầu, chờ tăng dần, tạm ngắt kết nối và thống kê.
- `packages/lazada/index.js`: phiên HTTP giữ kết nối, đọc phản hồi, nhận dạng xác minh, kiểm tra đủ phân loại và giá.
- `packages/lazada/cache.js`: bộ nhớ đệm sản phẩm theo item ID, tối đa 100 mục / 8 MiB, hiệu lực mặc định 5 giây.
- `packages/queue/index.js`: hàng đợi PostgreSQL bền vững, chống trùng, lease và thứ tự ưu tiên.
- `packages/scanner/index.js`: lịch quét, worker, giảm tải và một yêu cầu kiểm tra kết nối sau thời gian nghỉ.
- `packages/database/schema.sql`: trạng thái sản phẩm, lỗi liên tiếp, thống kê bền vững và lịch sử yêu cầu.
- `apps/web/app.js`: hiển thị thống kê và đếm ngược.

## Lịch và bộ nhớ đệm

Hằng ngày, theo giờ Việt Nam (UTC+07), từ 00:30 đến trước 06:30 ngừng săn giá: không nhận job quét, không tìm cửa hàng, không thử kết nối Lazada, không bắt đầu yêu cầu Lazada mới và không bắt đầu gửi cảnh báo/tin nhắc giá. Yêu cầu đã gửi trước mốc nghỉ được phép hoàn tất; nếu còn bước lấy dữ liệu thì trả công việc về hàng đợi đến sáng, không ghi thành lỗi quét. Chu kỳ ban ngày được giữ nguyên; từ 06:30 tự tiếp tục nếu phiên không bị chặn. Thêm sản phẩm/quét thủ công trong khung nghỉ được xếp chờ tới sáng. Scheduler và consumer cảnh báo nghỉ đọc database trong khung này; thao tác web và tin nhắn Telegram vẫn có thể sử dụng database. Lịch dùng UTC+07 rõ ràng, không phụ thuộc múi giờ máy chủ; không cam kết không tiêu tốn Neon khi người dùng còn tương tác.

Thứ tự: thủ công (1), làm mới giá đạt ngưỡng (2), quá hạn ít nhất một chu kỳ (3), quét định kỳ (4), tìm cửa hàng (5). Một sản phẩm chỉ có một job đang chờ/chạy. Chỉ sản phẩm đến hạn mới được lên lịch. Hai worker xử lý công việc, nhưng mọi yêu cầu Lazada được gửi tuần tự qua một đường dùng chung, kể cả yêu cầu thử lại và mở link ngắn.

Chu kỳ bao gồm quét và nghỉ, tính từ lúc worker bắt đầu. Nếu quá thời gian thì bỏ mốc đã lỡ, không chạy bù. Hàng đợi, giới hạn truy cập và lỗi có thể làm quét muộn hơn chu kỳ.

Bộ nhớ đệm chỉ chứa dữ liệu đã kiểm tra đủ tất cả SKU, không lưu HTML. Kết quả dùng lại giữ thời điểm quan sát cũ, trạng thái `CACHED`; không tạo cảnh báo hay xác nhận lại điều kiện nhắc 30 giây. Đổi phiên hoặc gặp xác minh sẽ xóa bộ nhớ đệm. Chu kỳ 10 giây trở lên thường vẫn lấy dữ liệu mới do hiệu lực mặc định 5 giây. Nhắc giá sau 30 giây chỉ gửi khi lượt quét mới xác nhận giá vẫn đạt ngưỡng.

## Tạm ngắt và kiểm tra lại

Phản hồi xác minh làm trạng thái chuyển `OPEN`, dừng các yêu cầu thông thường và cảnh báo nhắc. Mặc định nghỉ ít nhất 15 phút. Khi đã hết thời gian nghỉ và không còn công việc mạng đang chạy/chờ, chuyển `HALF_OPEN`: chỉ một yêu cầu đọc trang sản phẩm, không gọi thêm bảng giá, không retry yêu cầu này.

Chỉ khi trang trả cấu trúc sản phẩm hợp lệ mới chuyển `CLOSED` và tiếp tục lịch quét. Nếu thất bại, nghỉ tăng dần đến tối đa 60 phút. Tối đa ba yêu cầu kiểm tra trong một đợt gián đoạn; sau đó yêu cầu người dùng xác minh. Lỗi đăng nhập không tự kiểm tra lại. Người dùng có thể cập nhật cookie hoặc chủ động tiếp tục trên web. Không giải CAPTCHA, thay danh tính hay giả dấu vân tay trình duyệt.

Trạng thái ngắt, thời hạn nghỉ, số lần kiểm tra và thống kê tổng được lưu PostgreSQL. Khởi động lại không bỏ giới hạn này. Nếu máy dừng giữa lúc kiểm tra, lần khởi động sau nghỉ thêm trước khi xem xét thử tiếp.

## Giảm tải và thống kê

Theo dõi RSS, độ trễ event loop, tuổi job quét đang chờ, độ trễ phản hồi và tỷ lệ lỗi trong 5 phút. Khi tải cao: một worker, tạm nghỉ tìm cửa hàng. Khôi phục sau năm mẫu ổn định. Không tăng worker để giải quyết hàng đợi dài.

Dashboard hiển thị số yêu cầu/thành công/xác minh/429/5xx/lỗi mạng/lỗi phiên được lưu bền vững từ lúc bật tính năng; trung bình, p95, tỷ lệ lỗi và mức bận của đường mạng trong cửa sổ 5 phút. Thống kê bộ nhớ đệm tính từ lần mở ứng dụng hiện tại. Lịch sử chi tiết giới hạn khoảng 5.000 yêu cầu và dọn mục quá 7 ngày. Không ghi cookie, chữ ký, mã bot hay nội dung phản hồi vào lịch sử.

Giới hạn bộ nhớ 512 MB là ngưỡng cấu hình cho bộ bảo vệ, không phải bằng chứng chạy được trên một gói hosting cụ thể. Cấu trúc này giảm yêu cầu trùng và việc quét dồn; không bảo đảm Lazada sẽ không yêu cầu xác minh.

## Trạng thái bàn giao

Đã dựng và kiểm tra cú pháp bằng `npm run build`. Chưa chạy lại bộ kiểm thử tự động cho thay đổi này.
# Chế độ tiết kiệm database

Lịch, hàng đợi, giá và dashboard mặc định làm việc với bản PostgreSQL trong
RAM; chỉ lưu các hàng thay đổi về database bên ngoài khi giá đổi, có thao tác
người dùng/cảnh báo, trạng thái bảo vệ thay đổi hoặc checkpoint 15 phút.
Chi tiết và giới hạn một instance: [MEMORY-RUNTIME.md](MEMORY-RUNTIME.md).
