# Bảo vệ dữ liệu và sử dụng có trách nhiệm

Kho này chỉ lưu mã nguồn, cấu hình mẫu không chứa giá trị bí mật và tài liệu. Không đưa cookie Lazada, mã bot Telegram, mật khẩu cơ sở dữ liệu, mã quản trị, khóa mã hóa, bản sao cơ sở dữ liệu hay log riêng tư lên GitHub.

Kết nối thật được cấu hình trên máy chủ bằng biến môi trường. Cookie và mã bot lưu trong cơ sở dữ liệu được mã hóa; giữ khóa mã hóa bên ngoài kho. Nếu lộ một bí mật, cần thu hồi hoặc thay bí mật đó; xóa khỏi tệp hiện tại không xóa khỏi lịch sử Git.

GitHub dùng để lưu mã nguồn. Chạy web, lịch quét và bot trên máy chủ riêng phù hợp; không dùng GitHub Actions làm nơi chạy bot liên tục hoặc dùng GitHub làm nơi lưu dữ liệu tài khoản.

Chỉ dùng phiên tài khoản bạn có quyền sử dụng và tôn trọng điều khoản dịch vụ, quyền riêng tư, quyền sở hữu nội dung và giới hạn truy cập. Bộ quét dừng khi gặp yêu cầu đăng nhập/xác minh, có thời gian nghỉ và giới hạn thử lại; không tự giải CAPTCHA hay thay danh tính để vượt kiểm soát.

Thông báo Telegram dành cho người đã chủ động đăng ký. Người dùng có thể gửi `/stop` để dừng cảnh báo. Không sử dụng bot để gửi tin không được yêu cầu hoặc hoạt động gây quá tải.

Việc rà soát mã nguồn không bảo đảm tài khoản hoặc kho sẽ không bị hạn chế. GitHub và các dịch vụ liên quan quyết định dựa trên điều khoản và hoạt động thực tế.
