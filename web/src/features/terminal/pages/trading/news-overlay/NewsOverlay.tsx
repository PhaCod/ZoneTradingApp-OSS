import { X } from 'lucide-react';
import type { CSSProperties, Dispatch, RefObject, SetStateAction } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import type { NewsOverlayConfig } from '../constants.ts';
import { NewsOverlaySettings } from '../news-overlay-settings/NewsOverlaySettings.tsx';
import type { NewsMarker, NewsPopupState } from '../useNewsOverlay.ts';
import './news-overlay.css';

interface NewsOverlayProps {
  newsMarkers?: NewsMarker[];
  newsConfig: NewsOverlayConfig;
  setNewsConfig: Dispatch<SetStateAction<NewsOverlayConfig>>;
  showNewsConfigDialog: boolean;
  setShowNewsConfigDialog: Dispatch<SetStateAction<boolean>>;
  newsPopup: NewsPopupState | null;
  setNewsPopup: Dispatch<SetStateAction<NewsPopupState | null>>;
  isDark?: boolean;
  pipDigits?: number;
  containerRef: RefObject<HTMLDivElement | null>;
}

export function NewsOverlay({
  newsMarkers = [],
  newsConfig,
  setNewsConfig,
  showNewsConfigDialog,
  setShowNewsConfigDialog,
  newsPopup,
  setNewsPopup,
  containerRef,
}: NewsOverlayProps) {
  const text = useTerminalText();
  const impactColor = (impact: string) =>
    impact === 'high'
      ? newsConfig.lineColor
      : impact === 'medium'
        ? newsConfig.mediumColor
        : newsConfig.lowColor;

  return (
    <>
      {newsMarkers.length > 0 && (
        <div className="news-markers">
          {newsMarkers.map((marker) => (
            <Tooltip
              key={marker.key}
              content={`${marker.event.event} · ${marker.event.currency} · ${new Date(
                marker.event.time,
              ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
            >
              <ControlButton
                className="news-marker"
                aria-label={`${marker.event.event} (${marker.event.currency})`}
                style={
                  {
                    left: marker.x,
                    '--news-impact': marker.color,
                  } as CSSProperties
                }
                onClick={(event) => {
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const host = containerRef.current?.getBoundingClientRect();
                  setNewsPopup({
                    event: marker.event,
                    x: rect.left - (host?.left ?? 0) + rect.width / 2,
                    y: rect.top - (host?.top ?? 0) - 8,
                  });
                }}
              >
                <span
                  className="news-marker__dot"
                  aria-hidden="true"
                />
                {marker.event.currency.slice(0, 3)}
              </ControlButton>
            </Tooltip>
          ))}
        </div>
      )}
      {newsPopup && (
        <div
          className="news-event-popup"
          style={
            {
              left: Math.min(
                Math.max(newsPopup.x - 140, 8),
                (containerRef.current?.clientWidth || 400) - 288,
              ),
              top: Math.max(newsPopup.y - 200, 8),
              '--news-impact': impactColor(newsPopup.event.impact),
            } as CSSProperties
          }
          onClick={(e) => e.stopPropagation()}
        >
          <div className="news-event-popup__accent" />
          <div className="news-event-popup__body">
            <div className="news-event-popup__header">
              <h4 className="news-event-popup__title">{newsPopup.event.event}</h4>
              <ControlButton
                type="button"
                aria-label={text('Close')}
                onClick={() => setNewsPopup(null)}
                className="news-event-popup__close"
              >
                <X aria-hidden="true" />
              </ControlButton>
            </div>
            <p className="news-event-popup__time">
              {new Date(newsPopup.event.time).toLocaleDateString('en-US', {
                day: 'numeric',
                month: 'short',
                year: '2-digit',
              })}{' '}
              {new Date(newsPopup.event.time).toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </p>
            <dl className="news-event-popup__values">
              <div>
                <dt>
                  <TerminalText label={'Actual'} />
                </dt>
                <dd className="news-event-popup__actual">
                  {newsPopup.event.actual || '—'}
                </dd>
              </div>
              <div>
                <dt>
                  <TerminalText label={'Forecast'} />
                </dt>
                <dd>{newsPopup.event.forecast || '—'}</dd>
              </div>
              <div>
                <dt>
                  <TerminalText label={'Previous'} />
                </dt>
                <dd className="news-event-popup__muted">
                  {newsPopup.event.previous || '—'}
                </dd>
              </div>
            </dl>
            <div className="news-event-popup__meta">
              <span className="news-event-popup__impact">
                {newsPopup.event.impact.toUpperCase()}
              </span>
              <span>{newsPopup.event.currency}</span>
              <span className="news-event-popup__separator">|</span>
              <span>{newsPopup.event.country}</span>
            </div>
          </div>
        </div>
      )}

      {showNewsConfigDialog && (
        <NewsOverlaySettings
          config={newsConfig}
          onChange={setNewsConfig}
          onClose={() => setShowNewsConfigDialog(false)}
        />
      )}
    </>
  );
}
