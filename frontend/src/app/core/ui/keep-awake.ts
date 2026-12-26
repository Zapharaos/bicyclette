import { DestroyRef, DOCUMENT, inject } from '@angular/core';

/** Keeps the screen on while the calling component lives: nobody touches the device during a ride. */
export function keepAwake(): void {
  const doc = inject(DOCUMENT);
  let lock: WakeLockSentinel | undefined;
  let gone = false;
  // The browser drops the lock whenever the page is hidden, so ask again each time it shows.
  const ask = async () => {
    if (doc.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock?.request('screen');
      if (gone) void lock?.release();
    } catch {
      // Refused (battery saver): the screen sleeps as usual.
    }
  };
  void ask();
  doc.addEventListener('visibilitychange', ask);
  inject(DestroyRef).onDestroy(() => {
    gone = true;
    doc.removeEventListener('visibilitychange', ask);
    void lock?.release();
  });
}
