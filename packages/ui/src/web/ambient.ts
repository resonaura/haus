/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Eight small paints per second, no pixel readback, decoder duplication or idle animation loop. */
export function observeAmbientVideo(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  poster?: string,
  reducedMotion = false,
) {
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!context) return () => undefined;
  const image = new Image();
  let disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    frame: number | undefined;
  let lastTime = -1,
    posterPainted = false;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    if (frame !== undefined) video.cancelVideoFrameCallback?.(frame);
    frame = undefined;
  };
  const paint = () => {
    cancel();
    if (disposed || document.visibilityState !== 'visible') return;
    const ready = video.readyState >= 2;
    const source = ready ? video : image.complete && image.naturalWidth ? image : undefined;
    if (source && (ready ? lastTime !== video.currentTime : !posterPainted)) {
      try {
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        lastTime = ready ? video.currentTime : -1;
        posterPainted = !ready;
      } catch (error) {
        // A changing decoder can briefly invalidate its frame; the next media event retries it.
        if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
      }
    }
    if (!ready || video.paused || video.ended) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(paint);
        else paint();
      },
      reducedMotion ? 1000 : 125,
    );
  };
  image.onload = paint;
  if (poster) image.src = poster;
  const events = ['loadeddata', 'playing', 'pause', 'seeked', 'emptied'] as const;
  events.forEach((event) => video.addEventListener(event, paint));
  document.addEventListener('visibilitychange', paint);
  paint();
  return () => {
    disposed = true;
    cancel();
    image.onload = null;
    image.src = '';
    events.forEach((event) => video.removeEventListener(event, paint));
    document.removeEventListener('visibilitychange', paint);
  };
}
