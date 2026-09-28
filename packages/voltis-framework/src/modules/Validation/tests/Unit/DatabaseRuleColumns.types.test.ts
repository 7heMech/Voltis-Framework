import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { v } from "@voltis/modules/Validation/Helpers/v";
import {
    accounts,
    badges,
    teams,
} from "@voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";
import type { InferSchema } from "@voltis/modules/Validation/Types/InferSchema";
import type { NumberField } from "@voltis/modules/Validation/Fields/NumberField";
import type { StringField } from "@voltis/modules/Validation/Fields/StringField";

/**
 * Which columns `.unique()` and `.exists()` accept is decided by the
 * column's family and SQL type, not its cell type alone: a string field
 * checks text columns and a plain `bigint()`, a number field checks
 * integer columns, and neither checks a column whose equality is not
 * the rule's — `numeric`, floats, JSON, full-text, enums, encrypted
 * columns, a `oneOf()` column a free string could miss, or an int8 read
 * in the other field's shape. The options are typed against the checked
 * column's own table, so a `where` over another alias is refused too.
 *
 * The teeth are in `bun run typecheck`: every `@ts-expect-error` below
 * must still be an error, and every positive must still compile.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const optionalEmailField = v.string().optional().unique(accounts.email);
const nullableTeamField = v.number().nullable().exists(teams.id);
const registration = v.schema({
    email: v.string().unique(accounts.email),
    teamId: v.number().exists(teams.id),
});

type _ChainShapes = [
    // The rules return the field itself, so presence and nullability carry through.
    Expect<Equal<typeof optionalEmailField, StringField<true, false>>>,
    Expect<Equal<typeof nullableTeamField, NumberField<false, true>>>,

    // A database rule changes nothing about the validated payload's type.
    Expect<Equal<InferSchema<typeof registration["shape"]>, { email: string; teamId: number }>>,
];

/** Never called: the columns and options a caller SHOULD be able to write. */
function acceptedColumnsAndOptions(): void
{
    // String fields: every text SQL type, and an int8 read as strings.
    v.string().unique(accounts.email);
    v.string().unique(accounts.nickname);
    v.string().unique(accounts.handle);
    v.string().unique(accounts.login);
    v.string().exists(accounts.externalId);
    v.string().exists(accounts.legacyNumber);
    v.string().unique(accounts.sequenceNumber);

    // Number fields: every integer SQL type, int8 keys read as numbers included.
    v.number().unique(accounts.score);
    v.number().unique(accounts.rank);
    v.number().exists(badges.id);
    v.number().exists(teams.id);
    v.number().exists(accounts.teamId);

    // ignore takes each key's cell type; undefined leaves the option out.
    v.string().unique(accounts.email, { ignore: 42 });
    v.string().unique(accounts.email, { ignore: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11" });
    v.string().unique(accounts.email, { ignore: 42n });
    v.string().unique(accounts.email, { ignore: undefined });

    // where takes a boolean expression over the checked column's own table.
    v.string().unique(accounts.email, { where: accounts.deletedAt.isNull() });
    v.string().unique(accounts.email, { ignore: 42, where: accounts.status.eq("active") });
    v.number().exists(teams.id, { where: teams.archivedAt.isNull() });
    v.number().exists(teams.id, { where: undefined });
}

/** Never called: declared so the compiler checks each directive is still an error. */
function refusedColumns(): void
{
    // @ts-expect-error — numeric equality is decimal, not the text a string field hands over.
    v.string().unique(accounts.balance);

    // @ts-expect-error — a float column's equality is not a string's.
    v.string().unique(accounts.ratio);

    // @ts-expect-error — a JSON document is not compared as text.
    v.string().unique(accounts.settings);

    // @ts-expect-error — a full-text vector is not compared as text.
    v.string().unique(accounts.search);

    // @ts-expect-error — an enum column compares as its enum type, not as free text.
    v.string().unique(accounts.plan);

    // @ts-expect-error — a oneOf() column holds only its listed values; a free string field could hand it anything.
    v.string().unique(accounts.status);

    // @ts-expect-error — an encrypted column's ciphertext never equals the input.
    v.string().unique(accounts.secret);

    // @ts-expect-error — an int4 column is a number field's to check.
    v.string().unique(accounts.rank);

    // @ts-expect-error — an int8 key read as numbers is a number field's to check.
    v.string().exists(teams.id);

    // @ts-expect-error — an int8 read as bigints fits neither field.
    v.string().unique(accounts.ledgerNumber);

    // @ts-expect-error — a text column is a string field's to check.
    v.number().unique(accounts.email);

    // @ts-expect-error — a uuid column is a string field's to check.
    v.number().exists(accounts.externalId);

    // @ts-expect-error — an int8 read as strings is a string field's to check.
    v.number().exists(accounts.legacyNumber);

    // @ts-expect-error — a bigserial read as strings is a string field's to check.
    v.number().exists(accounts.sequenceNumber);

    // @ts-expect-error — an int8 read as bigints fits neither field.
    v.number().unique(accounts.ledgerNumber);

    // @ts-expect-error — numeric equality is not an integer key's.
    v.number().unique(accounts.balance);

    // @ts-expect-error — a float column is not an integer key.
    v.number().unique(accounts.ratio);
}

/** Never called: values that are not a declared table's column at all. */
function refusedNonColumns(): void
{
    const recent = builders.from(accounts).select(accounts.email).as("recent");

    // @ts-expect-error — a named query's column belongs to no declared table.
    v.string().unique(recent.email);

    // @ts-expect-error — an expression over a column is not a column.
    v.string().unique(accounts.email.lower());

    // @ts-expect-error — a column is named by reference, never by a string.
    v.string().unique("accounts.email");

    // @ts-expect-error — the table itself is not one of its columns.
    v.string().unique(accounts);
}

/** Never called: options the checked column's table cannot honour. */
function refusedOptions(): void
{
    // @ts-expect-error — where may only reference the checked column's own table.
    v.string().unique(accounts.email, { where: teams.archivedAt.isNull() });

    // @ts-expect-error — an expression reaching another table as well is refused by it.
    v.string().unique(accounts.email, { where: accounts.deletedAt.isNull().and(teams.archivedAt.isNull()) });

    // @ts-expect-error — where may only reference the checked column's own table.
    v.number().exists(accounts.teamId, { where: teams.archivedAt.isNull() });

    // @ts-expect-error — where takes a boolean condition, not a column's value.
    v.string().unique(accounts.email, { where: accounts.email });

    // @ts-expect-error — null ignores nothing; the option is left out instead.
    v.string().unique(accounts.email, { ignore: null });

    // @ts-expect-error — a key is a string, number or bigint.
    v.string().unique(accounts.email, { ignore: true });

    // @ts-expect-error — exists has no ignore option: there is no row being updated to exclude.
    v.number().exists(teams.id, { ignore: 1 });
}

describe("database rule column and option types", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const chainShapes: _ChainShapes = [true, true, true];

        expect(chainShapes).not.toContain(false);
        expect(typeof acceptedColumnsAndOptions).toBe("function");
        expect(typeof refusedColumns).toBe("function");
        expect(typeof refusedNonColumns).toBe("function");
        expect(typeof refusedOptions).toBe("function");
    });
});
