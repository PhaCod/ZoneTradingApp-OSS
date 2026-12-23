// Lightweight Charts 4.2 disables fancy-canvas's device-pixel ResizeObserver.
// Its fallback samples getClientRects only when CSS size/DPR changes. At mount,
// before the chart's table is laid out, that can cache the wrong bitmap size;
// moving/settling the canvas without changing CSS dimensions never repairs it.
// Reconcile those bounds after layout/bitmap changes through the binding's own
// invalidation API. Never write canvas.width directly (that would erase it and
// bypass the chart's repaint lifecycle), or perturb chart dimensions.
export * from '../../../../node_modules/fancy-canvas/index.mjs';
import { bindCanvasElementBitmapSizeTo as nativeBind } from '../../../../node_modules/fancy-canvas/index.mjs';

export function bindCanvasElementBitmapSizeTo(
  ...[canvas, target]: Parameters<typeof nativeBind>
): ReturnType<typeof nativeBind> {
  const binding = nativeBind(canvas, target);
  const win = canvas.ownerDocument.defaultView;
  if (!win) {
    return binding;
  }
  let frame = 0;
  let disposed = false;
  const schedule = () => {
    if (disposed || frame) {
      return;
    }
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (
        disposed ||
        !canvas.isConnected ||
        !canvas.clientWidth ||
        !canvas.clientHeight
      ) {
        return;
      }
      // Re-sample getClientRects now the chart's table is actually laid out.
      // Also works with fractional DPR and emulation where devicePixelContent-
      // BoxSize may incorrectly report CSS rather than physical pixels.
      binding.resizeCanvasElement(binding.canvasElementClientSize);
    });
  };
  const resize =
    typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(schedule) : null;
  if (resize) {
    try {
      resize.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      resize.observe(canvas);
    }
  }
  const mutation = new win.MutationObserver(schedule);
  mutation.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
  const dispose = binding.dispose.bind(binding);
  binding.dispose = () => {
    disposed = true;
    resize?.disconnect();
    mutation.disconnect();
    if (frame) {
      win.cancelAnimationFrame(frame);
    }
    dispose();
  };
  schedule();

  return binding;
}
