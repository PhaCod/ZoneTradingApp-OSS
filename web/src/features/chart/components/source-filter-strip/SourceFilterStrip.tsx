import { ChevronLeft, ChevronRight, CircleDollarSign } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { Button } from '../../../../shared/ui/index.ts';
import type { MarketSourceOption } from '../../../market-data/source.ts';
import './source-filter-strip.css';

export function SourceIcon({ logoUrl, size }: { logoUrl?: string; size: number }) {
  return logoUrl ? (
    <img
      src={logoUrl}
      className="rounded-full object-cover"
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      alt=""
    />
  ) : (
    <CircleDollarSign
      size={size}
      aria-hidden="true"
    />
  );
}

/** One-row data-source filter; overflow scrolls with hidden bars and arrow buttons. */
export function SourceFilterStrip({
  options,
  value,
  onChange,
}: {
  options: readonly MarketSourceOption[];
  value: string;
  onChange: (source: string) => void;
}) {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    const max = track.scrollWidth - track.clientWidth;
    setEdges({ start: track.scrollLeft > 1, end: track.scrollLeft < max - 1 });
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);

    return () => observer.disconnect();
  }, [measure, options.length]);

  const scroll = (direction: -1 | 1) => {
    const track = trackRef.current;
    track?.scrollBy({
      left: direction * Math.max(120, track.clientWidth * 0.6),
      behavior: 'smooth',
    });
  };

  const choices = [
    { id: '', label: t('allMarketSources'), logoUrl: undefined, icon: false },
    ...options.map((source) => ({ ...source, icon: true })),
  ];

  return (
    <div
      className="source-filter-strip"
      data-start={edges.start || undefined}
      data-end={edges.end || undefined}
    >
      {edges.start && (
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={t('scrollLeft')}
          className="source-filter-strip__arrow source-filter-strip__arrow--start"
          onPress={() => scroll(-1)}
        >
          <ChevronLeft size={13} />
        </Button>
      )}
      <div
        ref={trackRef}
        className="source-filter-strip__track"
        role="group"
        aria-label={t('filterMarketSource')}
        onScroll={measure}
      >
        {choices.map((choice) => (
          <Button
            key={choice.id || 'all'}
            size="sm"
            variant={value === choice.id ? 'secondary' : 'ghost'}
            aria-pressed={value === choice.id}
            className="source-filter-strip__chip"
            onPress={() => onChange(choice.id)}
          >
            {choice.icon && (
              <SourceIcon
                logoUrl={choice.logoUrl}
                size={14}
              />
            )}
            {choice.label}
          </Button>
        ))}
      </div>
      {edges.end && (
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={t('scrollRight')}
          className="source-filter-strip__arrow source-filter-strip__arrow--end"
          onPress={() => scroll(1)}
        >
          <ChevronRight size={13} />
        </Button>
      )}
    </div>
  );
}
