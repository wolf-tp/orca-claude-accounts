# Làm mới OAuth và chuyển tài khoản

Panel và trang quản lý nhận refresh token cùng scope gốc (tùy chọn). Mặc định dùng `user:profile user:inference user:sessions:claude_code`. Claude Code có thể yêu cầu scope gốc khác tùy token. Mỗi lần trao đổi thành công sẽ thay refresh token cũ.

1. `lib/store-lock.mjs` khóa các thao tác ghi giữa plugin, trình quản lý và CLI của fork. Mọi lần làm mới đọc lại bộ token trong kho bảo mật sau khi lấy khóa.
2. `lib/oauth.mjs: exchangeOAuth` gọi Claude Code CLI trong hồ sơ tạm riêng. Chương trình chỉ chuyển refresh token cho tiến trình con qua môi trường. Nó đọc kết quả từ Keychain hoặc tệp dự phòng do CLI tạo ra và chỉ xóa dữ liệu tạm sau khi lưu thành công. Nếu lần lưu bị gián đoạn, lần thử với cùng refresh token có thể lấy lại kết quả CLI đã ghi.
3. `lib/store.mjs: updateOAuth` lưu cặp token và `expiresAt` trong một mục kho bảo mật. `accounts.json` lưu nhãn, mã tài khoản, hạn access token và trạng thái kiểm tra. Nếu tài khoản đang dùng, plugin cập nhật access token trong cấu hình Claude Code theo cơ chế upstream.
4. `lib/store.mjs: maintainActiveAccount` dùng access token còn hạn và đổi token khi cần. Nó đọc mức đã dùng của cửa sổ 5 giờ và 7 ngày. `lib/rotation-policy.mjs: rotationDecision` xét tỷ lệ cao hơn và chọn tài khoản kế tiếp dưới ngưỡng. Khi tất cả tài khoản dùng được đều chạm ngưỡng chính, tài khoản hiện tại được giữ đến ngưỡng dự phòng. Dữ liệu chưa đo được không được tính là đã vượt ngưỡng. Khi tài khoản hiện tại đã chạm hạn mức thật hoặc mất quyền truy cập, hệ thống vẫn có thể dùng tài khoản còn hạn mức dù tài khoản đó đã vượt ngưỡng dự phòng.

Cài đặt được lưu trong `accounts.json`. Worker kiểm tài khoản đang dùng mỗi hai phút. **Poll all accounts** chạy phép đo nền cho cả danh sách theo chu kỳ được chọn và tắt mặc định. Trang quản lý và panel dùng chung kết quả, bao gồm thời gian đo và hạn đặt lại của từng cửa sổ. Các giá trị trên giao diện là tỷ lệ còn lại, trong khi ngưỡng cấu hình là tỷ lệ đã dùng.

Khi chạm hạn mức, yêu cầu đang thất bại vẫn cần được gửi lại sau thông báo chuyển tài khoản. Bản fork cập nhật cấu hình Claude Code, nên phiên mới đọc token được chọn. Nếu phiên đang mở còn giữ token cũ, hãy mở lại phiên với tài khoản vừa chọn. Các phiên được khởi chạy với `CLAUDE_CODE_OAUTH_TOKEN` riêng trong môi trường có thể ưu tiên giá trị riêng đó.

Chạy `npm test` để kiểm tra plugin và các ca token mô phỏng. Bài kiểm thử OAuth không gửi yêu cầu ra ngoài. Token thật cần được nhập trực tiếp trong Orca.

[Tài liệu của Anthropic về refresh token một lần dùng](https://code.claude.com/docs/en/env-vars#variables)
