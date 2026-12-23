import { TIMEFRAMES } from '../../../../shared/types/market.ts';
import { timeframeLabel } from '../../lib/chart-plugins/drawing-tools/extra-tools/settings/volume.settings.ts';

const UNITS_VI: Readonly<Record<string, string>> = {
  second: 'giây',
  minute: 'phút',
  hour: 'giờ',
  day: 'ngày',
  week: 'tuần',
};

/** '15 minutes' → '15 phút' for every resolution choice. */
const timeframesVi = Object.fromEntries(
  TIMEFRAMES.map((timeframe) => {
    const label = timeframeLabel(timeframe);
    const [count, unit = ''] = label.split(' ');

    return [label, `${count} ${UNITS_VI[unit.replace(/s$/, '')] ?? unit}`];
  }),
);

/** Volume lane option labels (extra-tools/settings/volume.settings.ts). */
export const volumeToolsVi: Readonly<Record<string, string>> = {
  ...timeframesVi,
  Inputs: 'Đầu vào',
  'Rows layout': 'Bố cục hàng',
  'Number of rows': 'Số hàng',
  'Ticks per row': 'Số tick mỗi hàng',
  'Row size': 'Kích thước hàng',
  'Rows in the range, or price ticks per row.':
    'Số hàng trong phạm vi, hoặc số tick giá mỗi hàng.',
  Volume: 'Khối lượng',
  'Up/Down': 'Tăng/Giảm',
  Total: 'Tổng',
  Delta: 'Chênh lệch',
  'Value area volume': 'Khối lượng vùng giá trị',
  'Percent of the total volume inside the value area.':
    'Phần trăm tổng khối lượng nằm trong vùng giá trị.',
  Resolution: 'Độ phân giải',
  'Lower-timeframe candles the profile is built from. Timeframes that are not below the chart timeframe or do not divide it evenly use chart candles.':
    'Nến khung thời gian thấp hơn dùng để dựng hồ sơ. Khung không thấp hơn khung biểu đồ hoặc không chia hết cho khung biểu đồ sẽ dùng nến của biểu đồ.',
  Auto: 'Tự động',
  'Chart timeframe': 'Khung thời gian biểu đồ',
  'Extend POC right': 'Kéo dài POC sang phải',
  'Extend VAH/VAL right': 'Kéo dài VAH/VAL sang phải',
  'Volume profile': 'Hồ sơ khối lượng',
  'Show histogram': 'Hiện biểu đồ cột',
  'Up volume': 'Khối lượng tăng',
  'Down volume': 'Khối lượng giảm',
  'Value area up': 'Vùng giá trị tăng',
  'Value area down': 'Vùng giá trị giảm',
  Placement: 'Vị trí',
  Left: 'Trái',
  Right: 'Phải',
  'Width (% of the box)': 'Độ rộng (% của khung)',
  'Show volume values': 'Hiện giá trị khối lượng',
  Lines: 'Đường',
  POC: 'POC',
  'POC price label': 'Nhãn giá POC',
  'Developing POC': 'POC đang hình thành',
  'Value area': 'Vùng giá trị',
  'Highlight the value area rows with the value area colours.':
    'Tô các hàng trong vùng giá trị bằng màu của vùng giá trị.',
  VAH: 'VAH',
  VAL: 'VAL',
  'Developing VA': 'Vùng giá trị đang hình thành',
  Source: 'Nguồn',
  HLC3: 'HLC3',
  close: 'Giá đóng cửa',
  open: 'Giá mở cửa',
  high: 'Giá cao nhất',
  low: 'Giá thấp nhất',
  HL2: 'HL2',
  OHLC4: 'OHLC4',
  Bands: 'Dải',
  'Band #1': 'Dải #1',
  'Band #2': 'Dải #2',
  'Band #3': 'Dải #3',
  'Band #1 multiplier': 'Hệ số dải #1',
  'Band #2 multiplier': 'Hệ số dải #2',
  'Band #3 multiplier': 'Hệ số dải #3',
  'Fill between bands': 'Tô nền giữa các dải',
  'Band fill opacity (%)': 'Độ mờ nền dải (%)',
  Labels: 'Nhãn',
  'Price label': 'Nhãn giá',
};
