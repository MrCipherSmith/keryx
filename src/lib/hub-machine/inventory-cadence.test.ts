import { expect, test } from 'bun:test';
import { InventoryCadence, type CadenceTimers } from './inventory-cadence';

function harness(fixedMs?: number) {
    const pending = new Map<number, { callback: () => void; ms: number }>();
    let next = 0, changed = false, measured = 0;
    const timers: CadenceTimers = {
        set: (callback, ms) => { pending.set(++next, { callback, ms }); return next; },
        clear: handle => { pending.delete(handle as number); },
    };
    const cadence = new InventoryCadence(() => { measured++; return changed; }, fixedMs, timers);
    /** Fires the one pending timer and returns the delay it was scheduled with. */
    const fire = (): number => {
        expect(pending.size).toBe(1);
        const [id, timer] = [...pending][0]!;
        pending.delete(id);
        timer.callback();
        return timer.ms;
    };
    return { cadence, pending, fire, measured: () => measured, change: (value: boolean) => { changed = value; }, delay: () => [...pending.values()][0]?.ms };
}

test('unchanged measurements back off to 60 s, and a change returns to 10 s', () => {
    const h = harness();
    h.cadence.start();
    expect([h.fire(), h.fire(), h.fire(), h.fire(), h.fire()]).toEqual([10000, 20000, 40000, 60000, 60000]);
    h.change(true);
    h.fire();
    expect(h.delay()).toBe(10000);
    h.change(false);
    h.fire();
    expect(h.delay()).toBe(20000);
    expect(h.measured()).toBe(7);
});

test('a reset returns to 10 s and leaves one timer', () => {
    const h = harness();
    h.cadence.start();
    h.fire(); h.fire(); h.fire();
    expect(h.delay()).toBe(60000);
    h.cadence.reset();
    h.cadence.reset();
    expect(h.pending.size).toBe(1);
    expect(h.delay()).toBe(10000);
});

test('stop clears the timer, and a later reset schedules nothing', () => {
    const h = harness();
    h.cadence.start();
    h.cadence.stop();
    expect(h.pending.size).toBe(0);
    h.cadence.reset();
    expect(h.pending.size).toBe(0);
});

test('a fixed interval never backs off', () => {
    const h = harness(200);
    h.cadence.start();
    expect([h.fire(), h.fire(), h.fire()]).toEqual([200, 200, 200]);
});
