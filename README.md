# DLab VS Code Companion (Chrome Extension MV3 + Local Bridge Server)

Bộ công cụ giúp đồng bộ đề bài, test case ví dụ từ hệ thống **DLab PTIT** (`https://code.ptit.edu.vn/*`) sang **VS Code + Competitive Programming Helper (CPH)** và hỗ trợ **Quick Submit** file code từ máy trực tiếp lên trang nộp bài.

---

## Kiến trúc thư mục

```text
ExtensionCodePTiT/
├── extension/                  # Chrome Extension (Manifest V3, zero-build)
│   ├── manifest.json           # Khai báo MV3, permissions, content scripts & service worker
│   ├── background.js           # Service worker proxy gọi Local Bridge (tránh CORS/PNA) & theo dõi SPA route
│   ├── config/
│   │   └── defaults.js         # Cấu hình mặc định, regex crawler, validateSettings, resolveLanguageMapping
│   ├── services/
│   │   └── storage.js          # Đọc/lưu/khôi phục cài đặt qua chrome.storage.sync (fallback local)
│   ├── crawler/
│   │   └── dlabCrawler.js      # Bộ crawler DOM đa chiến lược cho mọi bài tập DLab
│   ├── ui/
│   │   └── submitActions.js    # Toolbar actions (Parse to VS Code, Quick Submit), DataTransfer, Toast
│   ├── content.js              # MutationObserver (debounce) + đồng bộ UI khi đổi route SPA / ngôn ngữ
│   ├── styles.css              # CSS namespaced (.dlab-ext-*) cho toolbar & toast trên trang DLab
│   ├── popup.html / popup.css / popup.js # Giao diện cài đặt trực quan, kiểm tra Bridge & validation
│   └── icons/                  # PNG icons (16x16, 48x48, 128x128)
├── bridge-server/              # Local Companion Server (Node.js thuần, không cần cài dependency)
│   ├── package.json
│   ├── config.js               # Port mặc định, thư mục mặc định, timeout
│   ├── server.js               # HTTP API (/health, /api/parse, /api/problem-file) + CORS/PNA headers
│   ├── lib/
│   │   ├── exampleTests.js     # Chuẩn hóa Input/Output trước khi tạo comment, ghi .prob và gửi CPH
│   │   ├── commentFormatter.js # Sinh header comment đề bài + test ví dụ theo cú pháp từng ngôn ngữ
│   │   ├── fileService.js      # Tạo file an toàn (O_EXCL không ghi đè file đã tồn tại) & đọc file nộp
│   │   └── cphService.js       # Gửi payload Competitive Companion (port 27121) + fallback .cph/*.prob
│   └── test/                   # Automated unit & integration tests (node --test)
└── README.md
```

---

## 1. Cài đặt & Khởi chạy Local Bridge Server

Yêu cầu: **Node.js >= 18**.

```bash
cd bridge-server
npm start
```

Server mặc định chạy tại `http://127.0.0.1:8989` và dùng thư mục workspace mặc định tại `~/DLabWorkspace` (trừ khi bạn cấu hình thư mục riêng trong Popup của Extension hoặc đặt biến môi trường `DLAB_WORKSPACE_DIR`).

Chạy kiểm thử tự động:

```bash
cd bridge-server
npm test
```

---

## 2. Nạp Chrome Extension (Manifest V3)

1. Mở Chrome và truy cập `chrome://extensions/`.
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
3. Nhấn **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục `extension/` trong dự án.
4. Ghim **DLab VS Code Companion** lên thanh công cụ Chrome.

---

## 3. Cấu hình qua Popup Settings

Nhấn vào biểu tượng Extension để mở Popup cấu hình:

- **Trạng thái Bridge Server:** Kiểm tra nhanh `GET /health` để biết server Node.js đã chạy hay chưa.
- **Thư mục lưu file bài làm:** Đường dẫn thư mục workspace trên máy (VD: `D:\CodePTIT\DLab` hoặc `~/CodePTIT`). Để trống sẽ dùng thư mục mặc định của server.
- **Cổng Bridge Server:** Mặc định `8989`.
- **Cổng CPH (VS Code):** Mặc định `27121` (khớp với cổng Competitive Companion của extension **CPH** trong VS Code).
- **Mapping Ngôn ngữ → Đuôi file:** Mặc định `C -> .c`, `C++ -> .cpp`, `Python -> .py`, `Java -> .java`. Có thể chỉnh sửa hoặc bấm **+ Thêm ngôn ngữ** để bổ sung ngôn ngữ mới (VD: `JavaScript -> .js`, `Go -> .go`).
- **Tùy chọn hành vi:**
  - *Tự động chèn comment đề bài khi tạo file mới*: Ghi mã bài, tên bài, URL, giới hạn, mô tả, Input/Output và toàn bộ test ví dụ vào đầu file (chỉ ghi khi file chưa tồn tại; **không bao giờ ghi đè** file đã có).
  - *Tự động gửi toàn bộ test case sang CPH*: Đẩy mảng `tests: [{ input, output }]` sang `127.0.0.1:27121` (và tự sinh file `.cph/*.prob` dự phòng nếu CPH chưa mở lúc parse).
  - *Độ trễ trước khi click Nộp bài (ms)*: Thời gian chờ sau khi gán file qua `DataTransfer` để giao diện React/DLab cập nhật trạng thái nút `Nộp bài` (mặc định `250 ms`).

---

## 4. Quy trình sử dụng trên DLab

1. Mở **VS Code** tại thư mục workspace của bạn (đảm bảo extension **Competitive Programming Helper - cph** đang hoạt động).
2. Mở một bài tập bất kỳ trên DLab (`https://code.ptit.edu.vn/submit/<MÃ_BÀI>`).
3. Thanh công cụ **VS Code Bridge** xuất hiện bên dưới nội dung đề và các ví dụ. Hai nút tự xếp theo chiều rộng của cột đề bài.
4. Bấm **`Parse to VS Code`**:
   - Tạo `<MÃ_BÀI>.<ext>` trong thư mục cấu hình nếu chưa có (kèm comment đề bài đầy đủ).
   - Đẩy toàn bộ test case ví dụ sang CPH trên VS Code.
5. Code và test trên VS Code, sau đó quay lại tab DLab và bấm **`Quick Submit`**:
   - Đọc nội dung file mới nhất từ Local Bridge Server.
   - Tự động gán file vào `<input type="file">` qua `DataTransfer`, kích hoạt `input`/`change` và nhấn nút **`Nộp bài`**.

### Kiểm tra reload và dữ liệu ví dụ

1. Sau khi cập nhật mã, khởi động lại bridge và nhấn **Reload** cho extension trong `chrome://extensions`. Nhấn F5 vài lần trên cùng một bài. Mỗi lần tải chỉ có một toolbar. Terminal bridge không được có dòng `PARSE` cho đến khi bấm **Parse to VS Code**.
2. Bật mức **Verbose** trong Console của trang và của service worker. Log `UI sync`, `Navigation` và `Bridge request` có `eventSource`, `tabId`, `problemCode` và `timestamp`. Bấm đúp Parse trên cùng một bài chỉ gửi một yêu cầu. Có thể Parse lại sau 2,5 giây kể từ khi thao tác kết thúc.
3. Để xem chính xác dấu xuống dòng ở cả hai đầu, chạy bridge trong PowerShell bằng `$env:NODE_DEBUG = 'dlab-tests'` rồi `npm start`. Bấm Parse trên bài có output nhiều dòng. Đối chiếu JSON trong log `[parse-button] examples`, terminal bridge và file `.cph/*.prob`. Ví dụ output hai dòng hiển thị thành `"Bước 1\nBước 2"`. Dòng trống chủ ý trong `pre` vẫn hiển thị thành `\n\n`.
4. Trong `bridge-server`, chạy `npm test` để kiểm tra cả comment đầu file, payload HTTP sang CPH, file dự phòng và Quick Submit trên form mô phỏng.

---

## 5. Hướng dẫn mở rộng & bảo trì (Developer Guide)

### Thêm một setting mới
1. Thêm khóa + giá trị mặc định vào `DEFAULT_SETTINGS` và logic kiểm tra hợp lệ vào `validateSettings()` trong [`extension/config/defaults.js`](extension/config/defaults.js).
2. Thêm input/checkbox tương ứng vào [`extension/popup.html`](extension/popup.html) và nối vào `renderSettings()` / `collectFormValues()` trong [`extension/popup.js`](extension/popup.js).
3. Đọc giá trị từ `storage.getSettings()` tại [`extension/ui/submitActions.js`](extension/ui/submitActions.js) hoặc truyền sang `bridge-server`.

### Hỗ trợ thêm ngôn ngữ & cú pháp comment mới
1. Trong Extension: thêm cặp ngôn ngữ/đuôi file trực tiếp từ Popup (hoặc trong `DEFAULT_SETTINGS.extensionMap` ở [`extension/config/defaults.js`](extension/config/defaults.js)).
2. Trong Bridge Server: mở [`bridge-server/lib/commentFormatter.js`](bridge-server/lib/commentFormatter.js) để ánh xạ đuôi file mới vào `EXTENSION_TO_STYLE` hoặc thêm kiểu comment mới vào `COMMENT_STYLES`.

### Mở rộng DOM Crawler khi giao diện DLab thay đổi
- Toàn bộ selector và từ khóa nhận diện được tập trung trong `DLAB_CONFIG.selectors` và `DLAB_CONFIG.keywords` tại [`extension/config/defaults.js`](extension/config/defaults.js).
- Logic trích xuất được tách thành từng hàm đơn nhiệm trong [`extension/crawler/dlabCrawler.js`](extension/crawler/dlabCrawler.js) (`extractProblemIdentity`, `extractStatementSections`, `extractExamples`, `extractSelectedLanguage`, `findSubmissionControls`), giúp cập nhật từng phần mà không ảnh hưởng các tầng khác.
