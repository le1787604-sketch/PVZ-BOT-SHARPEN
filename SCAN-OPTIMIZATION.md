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

### Đợt tiếp theo: lưu kết quả và cảnh báo

- Kết quả giá và các cảnh báo của cùng lượt quét được lưu trong một giao dịch có kiểm tra quyền xử lý job. Nếu giao dịch lỗi, chúng cùng rollback.
- Đọc lại trạng thái, ngưỡng giá, link affiliate và cờ sản phẩm nháp dưới khóa sản phẩm trước khi tạo cảnh báo. Sản phẩm đang nhập dở không gửi cảnh báo; sản phẩm đã tạm dừng không ghi kết quả lượt đang chạy.
- Cập nhật top ba phân loại bằng một câu SQL gộp; chỉ ghi lại hàng có tên, giá hoặc URL thay đổi, và chỉ xóa phân loại không còn trong top ba.
- Gộp xác nhận giá đạt ngưỡng và tạo cảnh báo vào một câu SQL. Fingerprint đã có không tạo thêm cảnh báo đầu tiên; xác nhận mới vẫn được cập nhật để phục vụ tin nhắc sau 30 giây.
- Đây là giảm thao tác database. Mỗi lượt mới vẫn đọc giá từng SKU; database vẫn có đọc/ghi lịch và log, nên không thể kết luận Neon ngủ khi giá không đổi.

Để dùng lại cách tải HTML mỗi lượt: đặt `ENABLE_METADATA_CACHE=false` trong cấu hình của máy chủ rồi khởi động lại. Không cần đổi database. Công tắc này chỉ tắt cache metadata; muốn bỏ cả tối ưu lưu kết quả, revert commit của đợt lưu kết quả.

Để quay lại toàn bộ mã nguồn: dùng tag trên làm đối chiếu và revert commit tối ưu. Không reset hoặc xóa dữ liệu sản phẩm. Các thay đổi phát sinh sau commit tối ưu phải được kiểm tra trước khi khôi phục toàn bộ mã.

`PRODUCT_METADATA_TTL_MS=900000` điều chỉnh chu kỳ làm mới metadata; giá được lấy mới theo chu kỳ sản phẩm, không phải 15 phút một lần.

## Giới hạn

Có thể giảm từ hai request xuống một request cho các lượt vốn phải lấy cả HTML và API giá. Những lượt làm mới hoặc thay đổi SKU vẫn cần thêm request. Chưa có phép đo sau thay đổi để xác nhận mức giảm tổng thực tế, độ trễ hoặc CAPTCHA. Build chỉ kiểm tra cú pháp và cấu trúc; không chứng minh lấy giá trực tiếp thành công.

## Đối chiếu sau đo và giảm tổng tải

Phép đo sau hai đợt đầu gặp BLOCKED sau 2 phút 22 giây, 70 request (69 PRICE SUCCESS). Quét nhanh hơn nhưng tổng mật độ request vẫn gần 30/phút vì cả hai bản dùng khoảng cách 2 giây. Phiên mới đã gửi yêu cầu trước mốc đo nên không thể so trực tiếp thời gian sống của hai phiên, hoặc khẳng định nguyên nhân bị chặn.

Đợt giảm tải bổ sung:

- `LAZADA_MAX_REQUESTS_PER_MINUTE=12`: tối đa 12 lần bắt đầu request trong cửa sổ trượt 60 giây của một tiến trình. Tính mọi sản phẩm, cookie, HTML, giá, chuyển hướng và retry dùng chung cổng gửi.
- Khoảng cách thực tế là lớn hơn giữa `LAZADA_REQUEST_GAP_MS` và `ceil(60000 / giới hạn mỗi phút)`. Mặc định tối thiểu 5 giây; cấu hình cũ 2 giây cũng bị ràng buộc bởi ngân sách 12/phút.
- Khôi phục các mốc request gần nhất từ log khi khởi động; thay cookie hoặc bấm tiếp tục không xóa ngân sách đang dùng. Không mở đợt gửi dồn khi khởi động lại.
- BLOCKED/AUTH_ERROR luôn yêu cầu người dùng xử lý, không tự probe sau 15 phút. Khởi động lại giữ trạng thái chặn này.
- Giữ gọi giá mới từng SKU, cache metadata và lưu kết quả nguyên tử. Không dùng giá lưu trước làm xác nhận mới, không chuyển cookie để tiếp tục khi bị chặn.
- Web hiển thị giới hạn/phút và giải thích chu kỳ là lịch mục tiêu. Với 6 sản phẩm, mỗi sản phẩm cần 1 request mới, một vòng tối thiểu khoảng 30 giây; HTML làm mới và retry có thể kéo dài hơn. Không thể vừa bảo đảm 6 sản phẩm mỗi 10–20 giây vừa giữ ngân sách này.
- Ngân sách chỉ dùng chung trong một tiến trình. Hai bản trên máy và Render không tự chia sẻ ngân sách nếu chạy độc lập; chỉ dùng một bản khi đo.

12/phút là lựa chọn giảm tải để đo, không phải giới hạn được Lazada công bố hay bảo đảm chống xác minh. Chưa có phép đo cho đợt này. Lượt đo tiếp theo phải ghi mốc trước request đầu tiên, tổng hợp mọi request kể từ đó và tách riêng thời gian người dùng chờ thao tác. Nếu có traffic trước mốc, ghi rõ để không so sánh sai.

## Theo yêu cầu mới: dừng riêng từng phiên

Thay thế quy tắc dừng chung ngay khi một cookie bị xác minh ở các đợt trước:

- Phản hồi yêu cầu xác minh/hết hạn của một phiên đánh dấu VERIFY_REQUIRED/EXPIRED riêng cho phiên đó. Nếu còn phiên đang bật READY/OK, cổng gửi chung vẫn mở.
- Kiểm tra trạng thái phiên ngay trước khi gửi để hủy yêu cầu đã xếp hàng thuộc phiên vừa bị chặn. Không gửi tiếp bằng phiên đó cho tới khi người dùng cập nhật.
- Lượt sản phẩm bị lỗi giữ giá cũ và không xác nhận cảnh báo mới; được xếp lại sau 30 giây, chọn một phiên hợp lệ ở lượt sau. Không thử lại bằng cookie khác trong cùng lần lấy dữ liệu.
- Cả lấy giá, giải link chia sẻ và tìm cửa hàng đều chọn phiên hợp lệ. Mọi phiên giữ chung 12 request/phút, khoảng cách 5 giây và cooldown lỗi 429/giới hạn truy cập.
- Không còn phiên dùng được thì dừng chung, cần người dùng xử lý. Không tự giải xác minh hay tự probe.
- Số liệu hai-cookie trước thay đổi kết thúc ở lần chặn đầu tiên; không dùng để đánh giá chính sách mới này.

## Sửa cảnh báo sai khi phân loại hết hàng

- Lỗi cũ: ép `info.quantity` dạng object sang Number tạo NaN, sau đó mặc định coi còn hàng. Dữ liệu mẫu MTOP đã lưu có SKU hết hàng với `quantity.limit.max=0`, `quantity.text=Hết hàng` và `operation.type=wishlist`.
- Đọc lượng hàng trực tiếp và giới hạn mua, cờ sold-out, dòng báo hết hàng, nút wishlist/disable. Chỉ coi IN_STOCK khi có bằng chứng dương; dữ liệu không rõ là UNKNOWN và không gửi cảnh báo.
- Top giá hiện tại và alert_watch chỉ chứa phân loại được xác nhận mua được. Khi không còn hàng, lượt quét mới xóa xác nhận cũ; sản phẩm vẫn giữ trong danh sách và tiếp tục được kiểm tra theo lịch.
- Trước mọi lần gửi (cả tin đầu tiên và reminder), kiểm tra lại watch, scan token, giá/ngưỡng và stockStatus IN_STOCK. Payload cũ chưa có chứng nhận tồn kho không được dùng để gửi.
- Nếu tất cả phân loại hết hàng, hiển thị Hết hàng. Không xác nhận được phân loại nào mua được thì hiển thị Chưa xác nhận còn hàng, không gọi là hết hàng chắc chắn.
- Tin đã gửi không thể bảo đảm sản phẩm vẫn còn khi người nhận mở link; quyết định gửi dựa trên kết quả quét mới nhất, không phải kiểm tra theo từng người nhận bằng request bổ sung.
