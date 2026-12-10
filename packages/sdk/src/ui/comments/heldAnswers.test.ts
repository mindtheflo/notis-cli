import assert from 'node:assert/strict';
import test from 'node:test';

// SPC-2910 (#4795) listened for the page being left at import: a page whose `document` has no addEventListener (the
// Portal tests' stand-in document, a server render) threw on importing the SDK. The listeners now wait for the first
// held answer, and a page without them still holds and sends.
test('importing the hold does nothing to the page; the first held answer listens for the page being hidden or left', async () => {
  const globals = globalThis as Record<string, unknown>;
  const before = { window: globals.window, document: globals.document };
  try {
    globals.window = {};
    globals.document = {};
    const { holdAnswer, sendHeldAnswers, undoHeldAnswer, answerHeld } = await import('./heldAnswers');
    // A page without the events: holding and sending still work.
    const sent: string[] = [];
    holdAnswer('q0', 'Keep', () => sent.push('q0'));
    assert.equal(answerHeld('q0'), true);
    sendHeldAnswers();
    assert.deepEqual(sent, ['q0']);

    // A page with them: the first held answer starts listening, once.
    const listeners: Record<string, Array<() => void>> = {};
    const target = () => ({ addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); } });
    const page = { ...target(), visibilityState: 'visible' };
    globals.window = target();
    globals.document = page;
    holdAnswer('q1', 'Move it', () => sent.push('q1'));
    holdAnswer('q2', 'Cancel', () => sent.push('q2'));
    assert.equal(listeners.pagehide?.length, 1);
    assert.equal(listeners.visibilitychange?.length, 1);
    for (const listener of listeners.visibilitychange) listener();
    assert.deepEqual(sent, ['q0'], 'still visible: nothing is sent');
    page.visibilityState = 'hidden';
    for (const listener of listeners.visibilitychange) listener();
    assert.deepEqual(sent, ['q0', 'q1', 'q2'], 'hidden: every held answer is sent at once');
    holdAnswer('q3', 'Later', () => sent.push('q3'));
    for (const listener of listeners.pagehide) listener();
    assert.deepEqual(sent, ['q0', 'q1', 'q2', 'q3'], 'left: what it holds is sent');
    assert.equal(listeners.pagehide.length, 1, 'never listened twice');
    assert.equal(undoHeldAnswer('q3'), false);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
  }
});
