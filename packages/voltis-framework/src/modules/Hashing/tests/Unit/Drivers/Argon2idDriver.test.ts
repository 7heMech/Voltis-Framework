import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";

function makeDriver(memoryCost = 8192, timeCost = 1): Argon2idDriver
{
    // 8 MiB / t=1 keeps each hash under ~10ms, which keeps the
    // overall suite snappy without exercising anything substantially
    // different from the production parameter range.
    return new Argon2idDriver({ memoryCost, timeCost });
}

describe("Argon2idDriver", () => {
    describe("algorithm identity", () => {
        test("advertises the Argon2id token — used as the registry key in HashManager", () => {
            const driver = makeDriver();
            expect(driver.algorithm).toBe(HashAlgorithm.Argon2id);
        });
    });

    describe("constructor + getters", () => {
        test("memoryCost and timeCost are read straight from the supplied config", () => {
            const driver = makeDriver(16384, 2);
            expect(driver.memoryCost).toBe(16384);
            expect(driver.timeCost).toBe(2);
        });

        test("parallelisation is pinned internally at 1 regardless of construction state (libsodium constraint)", () => {
            // The constructor doesn't accept a parallelisation field
            // anymore — `Bun.password.hash` ignores it — and the
            // driver advertises the value that `Bun.password.hash`
            // actually emits in produced PHC strings.
            const driver = makeDriver();
            expect(driver.parallelisation).toBe(1);
        });
    });

    describe("make → verify roundtrip (the happy path)", () => {
        test("make produces an $argon2id$ PHC string with the configured parameters", async () => {
            const driver = makeDriver(8192, 1);
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            expect(stored).toMatch(/^\$argon2id\$v=19\$m=8192,t=1,p=1\$/);
        });

        test("verify returns true for the same plaintext used in make", async () => {
            // The fundamental contract — the driver must be its own
            // inverse for the password it just hashed.
            const driver = makeDriver();
            const input = Buffer.from("hunter2", "utf8");
            const stored = await driver.make(input);
            await expect(driver.verify(input, stored)).resolves.toBe(true);
        });

        test("verify returns false for a different plaintext", async () => {
            const driver = makeDriver();
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            await expect(driver.verify(Buffer.from("hunter3", "utf8"), stored)).resolves.toBe(false);
        });

        test("verify returns false (does not throw) when the stored hash is corrupted", async () => {
            // The driver collapses every failure path to `false` so
            // call sites only have to branch on a boolean. Garbage
            // input is the most likely real-world corruption.
            const driver = makeDriver();
            await expect(driver.verify(Buffer.from("hunter2", "utf8"), "garbage")).resolves.toBe(false);
        });

        test("verify returns false for a bcrypt hash of the same plaintext — algorithm-mismatch self-guard", async () => {
            // `Bun.password.verify` auto-detects the algorithm from
            // the PHC prefix, so without a driver-level guard,
            // `argon2idDriver.verify(input, bcryptHash)` would return
            // `true` whenever the bcrypt hash matches — violating
            // the documented `HashDriver.verify` contract that says
            // verify returns `false` when the stored algorithm tag
            // does not match this driver. The path is publicly
            // reachable via `Hash.driver(HashAlgorithm.Argon2id).verify`,
            // so the guard has to live at the driver level (not just
            // at `HashManager.verify`, which already pre-routes).
            //
            // Hash a real plaintext under bcrypt, then ask the
            // Argon2id driver to verify it. Pre-fix this returned
            // `true`; post-fix it must return `false`.
            const plaintext = Buffer.from("hunter2", "utf8");
            const bcryptHash = await Bun.password.hash(plaintext, { algorithm: "bcrypt", cost: 4 });
            const argon2idDriver = makeDriver();
            await expect(argon2idDriver.verify(plaintext, bcryptHash)).resolves.toBe(false);
        });

        test("two successive make() calls produce different hashes — confirms fresh salt per call", async () => {
            // The salt isn't visible from outside, but the entire
            // PHC string changing for the same input is the
            // observable signature of fresh salting.
            const driver = makeDriver();
            const input = Buffer.from("hunter2", "utf8");
            const [first, second] = await Promise.all([
                driver.make(input),
                driver.make(input),
            ]);
            expect(first).not.toBe(second);
        });
    });

    describe("needsRehash — comparison against current driver parameters", () => {
        test("returns false when the stored hash was produced with the same parameters", async () => {
            const driver = makeDriver(8192, 1);
            const stored = await driver.make(Buffer.from("test", "utf8"));
            expect(driver.needsRehash(stored)).toBe(false);
        });

        test("returns true when the stored hash uses a smaller memoryCost than the current driver", async () => {
            // Make with weak params, then "upgrade" the driver. The
            // old hash should be flagged for rehash.
            const weakDriver = makeDriver(8192, 1);
            const stored = await weakDriver.make(Buffer.from("test", "utf8"));

            const strongDriver = makeDriver(16384, 1);
            expect(strongDriver.needsRehash(stored)).toBe(true);
        });

        test("returns true when the stored hash uses a smaller timeCost than the current driver", async () => {
            const weakDriver = makeDriver(8192, 1);
            const stored = await weakDriver.make(Buffer.from("test", "utf8"));

            const strongDriver = makeDriver(8192, 2);
            expect(strongDriver.needsRehash(stored)).toBe(true);
        });

        test("returns true (defensively) for a stored hash that cannot be parsed at all", () => {
            // Defensive default — opaque data is treated as stale so
            // login flows force a fresh write rather than continuing
            // to trust the column.
            const driver = makeDriver();
            expect(driver.needsRehash("not-a-phc-string")).toBe(true);
        });

        test("returns true when the stored hash is bcrypt — algorithm mismatch with this Argon2id driver", () => {
            // The bcrypt PHC string would be served by the bcrypt
            // driver if the manager picked it. From the perspective
            // of this Argon2id driver, it's a foreign algorithm and
            // needs to be re-emitted in Argon2id form.
            const bcryptString = "$2b$12$abcdefghijklmnopqrstuv1234567890123456789012345678901";
            const driver = makeDriver();
            expect(driver.needsRehash(bcryptString)).toBe(true);
        });

        test("returns true when the stored hash uses a smaller parallelisation than the (calibrated) current driver", async () => {
            // The parallelisation branch is currently not reachable via
            // userland config — `Bun.password.hash` doesn't surface
            // the `p` parameter and libsodium pins it at 1 — but the
            // branch *does* exist in production code and IS reachable
            // through `updateCalibratedParameters`, which `Calibrator`
            // uses internally and a future TODO will widen when Bun
            // exposes the option (see Argon2idDriver class JSDoc).
            //
            // This test pins the branch through that internal mutation
            // surface: produce a hash at the libsodium-pinned `p=1`,
            // then bump the live driver's `parallelisation` to 2 via
            // `updateCalibratedParameters` and confirm the stored
            // value is flagged as stale. Pre-fix, this branch was
            // entirely uncovered — a regression that deleted the
            // comparison would have shipped green.
            const driver = makeDriver(8192, 1);
            const stored = await driver.make(Buffer.from("test", "utf8"));

            // Bump parallelisation via the calibration mutation surface —
            // the only way to drive `parallelisationValue` above the
            // libsodium-pinned 1 today.
            driver.updateCalibratedParameters({ memoryCost: 8192, timeCost: 1, parallelisation: 2 });
            expect(driver.parallelisation).toBe(2);

            expect(driver.needsRehash(stored)).toBe(true);
        });
    });

    describe("inspect — delegate to PhcStringParser", () => {
        test("returns the parsed Argon2id parameters when given a string this driver could have produced", async () => {
            const driver = makeDriver(8192, 1);
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Argon2id) throw new Error("type guard failed");
            expect(result.value.memoryCost).toBe(8192);
            expect(result.value.timeCost).toBe(1);
        });

        test("returns Result.error for malformed input rather than throwing", () => {
            const driver = makeDriver();
            const result = driver.inspect("not-a-hash");
            expect(result.ok).toBe(false);
        });
    });

    describe("updateCalibratedParameters — the Calibrator-driven mutation surface", () => {
        test("replaces memoryCost and timeCost in place — getters reflect the new values immediately", () => {
            const driver = makeDriver(8192, 1);
            driver.updateCalibratedParameters({ memoryCost: 32768, timeCost: 3 });
            expect(driver.memoryCost).toBe(32768);
            expect(driver.timeCost).toBe(3);
        });

        test("leaves parallelisation untouched when the optional field is omitted (today's typical case)", () => {
            const driver = makeDriver();
            driver.updateCalibratedParameters({ memoryCost: 32768, timeCost: 3 });
            expect(driver.parallelisation).toBe(1);
        });

        test("subsequent make() calls use the updated parameters — the link between Calibrator and driver state", async () => {
            const driver = makeDriver(8192, 1);
            driver.updateCalibratedParameters({ memoryCost: 16384, timeCost: 2 });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            expect(stored).toMatch(/m=16384,t=2,/);
        });
    });
});
