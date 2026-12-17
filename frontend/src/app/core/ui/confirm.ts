/**
 * The app's own yes/no question, in a native <dialog>: modal, focus-trapped, Escape cancels.
 * Resolves true only when the rider presses the confirm button.
 */
export function ask(message: string, confirmLabel: string, cancelLabel = 'Cancel', danger = false): Promise<boolean> {
  const dialog = document.createElement('dialog');
  dialog.className =
    'm-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-6 text-ink backdrop:bg-ground/80 backdrop:backdrop-blur-sm';
  const text = document.createElement('p');
  text.className = 'text-lg';
  text.textContent = message;
  const actions = document.createElement('form');
  actions.method = 'dialog';
  actions.className = 'mt-6 flex flex-wrap justify-end gap-3';
  const cancel = Object.assign(document.createElement('button'), { value: 'cancel', textContent: cancelLabel, className: 'btn-quiet', autofocus: true });
  const ok = Object.assign(document.createElement('button'), {
    value: 'ok',
    textContent: confirmLabel,
    className: danger ? 'inline-flex min-h-11 items-center rounded-full bg-stop px-5 font-semibold text-ground hover:bg-ink' : 'btn-go',
  });
  actions.append(cancel, ok);
  dialog.append(text, actions);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok');
      dialog.remove();
    }),
  );
}
