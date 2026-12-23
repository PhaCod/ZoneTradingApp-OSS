import type { GuideMascotMood } from '../../../../../../shared/ui/index.ts';
import type { TabId } from '../settings.ts';

type Copy = { en: string; vi: string };

export type SettingsSectionGuide = {
  /** `guide` id of the Section it explains (`data-guide`). */
  guide: string;
  title: Copy;
  body: Copy;
  mood: GuideMascotMood;
};

export type SettingsTabGuide = {
  body: Copy;
  mood: GuideMascotMood;
  sections: readonly SettingsSectionGuide[];
};

/** What each Chart settings tab and section is for (the tab's guide). */
export const SETTINGS_GUIDE: Record<TabId, SettingsTabGuide> = {
  chart: {
    mood: 'wave',
    body: {
      en: 'How candles and line charts are drawn. These colors apply to every chart and symbol, previews included.',
      vi: 'Cách vẽ nến và biểu đồ đường. Các màu ở đây áp dụng cho mọi chart và mọi mã, kể cả bản xem trước.',
    },
    sections: [
      {
        guide: 'candles',
        mood: 'point',
        title: { en: 'Candles', vi: 'Nến' },
        body: {
          en: 'Body, wick and border colors for rising (Up) and falling (Down) candles. Turn wicks or borders off for a cleaner look; Reset tab restores the theme colors.',
          vi: 'Màu thân, râu và viền cho nến tăng (Up) và nến giảm (Down). Tắt râu hoặc viền để nhìn gọn hơn; "Đặt lại thẻ" trả về màu theo giao diện.',
        },
      },
      {
        guide: 'line',
        mood: 'wink',
        title: { en: 'Line chart', vi: 'Biểu đồ đường' },
        body: {
          en: 'Color and thickness of the line when the chart type is Line.',
          vi: 'Màu và độ dày của đường khi kiểu biểu đồ là Đường (Line).',
        },
      },
    ],
  },
  timeframes: {
    mood: 'point',
    body: {
      en: 'Tick the intervals you want on the toolbar. The menus always include the interval in use, and keyboard aliases still work for every timeframe.',
      vi: 'Tích các khung thời gian muốn hiện trên thanh công cụ. Menu luôn có khung đang dùng, và phím tắt vẫn chọn được mọi khung thời gian.',
    },
    sections: [],
  },
  canvas: {
    mood: 'wave',
    body: {
      en: 'Background, grid, volume and the information written on the chart.',
      vi: 'Nền, lưới, khối lượng và các thông tin hiển thị trên biểu đồ.',
    },
    sections: [
      {
        guide: 'background',
        mood: 'point',
        title: { en: 'Background & scales', vi: 'Nền và thang đo' },
        body: {
          en: 'The chart background and the color of the price and time scale text.',
          vi: 'Màu nền biểu đồ và màu chữ trên thang giá, thang thời gian.',
        },
      },
      {
        guide: 'elements',
        mood: 'curious',
        title: { en: 'Chart elements', vi: 'Thành phần biểu đồ' },
        body: {
          en: 'Grid lines, the volume histogram under the candles and a large symbol watermark behind them.',
          vi: 'Lưới, cột khối lượng dưới nến và hình mờ tên mã lớn phía sau nến.',
        },
      },
      {
        guide: 'info',
        mood: 'proud',
        title: { en: 'Chart information', vi: 'Thông tin biểu đồ' },
        body: {
          en: "Text in the chart's top-left corner: symbol and timeframe, the OHLC values of the candle under the cursor and the live Bid / Ask / spread.",
          vi: 'Chữ ở góc trên trái biểu đồ: mã và khung thời gian, giá OHLC của nến dưới con trỏ và Bid / Ask / spread trực tiếp.',
        },
      },
    ],
  },
  price: {
    mood: 'wave',
    body: {
      en: "The current price line, its label on the price scale and the countdown to the candle's close.",
      vi: 'Đường giá hiện tại, nhãn giá trên thang giá và đồng hồ đếm ngược tới lúc đóng nến.',
    },
    sections: [
      {
        guide: 'offset',
        mood: 'thinking',
        title: { en: 'Symbol price adjustment', vi: 'Điều chỉnh giá theo mã' },
        body: {
          en: "Shifts this symbol's prices by a fixed amount, for example to line a CFD up with another feed. It applies to the selected symbol, live and in replay.",
          vi: 'Cộng/trừ một khoảng cố định vào giá của mã này, ví dụ để khớp CFD với nguồn giá khác. Chỉ áp dụng cho mã đang chọn, cả khi xem trực tiếp lẫn replay.',
        },
      },
      {
        guide: 'current',
        mood: 'focused',
        title: { en: 'Current price', vi: 'Giá hiện tại' },
        body: {
          en: 'Decimals on the price scale, the current price line (color, width, style), its label and the candle countdown, with the spacing around them.',
          vi: 'Số chữ số thập phân trên thang giá, đường giá hiện tại (màu, độ dày, kiểu), nhãn giá và đồng hồ đếm ngược, cùng khoảng cách xung quanh chúng.',
        },
      },
      {
        guide: 'quote',
        mood: 'wink',
        title: { en: 'Bid / Ask lines', vi: 'Đường Bid / Ask' },
        body: {
          en: 'Bid and Ask lines and their color and style. Whether they show is remembered per chart.',
          vi: 'Đường Bid và Ask cùng màu và kiểu của chúng. Việc bật/tắt được nhớ riêng cho từng chart.',
        },
      },
    ],
  },
  crosshair: {
    mood: 'wave',
    body: {
      en: 'The mouse pointer and the guides that follow it on the chart.',
      vi: 'Con trỏ chuột và các đường dóng đi theo nó trên biểu đồ.',
    },
    sections: [
      {
        guide: 'pointer',
        mood: 'point',
        title: { en: 'Pointer', vi: 'Con trỏ' },
        body: {
          en: 'Color of the pointer over the chart.',
          vi: 'Màu con trỏ trên biểu đồ.',
        },
      },
      {
        guide: 'guides',
        mood: 'focused',
        title: { en: 'Cursor guides', vi: 'Đường dóng' },
        body: {
          en: 'The vertical and horizontal crosshair lines and their colors.',
          vi: 'Đường dóng dọc, ngang của con trỏ và màu của chúng.',
        },
      },
      {
        guide: 'time-label',
        mood: 'curious',
        title: { en: 'Time label', vi: 'Nhãn thời gian' },
        body: {
          en: 'The time bubble on the bottom scale: background, text color, size and its distance from the bottom.',
          vi: 'Ô thời gian trên thang dưới: màu nền, màu chữ, cỡ chữ và khoảng cách tới mép dưới.',
        },
      },
    ],
  },
  trading: {
    mood: 'wave',
    body: {
      en: 'How positions, orders and account rules are drawn on the chart. These settings only change what you see; trading happens from the order panels.',
      vi: 'Cách vẽ vị thế, lệnh chờ và quy tắc tài khoản trên biểu đồ. Các cài đặt này chỉ đổi phần hiển thị; giao dịch vẫn thực hiện ở bảng đặt lệnh.',
    },
    sections: [
      {
        guide: 'positions',
        mood: 'focused',
        title: { en: 'Positions & orders', vi: 'Vị thế và lệnh' },
        body: {
          en: 'Entry, TP and SL lines of open positions and pending orders (drag a line to edit its level), with colors for long, short, pending, take profit and stop loss.',
          vi: 'Đường Entry, TP, SL của vị thế đang mở và lệnh chờ (kéo đường để sửa mức giá), cùng màu cho lệnh mua, bán, lệnh chờ, chốt lời và cắt lỗ.',
        },
      },
      {
        guide: 'levels',
        mood: 'thinking',
        title: { en: 'Account levels', vi: 'Mức tài khoản' },
        body: {
          en: "Lines for the account's challenge rules: daily loss limit, max drawdown and profit target.",
          vi: 'Các đường cho quy tắc thử thách của tài khoản: giới hạn lỗ ngày, sụt giảm tối đa và mục tiêu lợi nhuận.',
        },
      },
      {
        guide: 'challenge',
        mood: 'proud',
        title: { en: 'Challenge rules', vi: 'Quy tắc thử thách' },
        body: {
          en: 'The rules those levels are drawn from for this account.',
          vi: 'Bộ quy tắc của tài khoản này dùng để vẽ các mức trên.',
        },
      },
    ],
  },
  drawings: {
    mood: 'wave',
    body: {
      en: 'The drawing toolbar and the default look of the Measure tool.',
      vi: 'Thanh công cụ vẽ và giao diện mặc định của công cụ Đo.',
    },
    sections: [
      {
        guide: 'toolbar',
        mood: 'point',
        title: { en: 'Drawing toolbar', vi: 'Thanh công cụ vẽ' },
        body: {
          en: 'Dock the toolbar to the chart or let it float, and group similar tools into dropdowns to save space.',
          vi: 'Gắn thanh công cụ vào chart hoặc để nổi, và gom các công cụ giống nhau vào menu thả xuống cho gọn.',
        },
      },
      {
        guide: 'measure',
        mood: 'focused',
        title: { en: 'Measure defaults', vi: 'Mặc định công cụ Đo' },
        body: {
          en: 'Line, background, guide and arrow colors for new Measure drawings.',
          vi: 'Màu đường, nền, đường dóng và mũi tên cho các bản đo mới.',
        },
      },
    ],
  },
  events: {
    mood: 'wave',
    body: {
      en: 'Trading sessions and economic news on the chart.',
      vi: 'Phiên giao dịch và tin kinh tế trên biểu đồ.',
    },
    sections: [
      {
        guide: 'sessions',
        mood: 'point',
        title: { en: 'Sessions', vi: 'Phiên' },
        body: {
          en: 'Session breaks separate consecutive trading days on intraday charts (color, width, style); highlighting shades the Asia, London and New York sessions.',
          vi: 'Vạch ngăn phiên tách các ngày giao dịch trên khung trong ngày (màu, độ dày, kiểu); tô màu phiên làm nổi phiên Á, London và New York.',
        },
      },
      {
        guide: 'news',
        mood: 'curious',
        title: { en: 'Economic events', vi: 'Sự kiện kinh tế' },
        body: {
          en: 'Marks economic news on the chart; open the news overlay settings to choose what is shown.',
          vi: 'Đánh dấu tin kinh tế trên biểu đồ; mở cài đặt lớp tin tức để chọn tin muốn hiện.',
        },
      },
    ],
  },
  time: {
    mood: 'wave',
    body: {
      en: 'Time zone and time scale for every chart in your workspace.',
      vi: 'Múi giờ và thang thời gian cho mọi chart trong không gian làm việc.',
    },
    sections: [
      {
        guide: 'chart-time',
        mood: 'thinking',
        title: { en: 'Chart time', vi: 'Giờ biểu đồ' },
        body: {
          en: 'The time zone of the time scale and crosshair labels; the exchange time is shown for reference.',
          vi: 'Múi giờ của thang thời gian và nhãn con trỏ; giờ sàn được hiện để tham khảo.',
        },
      },
      {
        guide: 'time-scale',
        mood: 'excited',
        title: { en: 'Time scale', vi: 'Thang thời gian' },
        body: {
          en: 'Extends the time scale past the latest candle so you can draw into the future.',
          vi: 'Kéo dài thang thời gian qua nến mới nhất để bạn vẽ sang tương lai.',
        },
      },
    ],
  },
  shortcuts: {
    mood: 'excited',
    body: {
      en: 'Keyboard shortcuts for chart actions, drawing tools and replay. Record a new key combination for any action; Reset tab restores the defaults.',
      vi: 'Phím tắt cho thao tác biểu đồ, công cụ vẽ và replay. Ghi tổ hợp phím mới cho bất kỳ thao tác nào; "Đặt lại thẻ" trả về mặc định.',
    },
    sections: [],
  },
  design: {
    mood: 'proud',
    body: {
      en: 'Corner radius and text size of the whole interface for every ZoneTrading user. Only accounts with design access see this tab.',
      vi: 'Độ bo góc và cỡ chữ của toàn bộ giao diện cho mọi người dùng ZoneTrading. Chỉ tài khoản có quyền thiết kế mới thấy thẻ này.',
    },
    sections: [],
  },
};
