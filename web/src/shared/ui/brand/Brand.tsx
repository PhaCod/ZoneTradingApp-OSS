import { useTheme } from '../../theme/useTheme.ts';
import type { Theme } from '../../theme/theme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import styles from './Brand.module.css';

export function Brand({
  size = 'compact',
  showName = true,
  theme,
  skeleton,
}: {
  size?: 'compact' | 'hero';
  showName?: boolean;
  theme?: Theme;
  skeleton?: boolean;
}) {
  const { theme: applicationTheme } = useTheme();
  const resolved = theme ?? applicationTheme;
  if (skeleton) {
    return (
      <SkeletonBlock
        width={size === 'hero' ? 180 : 130}
        height={size === 'hero' ? 180 : 42}
      />
    );
  }

  return (
    <span
      className={styles.brand}
      data-size={size}
    >
      <img
        src={
          resolved === 'dark'
            ? '/branding/zonet-logo-white.svg'
            : '/branding/zonet-logo.png'
        }
        alt="ZoneT logo"
        width={1254}
        height={1254}
      />
      {showName && <span>ZoneTrading</span>}
    </span>
  );
}
