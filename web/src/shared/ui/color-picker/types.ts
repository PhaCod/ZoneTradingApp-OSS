import type { Loadable } from '../types.ts';

export interface ColorPickerProps extends Loadable {
  className?: string;
  popoverClassName?: string;

  label: string;
  value: string;

  onChange: (value: string) => void;

  isDisabled?: boolean;
  labelHidden?: boolean;

  /** Hiển thị bảng màu đề cử. Default: true */
  showPalette?: boolean;

  /** Hiển thị công cụ lấy màu từ màn hình. Default: true */
  showEyeDropper?: boolean;

  /** Hiển thị các màu đã sử dụng gần đây. Default: true */
  showRecentColors?: boolean;

  /** Bảng màu tùy chỉnh. */
  palette?: readonly string[];

  /** Số lượng màu gần đây tối đa. Default: 10 */
  recentColorsLimit?: number;
}
