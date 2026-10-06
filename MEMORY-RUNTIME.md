# Lịch và giá trong bộ nhớ

Mặc định `ENABLE_MEMORY_RUNTIME=true`. Một bản PostgreSQL PGlite trong RAM
phục vụ toàn bộ lịch quét, giá hiện tại, hàng đợi, dashboard và các truy vấn
kiểm tra định kỳ. Database từ `DATABASE_URL` là nơi lưu bền vững và nạp lại
trạng thái lúc khởi động. Dependency PGlite được cài trong production.

Bản sửa cho Render 512 MB dùng filesystem tạm trên máy chủ thay vì giữ toàn
bộ file PostgreSQL trong RAM. Bộ nhớ WASM khởi tạo 32 MiB, work_mem 1 MiB,
maintenance_work_mem 8 MiB. Đây là cache cục bộ, không cần mua persistent disk;
sau restart luôn nạp lại từ Neon. Giá và lịch vẫn được phục vụ cục bộ, không
đọc Neon theo từng lượt quét. Chế độ này giảm phần file trong RAM nhưng không
đặt giới hạn cứng toàn bộ RAM của tiến trình; cần theo dõi số đo thật trên Render.

## Khi nào truy cập database bên ngoài

- Khởi động: cập nhật schema rồi nạp snapshot nhất quán của dữ liệu.
- Giá/top phân loại thay đổi: lưu ngay sau khi cập nhật kết quả.
- Thao tác web: lưu trước khi trả phản hồi thành công cho các thay đổi.
- Telegram: lưu nhập dở, cấu hình sản phẩm và con trỏ cập nhật. Lưu cảnh báo
  cùng người nhận trước khi gửi, lưu trạng thái từng người nhận sau khi gửi.
- Thay đổi trạng thái chặn/cooldown: lưu ngay để không mất điều kiện dừng.
- Định kỳ 15 phút: gộp lịch, thời điểm quét, số liệu và log chưa lưu; chỉ
  upsert/xóa những hàng khác snapshot đã lưu. Không gửi truy vấn nếu không
  có hàng thay đổi. Có thể chỉnh `DATABASE_CHECKPOINT_SECONDS` từ 600–3600.
- Khi dừng bình thường: chờ công việc và lưu phần còn lại.

Giá không đổi không thêm điểm lịch sử giá. Lịch sử quét thành công không đổi
chỉ lấy mẫu mỗi 15 phút; timestamp và giá trên web vẫn cập nhật theo mỗi lượt.
Không thay đổi chu kỳ quét Lazada hay lịch nghỉ 00:30–06:30.

## Giới hạn

- Chỉ chạy **một instance** dùng chế độ này với một database; không chạy thêm
  worker/server hay script sửa cùng database bên ngoài. Bản RAM không tự đọc
  thay đổi từ tiến trình khác. Muốn nhiều instance, đặt
  `ENABLE_MEMORY_RUNTIME=false` để quay về PostgreSQL trực tiếp.
- Tốn thêm RAM cho PostgreSQL WASM và bản dữ liệu. Snapshot khởi động giới
  hạn 64 MiB dữ liệu JSON; quá giới hạn phải giảm lịch sử hoặc dùng chế độ trực
  tiếp. Resource guard vẫn giới hạn worker khi RAM cao.
- Tắt đột ngột có thể mất lịch/log vận hành tối đa một kỳ checkpoint; lịch quét
  tự khôi phục từ checkpoint gần nhất. Các giá mới và thay đổi cấu hình đã xác
  nhận được lưu ngay. Sự cố database được báo trên dashboard; thay đổi còn
  trong RAM và được thử lưu lại. Không tắt máy khi đang có lỗi lưu.
- Nếu Telegram đã nhận tin nhưng máy dừng trước khi lưu trạng thái gửi, tin có
  thể bị gửi lại khi khôi phục; Telegram không cung cấp giao dịch chung với DB.
- Giá thay đổi thường xuyên, cảnh báo 30 giây hoặc thao tác Telegram nhiều
  vẫn đánh thức Neon. Không đảm bảo hạn mức Free đủ tháng; cần xem số đo sử
  dụng thật sau triển khai. Dashboard polling và health check chỉ đọc RAM.

`/api/status.storage` hiển thị chế độ, kỳ checkpoint, thời điểm lưu gần nhất
và lỗi lưu. Không xuất khóa, cookie hoặc mã bot.
