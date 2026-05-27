import { describe, expect, test } from "bun:test";

import { DerivedKeyCache } from "@voltis/modules/Encryption/Internal/DerivedKeyCache";

describe("DerivedKeyCache (bounded LRU)", () =>
{
    describe("constructor validation", () =>
    {
        test("accepts a positive integer capacity", () =>
        {
            expect(() => new DerivedKeyCache(1)).not.toThrow();
            expect(() => new DerivedKeyCache(256)).not.toThrow();
            expect(() => new DerivedKeyCache(1_000_000)).not.toThrow();
        });

        test("rejects capacity 0 with RangeError citing the positive-integer requirement", () =>
        {
            expect(() => new DerivedKeyCache(0))
                .toThrow(new RangeError("DerivedKeyCache: capacity must be a positive integer, got 0"));
        });

        test("rejects negative capacity with RangeError", () =>
        {
            expect(() => new DerivedKeyCache(-1)).toThrow(RangeError);
        });

        test("rejects non-integer capacity (1.5) with RangeError", () =>
        {
            expect(() => new DerivedKeyCache(1.5)).toThrow(RangeError);
        });

        test("rejects NaN capacity with RangeError", () =>
        {
            expect(() => new DerivedKeyCache(Number.NaN)).toThrow(RangeError);
        });
    });

    describe("get / set basics", () =>
    {
        test("get returns undefined for a key that was never set (no thrown error, defensive)", () =>
        {
            const cache = new DerivedKeyCache(4);
            expect(cache.get("never-set")).toBeUndefined();
        });

        test("set followed by get returns the stored Buffer by identity", () =>
        {
            const cache = new DerivedKeyCache(4);
            const value = Buffer.from([0x01, 0x02, 0x03]);

            cache.set("the-key", value);

            const retrieved = cache.get("the-key");
            expect(retrieved).toBe(value);
        });

        test("set on an existing key replaces the previous value", () =>
        {
            const cache = new DerivedKeyCache(4);
            const original    = Buffer.from([0x01]);
            const replacement = Buffer.from([0x02]);

            cache.set("the-key", original);
            cache.set("the-key", replacement);

            expect(cache.get("the-key")).toBe(replacement);
        });
    });

    describe("LRU eviction at capacity", () =>
    {
        test("inserting beyond capacity evicts the least-recently-used entry", () =>
        {
            const cache = new DerivedKeyCache(3);

            cache.set("a", Buffer.from([0x0a]));
            cache.set("b", Buffer.from([0x0b]));
            cache.set("c", Buffer.from([0x0c]));
            // All three sit within capacity.
            expect(cache.get("a")).toBeDefined();
            expect(cache.get("b")).toBeDefined();
            expect(cache.get("c")).toBeDefined();

            // Re-fetching `a` and `c` makes `b` the
            // least-recently-used (since `a` was just touched).
            // Insert `d` — `b` must be evicted.
            cache.get("a");
            cache.get("c");
            cache.set("d", Buffer.from([0x0d]));

            expect(cache.get("b")).toBeUndefined();   // evicted
            expect(cache.get("a")).toBeDefined();
            expect(cache.get("c")).toBeDefined();
            expect(cache.get("d")).toBeDefined();
        });

        test("a get-hit moves the entry to most-recently-used (it survives the next eviction)", () =>
        {
            const cache = new DerivedKeyCache(2);

            cache.set("oldest",  Buffer.from([0x01]));
            cache.set("middle",  Buffer.from([0x02]));
            // `oldest` would be evicted on the next insert UNLESS
            // we touch it first. Touching makes it most-recent.
            cache.get("oldest");

            cache.set("newest",  Buffer.from([0x03]));

            expect(cache.get("oldest")).toBeDefined();  // survived
            expect(cache.get("middle")).toBeUndefined();// evicted
            expect(cache.get("newest")).toBeDefined();
        });

        test("re-setting an existing key does NOT trigger eviction (overwrites in place via re-insertion)", () =>
        {
            const cache = new DerivedKeyCache(2);

            cache.set("a", Buffer.from([0x01]));
            cache.set("b", Buffer.from([0x02]));
            // Both fit. Now re-set `a` — should not evict `b`
            // because `a` already exists.
            cache.set("a", Buffer.from([0x99]));

            expect(cache.get("a")).toEqual(Buffer.from([0x99]));
            expect(cache.get("b")).toBeDefined();
        });

        test("capacity of 1 behaves correctly — only the most recent entry survives", () =>
        {
            const cache = new DerivedKeyCache(1);
            cache.set("a", Buffer.from([0x01]));
            cache.set("b", Buffer.from([0x02]));

            expect(cache.get("a")).toBeUndefined();
            expect(cache.get("b")).toEqual(Buffer.from([0x02]));
        });
    });
});
