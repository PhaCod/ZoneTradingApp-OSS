# Hướng dẫn sử dụng ZoneTrading Server

ZoneTrading Server là ứng dụng chạy trên máy bạn: nó kết nối các tài khoản MetaTrader 5 (MT5), phục vụ trang chart ZoneTrading trên trình duyệt và có thể chia sẻ trang đó qua Internet.

Tài liệu này hướng dẫn cài đặt và sử dụng app trên máy của bạn.

> **An toàn giao dịch:** mọi tài khoản mặc định ở chế độ **giấy (paper)** — lệnh chỉ được mô phỏng. Chỉ khi quản trị viên cấp quyền **giao dịch thật** và người dùng tự chuyển sang chế độ **live**, lệnh mới được gửi lên sàn. Hãy luôn thử ở chế độ giấy trước.

---

### 1. Cài đặt và khởi động

**Windows**

1. Chạy file cài đặt `ZoneTradingServer-Setup-x.y.z.exe` (không cần quyền admin). Nếu Windows SmartScreen cảnh báo "Unknown publisher", bấm **More info → Run anyway**.
2. Chọn tạo lối tắt trên màn hình và/hoặc tự khởi động khi đăng nhập Windows nếu muốn, rồi mở **ZoneTrading Server** từ Start menu.

(Bản dạng thư mục: chép **nguyên thư mục** `ZoneTradingServer` rồi nhấp đúp `ZoneTradingServer.exe`.)

**Linux Mint (chạy qua Wine)**

1. Chép thư mục `ZoneTradingServer` và file `zonetrading.sh` vào, ví dụ, `/opt/zonetrading/`.
2. Chạy `chmod +x zonetrading.sh`, sau đó mở app bằng `./zonetrading.sh`. Script tự tìm Wine prefix đang chứa MT5 (`~/.mt5` hoặc `~/.wine`).
3. Muốn có biểu tượng trong menu: sửa dòng `Exec=` trong `zonetrading.desktop` rồi chép vào `~/.local/share/applications/`. Muốn tự khởi động cùng máy: chép thêm vào `~/.config/autostart/`.

Trên Wine, ẩn/hiện cửa sổ MT5 và bật Algo Trading chỉ hoạt động ở mức "cố gắng hết sức".

**Khay hệ thống:** đóng cửa sổ app chỉ thu nhỏ xuống khay (trên Wine là thu nhỏ cửa sổ). Muốn thoát hẳn, nhấp chuột phải biểu tượng ở khay → **Thoát**.

### 2. Trình thiết lập lần đầu

Lần chạy đầu tiên, app mở trình thiết lập:

1. Chọn **ngôn ngữ**.
2. Chọn **thư mục dữ liệu** (mặc định `%APPDATA%\ZoneTrading`).
3. Nhập **Groq API key** cho Zone AI (có thể bỏ qua và nhập sau trong Cài đặt).
4. Tạo **người dùng đầu tiên** (email + mật khẩu tối thiểu 10 ký tự).
5. Có thể thêm MT5 đầu tiên ngay tại đây hoặc làm sau ở tab **Tài khoản MT5**.

### 3. Tab Máy chủ

Hiển thị trạng thái, địa chỉ web (ví dụ `http://127.0.0.1:3000`), nút **Bắt đầu / Dừng**, **Mở biểu đồ**, **Mở thư mục dữ liệu**, **Cập nhật…** và nhật ký gần nhất.

**Cửa sổ biểu đồ:** **Mở biểu đồ** (hoặc mục tương ứng ở khay) mở chart trong một cửa sổ ứng dụng riêng, không cần trình duyệt; bấm lại sẽ đưa cửa sổ đó lên trước. Lần đăng nhập được ghi nhớ trong cửa sổ này. Cửa sổ không có thanh tiêu đề Windows: thanh điều hướng của chart đóng vai trò thanh tiêu đề. Cuối thanh, ở góc phải, luôn có:

- **Cập nhật**: cài bản mới (xem mục "Cập nhật lên bản mới").
- **Cài đặt ứng dụng** (bánh răng): mở cửa sổ ZoneTrading Server (các tab Máy chủ, MT5, Người dùng, Chia sẻ…).
- **Hướng dẫn sử dụng** (quyển sách): mở file hướng dẫn này.
- **Thu nhỏ / Phóng to / Đóng cửa sổ**, giống các ứng dụng Windows khác. Đóng cửa sổ chart không tắt máy chủ; máy chủ vẫn chạy ở khay hệ thống.

Kéo vùng trống trên thanh điều hướng để di chuyển cửa sổ (kéo lên mép màn hình để ghim nửa màn hình như thường), nhấp đúp để phóng to hoặc thu về. Kéo các cạnh cửa sổ để đổi kích thước. Cửa sổ này dùng Microsoft Edge WebView2. Bộ cài và app **tự cài WebView2** nếu máy chưa có (cần mạng lúc cài). Trên VPS, máy ảo hay Windows Sandbox, app tự tắt tăng tốc GPU để tránh màn hình đen. Nếu vẫn không hiển thị được (Windows quá cũ, Wine, không có mạng để cài WebView2), chart sẽ mở trong trình duyệt.

### 4. Tab Tài khoản MT5

Mỗi dòng là một **MT5 instance** — một terminal MT5 riêng, đăng nhập một tài khoản riêng. Bạn có thể có nhiều instance (ví dụ ICMarkets và FTMO).

**Vai trò của instance**

| Vai trò   | Ý nghĩa                      |
| --------- | ---------------------------- |
| **Data**  | Chỉ lấy giá/nến để vẽ chart. |
| **Trade** | Dùng để đặt lệnh.            |
| **Both**  | Vừa lấy data vừa đặt lệnh.   |

**Thêm MT5 đã cài sẵn**

1. Bấm **Thêm**, chọn file `terminal64.exe` của terminal đó.
2. Gõ tên broker rồi chọn **server** trong danh sách (server đã từng dùng trên máy được đưa lên đầu; có thể gõ tay nếu không có).
3. Nhập login và mật khẩu. Mật khẩu được mã hoá trên máy; hoặc chọn **Hỏi mật khẩu khi khởi động** để không lưu.
4. Bấm **Kiểm tra** để thử kết nối, sau đó **Lưu**.
5. Chọn instance và bấm **Bắt đầu**.

**Cài MT5 mới**

1. Bấm **Cài MT5 mới**, chọn bộ cài chính thức hoặc bộ cài của broker.
2. Chọn một **thư mục mới, trống** cho terminal này.
3. Giữ cửa sổ cài đặt mở cho tới khi cài xong và đăng nhập lần đầu. Các MT5 khác đang ẩn vẫn giữ nguyên trạng thái ẩn.
4. Nếu chưa thấy terminal mới, bấm **Quét lại MT5**.

**Ẩn / hiện MT5**

- **Ẩn MT5**: ẩn cửa sổ nhưng terminal vẫn chạy, vẫn có data và vẫn giao dịch.
- **Hiện MT5**: hiện lại đúng cửa sổ của instance đó.
- Trong **Sửa**, bật **Ẩn sau khi kết nối thành công** để instance tự ẩn mỗi lần khởi động.

**Algo Trading**

- Cột **Algo** cho biết trạng thái: **Bật / Tắt / —** (— là chưa kết nối).
- **Bật/tắt Algo Trading**: gửi lệnh bật/tắt tới đúng cửa sổ của instance đó, rồi đọc lại trạng thái và báo kết quả thật. Nếu báo không thành công, hãy mở terminal và bấm nút **Algo Trading** trên thanh công cụ MT5.
- **Algo khi khởi động — bật/tắt**: ghi cài đặt vào cấu hình riêng của terminal (có sao lưu trước), có hiệu lực từ lần mở MT5 sau. **Hãy đóng MT5 trước khi đổi**, vì MT5 có thể ghi đè cài đặt lúc thoát.

**Ánh xạ mã symbol (Symbol mapping)**

Dùng khi lấy giá ở sàn này nhưng đặt lệnh ở sàn khác có tên mã khác, ví dụ data `BTCUSD` → trade `BTCUSDm`.

- **Cặp mã**: ghép trực tiếp từng mã.
- **Tiền tố / hậu tố**: áp cho mọi mã, ví dụ thêm hậu tố `m`.
- **Gợi ý**: app dò danh sách mã của sàn trade. Nếu có nhiều mã khớp, bạn phải tự chọn — app không bao giờ tự đoán.

Cài đặt ở đây áp dụng cho mọi người dùng; từng người có thể tự ghi đè trên web.

**Quản lý cài đặt MT5 (dọn máy)**

Bấm **Quản lý cài đặt** để xem mọi MT5 trên máy kèm dung lượng. Các thao tác:

- **Gỡ khỏi app**: chỉ xoá khỏi danh sách của app.
- **Đóng terminal**, **Gỡ cài đặt**, **Xoá thư mục**, **Chỉ xoá dữ liệu** (có tuỳ chọn sao lưu thư mục MQL5 trước).
- Dòng màu xám **"Đã gỡ — còn mục registry"**: MT5 đã gỡ nhưng còn sót mục trong registry. Bấm **Dọn mục registry** để xoá (Windows có thể hỏi quyền quản trị).

Mọi thao tác xoá đều hiện đầy đủ đường dẫn, dung lượng và yêu cầu gõ tên để xác nhận. Terminal đang chạy phải được đóng trước.

### 5. Tab Người dùng

Web **không cho tự đăng ký**; mọi tài khoản được tạo ở đây.

- **Tạo / Sửa / Đặt lại mật khẩu / Khoá / Mở khoá / Xoá** người dùng. Khoá hoặc đổi mật khẩu sẽ đăng xuất người đó ngay.
- **Tài khoản trade**: chọn các MT5 người đó được dùng để đặt lệnh.
- **Nguồn data**: đánh dấu các MT5 người đó được xem chart (có thể chọn nhiều), và chọn **nguồn mặc định** cho chart mới.
- **Giao dịch thật (live)**: chỉ bật cho người được phép gửi lệnh thật.
- Ô **Truy cập web**: bật/tắt đăng ký, cho phép khách (guest) xem chart, và nguồn data cho khách.

### 6. Nối biểu đồ với tài khoản trade

Trong trang chart, mở **Accounts & MT5 → Tài khoản trade → Nối biểu đồ** để
kết nối nguồn giá với một tài khoản MT5 được cấp quyền trade. Một nguồn biểu đồ
có thể nối tới nhiều tài khoản; mỗi tài khoản có quy tắc mã riêng.

Trong phiếu lệnh, mở **Gửi tới** để chọn một hoặc nhiều tài khoản. Kết quả được
hiển thị riêng cho từng tài khoản. Tài khoản chưa nối mã, mất kết nối hoặc chưa
bật Algo Trading sẽ báo trạng thái riêng; các tài khoản còn lại vẫn được xử lý.
Kiểm tra kỹ chế độ paper/live và tài khoản đã chọn trước khi gửi.

### 7. Tab Chia sẻ / Tunnel

Chia sẻ trang chart ra Internet qua Cloudflare, không cần mở port hay có tên miền.

1. Bấm **Bắt đầu chia sẻ**.
2. Gửi đường link `https://….trycloudflare.com` (có nút Sao chép và mã QR) cho người dùng.

Lưu ý:

- Link **đổi sau mỗi lần bắt đầu**; đây là tunnel dùng thử, không cam kết luôn ổn định.
- Ai có link đều tới được trang đăng nhập, nên hãy dùng mật khẩu mạnh.
- Trong lúc chia sẻ, quyền truy cập của khách mặc định bị tắt.
- Qua tunnel, Zone AI trả lời một lần khi xong (không hiện từng chữ).
- Cập nhật bằng nút **Cập nhật…** giữ nguyên link đang chạy.

### 8. Tab Dữ liệu / Sao lưu

- **Sao lưu ngay**: tạo file `.zip` trong thư mục `backups`.
- **Khôi phục**: xem trước nội dung bản sao lưu; app tự sao lưu trạng thái hiện tại trước khi khôi phục rồi khởi động lại.
- **Lịch sao lưu**: hằng ngày theo giờ hoặc mỗi lần mở app; **giữ lại N bản** (1–365, mặc định 7).
- **Xuất / Nhập** theo từng người dùng: workspace, template, drawing, nhật ký giao dịch, lịch sử lệnh paper, tin tức. Dữ liệu nhập được thêm mới, không ghi đè dữ liệu cũ.

### 9. Tab Cài đặt và Nhật ký

- **Cài đặt**: ngôn ngữ, thu nhỏ xuống khay, tự mở trình duyệt, khởi động cùng Windows, cổng máy chủ, Groq key, nguồn dữ liệu thị trường, mức log. Một số thay đổi sẽ yêu cầu khởi động lại.
- **Nhật ký**: lọc theo mức, tìm kiếm, sao chép, mở file log. Mật khẩu và key luôn được che.

## Câu hỏi thường gặp

**Tại sao một tài khoản bị bỏ qua khi gửi lệnh nhiều tài khoản?**
Kiểm tra nguồn biểu đồ đã nối với tài khoản đó, mã đích có tồn tại trên MT5 và
terminal đang kết nối/bật Algo Trading. Kết quả của từng tài khoản được hiển thị
riêng trong phiếu lệnh.

**Báo lỗi "mapped symbol missing" / "ambiguous"?**
Mã sau khi ánh xạ không có trên sàn trade, hoặc có nhiều mã khớp. Mở **Symbol mapping** của instance đó trong tab Tài khoản MT5 và chọn đúng mã.

**Bấm bật Algo Trading nhưng báo không thành công?**
Mở terminal đó (nút **Hiện MT5**) và bấm nút **Algo Trading** trên thanh công cụ của MT5.

**Link chia sẻ không vào được nữa?**
Link đổi sau mỗi lần bắt đầu chia sẻ hoặc khởi động lại app. Lấy link mới ở tab **Chia sẻ / Tunnel**.

**Muốn cập nhật app lên bản mới?**
Cách đơn giản nhất: chạy file `ZoneTradingServer-Setup-x.y.z.exe` mới như bình thường. Bộ cài tự nhận ra máy đã có ZoneTrading Server và chỉ hỏi **có muốn cập nhật không**; chọn **Yes** là xong: app đang chạy tự đóng (giữ link chia sẻ), bản mới được cài vào đúng chỗ cũ rồi tự mở lại, cửa sổ chart cũng mở lại nếu trước đó đang mở.
Hoặc bấm **Cập nhật…** (tab Máy chủ, hoặc **Cập nhật ứng dụng** trên thanh công cụ của cửa sổ chart) rồi chọn file `ZoneTradingServer-Setup-x.y.z.exe` mới. App kiểm tra đúng là bộ cài ZoneTrading, tự đóng, cài đè vào thư mục hiện tại và mở lại sau khoảng một phút. Nếu đang chia sẻ, **link chia sẻ được giữ nguyên** (người xem chỉ mất kết nối trong lúc cài). Dữ liệu nằm trong thư mục dữ liệu riêng nên không bị mất; vẫn nên **Sao lưu ngay** trước khi cập nhật. Các tài khoản MT5 bật Autostart tự kết nối lại; tài khoản khác cần bấm **Start**.
