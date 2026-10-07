# Tối ưu lượt tải trang, ngày 07/10/2026

## Mốc trước thay đổi

Tag Git đã lưu trên origin: `before-scan-optimization-20261007`.
Commit: `cd19519`. Bao gồm giao diện thông báo Telegram bằng ảnh.
Lượt đo trước thay đổi: 6 sản phẩm, gặp xác minh sau 7 phút 26 giây; 194 yêu cầu gồm 96 tải trang thành công, 94 API giá thành công, 3 lỗi khác, 1 xác minh.

## Cách hoạt động

- Lượt đầu hoặc hết hạn metadata: tải trang và lấy giá chi tiết khi cần như trước.
- Các lượt tiếp theo: gọi API chi tiết mới, lấy tên phân loại, giá và tồn kho từ phản hồi mới. Không ghép giá cũ vào phản hồi mới.
- Cache metadata chỉ chứa tên, ảnh, danh sách SKU và phiên bản cookie. Tối đa 100 mục/1 MiB mỗi phiên, mặc định 15 phút; lượt lấy giá không gia hạn thời gian này.
- API trả danh sách SKU khác metadata: tải lại trang, đối chiếu tập SKU với phản hồi chi tiết vừa nhận. Nếu không khớp, báo thiếu dữ liệu và giữ lần giá đã ghi nhận trước.
- Khi cookie thay đổi, metadata của phiên đó không còn được dùng cho lượt tiếp theo.
- Lỗi API/chặn/xác minh không được thay bằng giá trong metadata. Các cơ chế dừng khi xác minh, giới hạn tổng request, gộp snapshot và nhắc giá sau xác nhận mới vẫn hoạt động.
- Chu kỳ từng sản phẩm được giữ nguyên. Không tự đổi ngưỡng giá, xóa sản phẩm, đổi cookie hoặc cho tiếp tục khi đang bị chặn.
- Không dùng giá danh sách shop làm điều kiện bỏ quét chi tiết trong thay đổi này: mỗi lượt mới vẫn kiểm tra giá từng phân loại để theo dõi ưu đãi.
- `/api/status.scanOptimization` ghi số lượt chỉ lấy API chi tiết, lượt tải metadata, và lượt đối chiếu lại khi SKU thay đổi. Không gồm bí mật phiên.

## Quay lại

Để dùng lại luồng quét cũ ngay: đặt `ENABLE_METADATA_CACHE=false` trong cấu hình của máy chủ rồi khởi động lại. Không cần đổi database.

Để quay lại toàn bộ mã nguồn: dùng tag trên làm đối chiếu và revert commit tối ưu. Không reset hoặc xóa dữ liệu sản phẩm. Các thay đổi phát sinh sau commit tối ưu phải được kiểm tra trước khi khôi phục toàn bộ mã.

`PRODUCT_METADATA_TTL_MS=900000` điều chỉnh chu kỳ làm mới metadata; giá được lấy mới theo chu kỳ sản phẩm, không phải 15 phút một lần.

## Giới hạn

Có thể giảm từ hai request xuống một request cho các lượt vốn phải lấy cả HTML và API giá. Những lượt làm mới hoặc thay đổi SKU vẫn cần thêm request. Chưa có phép đo sau thay đổi để xác nhận mức giảm tổng thực tế, độ trễ hoặc CAPTCHA. Build chỉ kiểm tra cú pháp và cấu trúc; không chứng minh lấy giá trực tiếp thành công.
