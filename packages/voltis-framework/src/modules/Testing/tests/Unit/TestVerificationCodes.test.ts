import { describe, expect, test } from "bun:test";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { TestVerificationCodes } from "@voltis/modules/Testing/Internal/Auth/TestVerificationCodes";

/**
 * The rows of the verification codes table the code suites hold in the
 * fake database. A row keyed or dated differently from the database's
 * would make the fake answer a code's checks with nothing, or a code
 * read as expired, so these cases pin each default and that a case's
 * own values take their place.
 */

describe("TestVerificationCodes.heldRow()", () =>
{
    test("is keyed by column name as Postgres stores it: a code proving user 1's current address, made at STORED_AT, lasting the code life, with no code", () =>
    {
        expect(TestVerificationCodes.heldRow()).toEqual({
            id: "the-code-row",
            user_id: 1,
            purpose: VerificationCodePurpose.VerifyCurrentAddress,
            email: "ada@example.test",
            code_hash: null,
            failed_attempts: 0,
            expires_at: TestUsersTable.STORED_AT.plus({ milliseconds: TestVerificationCodes.CODE_LIFE_MS }),
            send_failed_at: null,
            created_at: TestUsersTable.STORED_AT,
        });
        expect(TestVerificationCodes.TABLE_NAME).toBe("email_verification_codes");
    });

    test("takes each value a case names, a null address and expiry among them, and counts the default expiry from the moment it was made", () =>
    {
        const madeAt = Instant.fromIso("2026-11-16T11:00:00.000Z");
        const failedAt = Instant.fromIso("2026-11-16T11:01:00.000Z");
        const sentOnce = TestVerificationCodes.heldRow({ createdAt: madeAt });
        const failed = TestVerificationCodes.heldRow({
            id: "a-change",
            userId: "7",
            purpose: VerificationCodePurpose.ProveNewAddress,
            email: null,
            codeHash: "$argon2id$stored",
            failedAttempts: 3,
            expiresAt: null,
            sendFailedAt: failedAt,
        });

        expect(sentOnce["expires_at"]).toEqual(madeAt.plus({ milliseconds: TestVerificationCodes.CODE_LIFE_MS }));
        expect(failed).toMatchObject({
            id: "a-change",
            user_id: "7",
            purpose: VerificationCodePurpose.ProveNewAddress,
            email: null,
            code_hash: "$argon2id$stored",
            failed_attempts: 3,
            expires_at: null,
            send_failed_at: failedAt,
        });
    });
});
