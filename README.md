# DLab PTIT · VS Code Companion

Làm bài trên DLab PTIT bằng VS Code. Ngay dưới đề bài, **Parse to VS Code** tạo file lời giải và nạp ví dụ vào Competitive Programming Helper (CPH). Khi đã chạy thử và lưu bài, **Quick Submit** lấy phiên bản file mới nhất trên máy và bấm **Nộp bài** trên DLab.

## Cài đặt nhanh

Bạn cần Chrome, Node.js 18 trở lên và VS Code. Để chạy các test mẫu trong trình soạn thảo, cài extension **Competitive Programming Helper (cph)** trong VS Code.

**1. Khởi động local bridge**

```sh
git clone https://github.com/vudung2008/ExtensionCodePTiT.git
cd ExtensionCodePTiT/bridge-server
npm start
```

Bridge dùng các module có sẵn của Node.js. Giữ terminal này chạy trong lúc làm bài. Mở [trang kiểm tra bridge](http://127.0.0.1:8989/health) để xem trạng thái và đường dẫn workspace mặc định.

**2. Nạp extension vào Chrome**

Mở `chrome://extensions`, bật **Developer mode**, chọn **Load unpacked** rồi chọn thư mục [extension](extension/) trong bản vừa tải. Nếu tab DLab đang mở, nhấn F5 để nạp thanh công cụ.

**3. Chọn workspace**

Mở popup **DLab VS Code Companion**, nhập đường dẫn thư mục bạn muốn lưu bài rồi lưu cài đặt. Mở cùng thư mục đó trong VS Code. Nếu để trống, bridge dùng thư mục `DLabWorkspace` trong thư mục cá nhân của bạn.

## Làm một bài tập

1. Đăng nhập DLab, mở trang `/submit/<mã-bài>` và chọn ngôn ngữ nộp.
2. Bấm **Parse to VS Code** dưới phần đề và ví dụ. Chẳng hạn, với bài `C04026` và ngôn ngữ C, bridge tạo `C04026.c`. File mới có comment chứa đề và ví dụ khi tùy chọn chèn comment đang bật. Parse lại sẽ giữ nội dung lời giải đang viết.
3. Mở file trong VS Code, viết lời giải và chạy các test mẫu bằng CPH. Khi bật gửi test, bridge gửi dữ liệu tới CPH qua HTTP và lưu các ví dụ vào `.cph/*.prob` cạnh file nguồn.
4. Lưu file, kiểm tra ngôn ngữ trên DLab rồi bấm **Quick Submit**. Extension đính kèm file và kích hoạt nút nộp của trang. F5 chỉ tải lại giao diện.

## Cấu hình mặc định

| Tùy chọn trong popup | Giá trị |
| --- | --- |
| Cổng local bridge | `8989` |
| Cổng CPH | `27121` |
| Ánh xạ ngôn ngữ | C → `.c`, C++ → `.cpp`, Python → `.py`, Java → `.java` |
| Chèn comment và gửi test sang CPH | Bật |
| Thời gian chờ sau khi đính kèm file | 250 ms |

Nếu đổi cổng bridge, đặt biến môi trường `DLAB_BRIDGE_PORT` trước khi khởi động server và nhập cùng giá trị trong popup. Các biến môi trường khác được khai báo trong [cấu hình bridge](bridge-server/config.js).

## Xử lý sự cố

| Hiện tượng | Cách kiểm tra |
| --- | --- |
| Popup báo mất kết nối | Mở `/health` trên cổng đã cấu hình và kiểm tra terminal đang chạy `npm start`. |
| CPH chưa hiển thị ví dụ | Kiểm tra số test trên thanh công cụ, tùy chọn gửi test, cổng CPH và file `.cph/*.prob` trong workspace đang mở. |
| Quick Submit báo thiếu file | Đối chiếu workspace trong popup, mã bài và đuôi file của ngôn ngữ đang chọn. |
| Muốn kiểm tra dấu xuống dòng | Trong PowerShell, chạy `$env:NODE_DEBUG = 'dlab-tests'` rồi khởi động bridge. Bấm Parse để xem Input/Output của từng test dưới dạng chuỗi JSON trong terminal. |

## Phát triển và kiểm thử

[extension/](extension/) chứa Chrome Extension Manifest V3, gồm crawler, toolbar và service worker. [bridge-server/](bridge-server/) chứa HTTP server, phần tạo file nguồn và tích hợp CPH. Các bài kiểm thử nằm trong [bridge-server/test/](bridge-server/test/).

Chạy từ thư mục gốc của repo:

```sh
cd bridge-server
npm test
```

Sau khi sửa extension, nhấn **Reload** trong `chrome://extensions` rồi F5 tab DLab. Sau khi sửa bridge, khởi động lại tiến trình Node.js.
