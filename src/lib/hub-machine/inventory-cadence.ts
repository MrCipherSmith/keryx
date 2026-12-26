/** The delay after a change, a reconnect or a session boundary. */
const INVENTORY_REMEASURE_MS = 10000;
/** The delay an unchanged machine backs off to. */
const INVENTORY_IDLE_REMEASURE_MS = 60000;

export interface CadenceTimers {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}
const unrefTimers: CadenceTimers = {
    set: (callback, ms) => { const handle = setTimeout(callback, ms); handle.unref?.(); return handle; },
    clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * When to re-measure the mapped checkouts while connected. Each measurement is several synchronous git processes per checkout,
 * so while nothing changes the delay doubles from 10 s to 60 s; a change or {@link reset} returns it to 10 s. The price: Hub can
 * show an idle checkout that something outside this daemon committed to, dirtied or cleaned up to 60 s late. No start trusts
 * that view, since the machine captures or verifies the checkout itself before a session or run starts. A fixed interval never
 * backs off.
 */
export class InventoryCadence {
    private handle: unknown;
    private delay: number;
    private stopped = false;
    private readonly base: number;
    private readonly cap: number;
    /** `measure` returns true when it saw a change. */
    constructor(private readonly measure: () => boolean, fixedMs?: number, private readonly timers: CadenceTimers = unrefTimers) {
        this.base = fixedMs ?? INVENTORY_REMEASURE_MS;
        this.cap = fixedMs ?? INVENTORY_IDLE_REMEASURE_MS;
        this.delay = this.base;
    }
    start(): void { this.schedule(); }
    reset(): void {
        this.delay = this.base;
        this.schedule();
    }
    stop(): void {
        this.stopped = true;
        this.cancel();
    }
    private cancel(): void {
        if (this.handle !== undefined)
            this.timers.clear(this.handle);
        this.handle = undefined;
    }
    /** At most one timer is pending. */
    private schedule(): void {
        this.cancel();
        if (!this.stopped)
            this.handle = this.timers.set(() => this.tick(), this.delay);
    }
    private tick(): void {
        this.handle = undefined;
        let changed = true;
        try {
            changed = this.measure();
        }
        finally {
            this.delay = changed ? this.base : Math.min(this.cap, this.delay * 2);
            this.schedule();
        }
    }
}
