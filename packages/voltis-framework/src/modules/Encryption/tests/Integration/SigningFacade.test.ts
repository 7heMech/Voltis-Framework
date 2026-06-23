import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";

import { BoundLockbox } from "@voltis/modules/Encryption/BoundLockbox";
import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { InvalidPayloadError } from "@voltis/modules/Encryption/Errors/InvalidPayloadError";
import { InvalidPurposeError } from "@voltis/modules/Encryption/Errors/InvalidPurposeError";
import { InvalidSignatureError } from "@voltis/modules/Encryption/Errors/InvalidSignatureError";
import { InvalidSignedTokenError } from "@voltis/modules/Encryption/Errors/InvalidSignedTokenError";
import { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { TEST_APP_KEY } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * Integration coverage for the value-preserving **signing** surface
 * reached through the static `Lockbox` facade and the chainable
 * `BoundLockbox` it returns. These tests drive the public API exactly
 * as userland (and the cookie subsystem) does: bind a real
 * `EncryptionManager` via `Lockbox.bind(...)`, then exercise
 * `sign` / `verify` / `tryVerify` and their `forPurpose(...)` /
 * `driver(...)` chained forms against it.
 *
 * Signing is the integrity-only partner of encryption: the value stays
 * readable (recoverable from the token by anyone) while a MAC makes
 * tampering detectable. The wire format is
 *
 *     vs1.<kid>.<base64url(value)>.<base64url(mac)>
 *
 * which is dot-delimited, whereas an encrypted token is a single dot-free
 * base64url JSON blob — so the two formats never collide. Several tests
 * below pin that structural distinction directly.
 */
describe("Lockbox signing facade (sign / verify / tryVerify via the static facade and BoundLockbox)", () =>
{
    let manager: EncryptionManager;

    beforeEach(() =>
    {
        // A real, fully-wired manager — same KeyManager / HKDF / HMAC
        // path a booted app uses, minus the boot machinery. Signing only
        // needs the KeyManager, but binding the full manager keeps the
        // encrypt/decrypt cross-format tests honest too.
        manager = makeEncryptionManager();
        Lockbox.bind(manager);
    });

    afterEach(() =>
    {
        // Each test gets a fresh binding; reset the global slot so a
        // later suite never observes this manager.
        resetGlobalEncryptionManager();
    });

    describe("sign → verify / tryVerify round-trip through the facade", () =>
    {
        test("Lockbox.sign then Lockbox.verify recovers the original value", () =>
        {
            const token = Lockbox.sign("locale=en-GB");
            expect(Lockbox.verify(token)).toBe("locale=en-GB");
        });

        test("Lockbox.sign then Lockbox.tryVerify returns Result.ok carrying the original value", () =>
        {
            const token = Lockbox.sign("user=42");

            const result = Lockbox.tryVerify(token);
            expect(result.ok).toBe(true);
            if (result.ok === false)
            {
                throw new Error("unreachable — a freshly signed token must verify");
            }
            expect(result.value).toBe("user=42");
        });

        test("signing is value-preserving — the value is recoverable from the token by anyone, with no key", () =>
        {
            // Signing provides integrity, not secrecy. The wire format is
            // vs1.<kid>.<base64url(value)>.<base64url(mac)>, so segment 2
            // base64url-decodes straight back to the plaintext. This is the
            // documented contract that separates sign from encrypt.
            const token = Lockbox.sign("theme=dark");

            const valueSegment = token.split(".")[2] as string;
            const recovered = Buffer.from(valueSegment, "base64url").toString("utf8");

            expect(recovered).toBe("theme=dark");
        });

        test("a Buffer value is signed and verify yields its UTF-8 string representation", () =>
        {
            const token = Lockbox.sign(Buffer.from("binary-ish-value", "utf8"));
            expect(Lockbox.verify(token)).toBe("binary-ish-value");
        });
    });

    describe("token structure — a signed token is the scheme-prefixed dot-delimited form", () =>
    {
        test("a signed token starts with the `vs1.` scheme marker and has exactly four dot-delimited segments", () =>
        {
            const token = Lockbox.sign("payload");

            expect(token.startsWith("vs1.")).toBe(true);
            expect(token.split(".").length).toBe(4);
        });
    });

    describe("forPurpose binding — verification only succeeds under the matching purpose and AAD", () =>
    {
        test("forPurpose('x').sign(value, { aad }) verifies under the same purpose and the same AAD", () =>
        {
            const token = Lockbox.forPurpose("email-verification").sign("token-body", { aad: "user:1" });

            const result = Lockbox.forPurpose("email-verification").tryVerify(token, { aad: "user:1" });
            expect(result.ok).toBe(true);
            if (result.ok === false)
            {
                throw new Error("unreachable — matching purpose + AAD must verify");
            }
            expect(result.value).toBe("token-body");
        });

        test("a token signed under purpose A fails verification under purpose B with InvalidSignatureError", () =>
        {
            // The purpose is mixed into the HKDF derivation and into the
            // MAC input, so a purpose mismatch produces a different MAC and
            // verification fails. The rejection comes from the MAC compare
            // (InvalidSignatureError), not a structural decode error.
            const token = Lockbox.forPurpose("alpha").sign("v");

            const result = Lockbox.forPurpose("beta").tryVerify(token);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a purpose mismatch must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("a token signed with no purpose fails verification under a purpose binding with InvalidSignatureError", () =>
        {
            // Purpose enforcement is symmetric: the absence of a purpose on
            // sign is itself part of the bound context, so adding one on
            // verify changes the MAC input and the compare fails.
            const token = Lockbox.sign("v");

            const result = Lockbox.forPurpose("alpha").tryVerify(token);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a missing-vs-present purpose must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("a token signed under one AAD fails verification under a different AAD with InvalidSignatureError", () =>
        {
            // This is the cookie replay defence in miniature: the cookie
            // NAME is bound as AAD, so a value lifted from one name and
            // replayed under another fails verification.
            const token = Lockbox.forPurpose("voltis.http.cookie").sign("session-flag", { aad: "prefs" });

            const result = Lockbox.forPurpose("voltis.http.cookie").tryVerify(token, { aad: "other-cookie" });
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — an AAD mismatch must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("verify throws InvalidSignatureError (rather than returning a Result) when the purpose mismatches", () =>
        {
            // The non-Result verify() surface re-throws the same typed
            // error tryVerify would have captured — the bridge back into
            // the exception system. Pin both the class and a phrase unique
            // to the MAC-compare failure so the throw is the verification
            // failure, not an incidental structural-decode throw.
            const token = Lockbox.forPurpose("alpha").sign("v");

            let thrown: unknown;
            try
            {
                Lockbox.forPurpose("beta").verify(token);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(InvalidSignatureError);
            expect((thrown as InvalidSignatureError).message).toContain("failed verification");
        });

        test("forPurpose(value, { aad }) verified WITHOUT the AAD fails with InvalidSignatureError — AAD presence is bound symmetrically", () =>
        {
            // Mirror of the absent-on-sign / present-on-verify case above:
            // here the AAD is present on sign and absent on verify. The AAD
            // is folded into the MAC input, so dropping it on verify changes
            // the recomputed MAC and the compare fails. This is the second
            // half of the symmetric AAD contract.
            const token = Lockbox.forPurpose("voltis.http.cookie").sign("session-flag", { aad: "prefs" });

            const result = Lockbox.forPurpose("voltis.http.cookie").tryVerify(token);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — dropping the bound AAD on verify must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
            expect(result.error.message).toContain("failed verification");
        });

        test("a null-byte in a forPurpose value is rejected eagerly at the binding call site with InvalidPurposeError", () =>
        {
            // The purpose is the AAD-boundary separator's namesake: a `\x00`
            // inside a purpose would let an attacker shift bytes across the
            // purpose / user-AAD boundary. The guard fires at forPurpose(...)
            // itself — before any sign() call — so the failure surfaces at
            // the developer's binding site, not deep inside the MAC build.
            let thrown: unknown;
            try
            {
                Lockbox.forPurpose("cookie\x00smuggled");
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(InvalidPurposeError);
            expect((thrown as InvalidPurposeError).reason).toBe("contains-null-byte");
        });
    });

    describe("chaining order independence — driver() and forPurpose() compose either way for signing", () =>
    {
        test("forPurpose(P).driver(A).sign(v) and driver(A).forPurpose(P).sign(v) produce byte-identical tokens", () =>
        {
            // Signing has no IV and no cipher round-trip — the MAC is a pure
            // function of (kid, bound context, value). The algorithm binding
            // does not participate in signing at all (see the dedicated test
            // below), so both chain orientations must yield the exact same
            // token bytes. Equality on the whole token is the strongest
            // statement of order independence available here.
            const forwardChain = Lockbox
                .forPurpose("chain-purpose")
                .driver(EncryptionAlgorithm.Aes128Gcm)
                .sign("orientation-payload");

            const reverseChain = Lockbox
                .driver(EncryptionAlgorithm.Aes128Gcm)
                .forPurpose("chain-purpose")
                .sign("orientation-payload");

            expect(forwardChain).toBe(reverseChain);
        });

        test("the algorithm binding does not affect signing — driver(A).sign(v) equals the plain Lockbox.sign(v)", () =>
        {
            // sign / verify use only the purpose (HKDF + MAC input) and the
            // caller AAD; the cipher driver is never consulted. Pinning this
            // means a future change that accidentally threaded the algorithm
            // into the signing MAC would break here.
            const withDriverBinding = Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).sign("driver-irrelevant");
            const withoutBinding = Lockbox.sign("driver-irrelevant");

            expect(withDriverBinding).toBe(withoutBinding);
        });

        test("the latest forPurpose binding along a chain wins — forPurpose(p1).forPurpose(p2) verifies only under p2", () =>
        {
            const token = Lockbox.forPurpose("first").forPurpose("second").sign("v");

            const underSecond = Lockbox.forPurpose("second").tryVerify(token);
            expect(underSecond.ok).toBe(true);

            const underFirst = Lockbox.forPurpose("first").tryVerify(token);
            expect(underFirst.ok).toBe(false);
            if (underFirst.ok === true)
            {
                throw new Error("unreachable — the superseded purpose must not verify");
            }
            expect(underFirst.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("Lockbox.forPurpose(...) and Lockbox.driver(...) both return a BoundLockbox that exposes sign / verify", () =>
        {
            const purposeBound = Lockbox.forPurpose("p");
            const driverBound = Lockbox.driver(EncryptionAlgorithm.Aes256Gcm);

            expect(purposeBound).toBeInstanceOf(BoundLockbox);
            expect(driverBound).toBeInstanceOf(BoundLockbox);
            expect(typeof purposeBound.sign).toBe("function");
            expect(typeof driverBound.verify).toBe("function");
        });

        test("a BoundLockbox.tryVerify of its own signed token returns Result.ok carrying the original value", () =>
        {
            // The chained Result surface mirrors the static one: a BoundLockbox
            // that signed a token verifies it back through its own tryVerify
            // into Result.ok. Exercises BoundLockbox.tryVerify on the success
            // path (the failure path is covered by the mismatch tests above).
            const bound = Lockbox.forPurpose("bound-success");
            const token = bound.sign("carried-value");

            const result = bound.tryVerify(token);
            expect(result.ok).toBe(true);
            if (result.ok === false)
            {
                throw new Error("unreachable — a BoundLockbox must verify its own token");
            }
            expect(result.value).toBe("carried-value");
        });

        test("a token signed under a pinned driver still verifies under a plain purpose binding — the driver never enters the MAC", () =>
        {
            // driver(A).forPurpose(P).sign(v) must verify under
            // forPurpose(P).tryVerify — proving the algorithm binding is
            // irrelevant to the MAC at verify time as well as at sign time.
            // If a future change threaded the algorithm into the signing MAC,
            // this verify would fail because the verify side pins no driver.
            const token = Lockbox
                .driver(EncryptionAlgorithm.Aes128Gcm)
                .forPurpose("driver-then-verify")
                .sign("driver-irrelevant-at-verify");

            const result = Lockbox.forPurpose("driver-then-verify").tryVerify(token);
            expect(result.ok).toBe(true);
            if (result.ok === false)
            {
                throw new Error("unreachable — the driver binding must not change the MAC");
            }
            expect(result.value).toBe("driver-irrelevant-at-verify");
        });
    });

    describe("tampering — any alteration of the signed token fails verification", () =>
    {
        test("flipping the value segment fails verification with InvalidSignatureError", () =>
        {
            // The token decodes structurally (still four base64url segments)
            // but the recomputed MAC no longer matches the supplied one, so
            // the rejection is the MAC-compare path, not a structural decode.
            const token = Lockbox.sign("locale=en-GB");
            const segments = token.split(".");
            segments[2] = Buffer.from("locale=fr-FR", "utf8").toString("base64url");
            const tampered = segments.join(".");

            const result = Lockbox.tryVerify(tampered);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a tampered value must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("flipping the MAC segment fails verification with InvalidSignatureError", () =>
        {
            const token = Lockbox.sign("payload");
            const segments = token.split(".");
            const macBytes = Buffer.from(segments[3] as string, "base64url");
            macBytes[0] = macBytes[0]! ^ 0x01;
            segments[3] = macBytes.toString("base64url");
            const tampered = segments.join(".");

            const result = Lockbox.tryVerify(tampered);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a tampered MAC must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignatureError);
        });

        test("a structurally-malformed token (not four segments) fails with InvalidSignedTokenError, before any MAC compare", () =>
        {
            // The rejection here must come from structural decode
            // (InvalidSignedTokenError) — NOT InvalidSignatureError — because
            // the segment count is wrong, so no key derivation or MAC compare
            // is ever reached. Pinning the specific subclass distinguishes
            // the structural-decode path from the MAC-compare path above.
            const result = Lockbox.tryVerify("not-a-signed-token");
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — garbage must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect(result.error.message).toContain("expected 4 segments");
        });

        test("an empty-string token fails with InvalidSignedTokenError(empty-input), the earliest decode guard", () =>
        {
            // The empty string is rejected by the very first decode guard
            // (length === 0), before the segment split. Pinning the
            // `empty-input` reason distinguishes it from the segment-count
            // path that a non-empty but mis-segmented token would hit.
            const result = Lockbox.tryVerify("");
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — an empty token must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect((result.error as InvalidSignedTokenError).reason).toBe("empty-input");
        });

        test("a four-segment token with the wrong scheme marker fails with InvalidSignedTokenError(unrecognised scheme)", () =>
        {
            // Replacing only the `vs1` scheme leaves the segment count
            // correct, so the decode reaches the scheme check rather than
            // the count check. The reason names the offending scheme, so the
            // rejection is pinned to the scheme guard, not the segment-count
            // or kid-length guards around it.
            const segments = Lockbox.sign("v").split(".");
            segments[0] = "ENC1";

            const result = Lockbox.tryVerify(segments.join("."));
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a wrong-scheme token must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect(result.error.message).toContain("unrecognised scheme 'ENC1'");
        });

        test("a token whose kid is the wrong length fails with InvalidSignedTokenError(field-length:kid), before key lookup", () =>
        {
            // Shortening the kid keeps the scheme and segment count valid, so
            // decode advances past those guards to the kid-length check. This
            // fails structurally — never reaching deriveByKid — so the error
            // is InvalidSignedTokenError(field-length:kid), NOT the
            // KeyNotFoundError a structurally-valid-but-unknown kid produces.
            const segments = Lockbox.sign("v").split(".");
            segments[1] = "abc";

            const result = Lockbox.tryVerify(segments.join("."));
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a malformed kid must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect((result.error as InvalidSignedTokenError).reason).toBe("field-length:kid");
        });

        test("a value segment that is not valid base64url fails with InvalidSignedTokenError(field-encoding:value)", () =>
        {
            // "@@@@" is outside the base64url alphabet and does not survive
            // the decode round-trip, so the value-segment encoding guard
            // fires — the field-encoding:value path, distinct from the
            // missing-field:mac path an empty MAC segment would take.
            const segments = Lockbox.sign("hello").split(".");
            segments[2] = "@@@@";

            const result = Lockbox.tryVerify(segments.join("."));
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a non-base64url value must not verify");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect((result.error as InvalidSignedTokenError).reason).toBe("field-encoding:value");
        });

        test("verify (the throwing surface) re-throws InvalidSignedTokenError for a structurally-malformed token", () =>
        {
            // The non-Result verify() surface bridges a structural-decode
            // failure straight back into the exception system — the same
            // typed error tryVerify would have captured, thrown rather than
            // wrapped. Distinct from the purpose-mismatch verify() throw,
            // which raises InvalidSignatureError from the MAC compare.
            let thrown: unknown;
            try
            {
                Lockbox.verify("not-a-signed-token");
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).message).toContain("expected 4 segments");
        });
    });

    describe("cross-format distinction — a signed token is not an encrypted token and vice versa", () =>
    {
        test("Lockbox.tryDecrypt of a signed token is Result.error with InvalidPayloadError (reason field-type:outer-token)", async () =>
        {
            // A signed token is dot-delimited (vs1.…); the decrypt path
            // expects a single base64url JSON blob. Feeding a signed token
            // to tryDecrypt must fail structurally as a non-Lockbox-envelope
            // input — InvalidPayloadError — never decrypt to garbage.
            const signed = Lockbox.sign("readable-value");

            const result = await Lockbox.tryDecrypt(signed);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a signed token is not a decryptable envelope");
            }
            expect(result.error).toBeInstanceOf(InvalidPayloadError);
            expect((result.error as InvalidPayloadError).reason).toBe("field-type:outer-token");
        });

        test("Lockbox.tryVerify of an encrypted token is Result.error with InvalidSignedTokenError (single segment, not four)", async () =>
        {
            // An encrypted token is a single dot-free base64url blob, so the
            // signed-token decoder sees one segment where it needs four. The
            // rejection is the structural-decode path (segment count), not a
            // MAC compare.
            const encrypted = await Lockbox.encrypt("hidden-value");

            const result = Lockbox.tryVerify(encrypted);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — an encrypted token is not a verifiable signed token");
            }
            expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
            expect(result.error.message).toContain("got 1");
        });

        test("an encrypted token is dot-free while a signed token contains dots — the formats are structurally disjoint", async () =>
        {
            const encrypted = await Lockbox.encrypt("hidden");
            const signed = Lockbox.sign("readable");

            expect(encrypted.includes(".")).toBe(false);
            expect(signed.includes(".")).toBe(true);
        });
    });

    describe("rotation through the facade — verify spans the APP_KEY rotation chain", () =>
    {
        test("a token signed under the old key still verifies after rotation when the old key is kept as a previous key", () =>
        {
            // Sign under the current (old) key.
            const oldManager = makeEncryptionManager();
            Lockbox.bind(oldManager);
            const token = oldManager.sign("rotate-me");

            // Rotate: a fresh APP_KEY becomes current, the old key moves into
            // APP_PREVIOUS_KEYS. The token's kid still resolves to the old
            // key via deriveByKid, so verification succeeds.
            const newRandomKey = `base64:${randomBytes(32).toString("base64")}`;
            const rotatedManager = makeEncryptionManager({ appKey: newRandomKey, previousKeys: [TEST_APP_KEY] });
            Lockbox.bind(rotatedManager);

            const result = Lockbox.tryVerify(token);
            expect(result.ok).toBe(true);
            if (result.ok === false)
            {
                throw new Error("unreachable — a previous-key signature must still verify after rotation");
            }
            expect(result.value).toBe("rotate-me");
        });

        test("once the signing key leaves the rotation chain entirely, verify fails with KeyNotFoundError (not InvalidSignatureError)", () =>
        {
            // The token carries the kid of the key that signed it. If that
            // key is in neither the current slot nor APP_PREVIOUS_KEYS, the
            // kid lookup fails BEFORE any MAC compare — so the error is
            // KeyNotFoundError, the key-lookup path, distinct from the
            // MAC-compare InvalidSignatureError. Pinning the specific
            // subclass guards that the failure point is key lookup, not the
            // compare. Both extend EncryptionError, so tryVerify collapses
            // either into Result.error identically.
            const signingManager = makeEncryptionManager();
            Lockbox.bind(signingManager);
            const token = signingManager.sign("orphaned");

            const unrelatedKey = `base64:${randomBytes(32).toString("base64")}`;
            const strandedManager = makeEncryptionManager({ appKey: unrelatedKey });
            Lockbox.bind(strandedManager);

            const result = Lockbox.tryVerify(token);
            expect(result.ok).toBe(false);
            if (result.ok === true)
            {
                throw new Error("unreachable — a signature from an unheld key must not verify");
            }
            expect(result.error).toBeInstanceOf(KeyNotFoundError);
            expect(result.error).toBeInstanceOf(EncryptionError);
        });

        test("verify (the throwing surface) raises KeyNotFoundError naming the orphaned kid when the signing key has left the chain", () =>
        {
            // The throwing counterpart of the orphaned-key tryVerify above:
            // the structurally-valid token decodes cleanly, but its kid
            // resolves to no held key, so deriveByKid throws KeyNotFoundError
            // BEFORE any MAC compare. Pinning the class plus the kid-naming
            // message phrase distinguishes the key-lookup path from the
            // InvalidSignatureError a held-key-but-bad-MAC token would raise.
            const signingManager = makeEncryptionManager();
            Lockbox.bind(signingManager);
            const token = signingManager.sign("orphaned-throwing");

            const strandedManager = makeEncryptionManager({ appKey: `base64:${randomBytes(32).toString("base64")}` });
            Lockbox.bind(strandedManager);

            let thrown: unknown;
            try
            {
                Lockbox.verify(token);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(KeyNotFoundError);
            expect((thrown as KeyNotFoundError).message).toContain("No known encryption key matches the kid");
        });
    });

    describe("re-binding under test — signing routes through whichever manager is currently bound", () =>
    {
        test("after Lockbox.bind(secondary), a token signed under the secondary verifies and the primary's binding no longer applies", () =>
        {
            // The two managers use different APP_KEYs, so a token signed by
            // the secondary carries the secondary's kid. After re-binding,
            // verify resolves the kid against the secondary — succeeds — while
            // the primary (a different key) could not have produced it.
            const primary = makeEncryptionManager();
            Lockbox.bind(primary);

            const secondary = makeEncryptionManager({ appKey: `base64:${randomBytes(32).toString("base64")}` });
            Lockbox.bind(secondary);

            const token = Lockbox.sign("bound-to-secondary");
            expect(Lockbox.current()).toBe(secondary);
            expect(Lockbox.verify(token)).toBe("bound-to-secondary");
        });
    });

    describe("edge-case values — unusual but legitimate inputs round-trip", () =>
    {
        test("a value containing dots round-trips — the dots live inside the base64url segment, not as delimiters", () =>
        {
            // The token's own delimiter is ".", but the value is base64url-
            // encoded (an alphabet with no "."), so a value full of dots
            // cannot inject extra segments. A naive split-based signer would
            // break here.
            const dotted = "a.b.c.d.e.f";
            const token = Lockbox.sign(dotted);

            expect(token.split(".").length).toBe(4);
            expect(Lockbox.verify(token)).toBe(dotted);
        });

        test("an emoji / surrogate-pair value round-trips byte-for-byte through sign and verify", () =>
        {
            // "🔐" is a surrogate pair (length 2 in UTF-16); signing operates
            // on UTF-8 bytes, so the multi-byte sequence must survive intact.
            const emoji = "🔐 secure 🙂 cookie 😀";
            const token = Lockbox.sign(emoji);

            expect(Lockbox.verify(token)).toBe(emoji);
        });

        test("a value with embedded newlines and tabs round-trips unchanged", () =>
        {
            const whitespaceHeavy = "line-one\nline-two\tindented";
            const token = Lockbox.sign(whitespaceHeavy);

            expect(Lockbox.verify(token)).toBe(whitespaceHeavy);
        });

        test("a very long value (10 000 chars) round-trips through sign and verify", () =>
        {
            const long = "x".repeat(10_000);
            const token = Lockbox.sign(long);

            expect(Lockbox.verify(token)).toBe(long);
        });

        test("a value equal to the literal prototype-pollution key '__proto__' is treated as opaque data and round-trips", () =>
        {
            // Signing never uses the value as an object key — it is encoded
            // straight to base64url bytes — so a "__proto__" value is just
            // text. This pins that signing is value-agnostic.
            const token = Lockbox.sign("__proto__");
            expect(Lockbox.verify(token)).toBe("__proto__");
        });

        test("an empty-string value round-trips — Lockbox.sign('') must verify back to ''", () =>
        {
            // An empty value is a legitimate input (e.g. a deliberately
            // cleared cookie value). Signing it and verifying it recovers the
            // empty string: the empty value base64url-encodes to an empty value
            // segment (vs1.<kid>..<mac>), which decode accepts, and the MAC
            // still authenticates the empty value plus its bound context. A
            // primitive must always verify what it just signed.
            const token = Lockbox.sign("");
            expect(Lockbox.verify(token)).toBe("");
        });

        test("a single-space value round-trips — the non-empty boundary neighbour of the empty-string case verifies cleanly", () =>
        {
            // The minimal non-empty value. Confirms the empty-string failure
            // is specific to the zero-length value segment, not to short
            // values in general — a single space base64url-encodes to a
            // non-empty segment and verifies back unchanged.
            const token = Lockbox.sign(" ");
            expect(Lockbox.verify(token)).toBe(" ");
        });

        test("an empty Buffer value round-trips — the Buffer form of the empty-value boundary", () =>
        {
            // The Buffer counterpart of the empty-string case: a zero-length
            // Buffer encodes to the same empty value segment and verifies back
            // to "", pinning the Buffer path against the same contract.
            const token = Lockbox.sign(Buffer.alloc(0));
            expect(Lockbox.verify(token)).toBe("");
        });
    });
});
