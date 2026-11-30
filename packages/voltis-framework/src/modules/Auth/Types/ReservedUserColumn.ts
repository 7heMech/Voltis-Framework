/**
 * A column of the users table that only the framework sets, which
 * `Auth.createUser()` never takes from its input.
 */
export type ReservedUserColumn = "id" | "passwordHash" | "emailVerifiedAt" | "sessionsInvalidatedCount";
