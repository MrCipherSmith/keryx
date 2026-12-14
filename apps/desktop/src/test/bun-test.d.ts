// The slice of `bun:test` the desktop unit tests use. The app's tsconfig loads only the vite client
// types, so `tsc --noEmit` needs this to type-check the *.test.ts files; bun runs the real module.
declare module "bun:test" {
  type TestFn = () => void | Promise<void>;
  interface Matchers {
    not: Matchers;
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toMatchObject(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeTrue(): void;
    toBeFalse(): void;
    toContain(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    toMatch(expected: RegExp | string): void;
    toHaveLength(n: number): void;
    toBeGreaterThan(n: number): void;
    toBeLessThanOrEqual(n: number): void;
    toThrow(expected?: unknown): void;
  }
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: TestFn): void;
  export function beforeAll(fn: TestFn): void;
  export function afterAll(fn: TestFn): void;
  export function beforeEach(fn: TestFn): void;
  export const expect: {
    (actual: unknown): Matchers;
    objectContaining(expected: object): unknown;
  };
  interface TestSpy<Args extends unknown[], Result> {
    mockReturnValue(value: Result): TestSpy<Args, Result>;
    mock: { calls: Args[] };
    mockRestore(): void;
  }
  export function spyOn<T, K extends keyof T>(object: T, key: K):
    T[K] extends (...args: infer Args) => infer Result ? TestSpy<Args, Result> : never;
  /** Pins `Date.now()` and `new Date()` to one instant; no argument restores the real clock. */
  export function setSystemTime(now?: Date | number): void;
  export const mock: { module(path: string, factory: () => Record<string, unknown>): void };
}
