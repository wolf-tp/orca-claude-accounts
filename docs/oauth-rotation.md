# Làm mới OAuth và chuyển tài khoản

Panel và trang quản lý nhận refresh token cùng scope gốc (tùy chọn). Khi bỏ trống scope, plugin dùng scope đã lưu nếu token khớp với hồ sơ Claude Code mặc định trên máy. Với token không khớp, mặc định là `user:profile user:inference user:sessions:claude_code`. Nếu token từ hồ sơ khác được cấp bộ scope khác, hãy nhập bộ scope gốc. Mỗi lần trao đổi thành công sẽ thay refresh token cũ.

1. `lib/store-lock.mjs` khóa các thao tác ghi giữa plugin, trình quản lý và CLI của fork. Mọi lần làm mới đọc lại bộ token trong kho bảo mật sau khi lấy khóa.
2. `lib/oauth.mjs: exchangeOAuth` gọi Claude Code CLI trong hồ sơ tạm riêng. Chương trình chỉ chuyển refresh token cho tiến trình con qua môi trường. Trên macOS, nó tra mục Keychain theo tên dịch vụ duy nhất của hồ sơ tạm, vì CLI tự đặt trường tài khoản của mục đó. Nếu không có mục Keychain, nó đọc tệp dự phòng do CLI tạo. Dữ liệu tạm chỉ được xóa sau khi bản sao lâu dài đã lưu thành công. Nếu lần lưu bị gián đoạn, lần thử với cùng refresh token có thể lấy lại kết quả CLI đã ghi.
3. `lib/store.mjs: updateOAuth` lưu cặp token và `expiresAt` trong một mục kho bảo mật. `accounts.json` lưu nhãn, mã tài khoản, hạn access token và trạng thái kiểm tra. Nếu tài khoản đang dùng, plugin cập nhật access token trong cấu hình Claude Code theo cơ chế upstream.
4. `lib/store.mjs: maintainActiveAccount` dùng access token còn hạn và đổi token khi cần. Nó đọc mức đã dùng của cửa sổ 5 giờ và 7 ngày. `lib/rotation-policy.mjs: rotationDecision` xét tỷ lệ cao hơn và chọn tài khoản kế tiếp dưới ngưỡng. Khi tất cả tài khoản dùng được đều chạm ngưỡng chính, tài khoản hiện tại được giữ đến ngưỡng dự phòng. Dữ liệu chưa đo được không được tính là đã vượt ngưỡng. Khi tài khoản hiện tại đã chạm hạn mức thật hoặc mất quyền truy cập, hệ thống vẫn có thể dùng tài khoản còn hạn mức dù tài khoản đó đã vượt ngưỡng dự phòng.

Cài đặt được lưu trong `accounts.json`. `lib/maintenance-plan.mjs` lấy mốc sớm nhất giữa lịch đo hạn mức và lịch làm mới OAuth. Worker đo tài khoản đang dùng mỗi 30 phút và làm mới access token trước `expiresAt` 5 phút khi Orca đang chạy. Nếu lần làm mới sớm thất bại, worker giữ access token còn hạn. Đến hạn, nếu không lấy được token dùng được, worker thử chuyển sang tài khoản dự phòng.

**Poll all accounts** đo nền cho các tài khoản dự phòng theo chu kỳ được chọn và tắt mặc định. Trang quản lý và panel dùng chung kết quả, bao gồm thời gian đo và hạn đặt lại của từng cửa sổ. Các giá trị trên giao diện là tỷ lệ còn lại, trong khi ngưỡng cấu hình là tỷ lệ đã dùng.

Khi chạm hạn mức, yêu cầu đang thất bại vẫn cần được gửi lại sau thông báo chuyển tài khoản. Phiên Claude Code mới đọc token được chọn từ `~/.claude/settings.json` khi dùng cấu hình người dùng đó. Nếu phiên đang mở giữ token cũ, hãy tiếp tục hội thoại trong tiến trình Claude Code mới. Claude Code giữ `CLAUDE_CODE_OAUTH_TOKEN` được truyền qua môi trường khởi chạy trong suốt phiên. [Tài liệu biến môi trường Claude Code](https://code.claude.com/docs/en/env-vars#variables)

Chạy `npm test` để kiểm tra plugin và các ca token mô phỏng. Bài kiểm thử OAuth không gửi yêu cầu ra ngoài. Token thật cần được nhập trực tiếp trong Orca.

[Tài liệu của Anthropic về refresh token một lần dùng](https://code.claude.com/docs/en/env-vars#variables)
