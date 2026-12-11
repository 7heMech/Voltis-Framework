import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { InvalidKeyFormatError } from "#voltis/modules/Encryption/Errors/InvalidKeyFormatError";
import { KeyNotFoundError } from "#voltis/modules/Encryption/Errors/KeyNotFoundError";
import { KeyManager } from "#voltis/modules/Encryption/KeyManager";
import { KeyUsage } from "#voltis/modules/Encryption/Types/KeyUsage";
import { resetGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { TEST_APP_KEY } from "#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";

// A second, distinct test key used for rotation scenarios.
const SECONDARY_TEST_APP_KEY = "base64:WtEN6KOBnA1Q2Y5+iSJRbtJrk9HucW1dCxa1NdL6sJI=";
const TERTIARY_TEST_APP_KEY  = "base64:dDdf6kIQiU+i9bIQAOd3xqzxLeT5T0X3PVfNQVuOcI4=";

describe("KeyManager", () =>
{
    // `KeyManager.parsePreviousKeysList` writes `log().warn(...)`
    // on dedup. Its production caller (`EncryptionFrameworkModule`)
    // runs after Logging is bound; tests must satisfy that same
    // precondition by binding a logger before exercising the
    // parser. We use a capturing logger so the tests stay silent
    // and any test that wants to assert on warn output can read
    // the shared transport.
    let logTransport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        const installed = installCapturingLogger();
        logTransport = installed.transport;
        restoreLogger = installed.restore;
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    describe("parseAppKey — APP_KEY format validation", () =>
    {
        test("parses a valid base64-prefixed 32-byte key into a typed KeyMaterial record", () =>
        {
            const material = KeyManager.parseAppKey(TEST_APP_KEY);

            expect(material.raw).toBe(TEST_APP_KEY);
            expect(material.ikm.length).toBe(32);
            // The kid is exactly the FINGERPRINT_LENGTH_HEX (16)
            // chars per the wire-format contract.
            expect(material.kid.length).toBe(16);
            expect(material.kid).toMatch(/^[0-9a-f]+$/);
        });

        test("the parsed kid matches across repeated parses of the same key (deterministic)", () =>
        {
            const first  = KeyManager.parseAppKey(TEST_APP_KEY);
            const second = KeyManager.parseAppKey(TEST_APP_KEY);
            expect(first.kid).toBe(second.kid);
        });

        test("different keys produce different kids (with overwhelming probability)", () =>
        {
            // The qualifier reflects the kid format: 16 hex chars of
            // SHA-256 over the root key = 64 bits, so a collision
            // between two distinct APP_KEYs is possible at ≈ 2⁻⁶⁴
            // (~1 in 18 quintillion) — mathematically negligible
            // but not zero, hence the qualifier. These two fixtures
            // have been chosen to differ; the test pins that
            // distinct APP_KEYs route to distinct kids through the
            // full parseAppKey path. See Internal/KeyFingerprint.test.ts
            // for the implementation-level reasoning on why 64-bit
            // truncation is the operating point.
            const first  = KeyManager.parseAppKey(TEST_APP_KEY);
            const second = KeyManager.parseAppKey(SECONDARY_TEST_APP_KEY);
            expect(first.kid).not.toBe(second.kid);
        });

        test("rejects empty string with InvalidKeyFormatError naming the reason", () =>
        {
            let thrown: unknown = null;
            try { KeyManager.parseAppKey(""); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("empty");
        });

        test("rejects key missing the 'base64:' prefix", () =>
        {
            let thrown: unknown = null;
            try { KeyManager.parseAppKey("JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw="); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("base64:");
        });

        test("rejects key with the prefix but empty base64 portion", () =>
        {
            let thrown: unknown = null;
            try { KeyManager.parseAppKey("base64:"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("empty");
        });

        test("rejects key with illegal base64 characters in the body", () =>
        {
            let thrown: unknown = null;
            try { KeyManager.parseAppKey("base64:not!real@base64#%^&*()not!real@base64#%^&*()not!"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            // Either "illegal characters" or "exactly 32 bytes" —
            // both are valid catch points for this malformed input.
            const reason = (thrown as InvalidKeyFormatError).reason;
            expect(reason.length).toBeGreaterThan(0);
        });

        // The `base64:` prefix accepts both the standard base64
        // alphabet (`+/`) and the URL-safe base64url alphabet (`-_`),
        // with the latter explicitly normalised into the former at
        // the input boundary. Standard base64 remains the canonical
        // form the framework promotes in docs and examples; base64url
        // is accepted as input because several mainstream key-
        // generation tools default to it (modern JOSE/JWT-influenced
        // libraries, `crypto.randomBytes(32).toString('base64url')`)
        // and the alphabet choice has zero security or behavioural
        // impact downstream — the framework's internal model is
        // byte-driven throughout (kid, HKDF derivation, rotation
        // lookup all operate on the decoded bytes, never the
        // original string).
        //
        // These tests pin the acceptance AND the byte-equivalence
        // property, so a future contributor accidentally re-
        // introducing rejection of base64url would fail loudly here.

        test("accepts base64url-encoded key (contains '-' character)", () =>
        {
            // 32 random bytes encoded with the URL-safe alphabet.
            // The `-` character is what distinguishes it from
            // standard base64, which uses `+` in the same position.
            const rawBytes = Buffer.alloc(32);
            rawBytes[0] = 0xfb;  // produces `+` in standard / `-` in base64url
            const base64urlEncoded = rawBytes.toString("base64url");

            // Sanity-check the fixture: the encoded value must
            // actually contain a `-` (otherwise the test isn't
            // exercising the path we think it is).
            expect(base64urlEncoded.includes("-")).toBe(true);

            const material = KeyManager.parseAppKey(`base64:${base64urlEncoded}`);
            // The decoded bytes match the original raw bytes —
            // canonicalisation didn't corrupt anything.
            expect(material.ikm.equals(rawBytes)).toBe(true);
        });

        test("accepts base64url-encoded key (contains '_' character)", () =>
        {
            const rawBytes = Buffer.alloc(32);
            rawBytes[0] = 0xff;  // produces `/` in standard / `_` in base64url
            const base64urlEncoded = rawBytes.toString("base64url");

            expect(base64urlEncoded.includes("_")).toBe(true);

            const material = KeyManager.parseAppKey(`base64:${base64urlEncoded}`);
            expect(material.ikm.equals(rawBytes)).toBe(true);
        });

        test("base64 and base64url encodings of the SAME bytes produce identical kids (byte-equivalence pin)", () =>
        {
            // The load-bearing property of the canonicalisation:
            // alphabet choice is purely transport-encoding, not
            // key identity. Two values that decode to the same
            // bytes must be cryptographically indistinguishable
            // downstream — same kid, same derived keys, same
            // everything.
            //
            // Pick bytes that produce BOTH `+`/`-` and `/`/`_`
            // characters in their encodings, so the test fixture
            // exercises both alphabet differences in one pair.
            const rawBytes = Buffer.alloc(32);
            rawBytes[0] = 0xfb;  // `+` in standard / `-` in base64url
            rawBytes[1] = 0xff;  // `/` in standard / `_` in base64url

            const standardEncoded  = rawBytes.toString("base64");
            const base64urlEncoded = rawBytes.toString("base64url");

            // Sanity: the two encodings genuinely differ at the
            // string level — otherwise we're not testing the
            // property we claim to.
            expect(standardEncoded).not.toBe(base64urlEncoded);
            expect(standardEncoded.includes("+") || standardEncoded.includes("/")).toBe(true);
            expect(base64urlEncoded.includes("-") || base64urlEncoded.includes("_")).toBe(true);

            const fromStandard = KeyManager.parseAppKey(`base64:${standardEncoded}`);
            const fromBase64Url = KeyManager.parseAppKey(`base64:${base64urlEncoded}`);

            // Identical decoded bytes — the canonicalisation is bijective.
            expect(fromStandard.ikm.equals(fromBase64Url.ikm)).toBe(true);
            // Identical kid — bytes-derived, so this is implied by
            // ikm equality, but pin it explicitly: kid is what
            // payloads carry and how rotation lookup works, so
            // proving alphabet choice doesn't fork the kid space
            // is the user-visible guarantee.
            expect(fromStandard.kid).toBe(fromBase64Url.kid);
        });

        test("base64url with AND without trailing '=' padding are both accepted (round-trip absorbs the padding diff)", () =>
        {
            // RFC 4648 §3.2 allows base64url to strip trailing `=`
            // padding. Different tools differ:
            //   - Bun/Node `.toString("base64url")`  →  no padding
            //   - Some libraries / hand-encoded values →  with padding
            // Both forms must be accepted. The round-trip check
            // already strips `=+$` on both sides, so the same
            // canonicalisation that handles alphabet differences
            // also covers padding differences.
            const rawBytes = Buffer.alloc(32, 0x42);

            // Build the WITH-padding form by swapping standard
            // base64's `+/=` into base64url's `-_=` directly. Bun's
            // native `.toString("base64url")` strips padding, so we
            // can't use that as a source of "padded base64url".
            const base64urlWithPadding = rawBytes.toString("base64")
                .replace(/\+/g, "-")
                .replace(/\//g, "_");
            const base64urlWithoutPadding = base64urlWithPadding.replace(/=+$/, "");

            // Sanity: the two fixtures actually differ at the
            // trailing-padding level (otherwise the test isn't
            // covering both shapes).
            expect(base64urlWithoutPadding.length).toBeLessThan(base64urlWithPadding.length);
            expect(base64urlWithPadding.endsWith("=")).toBe(true);
            expect(base64urlWithoutPadding.endsWith("=")).toBe(false);

            const fromPadded   = KeyManager.parseAppKey(`base64:${base64urlWithPadding}`);
            const fromUnpadded = KeyManager.parseAppKey(`base64:${base64urlWithoutPadding}`);

            expect(fromPadded.ikm.equals(rawBytes)).toBe(true);
            expect(fromUnpadded.ikm.equals(rawBytes)).toBe(true);
            // And they're cryptographically identical — same kid.
            expect(fromPadded.kid).toBe(fromUnpadded.kid);
        });

        test("genuine garbage characters (in neither alphabet) are still rejected by the round-trip check", () =>
        {
            // Canonicalisation only normalises base64url's `-_` to
            // standard `+/`. Characters in neither alphabet (`!`,
            // `@`, etc.) must still fail the round-trip check —
            // accepting either alphabet is a deliberate convenience,
            // not a general loosening of input validation.
            const garbage = "base64:!@#$%^&*()!@#$%^&*()!@#$%^&*()!@#$%^&*()!@#$";

            let thrown: unknown = null;
            try { KeyManager.parseAppKey(garbage); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            const reason = (thrown as InvalidKeyFormatError).reason;
            expect(reason.length).toBeGreaterThan(0);
        });

        test("never includes the offending key value in any error message (no secret leak via error)", () =>
        {
            // Error handlers (loggers, error pages, monitoring)
            // commonly stringify exception messages — surfacing the
            // raw key value would leak secret material to every
            // such handler. Pin the no-leak invariant: pass a value
            // that's clearly distinguishable from a real key (so an
            // accidental echo would be obvious in the test output)
            // AND triggers a failure path that produces an error
            // message.
            const secretLookingKey = "base64:" + "X".repeat(60) + "SECRET-MATERIAL-DO-NOT-LEAK";

            let thrown: unknown = null;
            try { KeyManager.parseAppKey(secretLookingKey); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            const message = (thrown as InvalidKeyFormatError).message;
            expect(message).not.toContain("SECRET-MATERIAL-DO-NOT-LEAK");
        });

        test("rejects key that decodes to wrong byte length (too short)", () =>
        {
            // 16-byte (128-bit) key, not 32 bytes.
            const tooShort = "base64:" + Buffer.alloc(16, 0xaa).toString("base64");

            let thrown: unknown = null;
            try { KeyManager.parseAppKey(tooShort); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("32 bytes");
            expect((thrown as InvalidKeyFormatError).reason).toContain("16");
        });

        test("rejects key that decodes to wrong byte length (too long)", () =>
        {
            // 64-byte key, not 32 bytes.
            const tooLong = "base64:" + Buffer.alloc(64, 0xaa).toString("base64");

            let thrown: unknown = null;
            try { KeyManager.parseAppKey(tooLong); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("32 bytes");
        });
    });

    describe("parsePreviousKeysList — APP_PREVIOUS_KEYS list parsing", () =>
    {
        test("empty string returns an empty list (no rotated keys)", () =>
        {
            expect(KeyManager.parsePreviousKeysList("")).toEqual([]);
        });

        test("whitespace-only string returns an empty list", () =>
        {
            expect(KeyManager.parsePreviousKeysList("   ")).toEqual([]);
        });

        test("single valid key is parsed into a one-element list", () =>
        {
            const result = KeyManager.parsePreviousKeysList(TEST_APP_KEY);
            expect(result.length).toBe(1);
            expect(result[0]!.kid.length).toBe(16);
        });

        test("multiple comma-separated keys are parsed in order, dedicated kid per entry", () =>
        {
            const list = `${TEST_APP_KEY},${SECONDARY_TEST_APP_KEY},${TERTIARY_TEST_APP_KEY}`;
            const result = KeyManager.parsePreviousKeysList(list);

            expect(result.length).toBe(3);
            // Each kid must be distinct — all three keys are
            // different.
            const kids = result.map((m) => m.kid);
            expect(new Set(kids).size).toBe(3);
        });

        test("whitespace around comma-separated entries is trimmed", () =>
        {
            const list = `  ${TEST_APP_KEY}  ,  ${SECONDARY_TEST_APP_KEY}  `;
            const result = KeyManager.parsePreviousKeysList(list);
            expect(result.length).toBe(2);
        });

        test("trailing comma (and empty entries) is tolerated", () =>
        {
            const list = `${TEST_APP_KEY},${SECONDARY_TEST_APP_KEY},`;
            const result = KeyManager.parsePreviousKeysList(list);
            expect(result.length).toBe(2);
        });

        test("duplicate entries (by kid) within the list are deduplicated — only the first appearance is kept", () =>
        {
            const list = `${TEST_APP_KEY},${SECONDARY_TEST_APP_KEY},${TEST_APP_KEY}`;
            const result = KeyManager.parsePreviousKeysList(list);

            // Three entries on the wire, but the first and third
            // share a kid → only two unique materials parsed.
            expect(result.length).toBe(2);
            const kids = result.map((m) => m.kid);
            expect(new Set(kids).size).toBe(2);
        });

        test("malformed entry throws InvalidKeyFormatError naming the offending entry index", () =>
        {
            const list = `${TEST_APP_KEY},NOT-A-VALID-KEY,${SECONDARY_TEST_APP_KEY}`;

            let thrown: unknown = null;
            try { KeyManager.parsePreviousKeysList(list); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            // The wrapping error must include the entry number
            // (1-indexed for operator readability) so the operator
            // can spot which comma to fix.
            expect((thrown as InvalidKeyFormatError).reason).toContain("#2");
        });

        test("duplicate-kid dedup emits a warning to the bound logger naming the kid and the offending entry index", async () =>
        {
            // The dedup behaviour itself is covered by the "ignores
            // duplicates". This test pins the diagnostic
            // path: when the parser runs (which production
            // guarantees has a bound logger), the warn fires with
            // the operator-readable message. `Logger.warn`
            // enqueues records asynchronously, so the test must
            // wait for the queue to drain before reading captured
            // records.
            const duplicatedList = `${TEST_APP_KEY},${SECONDARY_TEST_APP_KEY},${TEST_APP_KEY}`;
            const result = KeyManager.parsePreviousKeysList(duplicatedList);

            // Dedup still happens.
            expect(result.length).toBe(2);

            // Drain the logger's async queue via the framework's
            // own primitive (`log().flush()` under the hood)
            // rather than yielding to the next microtask. The
            // `await new Promise(resolve => setImmediate(resolve))`
            // pattern only worked here by coincidence — it relied
            // on `CapturingTransport.handle` resolving within a
            // single event-loop turn, which is an implementation
            // detail of the in-memory transport. Any transport
            // that does real async work (file flush, network
            // round-trip) would silently fail this drain and the
            // assertions below would race the queue. `flushTestLogger`
            // is the documented drain contract — semantic, not
            // coincidental.
            await flushTestLogger();

            // The warning fired exactly once and names the
            // duplicate kid + the 1-indexed entry number (#3) so
            // the operator can spot which comma in their `.env`
            // is the problem.
            const records = logTransport.records();
            expect(records.length).toBe(1);
            const record = records[0]!;
            expect(record.level).toBe(LogLevel.WARN);
            const expectedKid = KeyManager.parseAppKey(TEST_APP_KEY).kid;
            expect(record.message).toContain(expectedKid);
            expect(record.message).toContain("#3");
            expect(record.message).toContain("APP_PREVIOUS_KEYS");
        });

        test("duplicate-kid path FAILS LOUD with a domain-specific error when no global logger is bound", () =>
        {
            // The duplicate-kid warn is the only operator-facing
            // signal that their APP_PREVIOUS_KEYS list contains
            // a duplicate. If `parsePreviousKeysList` is ever
            // reached without a logger bound — either because a
            // framework refactor reorders Encryption before
            // Logging in the boot sequence, or because a test
            // forgets to bind one — the warn would be lost AND
            // the framework-level bug would go undiagnosed.
            //
            // This test pins both halves of the fail-loud
            // contract:
            //   1. A throw fires (rather than silently dropping
            //      the warn, which was the reviewer's original
            //      suggestion and was deliberately rejected in
            //      favour of the loud-failure stance).
            //   2. The error message names the actual
            //      dependency (LoggingFrameworkModule must run
            //      before EncryptionFrameworkModule) so the
            //      diagnosis is immediate. Without the named
            //      dependency, the throw would degrade into a
            //      generic "log() called before bootstrap"
            //      message from `getGlobalLogger`, which is what
            //      the current implementation produced before
            //      this guard was added — diagnostic, but
            //      requires the operator to figure out that the
            //      caller was Encryption.
            //
            // We tear down the bound logger explicitly for this
            // case because `beforeEach` installs one. The
            // `afterEach` restore handler is a no-op on an
            // already-reset slot.
            restoreLogger();
            resetGlobalLogger();

            const duplicatedList = `${TEST_APP_KEY},${TEST_APP_KEY}`;

            let thrown: unknown = null;
            try { KeyManager.parsePreviousKeysList(duplicatedList); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(Error);
            const message = (thrown as Error).message;

            // Domain-specific framing — the message must name
            // the calling site so the failure is diagnosable
            // without reading source.
            expect(message).toContain("KeyManager.parsePreviousKeysList");
            expect(message).toContain("duplicate-kid");
            // Names the actual framework dependency so a
            // contributor who reorders modules can immediately
            // see what they broke.
            expect(message).toContain("LoggingFrameworkModule");
            expect(message).toContain("EncryptionFrameworkModule");
            // And hints at the test-side fix, since "missing
            // logger" is the more common failure mode locally.
            expect(message).toContain("installCapturingLogger");

            // Regression guard: must NOT degrade into the
            // generic `getGlobalLogger` error string. If a
            // future refactor accidentally removes the
            // hasGlobalLogger gate, the throw still happens but
            // its message becomes "log() was called before the
            // Logging module finished its default bootstrap" —
            // which is technically loud but loses every domain-
            // specific framing this test pins.
            expect(message).not.toContain("default bootstrap");
        });

        test("duplicate-kid path does NOT throw when a logger IS bound — the guard fires only on the missing-logger path", () =>
        {
            // Complement to the previous test: with a logger
            // bound (as `beforeEach` installs), the duplicate-
            // kid branch must continue to behave normally —
            // warn fires, dedup proceeds, no throw. This pins
            // that the guard is conditional rather than
            // unconditional; a regression that flipped the
            // condition (e.g. `=== true` instead of `=== false`)
            // would break production boot entirely and this test
            // would catch it before the integration suite did.
            const duplicatedList = `${TEST_APP_KEY},${TEST_APP_KEY}`;

            let thrown: unknown = null;
            try { KeyManager.parsePreviousKeysList(duplicatedList); }
            catch (error) { thrown = error; }

            expect(thrown).toBeNull();
        });
    });

    describe("deriveCurrent — per-purpose key derivation", () =>
    {
        test("returns the current APP_KEY's kid and a derived buffer of the requested length", () =>
        {
            const currentKey = KeyManager.parseAppKey(TEST_APP_KEY);
            const manager = new KeyManager(currentKey, []);

            const { kid, derivedKey } = manager.deriveCurrent(KeyUsage.Encryption, null, 32);

            expect(kid).toBe(currentKey.kid);
            expect(derivedKey.length).toBe(32);
        });

        test("same (purpose, length) yields byte-identical output across repeated calls (deterministic)", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const first  = manager.deriveCurrent(KeyUsage.Encryption, "purpose-x", 32);
            const second = manager.deriveCurrent(KeyUsage.Encryption, "purpose-x", 32);

            expect(first.derivedKey.equals(second.derivedKey)).toBe(true);
        });

        test("different purposes produce cryptographically independent derived keys from the same root", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const purposeAlpha = manager.deriveCurrent(KeyUsage.Encryption, "alpha", 32);
            const purposeBeta  = manager.deriveCurrent(KeyUsage.Encryption, "beta", 32);

            expect(purposeAlpha.derivedKey.equals(purposeBeta.derivedKey)).toBe(false);
            // Both reference the same root kid — they are derived
            // from the same APP_KEY.
            expect(purposeAlpha.kid).toBe(purposeBeta.kid);
        });

        test("the null-purpose path is distinct from a user-provided purpose named 'default' (collision-safety)", () =>
        {
            // The KeyManager uses a 'voltis.encryption:default'
            // info string for the null-purpose path and a
            // 'voltis.encryption:purpose:<value>' info string for
            // user purposes. A user calling forPurpose("default")
            // therefore does NOT collide with the default
            // derivation. Pin this property.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const nullPurpose = manager.deriveCurrent(KeyUsage.Encryption, null, 32);
            const userDefault = manager.deriveCurrent(KeyUsage.Encryption, "default", 32);

            expect(nullPurpose.derivedKey.equals(userDefault.derivedKey)).toBe(false);
        });

        test("the null-purpose path is distinct from an empty-string user purpose (cache-key disambiguation)", () =>
        {
            // Regression for a cache-key ambiguity bug: the HKDF
            // info-string layer produces cryptographically distinct
            // outputs for `null` ("voltis.encryption:default") vs
            // `""` ("voltis.encryption:purpose:"), but a naive
            // `${purpose ?? ""}` cache key would collide them, and
            // the second call would silently hit the cache and
            // return the first call's bytes regardless of which
            // purpose was actually requested.
            //
            // The fix prefixes the cache key's purpose segment
            // with a framework-controlled discriminant ("n:" for
            // null, "p:<value>" for any string). This test pins
            // that the derived bytes for the two paths actually
            // differ — proving the cache returns the right key
            // even when both paths are populated.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const nullPurpose  = manager.deriveCurrent(KeyUsage.Encryption, null, 32);
            const emptyPurpose = manager.deriveCurrent(KeyUsage.Encryption, "",   32);

            expect(nullPurpose.derivedKey.equals(emptyPurpose.derivedKey)).toBe(false);
        });

        test("call order does not cross-contaminate null-purpose and empty-string-purpose caches (both orderings)", () =>
        {
            // The cache-collision bug is order-dependent: whichever
            // path populates the cache first poisons the other. To
            // prove the fix is order-independent, run the two
            // orderings on independent managers (so each starts
            // with an empty cache) and assert that both flows
            // produce consistent, distinct bytes.
            //
            // Without the fix, this test would fail in at least one
            // of the two orderings — whichever path the cache wrote
            // first would have its bytes returned for the second
            // (wrong-purpose) call, silently corrupting the second
            // path's output.

            // Ordering 1: null first, then ""
            const managerNullFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const nullThenEmptyNull  = managerNullFirst.deriveCurrent(KeyUsage.Encryption, null, 32);
            const nullThenEmptyEmpty = managerNullFirst.deriveCurrent(KeyUsage.Encryption, "",   32);

            // Ordering 2: "" first, then null
            const managerEmptyFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const emptyThenNullEmpty = managerEmptyFirst.deriveCurrent(KeyUsage.Encryption, "",   32);
            const emptyThenNullNull  = managerEmptyFirst.deriveCurrent(KeyUsage.Encryption, null, 32);

            // Across both orderings, the same logical path must
            // produce the same bytes — proving the cache returned
            // (or computed) the correct key regardless of which
            // path warmed it.
            expect(nullThenEmptyNull.derivedKey.equals(emptyThenNullNull.derivedKey)).toBe(true);
            expect(nullThenEmptyEmpty.derivedKey.equals(emptyThenNullEmpty.derivedKey)).toBe(true);
            // And the two logical paths must still produce
            // different bytes from each other — pinning the
            // distinction the cache must preserve.
            expect(nullThenEmptyNull.derivedKey.equals(nullThenEmptyEmpty.derivedKey)).toBe(false);
        });

        test("cache returns the same bytes on the second call for the SAME purpose (cache works at all)", () =>
        {
            // Belt-and-braces sanity: the disambiguation fix must
            // not have broken the basic cache. Same purpose, same
            // length → same bytes (and ideally the same Buffer
            // instance, though that's an implementation detail).
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const first  = manager.deriveCurrent(KeyUsage.Encryption, null, 32);
            const second = manager.deriveCurrent(KeyUsage.Encryption, null, 32);
            expect(first.derivedKey.equals(second.derivedKey)).toBe(true);

            const firstEmpty  = manager.deriveCurrent(KeyUsage.Encryption, "", 32);
            const secondEmpty = manager.deriveCurrent(KeyUsage.Encryption, "", 32);
            expect(firstEmpty.derivedKey.equals(secondEmpty.derivedKey)).toBe(true);
        });

        test("HKDF-Expand stream-truncation: a longer derivation contains the shorter derivation as its byte-exact prefix (RFC 5869 §2.3)", () =>
        {
            // RFC 5869 §2.3 defines HKDF-Expand as a single
            // deterministic stream T = T(1) || T(2) || T(3) || ...
            // truncated to the requested length L. So for any
            // pair of lengths L1 < L2 derived from the same
            // (ikm, info, salt), the L1-byte output equals the
            // first L1 bytes of the L2-byte output.
            //
            // This is the property the test in this slot used to
            // claim it pinned (via the title "longer is not a
            // prefix of shorter") but actually asserted the
            // opposite via an object-identity check that was
            // trivially true regardless of the byte contents.
            // Replaced with the real RFC-5869 contract: prefix
            // equality across length pairs.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            // Canonical pair (32 / 64) — the common HKDF sizes
            // when deriving symmetric keys.
            const short = manager.deriveCurrent(KeyUsage.Encryption, "purpose", 32);
            const long  = manager.deriveCurrent(KeyUsage.Encryption, "purpose", 64);
            expect(short.derivedKey.length).toBe(32);
            expect(long.derivedKey.length).toBe(64);
            expect(long.derivedKey.subarray(0, 32).equals(short.derivedKey)).toBe(true);

            // Second pair (16 / 128) — demonstrates the property
            // is not specific to the 32/64 case; it's the
            // general stream-truncation contract holding across
            // an order-of-magnitude length ratio.
            const smaller = manager.deriveCurrent(KeyUsage.Encryption, "other-purpose", 16);
            const larger  = manager.deriveCurrent(KeyUsage.Encryption, "other-purpose", 128);
            expect(smaller.derivedKey.length).toBe(16);
            expect(larger.derivedKey.length).toBe(128);
            expect(larger.derivedKey.subarray(0, 16).equals(smaller.derivedKey)).toBe(true);

            // Sanity counter-positive: the bytes past the short
            // length are genuine HKDF stream output, not zeros or
            // repeats. If the implementation accidentally
            // zero-extended a short derivation to longer lengths
            // (a plausible bug shape) the prefix property above
            // would still hold but this assertion would fail.
            const tail = larger.derivedKey.subarray(16);
            expect(tail.equals(Buffer.alloc(tail.length, 0x00))).toBe(false);
            expect(tail.equals(Buffer.alloc(tail.length, tail[0] ?? 0x00))).toBe(false);
        });

        test("the returned buffer length exactly matches the requested length across a range of sizes", () =>
        {
            // Pins that `length` is honoured end-to-end through
            // the KeyManager's HKDF dispatch, not just at the
            // happy-path 32-byte case. Includes the smallest
            // sensible HKDF output (1 byte), the common cipher
            // key sizes (16, 32), the HMAC-SHA256 block size
            // (64), and a near-cap value to exercise the
            // multi-block HKDF-Expand path.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const lengths = [1, 16, 24, 32, 48, 64, 96, 128, 200] as const;
            for (const length of lengths)
            {
                const result = manager.deriveCurrent(KeyUsage.Encryption, "length-grid", length);
                expect(result.derivedKey.length).toBe(length);
            }
        });

        test("cache disambiguates by length — same purpose at different lengths produces independent cache entries (both orderings)", () =>
        {
            // Regression: the derived-key cache is keyed by
            // (kid, purpose, length). A bug that dropped length
            // from the cache key would silently return the wrong-
            // length buffer for the second call (whichever path
            // warmed the cache first). Both orderings must work
            // correctly — pin them independently on fresh
            // managers so a single-direction bug can't pass.

            // Ordering 1: 32 first, then 64
            const managerShortFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const shortFirst32 = managerShortFirst.deriveCurrent(KeyUsage.Encryption, "cache-by-length", 32);
            const shortFirst64 = managerShortFirst.deriveCurrent(KeyUsage.Encryption, "cache-by-length", 64);
            expect(shortFirst32.derivedKey.length).toBe(32);
            expect(shortFirst64.derivedKey.length).toBe(64);
            // The RFC 5869 stream-truncation property must hold
            // even across cache states — if the cache mis-served
            // a 32-byte buffer for the 64-byte request, the prefix
            // assertion below would fail.
            expect(shortFirst64.derivedKey.subarray(0, 32).equals(shortFirst32.derivedKey)).toBe(true);

            // Ordering 2: 64 first, then 32
            const managerLongFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const longFirst64 = managerLongFirst.deriveCurrent(KeyUsage.Encryption, "cache-by-length", 64);
            const longFirst32 = managerLongFirst.deriveCurrent(KeyUsage.Encryption, "cache-by-length", 32);
            expect(longFirst64.derivedKey.length).toBe(64);
            expect(longFirst32.derivedKey.length).toBe(32);
            // Same prefix property, reversed cache-warming order.
            expect(longFirst64.derivedKey.subarray(0, 32).equals(longFirst32.derivedKey)).toBe(true);

            // Cross-manager consistency: the same (purpose, length)
            // produces byte-identical output regardless of which
            // path warmed the cache first. Without this assertion
            // a cache-key collision that returned random-but-stable
            // wrong bytes from one warming path could pass the
            // single-ordering tests.
            expect(shortFirst32.derivedKey.equals(longFirst32.derivedKey)).toBe(true);
            expect(shortFirst64.derivedKey.equals(longFirst64.derivedKey)).toBe(true);
        });

        test("repeat calls at the same length return the cached buffer (cache works for the length axis specifically)", () =>
        {
            // Belt-and-braces: the broader "cache works at all"
            // test above asserts same-purpose repeat calls. This
            // one adds the length axis explicitly so a regression
            // that broke length-keyed caching (but not purpose-
            // keyed caching) would show up here.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const first32  = manager.deriveCurrent(KeyUsage.Encryption, "repeat-by-length", 32);
            const second32 = manager.deriveCurrent(KeyUsage.Encryption, "repeat-by-length", 32);
            const first64  = manager.deriveCurrent(KeyUsage.Encryption, "repeat-by-length", 64);
            const second64 = manager.deriveCurrent(KeyUsage.Encryption, "repeat-by-length", 64);

            expect(first32.derivedKey.equals(second32.derivedKey)).toBe(true);
            expect(first64.derivedKey.equals(second64.derivedKey)).toBe(true);
        });
    });

    describe("deriveByKid — kid → root key lookup across rotation", () =>
    {
        test("finds the current key by its kid and reports wasRotated=false", () =>
        {
            const currentKey = KeyManager.parseAppKey(TEST_APP_KEY);
            const manager = new KeyManager(currentKey, []);

            const result = manager.deriveByKid(currentKey.kid, KeyUsage.Encryption, null, 32);

            expect(result.derivedKey.length).toBe(32);
            expect(result.wasRotated).toBe(false);
        });

        test("finds a previous key by its kid and reports wasRotated=true", () =>
        {
            const currentKey  = KeyManager.parseAppKey(TEST_APP_KEY);
            const previousKey = KeyManager.parseAppKey(SECONDARY_TEST_APP_KEY);
            const manager = new KeyManager(currentKey, [previousKey]);

            const result = manager.deriveByKid(previousKey.kid, KeyUsage.Encryption, null, 32);

            expect(result.derivedKey.length).toBe(32);
            expect(result.wasRotated).toBe(true);
        });

        test("throws KeyNotFoundError carrying the kid when no key matches", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            let thrown: unknown = null;
            try { manager.deriveByKid("000000", KeyUsage.Encryption, null, 32); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(KeyNotFoundError);
            expect((thrown as KeyNotFoundError).kid).toBe("000000");
        });

        test("derived key matches deriveCurrent's output when looking up the current kid", () =>
        {
            // Round-trip identity: deriving 'purpose-x' under the
            // current key via deriveCurrent must produce the same
            // bytes as deriveByKid(currentKid, 'purpose-x').
            const currentKey = KeyManager.parseAppKey(TEST_APP_KEY);
            const manager = new KeyManager(currentKey, []);

            const viaCurrent = manager.deriveCurrent(KeyUsage.Encryption, "purpose-x", 32);
            const viaKid     = manager.deriveByKid(currentKey.kid, KeyUsage.Encryption, "purpose-x", 32);

            expect(viaCurrent.derivedKey.equals(viaKid.derivedKey)).toBe(true);
        });

        test("a previous key under the same purpose produces DIFFERENT derived bytes from the current key under the same purpose", () =>
        {
            // The whole point of rotation: same purpose, different
            // APP_KEY → different derived material.
            const currentKey  = KeyManager.parseAppKey(TEST_APP_KEY);
            const previousKey = KeyManager.parseAppKey(SECONDARY_TEST_APP_KEY);
            const manager = new KeyManager(currentKey, [previousKey]);

            const viaCurrent  = manager.deriveByKid(currentKey.kid, KeyUsage.Encryption, "purpose-x", 32);
            const viaPrevious = manager.deriveByKid(previousKey.kid, KeyUsage.Encryption, "purpose-x", 32);

            expect(viaCurrent.derivedKey.equals(viaPrevious.derivedKey)).toBe(false);
        });
    });

    describe("key-usage domain separation — encryption and signing keys never coincide", () =>
    {
        // Regression guard for a key-reuse hazard. HKDF-Expand truncates a
        // single (PRK, info) stream to the requested length, so without a
        // usage discriminant in the info string, deriveCurrent(purpose, 32)
        // returns byte-identical material whether it backs an AES-256-GCM
        // cipher or an HMAC-SHA256 signature — one secret feeding two
        // primitives, a key-separation violation. The cookie subsystem signs
        // and encrypts under the SAME purpose at the SAME 32-byte length, so
        // this is the exact collision that must not exist. KeyUsage selects a
        // distinct HKDF namespace per primitive ("voltis.encryption:*" vs
        // "voltis.signing:*") so the two keys stay independent.

        test("same root, same purpose, same length → DIFFERENT bytes for encryption vs signing", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            // 32 bytes is the precise hazard: AES-256-GCM's key length and
            // the signing key length are both 32, so length alone provides
            // no separation — only the usage namespace does.
            const encryptionKey = manager.deriveCurrent(KeyUsage.Encryption, "voltis.http.cookie", 32);
            const signingKey    = manager.deriveCurrent(KeyUsage.Signing,    "voltis.http.cookie", 32);

            expect(encryptionKey.derivedKey.equals(signingKey.derivedKey)).toBe(false);
            // Same root key produced both — the difference is purely the
            // usage namespace, not a different APP_KEY.
            expect(encryptionKey.kid).toBe(signingKey.kid);
        });

        test("the separation holds for the default (null) purpose too, not only user purposes", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const encryptionKey = manager.deriveCurrent(KeyUsage.Encryption, null, 32);
            const signingKey    = manager.deriveCurrent(KeyUsage.Signing,    null, 32);

            expect(encryptionKey.derivedKey.equals(signingKey.derivedKey)).toBe(false);
        });

        test("the derived-key cache does not cross-serve between usages at the same (kid, purpose, length), in both warming orders", () =>
        {
            // The LRU is keyed by (kid, usage, purpose, length). Drop usage
            // from that key and the cookie's encryption and signing keys —
            // identical kid, purpose and length (32) — share one slot, so
            // whichever was computed first is returned for both. Prove the
            // usage segment keeps them apart regardless of which warms the
            // cache first.

            // Order 1: encryption first, then signing.
            const managerEncryptFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const encFirstEnc = managerEncryptFirst.deriveCurrent(KeyUsage.Encryption, "shared", 32);
            const encFirstSig = managerEncryptFirst.deriveCurrent(KeyUsage.Signing,    "shared", 32);

            // Order 2: signing first, then encryption.
            const managerSignFirst = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const sigFirstSig = managerSignFirst.deriveCurrent(KeyUsage.Signing,    "shared", 32);
            const sigFirstEnc = managerSignFirst.deriveCurrent(KeyUsage.Encryption, "shared", 32);

            // Within each order, the two usages differ — no slot sharing.
            expect(encFirstEnc.derivedKey.equals(encFirstSig.derivedKey)).toBe(false);
            expect(sigFirstSig.derivedKey.equals(sigFirstEnc.derivedKey)).toBe(false);

            // Across orders, the same (usage, purpose, length) is stable — a
            // cross-serving cache would have leaked the first-warmed usage's
            // bytes into the second call, breaking these.
            expect(encFirstEnc.derivedKey.equals(sigFirstEnc.derivedKey)).toBe(true);
            expect(encFirstSig.derivedKey.equals(sigFirstSig.derivedKey)).toBe(true);
        });

        test("HKDF-Expand stream-truncation cannot bridge the usages: the signing key is NOT a prefix of a longer encryption derivation", () =>
        {
            // Belt-and-braces against the specific HKDF footgun. If both
            // usages shared an info string, the 32-byte signing key would be
            // the exact 32-byte prefix of a 64-byte encryption derivation
            // (RFC 5869 §2.3). Distinct namespaces break that relationship.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const signing32    = manager.deriveCurrent(KeyUsage.Signing,    "prefix-probe", 32);
            const encryption64 = manager.deriveCurrent(KeyUsage.Encryption, "prefix-probe", 64);

            expect(encryption64.derivedKey.subarray(0, 32).equals(signing32.derivedKey)).toBe(false);
        });

        test("deriveByKid honours usage too — the verify path re-derives a signing key under the signing namespace", () =>
        {
            // The verify path re-derives the signing key via deriveByKid (so
            // a previous key still verifies after rotation). It must select
            // the signing namespace exactly as deriveCurrent does, or a token
            // signed under the current key would fail against its own
            // freshly-derived key.
            const currentKey = KeyManager.parseAppKey(TEST_APP_KEY);
            const manager = new KeyManager(currentKey, []);

            const viaCurrentSigning = manager.deriveCurrent(KeyUsage.Signing, "p", 32);
            const viaKidSigning     = manager.deriveByKid(currentKey.kid, KeyUsage.Signing, "p", 32);
            // deriveByKid(Signing) reproduces deriveCurrent(Signing) for the current kid.
            expect(viaKidSigning.derivedKey.equals(viaCurrentSigning.derivedKey)).toBe(true);

            // And it stays distinct from the encryption key for the same kid / purpose / length.
            const viaKidEncryption = manager.deriveByKid(currentKey.kid, KeyUsage.Encryption, "p", 32);
            expect(viaKidSigning.derivedKey.equals(viaKidEncryption.derivedKey)).toBe(false);
        });
    });

    describe("currentKid", () =>
    {
        test("returns the kid of the constructor's currentKey", () =>
        {
            const currentKey = KeyManager.parseAppKey(TEST_APP_KEY);
            const manager = new KeyManager(currentKey, []);

            expect(manager.currentKid()).toBe(currentKey.kid);
        });

        test("is stable across repeated calls (no internal state mutation)", () =>
        {
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);
            const first  = manager.currentKid();
            const second = manager.currentKid();
            expect(first).toBe(second);
        });
    });

    describe("derived-key cache behavior (observable via determinism)", () =>
    {
        test("repeated derivations for the same (kid, purpose, length) reuse cached output without recomputing", () =>
        {
            // The cache is an internal implementation detail, but
            // its presence is observable via determinism — calling
            // deriveCurrent many times with the same args produces
            // the same bytes. The cache doesn't change correctness,
            // only performance, so this test pins correctness.
            const manager = new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), []);

            const outputs = Array.from({ length: 10 }, () => manager.deriveCurrent(KeyUsage.Encryption, "hot-purpose", 32).derivedKey);

            for (let index = 1; index < outputs.length; index = index + 1)
            {
                expect(outputs[index]!.equals(outputs[0]!)).toBe(true);
            }
        });
    });
});
