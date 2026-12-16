import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "#voltis/modules/Database/Schema/Helpers/bigserial";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { doublePrecision } from "#voltis/modules/Database/Schema/Helpers/doublePrecision";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "#voltis/modules/Database/Schema/Helpers/smallint";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "#voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { varchar } from "#voltis/modules/Database/Schema/Helpers/varchar";

/**
 * The table declarations the database validation rule suites share:
 * a column for every SQL type `.unique()` and `.exists()` check, the
 * families they refuse, and the key shapes the `ignore` option has to
 * answer for. Exported as constants, like the query-builder schema,
 * because the type-level suite reads their literal types.
 */

/** An enum column, which neither field kind may check. */
export const accountPlan = enumType("account_plan", ["free", "pro"]);

export const teams = table("teams", {
    id: idPrimaryKey(),
    name: text(),
    archivedAt: timestamptz().nullable(),
});

/** One column per checkable SQL type, beside the ones the rules refuse. */
export const accounts = table("accounts", {
    id: idPrimaryKey(),
    email: text(),
    nickname: text().nullable(),
    handle: varchar(32),
    login: citext(),
    externalId: uuid(),
    legacyNumber: bigint("legacy_number"),
    sequenceNumber: bigserial("sequence_number"),
    score: smallint(),
    rank: integer(),
    teamId: foreignId(() => teams.id),
    status: text().oneOf(["active", "closed"]),
    balance: numeric(),
    ratio: doublePrecision(),
    settings: jsonb<{ theme: string }>(),
    search: tsvector().nullable(),
    plan: accountPlan.default("free"),
    ledgerNumber: bigint("ledger_number").asBigInt(),
    secret: text().encrypted(),
    ...softDeletes(),
});

/**
 * A table declaring the `softDeletes` option, for how the rules treat
 * retired rows: a `.unique()` check over it counts them, since its
 * unique index still holds them, and an `.exists()` check does not.
 */
export const subscribers = table("subscribers", {
    id: idPrimaryKey(),
    email: text(),
    status: text(),
    ...softDeletes(),
}, { softDeletes: true });

/** A `serial()` key, so `ignore` is checked against the int4 range. */
export const badges = table("badges", {
    id: serial().primaryKey(),
    code: text(),
});

/** A uuid key, so `ignore` must be a uuid. */
export const devices = table("devices", {
    id: uuidPrimaryKey(),
    label: text(),
});

/** An int8 key read as `bigint`, so `ignore` must be a bigint. */
export const ledgerEntries = table("ledger_entries", {
    id: bigint().asBigInt().primaryKey(),
    reference: text(),
});

/** No primary key: `ignore` has nothing to exclude a row by. */
export const auditEntries = table("audit_entries", {
    message: text(),
});

/** A composite primary key: `ignore` takes one value, so it cannot name a row here. */
export const memberships = table(
    "memberships",
    {
        accountId: foreignId(() => accounts.id),
        teamId: foreignId(() => teams.id),
        role: text(),
    },
    { primaryKey: ["accountId", "teamId"] }
);

/** A table on a connection other than the default. */
export const reports = table(
    "reports",
    {
        id: idPrimaryKey(),
        title: text(),
    },
    { connection: "analytics" }
);

/** A table naming a connection the test config never declares. */
export const warehouseRows = table(
    "warehouse_rows",
    {
        id: idPrimaryKey(),
        sku: text(),
    },
    { connection: "warehouse" }
);
