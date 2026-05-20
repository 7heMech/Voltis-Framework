import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "@voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "@voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";

/**
 * Cheap-parameter manager — these tests never actually re-derive a
 * hash (the parser rejects every crafted input before the driver
 * code ever runs), but the driver registry still has to be wired so
 * `HashManager.verify` can dispatch by prefix.
 */
function buildManager(): HashManager
{
    const config: HashingConfigShape = {
        default: HashAlgorithm.Argon2id,
        pepper: "",
        argon2id: { memoryCost: 8192, timeCost: 1 },
        bcrypt: { rounds: 4 },
        scrypt: { cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 },
        pbkdf2: { iterations: 1000, keyLength: 32, digest: "sha256" },
        legacyWarnings: false,
    };
    const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
        [HashAlgorithm.Argon2id]: new Argon2idDriver(config.argon2id),
        [HashAlgorithm.Bcrypt]:   new BcryptDriver(config.bcrypt),
        [HashAlgorithm.Scrypt]:   new ScryptDriver(config.scrypt),
        [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(config.pbkdf2),
    };
    return new HashManager(config, drivers);
}

/**
 * Crafted PHC strings designed to slip past the segment-count guard
 * but feed zero-byte salt / hash buffers (or zero-valued cost
 * parameters) into the underlying primitive. The bug these regress:
 *
 *   1. Each input below splits cleanly on `$` into the expected
 *      number of segments — so the old parser accepted it.
 *   2. `Buffer.from("", "base64")` returned a 0-byte Buffer for the
 *      missing segment, which became `keyLength: 0` on the parsed
 *      entry.
 *   3. `ScryptDriver.verify` / `Pbkdf2Driver.verify` then called
 *      `crypto.scrypt(..., 0, ...)` / `crypto.pbkdf2(..., 0, ...)`,
 *      which throw "The value of 'keylen' is out of range".
 *   4. Neither `HashManager.verify` nor `Hash.verify` had an outer
 *      try/catch — the throw propagated, breaking the documented
 *      "returns false, never throws" contract.
 *
 * `Hash.verify` is the layer the contract is documented on, so these
 * tests pin the contract at `HashManager.verify` (the proxy backing
 * the static facade). All assertions are `.resolves.toBe(false)` —
 * a rejection / throw shows up as a clear test failure rather than a
 * silent regression.
 */
const craftedMalformedInputs: ReadonlyArray<{ readonly label: string; readonly input: string }> = [
    {
        label: "argon2id with an empty salt segment",
        input: "$argon2id$v=19$m=65536,t=3,p=1$$aGFzaGhhc2g",
    },
    {
        label: "argon2id with an empty hash segment",
        input: "$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHQ$",
    },
    {
        label: "scrypt with an empty hash segment (the headline crafted input)",
        input: "$scrypt$ln=14,r=8,p=1$c2FsdA$",
    },
    {
        label: "scrypt with an empty salt segment",
        input: "$scrypt$ln=14,r=8,p=1$$aGFzaGhhc2g",
    },
    {
        label: "scrypt with blockSize r=0 (would otherwise reach node:crypto and throw)",
        input: "$scrypt$ln=14,r=0,p=1$c2FsdHNhbHQ$aGFzaGhhc2g",
    },
    {
        label: "scrypt with parallelisation p=0 (would otherwise reach node:crypto and throw)",
        input: "$scrypt$ln=14,r=8,p=0$c2FsdHNhbHQ$aGFzaGhhc2g",
    },
    {
        label: "pbkdf2 with an empty hash segment",
        input: "$pbkdf2-sha256$i=600000$c2FsdA$",
    },
    {
        label: "pbkdf2 with an empty salt segment",
        input: "$pbkdf2-sha256$i=600000$$aGFzaGhhc2g",
    },
];

describe("HashManager.verify against malformed PHC inputs (integration)", () => {
    describe("the documented 'returns false, never throws' contract holds for every crafted zero-byte / zero-param input", () => {
        const manager = buildManager();

        for (const { label, input } of craftedMalformedInputs)
        {
            test(`returns false (not throws) for ${label}`, async () => {
                // `.resolves.toBe(false)` covers both halves of the
                // contract in one assertion: a rejection here would
                // surface as a test failure with the underlying
                // node:crypto error message, making any regression
                // immediately diagnosable.
                await expect(manager.verify("any-plaintext", input)).resolves.toBe(false);
            });
        }
    });

    describe("the same inputs are still treated as 'needs rehash' so the auth layer migrates corrupt rows on next login", () => {
        const manager = buildManager();

        for (const { label, input } of craftedMalformedInputs)
        {
            test(`needsRehash returns true for ${label}`, () => {
                // The companion property: when verify can't trust a
                // stored hash, the auth layer should be told to rehash
                // it on the next successful login. `needsRehash`'s
                // contract is "treat opaque data as stale" — these
                // crafted inputs should sit firmly in that bucket.
                expect(manager.needsRehash(input)).toBe(true);
            });
        }
    });
});
