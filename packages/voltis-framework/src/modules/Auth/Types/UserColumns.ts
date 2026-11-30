import type { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import type { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * What `userColumns()` returns, spread into a users table's column map:
 * the columns the framework reads and writes for a user. Named so
 * userland can annotate a spread's shape.
 */
export type UserColumns<IdType extends UserIdType = "bigint"> = {
    /** The key: a `bigint` identity read as a number, or a `uuid` the database fills. */
    readonly id: IdType extends "uuid"
        ? TextColumnDefinition<{ type: string; nullable: false; hasDefault: true; primary: true; generated: false }, "uuid">
        : BigintColumnDefinition<{ type: number; nullable: false; hasDefault: false; primary: true; generated: true }, "int8">;

    /** The address the user signs in with, compared without regard to letter case, and unique. */
    readonly email: TextColumnDefinition<Fresh<string>, "citext">;

    /** The hash of the user's password, or `null` for an account that has no password yet. */
    readonly passwordHash: TextColumnDefinition<Override<Fresh<string>, { nullable: true }>, "text">;

    /** When the user proved the address is theirs, or `null` while it is unproven. */
    readonly emailVerifiedAt: TemporalColumnDefinition<Override<Fresh<Instant>, { nullable: true }>, "timestamptz">;

    /**
     * How many times the user has been signed out everywhere. A session
     * keeps the count it was made under, and stops working once the
     * user's count has gone up.
     */
    readonly sessionsInvalidatedCount: NumericColumnDefinition<Override<Fresh<number>, { hasDefault: true }>, "int4">;
};
