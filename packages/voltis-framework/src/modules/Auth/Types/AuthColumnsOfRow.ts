/** The columns a users table must carry for the framework, by the type each has in a row. */
export interface AuthColumnsOfRow
{
    readonly id: number | string;
    readonly email: string;
    readonly passwordHash: string | null;
    readonly emailVerifiedAt: unknown;
    readonly sessionsInvalidatedStamp: string;
}
