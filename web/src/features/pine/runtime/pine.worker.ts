import { PineSession } from './session.ts';
import type { PineRequest } from './types.ts';

const session = new PineSession();
self.onmessage = (event: MessageEvent<PineRequest>) => {
  const result = session.execute(event.data);
  self.postMessage({ rid: event.data.rid, ...result });
};
