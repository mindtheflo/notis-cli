/**
 * The finger that opens a menu may lift over a different control after the rows move. Consume just that
 * release, including a delayed compatibility click. A new press, cancellation or key ends the guard.
 */
export function ignoreHoldLift(owner: Document): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    owner.removeEventListener('pointerup', onLift, true);
    owner.removeEventListener('touchend', onLift, true);
    owner.removeEventListener('pointercancel', stop, true);
    owner.removeEventListener('touchcancel', stop, true);
    owner.removeEventListener('click', onClick, true);
    owner.removeEventListener('pointerdown', stop, true);
    owner.removeEventListener('keydown', stop, true);
  };
  const onLift = (event: Event) => {
    if (event.type === 'touchend' && event.cancelable) event.preventDefault();
    timer ??= setTimeout(stop, 700);
  };
  const onClick = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); stop(); };
  owner.addEventListener('pointerup', onLift, true);
  owner.addEventListener('touchend', onLift, { capture: true, passive: false });
  owner.addEventListener('pointercancel', stop, true);
  owner.addEventListener('touchcancel', stop, true);
  owner.addEventListener('click', onClick, true);
  owner.addEventListener('pointerdown', stop, true);
  owner.addEventListener('keydown', stop, true);
}
