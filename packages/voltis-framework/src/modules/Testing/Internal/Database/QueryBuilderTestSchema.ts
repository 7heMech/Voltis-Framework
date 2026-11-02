import { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidv7 } from "@voltis/modules/Database/Query/Helpers/uuidv7";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import type { GeneratedExpression } from "@voltis/modules/Database/Schema/Types/GeneratedExpression";

/**
 * The table declarations the query-builder suites share, so a shape
 * assertion in one tier reads against the same columns as the tier
 * below it. They are exported as CONSTANTS rather than built by a
 * factory because the type tier reads their literal types: a factory's
 * return would widen `plan` to `string` and the enum's declaration
 * order would stop being visible.
 *
 * Every family the builder supports appears at least once, and the
 * awkward shapes each have a table of their own: a table with no
 * primary key, one with a composite key, one under the `AsIs` naming
 * rule, one under a schema (whose encrypted column derives a
 * schema-qualified purpose), one keyed by a defaulted uuid, and three
 * declaring the `softDeletes` option.
 */

/** The plan enum, declared once so every suite compares against the same type identity and value order. */
export const planType = enumType("plan", ["free", "pro"]);

export const teams = table("teams", {
    id: serial().primaryKey(),
    name: text(),
    journal: text().encrypted().nullable(),
});

export const users = table("users", {
    id: serial().primaryKey(),
    email: text(),
    name: text().nullable(),
    plan: planType.default("free"),
    balance: numeric(),
    loginCount: integer().default(0),
    createdAt: timestamptz(),
    updatedAt: timestamp().nullable(),
    born: date().nullable(),
    wake: time().nullable(),
    meta: jsonb<{ age: number; tags: string[] }>(),
    doc: json<{ note: string }>().nullable(),
    tags: text().array(),
    embedding: vector(3).nullable(),
    search: tsvector().configuration("english").nullable(),
    avatar: bytea().nullable(),
    externalId: uuid(),
    bigCount: bigint(),
    bigCountNumber: bigint("big_count_number").asNumber(),
    active: boolean(),
    journal: text().encrypted().nullable(),
    profile: jsonb<{ bio: string }>().encrypted({ purpose: "users.profile" }).nullable(),
    teamId: integer().nullable().references(() => teams.id),
});

/** A join partner whose rows fan out per user — what a keyset walk over a join has to keep unique. */
export const posts = table("posts", {
    id: serial().primaryKey(),
    userId: integer("user_id"),
    title: text(),
    publishedAt: timestamptz("published_at").nullable(),
});

/** `users` without the encrypted columns: the same shapes, none of the refusals. */
export const archive = table("archive", {
    id: serial().primaryKey(),
    email: text(),
    plan: planType.default("free"),
    createdAt: timestamptz(),
    teamId: integer().nullable(),
});

/** The `AsIs` naming rule, with one per-column override to prove the override outranks the rule. */
export const audit = table(
    "audit",
    {
        auditId: serial().primaryKey(),
        actorName: text(),
        happenedAt: timestamptz("happened_at"),
    },
    { columnNaming: ColumnNaming.AsIs }
);

/** A composite primary key declared through the option. */
export const memberships = table(
    "memberships",
    {
        userId: integer("user_id"),
        teamId: integer("team_id"),
        role: text(),
    },
    { primaryKey: ["userId", "teamId"] }
);

/** No primary key at all — the shape a keyset walk and a nested projection each have to answer for. */
export const notes = table("notes", {
    body: text(),
    writtenAt: timestamptz("written_at"),
});

/** A uuid key the database mints, so the key is optional on insert. */
export const keyed = table("keyed", {
    id: uuid().primaryKey().default(uuidv7()),
    label: text(),
});

/**
 * The same table name under a schema: its encrypted column's purpose
 * carries the schema, so a token never crosses tenants.
 */
export const tenantUsers = table(
    "users",
    {
        id: serial().primaryKey(),
        journal: text().encrypted().nullable(),
    },
    { schema: "tenant_a" }
);

/**
 * The generated-column shapes: an identity key generated always, an
 * identity generated by default, and a stored generated column — the
 * columns a write may not name, beside the ones it may. The thunk
 * carries its return annotation because it names the table's own
 * column.
 */
export const articles = table("articles", {
    id: idPrimaryKey("article_id"),
    legacyNumber: integer().identity({ generation: "by default" }),
    title: text(),
    slug: text().generatedAs((): GeneratedExpression<string> => articles.title.lower(), { stored: true }),
    score: integer().default(0),
    ...timestamps(),
});

/**
 * The read filter's tables, each declaring the `softDeletes` option:
 * `authors` and their `books`, both keyed, and `reviews` of a book,
 * with no primary key — the shape `onlyTrashed()` refuses where a join
 * can fill it with nulls.
 */
export const authors = table("authors", {
    id: serial().primaryKey(),
    name: text(),
    ...softDeletes(),
}, { softDeletes: true });

export const books = table("books", {
    id: serial().primaryKey(),
    authorId: integer("author_id"),
    title: text(),
    ...softDeletes(),
}, { softDeletes: true });

export const reviews = table("reviews", {
    bookId: integer("book_id"),
    body: text(),
    ...softDeletes(),
}, { softDeletes: true });
