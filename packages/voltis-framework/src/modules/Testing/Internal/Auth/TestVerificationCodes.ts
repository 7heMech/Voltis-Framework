import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { VerificationCodePurpose } from "#voltis/modules/Auth/Enums/VerificationCodePurpose";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/** What a case may set on a row of the verification codes table; everything else is the default `heldRow()` gives. */
export type HeldVerificationCodeRowValues = {
    readonly id?: string;
    readonly userId?: number | string;
    readonly purpose?: VerificationCodePurpose;
    readonly email?: string | null;
    readonly codeHash?: string | null;
    readonly failedAttempts?: number;
    readonly expiresAt?: Instant | null;
    readonly sendFailedAt?: Instant | null;
    readonly createdAt?: Instant;
};

/**
 * Rows of the verification codes table as the fake database holds them,
 * for the suites about a code: the code store, a change of address, and
 * a stream a confirmed change ends. A row is keyed by column name as
 * Postgres stores it, or the fake answers a select with nothing, and is
 * dated at `TestUsersTable.STORED_AT`, the moment the auth suites freeze
 * the clock at, so a row made "now" reads as just made.
 */
export class TestVerificationCodes
{
    public static readonly displayName: string = "TestVerificationCodes";

    /** The table's name under the fixture config. */
    public static readonly TABLE_NAME: string = AuthSettings.fromConfig(authConfig).tableNames.verificationCodes;

    /** How long a code lasts under the fixture config, which a row's default expiry is counted from. */
    public static readonly CODE_LIFE_MS: number = AuthSettings.fromConfig(authConfig).verificationCodeExpiryMs;

    /**
     * A row as the fake database holds it. The defaults are a code that
     * proves user 1's current address, `ada@example.test`, with no wrong
     * tries, made at `STORED_AT` and lasting the fixture's code life, and
     * no code at all: a case that types a code gives its hash.
     */
    public static heldRow(values: HeldVerificationCodeRowValues = {}): DatabaseRow
    {
        const madeAt = values.createdAt ?? TestUsersTable.STORED_AT;

        return {
            id: values.id ?? "the-code-row",
            user_id: values.userId ?? 1,
            purpose: values.purpose ?? VerificationCodePurpose.VerifyCurrentAddress,
            email: values.email === undefined ? "ada@example.test" : values.email,
            code_hash: values.codeHash ?? null,
            failed_attempts: values.failedAttempts ?? 0,
            expires_at: values.expiresAt === undefined ? madeAt.plus({ milliseconds: TestVerificationCodes.CODE_LIFE_MS }) : values.expiresAt,
            send_failed_at: values.sendFailedAt ?? null,
            created_at: madeAt,
        } as DatabaseRow;
    }
}
