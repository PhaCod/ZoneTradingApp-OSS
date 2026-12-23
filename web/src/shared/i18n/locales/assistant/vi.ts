export const assistantVi = {
  assistantTradingTab: 'ZoneTrading AI',
  assistantPersonalTab: 'AI cá nhân',
  assistantModes: 'Chế độ AI',
  assistantProviderContextLimit:
    'Dữ liệu workspace vượt giới hạn token hiện tại của nhà cung cấp. Thu hẹp vùng nến đang xem, giảm số chart hoặc dùng tài khoản API có giới hạn cao hơn. Yêu cầu không được tự động gửi lại.',
  assistantContextLimit:
    'Workspace vượt giới hạn dữ liệu đầu vào AI. Giảm dữ liệu hoặc nhờ quản trị viên tăng giới hạn trên server.',
  assistantTradingNotConfigured:
    'ZoneTrading AI chưa sẵn sàng. Dùng AI cá nhân hoặc kiểm tra server.',
  assistantHistoryUnavailable: 'Yêu cầu trước chưa có phản hồi hoàn chỉnh.',
  assistantTradingBusy: 'Đang có yêu cầu khác chạy. Dừng yêu cầu đó hoặc chờ một chút.',
  assistantTradingConfigError:
    'Cấu hình AI trên server cần được kiểm tra. AI cá nhân vẫn hoạt động.',
  assistantNewConversation: 'Hội thoại mới',
  assistantHistory: 'Lịch sử hội thoại',
  assistantNoHistory: 'Các hội thoại gần đây được giữ tại đây trong phiên trang này.',
  assistantSources: 'Nguồn kiến thức',
  assistantCopy: 'Sao chép phản hồi',
  assistantCopied: 'Đã sao chép',
  assistantRegenerate: 'Tạo lại phản hồi',
  assistantTitle: 'Zone AI',
  assistantConnection: 'Kết nối AI',
  assistantProvider: 'Nhà cung cấp',
  assistantKeyPlaceholder: 'Nhập API key của bạn',
  assistantApiKey: 'Khóa API',
  assistantModel: 'Model ID',
  assistantModelPlaceholder: 'Nhập model ID hoặc tải danh sách model',
  assistantAvailableModels: 'Model khả dụng',
  assistantLoadModels: 'Tải model',
  assistantLoadingModels: 'Đang tải…',
  assistantKeyPrivacy:
    'Key chỉ giữ trong phiên trang này. Core chuyển tiếp yêu cầu đến nhà cung cấp đã chọn và không lưu key.',
  assistantRequestFailed: 'Yêu cầu AI thất bại. Kiểm tra kết nối rồi thử lại.',
  assistantNeedConnection: 'Nhập API key và model trước khi gửi.',
  assistantInvalidResponse:
    'Model trả về đề xuất chưa được hỗ trợ. Thử yêu cầu rõ hơn hoặc đổi model.',
  assistantThinking: 'Đang phân tích yêu cầu…',
  assistantCompiling: 'Đang kiểm tra Pine bằng Worker…',
  assistantRepairing: 'Đang sửa Pine theo lỗi biên dịch',
  assistantContextChanged:
    'Chart đang chọn đã thay đổi. Hãy hỏi lại trên chart này trước khi áp dụng.',
  assistantCodeChanged:
    'Code đã thay đổi sau yêu cầu này. Sao chép đề xuất hoặc hỏi lại để tránh ghi đè phần vừa sửa.',
  assistantDrawingChanged:
    'Drawing đích đã thay đổi hoặc đang khóa. Hãy hỏi lại với chart hiện tại.',
  assistantInvalidDrawing: 'Đề xuất drawing thiếu tọa độ thời gian/giá hợp lệ.',
  assistantInvalidAnchor:
    'Điểm AI chọn không khớp vùng giá/thời gian của nến. Hãy hỏi lại để vẽ theo dữ liệu chart.',
  assistantDrawingProposal: 'Drawing trên chart',
  assistantApplyDrawings: 'Áp dụng drawing',
  assistantApplied: 'Đã áp dụng',
  assistantUndo: 'Hoàn tác drawing',
  assistantCompileFailed: 'Cần sửa lỗi',
  assistantViewCode: 'Xem mã Pine',
  assistantUseCode: 'Đưa vào editor',
  assistantRepair: 'Sửa bằng AI',
  assistantAnalyze: 'Phân tích đa khung trong workspace',
  assistantMarkLevels: 'Đánh dấu hỗ trợ và kháng cự',
  assistantWritePine: 'Tạo một chỉ báo Pine',
  assistantFixPine: 'Sửa script Pine này và các lỗi biên dịch',
  assistantClose: 'Đóng trợ lý AI',
  assistantContextHint: 'Ngữ cảnh chart',
  assistantConversation: 'Hội thoại AI',
  assistantWelcome: 'Phát triển ý tưởng trên chart.',
  assistantPrompt: 'Nhắn AI',
  assistantPromptPlaceholder: 'Hỏi về chart, vẽ một vùng hoặc mô tả chỉ báo bạn muốn…',
  assistantStop: 'Dừng yêu cầu AI',
  assistantSend: 'Gửi tin nhắn',
  assistantConnectTitle: 'Kết nối AI của bạn',
  assistantAutoModels: 'Tự tải danh sách model sau khi nhập key.',
  assistantModelsNeedKey: 'Nhập key để xem các model khả dụng.',
  assistantChooseModel: 'Chọn model',
  assistantSearchModels: 'Tìm model',
  assistantNoModels: 'Không có model chat phù hợp. Thử tìm lại hoặc nhập ID thủ công.',
  assistantManualModel: 'Nâng cao · Nhập model ID',
  assistantModelsTruncated:
    'Danh sách nhà cung cấp đã đạt giới hạn. Có thể nhập model ID khác bên dưới.',
  assistantWorkspaceContext: 'Ngữ cảnh workspace',
  assistantProviderUnavailable:
    'Dịch vụ AI hoặc model đang tạm thời không sẵn sàng. Thử lại sau hoặc chọn model khác. Phản hồi này không có nghĩa API key của bạn bị sai.',
  assistantModelsTimedOut:
    'Tải danh sách model quá thời gian chờ. Kiểm tra kết nối từ Core tới nhà cung cấp hoặc tunnel rồi tải lại danh sách. Chưa gửi yêu cầu phân tích AI.',
  assistantTimedOut:
    'Nhà cung cấp AI hoặc gateway phản hồi quá lâu. Chưa áp dụng thay đổi nào. Thử lại sau, chọn model khác hoặc gửi yêu cầu phân tích gọn hơn.',
  assistantQuotaExceeded:
    'API đã hết credit hoặc chạm hạn mức chi tiêu. Kiểm tra billing API và giới hạn project. Đổi model có thể không giải quyết được lỗi này.',
  assistantRateLimited:
    'Nhà cung cấp đang giới hạn tốc độ gọi API. Chờ một lúc rồi thử lại. Nếu vẫn lỗi, kiểm tra hạn mức sử dụng bên nhà cung cấp.',
  assistantRetryAfter: 'Thử lại sau',
  assistantKeyRejected: 'API key bị từ chối. Kiểm tra lại key và project tương ứng.',
  assistantAccessDenied:
    'Quyền truy cập bị từ chối. Kiểm tra quyền của key, cài đặt project và giới hạn khu vực.',
  assistantModelUnavailable:
    'Key không truy cập được model này. Model đã được ẩn khỏi danh sách; hãy chọn model khác.',
  assistantProviderRejected:
    'Nhà cung cấp từ chối yêu cầu. Kiểm tra model tương thích và cài đặt API.',
  assistantMoreModels: 'Tải thêm model',
  assistantModelAccessHint:
    'Đã lọc model tương thích chat. Danh sách không xác nhận credit hay quota gọi AI. App không tự gọi thử có tính phí.',
  assistantVerifiedOnly: 'Chỉ model đã dùng thành công',
  assistantModelVerified: 'Đã dùng thành công',
  assistantNoVerifiedModels:
    'Chưa có model trả lời thành công trong phiên trang này. Tắt bộ lọc để chọn model chat.',
  assistantClearAiDrawings: 'Xóa drawing do AI vẽ',
  assistantTooManyDrawings:
    'Đề xuất có quá nhiều drawing. Hãy yêu cầu chỉ các mức giá quan trọng nhất.',
  assistantDrawingsScreened:
    'Một số drawing đề xuất đã bị loại vì dữ liệu chart không hỗ trợ.',
  assistantPineChecking: 'Đang kiểm tra…',
  assistantPineValidated:
    'Đã biên dịch và chạy thử trên nến của chart này trong Pine Worker.',
  assistantPineCompileOnly:
    'Đã biên dịch trong Pine Worker; chưa có nến chart để chạy thử.',
  assistantPineEmptyOutput:
    'Lần chạy thử không vẽ gì trên số nến đã lấy; chu kỳ dài hoặc tín hiệu hiếm có thể cần thêm lịch sử.',
  assistantPineAutoFixed: 'Đã tự động sửa trước khi kiểm tra:',
  assistantPineRepaired: 'Đạt sau {count} lần AI tự sửa.',
  assistantPineRepairsExhausted:
    'Vẫn lỗi sau {count} lần AI tự sửa; giới hạn là hai lần.',
  assistantPineNotApplicable:
    'Script chưa qua kiểm tra thì không thể thêm vào chart. Hãy dùng Sửa bằng AI hoặc tự chỉnh.',
};
