import { describe, expect, test } from "bun:test";
import * as EncMain from "#voltis/modules/Encryption/main";
import {
    EncryptionError,
    InvalidSignedTokenError,
    InvalidSignatureError,
} from "#voltis/modules/Encryption/main";

/**
 * Export-discipline guard for the signing surface of `Encryption/main.ts`.
 *
 * The signing feature adds two public errors — `InvalidSignedTokenError`
 * (structural decode failure) and `InvalidSignatureError` (MAC verification
 * failure) — both belonging to the existing `EncryptionError` family so a
 * single catch-all `{ exceptions: [EncryptionError], handler }` mapping covers
 * them. The `SignedTokenSerializer` that produces and decodes the tokens is a
 * framework internal and must never leak through the barrel.
 *
 * These tests pin both directions so export drift is caught: a removal of
 * either public error fails the "is exported" block, and an accidental
 * re-export of the serializer fails the "stays internal" block.
 */
describe("Encryption/main.ts signing public API export discipline", () =>
{
    describe("signing errors are exported and belong to the EncryptionError family", () =>
    {
        test("InvalidSignedTokenError is exported as a constructable class", () =>
        {
            // A removed export evaluates to `undefined`, whose typeof is
            // "undefined" — so this fails loud rather than passing vacuously.
            expect(typeof EncMain.InvalidSignedTokenError).toBe("function");
        });

        test("InvalidSignatureError is exported as a constructable class", () =>
        {
            expect(typeof EncMain.InvalidSignatureError).toBe("function");
        });

        test("the directly-imported bindings match the namespace exports", () =>
        {
            expect(InvalidSignedTokenError).toBe(EncMain.InvalidSignedTokenError);
            expect(InvalidSignatureError).toBe(EncMain.InvalidSignatureError);
        });

        test("an InvalidSignedTokenError instance is an instanceof the exported EncryptionError base", () =>
        {
            // Pins the catch-all dispatch contract: a structural-decode failure
            // must be reachable by a single `{ exceptions: [EncryptionError] }`
            // handler mapping. Breaking the prototype chain breaks this.
            const error = new InvalidSignedTokenError("wrong segment count");

            expect(error).toBeInstanceOf(InvalidSignedTokenError);
            expect(error).toBeInstanceOf(EncryptionError);
        });

        test("an InvalidSignatureError instance is an instanceof the exported EncryptionError base", () =>
        {
            // Same catch-all contract for the MAC-verification failure path.
            const error = new InvalidSignatureError();

            expect(error).toBeInstanceOf(InvalidSignatureError);
            expect(error).toBeInstanceOf(EncryptionError);
        });
    });

    describe("internal signing machinery stays out of the public barrel", () =>
    {
        test("SignedTokenSerializer is NOT exported from Encryption/main.ts (framework internal)", () =>
        {
            // A failure here means the token serializer was accidentally
            // re-exported — userland signs / verifies only via the public
            // Lockbox facade and reads signed cookies via `request.signedCookie(...)`.
            expect("SignedTokenSerializer" in EncMain).toBe(false);
        });
    });
});
