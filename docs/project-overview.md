# ZoneTradingApp — Tổng quan Yêu cầu & Kiến trúc Dự án

> **Phiên bản:** v1.0  
> **Cập nhật:** 2026-12-15  
> **Phạm vi:** Tài liệu định hướng tổng thể (Product & Engineering Overview) cho nền tảng `ZoneTradingApp`, đồng bộ với [agent-integration-contract.md](agent-integration-contract.md).

---

## 1. Tầm nhìn Sản phẩm (Product Vision)

Xây dựng một **nền tảng quản lý giao dịch & tài sản đa nhà cung cấp (All-in-One Trading & Portfolio Workstation)** chạy đồng bộ trên **một môi trường duy nhất**, cho phép người dùng:

1. **Phân tích biểu đồ đa cửa sổ** với hệ thống chỉ báo & **Pine Script (v4/v5/v6) chuẩn TradingView** cùng các công cụ Order-flow (Footprint, Liquidity Heatmap, Market Depth).
2. **Kết nối an toàn nhiều nhà cung cấp khác nhau** (Exness/MT5, Binance Spot/Futures, Chứng khoán Việt Nam…) với thông tin xác thực được mã hóa cục bộ trên máy người dùng.
3. **Tập trung theo dõi toàn bộ tài sản, vị thế và rủi ro** theo từng nhà cung cấp trên một dashboard hợp nhất (tách biệt tuyệt đối Real và Demo/Paper).
4. **Thiết kế, kiểm chứng, tối ưu chiến thuật và hỏi đáp bằng AI Agent** (cả AI nội bộ trong app lẫn kết nối từ **Codex / Claude** qua MCP), có **lưu context lịch sử lâu dài**, tự kiểm chứng chống overfit và luôn có hàng rào rủi ro + duyệt thủ công đối với vốn thật.

---

## 2. Năm Trụ cột Yêu cầu & Hiện trạng

| Trụ cột | Yêu cầu cốt lõi | Chủ trì | Mức hoàn thiện hiện tại |
| --- | --- | :---: | :---: |
| **1. Charting & Chỉ báo chuẩn TradingView** | Multi-pane charting, drawing tools, Pine Script v4/v5/v6 compiler + strategy broker emulator, Order-flow (Footprint, Liquidity Heatmap), Replay mode. | Fullstack | 🟢 **~85%** *(lõi đã hoàn chỉnh; cần tối ưu incremental Pine, sửa `timenow` Replay, tối ưu FPS crosshair)* |
| **2. Bảo mật Local & Cổng Đặt lệnh Đa Sàn** | Local Encrypted Vault (Windows DPAPI / OS Keychain + AES-256-GCM + File ACL + Auto-Lock), kiểm tra quyền API key (chặn quyền `Withdraw`), chuẩn hóa `BrokerExecutionAdapter` + `ExecutionRouter` (MT5/Exness, Binance, CK VN, Paper), môi trường chạy thuật toán cô lập (`AlgoRuntime`), chống đúp lệnh (`requestId` SQLite) & Demo vs Real Guard. | Fullstack | 🟡 **~45%** *(đã có market data đa sàn & đặt lệnh MT5/Paper; cần Local Vault DPAPI, adapter đặt lệnh Binance/CK VN, vá các lỗi P0 execution/idempotency)* |
| **3. Tập trung & Quản lý Tài sản Đa Sàn** | `PortfolioAggregator` gom Balance/Equity/Margin/PnL từ tất cả nhà cung cấp, quy đổi đa tiền tệ (`USD`/`VND`), tách biệt tuyệt đối **Real vs Demo/Paper**, lưu lịch sử đường cong NAV, cảnh báo phơi nhiễm chéo (Cross-Provider Exposure), bảng vị thế hợp nhất + Emergency Flatten. | Fullstack | 🔴 **~25%** *(mới xem được tài khoản MT5 + Paper; chưa gom tài sản Binance/CK VN & chưa có Portfolio Dashboard)* |
| **4. Hệ sinh thái AI Agent, Chiến thuật & MCP** | **4 tầng:** (1) Single LLM Resolver đa provider (`configured_llm`, 0 fallback giả); (2) Internal Agent tool-calling loop + SSE + `ConversationStore` SQLite + `ContextBudget`; (3) Strategy Co-Design & Q&A Engine (`ask_user_clarification` → `StrategySpec` → Pine v6 + Auto-Fix qua `dist/cli.mjs` → IS/OOS & Walk-Forward chống overfit → versioning `v1/v2/v3` → Grounded Q&A); (4) MCP Server cho Codex/Claude với Scoped PAT + Risk Gate + Proposal Approval. | AI Engineer | 🟡 **~65%** *(đã xong lõi Tầng 1, 2, 4 & Headless Pine Runner ở local; còn thiếu UI Chat/LLM, nối Approve → Executor thật, và Strategy Co-Design/Anti-Overfit Engine)* |
| **5. Benchmark & An toàn Vận hành (NFR)** | Tick-to-Chart `< 50–100 ms`, UI `55–60 FPS`, Pine Parity sai số `= 0`, `0` đúp lệnh khi double-click/timeout, `0` leak secret/key trong repo/log/prompt, cô lập lỗi giữa các sàn, Audit Trail đầy đủ mọi lệnh Human & Agent. | Cả 2 team | 🟡 **Đang chuẩn hóa** *(đã rà soát toàn bộ backlog P0–P2)* |

---

## 3. Kiến trúc Phân lớp & Ranh giới Trách nhiệm

```mermaid
flowchart TB
    subgraph UI["Frontend Workstation (web/src)"]
        Chart["Multi-Pane Chart & Pine Editor"]
        PortUI["Multi-Provider Portfolio Dashboard"]
        AgentUI["AI Agent Console & SSE Chat"]
    end

    subgraph AI["Track AI Engineer (core/BE/llm, internal_agent, mcp)"]
        LLM["Single LLM Resolver (OpenAI / Gemini / Anthropic / Groq / Ollama)"]
        IntAgent["Internal Agent (Tool Loop + SSE + SQLite Memory + ContextBudget)"]
        StratEng["Strategy Co-Design & Q&A Engine (StrategySpec + Pine AutoFix + Anti-Overfit)"]
        MCP["MCP Server (Codex / Claude via Scoped PAT)"]
    end

    subgraph Platform["Track Fullstack / Platform (core/BE & core/desktop)"]
        Vault["Local Encrypted Credential Vault (DPAPI / AES-256-GCM / ACL)"]
        Router["ExecutionRouter (Pre-Trade + Risk Gate + Rate Limit + Idempotency + Audit)"]
        AlgoRT["AlgoRuntime (Backtest / Paper Live / Live Controlled)"]
        PortAgg["PortfolioAggregator & NAV History (USD / VND, Real vs Demo)"]
        Adapters["BrokerExecutionAdapters (MT5/Exness · Binance · VN-Stock · Paper)"]
    end

    UI --> AI
    UI --> Platform
    AI --> Router
    AI --> PortAgg
    AI --> AlgoRT
    Router --> Adapters
    PortAgg --> Adapters
    Adapters --> Vault
```

### Nguyên tắc Kiến trúc Bắt buộc (Invariants)
1. **Ranh giới Fullstack ↔ AI:** Fullstack sở hữu Local Vault, `BrokerExecutionAdapter`, `ExecutionRouter`, `PortfolioAggregator` và UI. AI & MCP chỉ gọi qua các API nội bộ đã chuẩn hóa — **không bao giờ đọc trực tiếp Local Vault, API Secret hay gọi thẳng SDK đặt lệnh của từng sàn**.
2. **Human-in-the-Loop cho vốn thật:** AI Agent mặc định chỉ được chạy Backtest, Paper Trading và tạo **Proposal (`pending`)**. Mọi lệnh Live bắt buộc đi qua **Server-side Risk Gate** và **xác nhận từ phiên Human** (tuyệt đối không bắn lệnh Live trong dev/test).
3. **Zero Fake Fallback & Grounded AI:** Khi chưa cấu hình LLM, trả `400 LLM_NOT_CONFIGURED` (không tự bịa dữ liệu). Mọi nhận định, đường vẽ và giải thích lệnh phải bám sát `verifiedFacts` / `tradeIndex` từ dữ liệu thực tế.
4. **An toàn Repo & Local Secret:** Không commit `.env`; mọi mật khẩu/API key lưu mã hóa cục bộ trên máy người dùng; thu hồi phiên/token có hiệu lực ngay trên cả HTTP và WebSocket.

---

## 4. Tiêu chuẩn Benchmark Mục tiêu

### A. Trading Workstation (6 nhóm)
- **Market Data:** Tick-to-Chart `< 50 ms` (crypto WS) / `< 100 ms` (MT5 bridge); chịu tải `1.000–5.000 ticks/s`; `0%` hụt nến sau reconnect.
- **Charting & UI:** `55–60 FPS` với 2–4 pane, `10.000+` nến, 5–10 indicator; cold load `< 1.5s`; đổi symbol `< 200–500 ms`; treo 8–24h RAM tăng `< 20%`.
- **Script Engine (Pine):** Incremental update `< 1–5 ms`; Parity sai số `= 0` (`< 1e-6`); timeout chống vòng lặp vô hạn.
- **Order Execution & Risk:** Order-to-Ack `< 100 ms`; `0` đúp lệnh (persistent `clientOrderId`); sync trạng thái `< 200 ms`; reject do lỗi hệ thống `< 0.1%`.
- **Reliability & Resilience:** Uptime `≥ 99.9%`; auto-reconnect `< 3–5s`; cô lập lỗi giữa các provider (MT5 offline không ảnh hưởng Binance/VN-stock).
- **Security & AI:** `0` leak secret; AI TTFT `< 1.5s`; `100%` mốc giá trích dẫn khớp dữ liệu chart thực.

### B. Kết nối Tài khoản Bên thứ ba (6 nhóm)
- **Auth & Credentials:** `100%` mã hóa at-rest (DPAPI/Keychain + AES-256-GCM); từ chối API key có quyền `Withdraw`.
- **Account & State Sync:** Đồng bộ số dư/vị thế/lệnh `< 200–500 ms` (kể cả khi thao tác ngoài app); `0%` phantom position; PnL/swap/commission khớp `100%`.
- **Multi-Account & Concurrency:** Đổi tài khoản `< 500 ms`, không lẫn dữ liệu; chạy song song nhiều tài khoản có cô lập lỗi.
- **Broker Abstraction:** Chuẩn hóa hậu tố/alias symbol (`.pro`, `m`, `GOLD`), Hedging/Netting, Cross/Isolated, Pre-trade validation.
- **Rate Limits & Resilience:** `0` lần ban IP / `HTTP 429` trong sử dụng thường; timeout tự đối soát theo `clientOrderId` thay vì retry mù.
- **Demo/Live & Audit Trail:** Phân tách trực quan & chặn cứng ở server giữa Demo/Paper và Real; Audit Log đầy đủ mọi request/response.

---

## 5. Lộ trình Triển khai 4 Giai đoạn (2 Track song song)

| Giai đoạn | Track Fullstack (`FS-*` & `TRD-*`) | Track AI Engineer (`MCP-*` & `ENG-*`) |
| :---: | --- | --- |
| **GĐ 1 — An toàn Tiền thật & Bảo mật Local (P0)** | Vá P0 đặt lệnh (`TRD-01`, `TRD-02`: persistent `requestId`, Demo/Real Guard, chống Paper↔Live race, `check_origin`), xây **Local Encrypted Vault** (`FS-01`, `FS-02`). | Nối **Live Proposal Executor** có kiểm soát (`MCP-01`), thêm `.gitattributes` sửa lỗi Windows CRLF OpenMobius (`ISS-09`). |
| **GĐ 2 — Đa Sàn & Giao diện AI (P1)** | `BrokerExecutionAdapter` cho MT5 + Binance + Paper (`FS-04`, `FS-05`), gỡ `_mt5_lock` toàn cục & bão request 429 (`ISS-06..08`), sửa Partial TP & Multi-Timezone DST (`TRD-04`, `TRD-05`). | Mở rộng 5 MCP tools thực chiến (`MCP-02`: symbol spec, daily stats, economic calendar, orderflow, journal), đưa **LLM Config + Chat SSE + Pine Auto-Fix** lên UI (`UI-01`), Real E2E test MCP↔FastAPI (`MCP-05`). |
| **GĐ 3 — Trung tâm Tài sản & AI Xây Chiến thuật (P1)** | `PortfolioAggregator` + NAV History + Cross-Provider Exposure + **Portfolio Dashboard UI** (`FS-08..10`), Unified Risk Engine (`TRD-03`: Kill-Switch, Auto-Sizing, News Blackout). | **Strategy Co-Design & Q&A Engine** (`ENG-01..07`): `ask_user_clarification`, `StrategySpec → Pine v6`, Versioning `v1/v2/v3`, IS/OOS + Walk-Forward chống overfit, Grounded Trade Q&A. |
| **GĐ 4 — Chạy Thuật toán Tự động & Scale (P2)** | `AlgoRuntime` cô lập + Connection Manager UI + Session Hygiene (`FS-03`, `FS-06`, `FS-11`, `FS-12`). | Pine-to-Paper Forward-Test Runner (`ENG-08`), Async Backtest Job Queue & Streamable HTTP MCP (`MCP-03`, `MCP-04`), Proposal Preview lên Chart (`UI-02`). |

---

## 6. Quy ước Thực thi Tuần tự (Workflow)

- Mọi thay đổi tính năng tuân thủ **Contract-First** (cập nhật contract trước khi code).
- Xử lý backlog tuần tự theo từng issue: **Đọc Invariants & Notes → Sửa tối thiểu đúng phạm vi → Viết test tái hiện + chạy regression suite → Ghi nhận kết quả** trước khi sang issue kế tiếp.
- Mọi kiểm thử tự động chỉ chạy trên `paper_broker` hoặc `fake_broker`, không bao giờ chạm tài khoản MT5 Live.
