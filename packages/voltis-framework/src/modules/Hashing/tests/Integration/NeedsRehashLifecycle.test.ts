import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "#voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "#voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "#voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "#voltis/modules/Hashing/Drivers/ScryptDriver";
import { HashManager } from "#voltis/modules/Hashing/HashManager";
import type { HashingConfigShape } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";

function buildManager(overrides: Partial<HashingConfigShape> = {}): HashManager
{
    const config: HashingConfigShape = {
        default: HashAlgorithm.Argon2id,
        pepper: "",
        argon2id: { memoryCost: 8192, timeCost: 1 },
        bcrypt: { rounds: 4 },
        scrypt: { cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 },
        pbkdf2: { iterations: 1000, keyLength: 32, digest: "sha256" },
        legacyWarnings: false,
        ...overrides,
    };
    const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
        [HashAlgorithm.Argon2id]: new Argon2idDriver(config.argon2id),
        [HashAlgorithm.Bcrypt]:   new BcryptDriver(config.bcrypt),
        [HashAlgorithm.Scrypt]:   new ScryptDriver(config.scrypt),
        [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(config.pbkdf2),
    };
    return new HashManager(config, drivers);
}

describe("needsRehash lifecycle (integration)", () => {
    describe("config change flow — the realistic upgrade scenario", () => {
        test("a hash produced today reads as 'fresh' under today's manager, but 'needs rehash' once parameters are bumped", async () => {
            // Simulate a year passing: the team bumps memoryCost
            // from 8192 → 16384 in config/hashing.ts. Every existing
            // user's hash should now flag for upgrade on next login.
            const oldManager = buildManager({
                argon2id: { memoryCost: 8192, timeCost: 1 },
            });
            const stored = await oldManager.make("hunter2");

            // Today's check passes.
            expect(oldManager.needsRehash(stored)).toBe(false);

            // After the bump, the same hash now needs rehashing.
            const newManager = buildManager({
                argon2id: { memoryCost: 16384, timeCost: 1 },
            });
            expect(newManager.needsRehash(stored)).toBe(true);
        });

        test("transparent rehash-on-verify: a successful verify followed by needsRehash gives the auth layer everything it needs", async () => {
            // This is the canonical pattern future Auth.attempt()
            // will follow. We don't have Auth yet, but the
            // primitives line up cleanly: verify proves identity,
            // then needsRehash tells the caller whether to re-emit
            // the hash under current params.
            const oldManager = buildManager({
                argon2id: { memoryCost: 8192, timeCost: 1 },
            });
            const stored = await oldManager.make("hunter2");

            const upgradedManager = buildManager({
                argon2id: { memoryCost: 16384, timeCost: 2 },
            });

            const valid = await upgradedManager.verify("hunter2", stored);
            expect(valid).toBe(true);
            expect(upgradedManager.needsRehash(stored)).toBe(true);

            // The caller would now do this — produce a fresh hash
            // under the new params and persist it.
            const refreshed = await upgradedManager.make("hunter2");
            expect(upgradedManager.needsRehash(refreshed)).toBe(false);
        });
    });

    describe("algorithm migration — needsRehash forces upgrade to the new default", () => {
        test("bcrypt hashes are flagged for rehash once the default has moved to Argon2id", async () => {
            // The realistic migration story: legacy bcrypt rows in
            // the DB, app freshly upgraded to Argon2id default. Each
            // login should rehash the user's password to Argon2id.
            const bcryptManager = buildManager({ default: HashAlgorithm.Bcrypt });
            const bcryptHash = await bcryptManager.make("hunter2");

            const argon2idManager = buildManager({ default: HashAlgorithm.Argon2id });
            // Verify works (the cross-algorithm verify property).
            await expect(argon2idManager.verify("hunter2", bcryptHash)).resolves.toBe(true);
            // And the manager wants a fresh hash next time.
            expect(argon2idManager.needsRehash(bcryptHash)).toBe(true);

            // The post-migration hash is Argon2id, and no longer
            // flags for further rehash.
            const newHash = await argon2idManager.make("hunter2");
            expect(newHash).toMatch(/^\$argon2id\$/);
            expect(argon2idManager.needsRehash(newHash)).toBe(false);
        });
    });

    describe("opaque-data safety", () => {
        test("garbage (e.g. a NULL coerced to empty string, or a wrong-column value) is always flagged for rehash", async () => {
            // The defensive default — if we can't parse the stored
            // hash, we don't trust it. Pair with verify (which also
            // returns false on garbage) and the caller sees "verify
            // failed, but the row is now broken" and rehashes from
            // the fresh plaintext.
            const manager = buildManager();
            expect(manager.needsRehash("")).toBe(true);
            expect(manager.needsRehash("not-a-hash-at-all")).toBe(true);
            expect(manager.needsRehash("$completely$broken$prefix")).toBe(true);
        });
    });
});
