import { describe, expect, test } from "bun:test";

import { InvalidPurposeError } from "#voltis/modules/Encryption/Errors/InvalidPurposeError";
import { EnvelopeFields } from "#voltis/modules/Encryption/Internal/EnvelopeFields";

describe("EnvelopeFields", () =>
{
    describe("versioning constants", () =>
    {
        test("PAYLOAD_VERSION is 1 for the v1 wire format", () =>
        {
            expect(EnvelopeFields.PAYLOAD_VERSION).toBe(1);
        });

        test("SUPPORTED_VERSIONS includes the current PAYLOAD_VERSION", () =>
        {
            // Pins the invariant: whatever PAYLOAD_VERSION is, it
            // must appear in SUPPORTED_VERSIONS. Otherwise the
            // framework would produce payloads it cannot decrypt.
            expect(EnvelopeFields.SUPPORTED_VERSIONS).toContain(EnvelopeFields.PAYLOAD_VERSION);
        });
    });

    describe("field name constants — wire format names", () =>
    {
        test("uses the documented wire-format field names (matches the v1 envelope spec)", () =>
        {
            // The wire format is a contract; renaming any of these
            // breaks every existing encrypted payload. Pin them.
            expect(EnvelopeFields.FIELD_VERSION).toBe("v");
            expect(EnvelopeFields.FIELD_ALG).toBe("alg");
            expect(EnvelopeFields.FIELD_KID).toBe("kid");
            expect(EnvelopeFields.FIELD_IV).toBe("iv");
            expect(EnvelopeFields.FIELD_DATA).toBe("data");
            expect(EnvelopeFields.FIELD_TAG).toBe("tag");
            expect(EnvelopeFields.FIELD_MAC).toBe("mac");
            expect(EnvelopeFields.FIELD_MAC_ALG).toBe("mac_alg");
            expect(EnvelopeFields.FIELD_PURPOSE).toBe("purpose");
        });
    });

    describe("buildAad — canonical AAD format the cipher sees", () =>
    {
        // Format: utf8("v<N>\\x00") || utf8(purpose ?? "") || utf8("\\x00") || (userAad ?? empty)
        //
        // Both the version and the purpose are bound into the
        // cipher's authentication — tampering with either fails
        // decryption. The null separators are mandatory: without
        // them, (purpose="user", userAad="1") would collide with
        // (purpose="user1", userAad="").

        test("default purpose + no user-AAD produces 'v1\\x00\\x00' (4 bytes)", () =>
        {
            const aad = EnvelopeFields.buildAad(1, null, undefined);
            expect(aad.equals(Buffer.from([0x76, 0x31, 0x00, 0x00]))).toBe(true);
            expect(aad.length).toBe(4);
        });

        test("named purpose + no user-AAD inserts the purpose between the version's null and the trailing null", () =>
        {
            const aad = EnvelopeFields.buildAad(1, "email", undefined);
            // "v1\\x00" + "email" + "\\x00"
            const expected = Buffer.concat([
                Buffer.from("v1\x00", "utf8"),
                Buffer.from("email", "utf8"),
                Buffer.from("\x00", "utf8"),
            ]);
            expect(aad.equals(expected)).toBe(true);
        });

        test("default purpose + string user-AAD appends the user-AAD bytes after the trailing null", () =>
        {
            const aad = EnvelopeFields.buildAad(1, null, "user:42");
            const expected = Buffer.concat([
                Buffer.from("v1\x00", "utf8"),
                Buffer.from("\x00", "utf8"),
                Buffer.from("user:42", "utf8"),
            ]);
            expect(aad.equals(expected)).toBe(true);
        });

        test("named purpose + string user-AAD includes both, separated by the null byte", () =>
        {
            const aad = EnvelopeFields.buildAad(1, "session", "user:42");
            const expected = Buffer.concat([
                Buffer.from("v1\x00", "utf8"),
                Buffer.from("session", "utf8"),
                Buffer.from("\x00", "utf8"),
                Buffer.from("user:42", "utf8"),
            ]);
            expect(aad.equals(expected)).toBe(true);
        });

        test("accepts user-AAD as a Buffer with byte-identical handling to the equivalent UTF-8 string", () =>
        {
            const stringRun = EnvelopeFields.buildAad(1, "p", "raw-bytes");
            const bufferRun = EnvelopeFields.buildAad(1, "p", Buffer.from("raw-bytes", "utf8"));
            expect(stringRun.equals(bufferRun)).toBe(true);
        });

        test("changes to the version byte produce different AAD (version is in the bound bytes)", () =>
        {
            const versionOne = EnvelopeFields.buildAad(1, "p", "u");
            const versionTwo = EnvelopeFields.buildAad(2, "p", "u");
            expect(versionOne.equals(versionTwo)).toBe(false);
        });

        test("null separator prevents (purpose, userAad) collision attacks — the canonical example", () =>
        {
            // Without the null separator,
            //   buildAad(1, "user",  "1") = "v1\\x00user1"
            //   buildAad(1, "user1", "" ) = "v1\\x00user1"
            // would collide. With the separator they differ:
            //   buildAad(1, "user",  "1") = "v1\\x00user\\x001"
            //   buildAad(1, "user1", "" ) = "v1\\x00user1\\x00"
            const collisionAttempt = EnvelopeFields.buildAad(1, "user", "1");
            const shiftedField     = EnvelopeFields.buildAad(1, "user1", "");
            expect(collisionAttempt.equals(shiftedField)).toBe(false);
        });

        test("is deterministic — same inputs always produce byte-identical AAD", () =>
        {
            const first  = EnvelopeFields.buildAad(1, "purpose-x", "user:1");
            const second = EnvelopeFields.buildAad(1, "purpose-x", "user:1");
            expect(first.equals(second)).toBe(true);
        });
    });

    describe("buildAad — purpose-null-byte guard (boundary-shift invariant)", () =>
    {
        // The AAD format `v<N>\x00 || purpose || \x00 || userAad`
        // relies on `\x00` being a separator that the purpose
        // cannot contain. Without this guard, a purpose like
        // "foo\x00bar" produces an AAD byte-identical to
        // (purpose="foo", userAad="\x00bar") — an attacker (or
        // careless caller) could shift bytes across the
        // purpose/userAad boundary and produce matching auth tags
        // for distinct semantic inputs, defeating the whole point
        // of the separator.

        test("rejects a purpose containing a single embedded null byte", () =>
        {
            let thrown: unknown = null;
            try { EnvelopeFields.buildAad(1, "foo\x00bar", "user:1"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPurposeError);
            expect((thrown as InvalidPurposeError).reason).toBe("contains-null-byte");
        });

        test("rejects a purpose that is entirely a null byte", () =>
        {
            let thrown: unknown = null;
            try { EnvelopeFields.buildAad(1, "\x00", ""); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPurposeError);
        });

        test("rejects a purpose ending in a null byte (the boundary-shift case the reviewer flagged)", () =>
        {
            // Direct reconstruction of the AAD-collision attack:
            //   buildAad(1, "foo\x00", "bar") would byte-equal
            //   buildAad(1, "foo", "\x00bar") without this guard.
            // Pin the rejection of the first half — the second half
            // (userAad with \x00) is allowed; the guard targets the
            // purpose side where boundary ambiguity lives.
            let thrown: unknown = null;
            try { EnvelopeFields.buildAad(1, "foo\x00", "bar"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPurposeError);
        });

        test("does NOT reject a null byte in userAad — userAad is the last segment with no boundary after it", () =>
        {
            // `\x00` inside userAad creates no ambiguity because
            // userAad has no separator after it. Guarding it would
            // be over-restrictive — userAad is often user-supplied
            // context (`user:${id}`, row IDs, etc.) and may
            // legitimately contain arbitrary bytes when passed as
            // a Buffer.
            expect(() => EnvelopeFields.buildAad(1, "purpose", "\x00bar")).not.toThrow();
            expect(() => EnvelopeFields.buildAad(1, "purpose", "bar\x00baz")).not.toThrow();
            expect(() => EnvelopeFields.buildAad(1, "purpose", Buffer.from([0x00, 0xff]))).not.toThrow();
        });

        test("does NOT reject the null-purpose path (null is structurally distinct from a string containing \\x00)", () =>
        {
            // `purpose === null` means "default purpose, field
            // absent". The guard only fires on string values
            // containing the separator byte — the null path is the
            // framework's own marker for the default-purpose case
            // and bypasses the includes() check entirely.
            expect(() => EnvelopeFields.buildAad(1, null, "anything")).not.toThrow();
            expect(() => EnvelopeFields.buildAad(1, null, undefined)).not.toThrow();
        });

        test("the would-be collision is no longer reachable through the public API", () =>
        {
            // Demonstrate the boundary-shift invariant the guard
            // preserves. The would-be collision pair is:
            //   buildAad(1, "foo\x00", "bar")
            //   buildAad(1, "foo", "\x00bar")
            // The second call now succeeds (userAad may contain
            // \x00); the first call throws. So there is no path
            // through the public API to produce the colliding bytes.
            const allowedSide = EnvelopeFields.buildAad(1, "foo", "\x00bar");
            expect(allowedSide).toBeInstanceOf(Buffer);

            expect(() => EnvelopeFields.buildAad(1, "foo\x00", "bar")).toThrow(InvalidPurposeError);
        });
    });
});
