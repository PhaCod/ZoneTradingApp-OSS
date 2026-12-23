import { useEffect, useState } from 'react';

/** Also closes the last candle when a quiet market stops sending ticks. */
export function useStudyClock(enabled = true) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);

    return () => window.clearInterval(timer);
  }, [enabled]);

  return now;
}
