import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { check } from "#voltis/modules/Database/Schema/Helpers/check";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "#voltis/modules/Database/Schema/Helpers/index";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import { varchar } from "#voltis/modules/Database/Schema/Helpers/varchar";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { GeneratedExpression } from "#voltis/modules/Database/Schema/Types/GeneratedExpression";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/**
 * The declaration model against a real server: every fact a
 * declaration records — an identity, a generation expression, a
 * length, a precision, a referential action, a nulls-not-distinct
 * unique, a derived constraint name — is a claim about what the
 * SERVER will do with the mirrored DDL, and only the server can
 * confirm it. The fake tiers pin the declaration's own checks and the
 * builder's build-time refusals; this file pins the truth those
 * checks stand in for: the SQLSTATE the server answers when the
 * refusal is bypassed with raw SQL, the value the server rounds or
 * refuses, the row a referential action leaves behind, and the names
 * the catalogue actually holds beside the names `table()` derived.
 *
 * Two facts here are paired deliberately with fake-tier cases. The
 * `428C9` cases are the server side of the builder's `values() cannot
 * set` refusal; the catalogue names are the server side of
 * `ConstraintNameFactory`'s convention. And the int8 identity read as
 * a NUMBER through `idPrimaryKey()` is the declared-decode twin of the
 * raw driver reading the same column as a string (`WiringLifecycle`).
 *
 * The tables are declared at module scope and mirrored by hand-written
 * DDL in `beforeAll` — the declaration model emits no DDL, so the
 * mirror is the test's own statement of what each declaration means
 * on the server. The two over-long names are the exception: `table()`
 * refuses them, so their cases create them raw and pin the refusal
 * beside what the server did with the same name.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "schema_declarations" });

const APPLICATION_NAME = "voltis-live-schema-declarations";

/**
 * Bound as a title on every failing write, so a redacted failure must
 * never render it.
 */
const BOUND_SENTINEL = "sentinel-title-8f1c2e";

/**
 * Sixty ASCII characters: within the identifier limit as a table
 * name, over it once `_pkey` is appended.
 */
const LONG_ASCII_TABLE_NAME = `voltis_live_schema_${"x".repeat(41)}`;

/**
 * Sixty-three BYTES (nineteen ASCII plus twenty-two two-byte `é`):
 * exactly the identifier limit as a table name, over it once `_pkey`
 * is appended — and, being multibyte, a name whose truncation must
 * stop at a character boundary rather than a byte count.
 */
const LONG_MULTIBYTE_TABLE_NAME = `voltis_live_schema_${"é".repeat(22)}`;

const teams = table("voltis_live_schema_teams", {
    id: idPrimaryKey(),
    name: text(),
});

const articles = table("voltis_live_schema_articles", {
    id: idPrimaryKey("article_id"),
    legacyNumber: integer().identity({ generation: "by default" }),
    title: text(),
    code: varchar(5).default("abc"),
    amount: numeric(5, 2).default("0"),
    happenedAt: timestamptz(3).nullable(),
    slug: text().generatedAs((): GeneratedExpression<string> => articles.title.lower(), { stored: true }),
    teamId: foreignId(() => teams.id, { onDelete: "set null" }).nullable(),
    ...timestamps(),
}, {
    checks: (t) => [check("voltis_live_schema_articles_amount_check", t.amount.gte("0"))],
});

const members = table("voltis_live_schema_members", {
    userId: bigint("user_id").asNumber(),
    teamId: foreignId(() => teams.id, { onDelete: "cascade" }),
}, {
    primaryKey: ["userId", "teamId"],
});

const invites = table("voltis_live_schema_invites", {
    id: idPrimaryKey(),
    code: text().nullable(),
}, {
    uniques: (t) => [unique(t.code).nullsNotDistinct()],
});

const distinctInvites = table("voltis_live_schema_invites_distinct", {
    id: idPrimaryKey(),
    code: text().nullable().unique(),
});

/**
 * One table carrying every naming shape the factory derives — a
 * primary key, a column's own unique and foreign key, a composite
 * unique, a composite foreign key, and an index over a column, a
 * function, an arbitrary expression and an ordered pair — mirrored
 * by DDL that lets the server choose every name itself.
 */
const named = table("voltis_live_schema_named", {
    id: bigint().asNumber().primaryKey(),
    teamId: foreignId(() => teams.id),
    userId: bigint("user_id").asNumber().nullable(),
    email: text().unique().nullable(),
    createdAt: timestamptz(3).default(now()),
}, {
    uniques: (t) => [unique(t.teamId, t.email)],
    indexes: (t) => [
        index(t.teamId),
        index(t.email.lower()),
        index(t.teamId.plus(1)),
        index(t.teamId, t.createdAt.desc()),
    ],
    foreignKeys: (t) => [foreignKey(t.userId, t.teamId).references(() => [members.userId, members.teamId])],
});

async function withConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

function captureSchemaDefinitionError(declaration: () => unknown): SchemaDefinitionError
{
    try
    {
        declaration();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the declaration to throw SchemaDefinitionError, but it returned");
}

/**
 * The derived primary-key name of a table declared with one — a table
 * without a key is a fixture mistake here, never a `null` to compare.
 */
function primaryKeyNameOf(definition: TableDefinition): string
{
    if (definition.primaryKeyName === null)
    {
        throw new Error(`expected '${definition.name}' to declare a primary key, but it derives no primary key name`);
    }

    return definition.primaryKeyName;
}

/**
 * The name of the first unique constraint a table declares — a table
 * declaring none is a fixture mistake here, never a missing name to
 * compare.
 */
function firstUniqueConstraintNameOf(definition: TableDefinition): string
{
    const [firstUniqueConstraint] = definition.uniqueConstraints;

    if (firstUniqueConstraint === undefined)
    {
        throw new Error(`expected '${definition.name}' to declare a unique constraint, but it declares none`);
    }

    return firstUniqueConstraint.name;
}

/**
 * A server failure, narrowed: the class, its SQLSTATE, and the bound
 * sentinel withheld from the message.
 */
function expectServerRefusal(rejection: unknown, sqlState: string): QueryExecutionError
{
    expect(rejection).toBeInstanceOf(QueryExecutionError);
    expect((rejection as QueryExecutionError).sqlState).toBe(sqlState);
    expect((rejection as Error).message).not.toContain(BOUND_SENTINEL);

    return rejection as QueryExecutionError;
}

/**
 * The names of a table's primary key, unique, check and foreign-key
 * constraints as the catalogue holds them. Filtered by kind because
 * the server also catalogues every column's not-null constraint under
 * a generated `<table>_<column>_not_null` name, which no declaration
 * derives.
 */
async function catalogueConstraintNames(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select conname from pg_constraint where conrelid = $1::regclass and contype in ('p', 'u', 'c', 'f')",
        [tableName]
    );

    return result.rows.map((row) => String(row["conname"])).sort();
}

async function catalogueIndexNames(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute("select indexname from pg_indexes where tablename = $1", [tableName]);

    return result.rows.map((row) => String(row["indexname"])).sort();
}

/**
 * The one primary-key constraint of a table, with the byte and
 * character lengths the server measures.
 */
async function primaryKeyConstraintOf(quotedTableName: string): Promise<{ name: string; bytes: number; characters: number }>
{
    const result = await harness.adminExecute(
        "select conname, octet_length(conname) as bytes, length(conname) as characters "
            + "from pg_constraint where conrelid = $1::regclass and contype = 'p'",
        [quotedTableName]
    );

    expect(result.rows).toHaveLength(1);

    return {
        name: String(result.rows[0]?.["conname"]),
        bytes: Number(result.rows[0]?.["bytes"]),
        characters: Number(result.rows[0]?.["characters"]),
    };
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_schema_teams (
            id bigint generated always as identity primary key,
            name text not null
        );
        create table voltis_live_schema_articles (
            article_id bigint generated always as identity primary key,
            legacy_number integer generated by default as identity not null,
            title text not null,
            code varchar(5) not null default 'abc',
            amount numeric(5, 2) not null default 0,
            happened_at timestamptz(3) null,
            slug text generated always as (lower(title)) stored,
            team_id bigint null references voltis_live_schema_teams (id) on delete set null,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now(),
            constraint voltis_live_schema_articles_amount_check check (amount >= 0)
        );
        create table voltis_live_schema_members (
            user_id bigint not null,
            team_id bigint not null references voltis_live_schema_teams (id) on delete cascade,
            primary key (user_id, team_id)
        );
        create table voltis_live_schema_invites (
            id bigint generated always as identity primary key,
            code text null,
            unique nulls not distinct (code)
        );
        create table voltis_live_schema_invites_distinct (
            id bigint generated always as identity primary key,
            code text null unique
        );
        create table voltis_live_schema_named (
            id bigint primary key,
            team_id bigint not null references voltis_live_schema_teams (id),
            user_id bigint null,
            email text null unique,
            created_at timestamptz(3) not null default now(),
            unique (team_id, email),
            foreign key (user_id, team_id) references voltis_live_schema_members (user_id, team_id)
        );
        create index on voltis_live_schema_named (team_id);
        create index on voltis_live_schema_named (lower(email));
        create index on voltis_live_schema_named ((team_id + 1));
        create index on voltis_live_schema_named (team_id, created_at desc);
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // Each case owns the tables outright — and the sequences, so an
    // identity read as `1` is this case's first row, never a leftover.
    await harness.adminExecuteRaw(`
        truncate
            voltis_live_schema_named,
            voltis_live_schema_members,
            voltis_live_schema_articles,
            voltis_live_schema_invites,
            voltis_live_schema_invites_distinct,
            voltis_live_schema_teams
        restart identity cascade;
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_schema_named;
            drop table if exists voltis_live_schema_members;
            drop table if exists voltis_live_schema_articles;
            drop table if exists voltis_live_schema_invites;
            drop table if exists voltis_live_schema_invites_distinct;
            drop table if exists voltis_live_schema_teams;
            drop table if exists ${LONG_ASCII_TABLE_NAME};
            drop table if exists "${LONG_MULTIBYTE_TABLE_NAME}";
        `);
    }

    await harness.stop();
});

describe("schema declarations against Postgres", () => {
    describe("identity columns", () => {
        liveTest("idPrimaryKey() reads the server's int8 identity back as a NUMBER, and the sequence counts from 1", async () => {
            const [first, second] = await withConnection(async (connection) => [
                await connection.insert(articles).values({ title: "first" }).returning(articles.id, articles.legacyNumber).firstOrFail(),
                await connection.insert(articles).values({ title: "second" }).returning(articles.id, articles.legacyNumber).firstOrFail(),
            ]);

            // The declared decode, not the raw driver's: the same
            // column read without a declaration arrives as a string.
            expect(typeof first.id).toBe("number");
            expect(first.id).toBe(1);
            expect(second.id).toBe(2);
            expect(first.legacyNumber).toBe(1);
            expect(second.legacyNumber).toBe(2);

            const stored = await harness.adminExecute("select article_id::int as id from voltis_live_schema_articles order by article_id");

            expect(stored.rows.map((row) => row["id"])).toEqual([1, 2]);
        });

        liveTest("a by-default identity takes a supplied value, and the sequence itself is untouched by it", async () => {
            const legacyNumbers = await withConnection(async (connection) => [
                (await connection.insert(articles).values({ title: "omitted" }).returning(articles.legacyNumber).firstOrFail()).legacyNumber,
                (await connection.insert(articles).values({ title: "supplied", legacyNumber: 500 }).returning(articles.legacyNumber).firstOrFail()).legacyNumber,
                (await connection.insert(articles).values({ title: "omitted again" }).returning(articles.legacyNumber).firstOrFail()).legacyNumber,
            ]);

            // The supplied 500 never advanced the sequence: the next
            // omitted row takes 2, not 501.
            expect(legacyNumbers).toEqual([1, 500, 2]);
        });

        liveTest("a raw insert naming the generated-always key is refused by the SERVER as 428C9 — the truth behind the builder's values() refusal", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.statement(
                        "insert into voltis_live_schema_articles (article_id, title) values ($1, $2)",
                        [5, BOUND_SENTINEL]
                    )
                )
            );

            const refusal = expectServerRefusal(rejection, "428C9");

            expect(refusal.message).toContain("article_id");
            expect(refusal.sql).toContain("$1");
            expect(await harness.adminExecute("select count(*)::int as total from voltis_live_schema_articles")).toMatchObject({ rows: [{ total: 0 }] });
        });
    });

    describe("generated columns", () => {
        liveTest("a raw insert naming the stored generated column is refused by the SERVER as 428C9", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.statement(
                        "insert into voltis_live_schema_articles (title, slug) values ($1, $2)",
                        [BOUND_SENTINEL, "hand-written"]
                    )
                )
            );

            const refusal = expectServerRefusal(rejection, "428C9");

            expect(refusal.message).toContain("slug");
        });

        liveTest("the stored slug is computed by the server on insert and recomputed when the title changes", async () => {
            const { afterInsert, afterUpdate } = await withConnection(async (connection) => {
                const inserted = await connection.insert(articles).values({ title: "Hello World" }).returning(articles.id, articles.slug).firstOrFail();

                await connection.update(articles).set({ title: "New Title" }).where(articles.id.eq(inserted.id)).execute();

                return {
                    afterInsert: inserted.slug,
                    afterUpdate: (await connection.from(articles).select(articles.slug).where(articles.id.eq(inserted.id)).firstOrFail()).slug,
                };
            });

            expect(afterInsert).toBe("hello world");
            expect(afterUpdate).toBe("new title");
            expect((await harness.adminExecute("select slug from voltis_live_schema_articles")).rows).toEqual([{ slug: "new title" }]);
        });
    });

    describe("unique constraints over NULL", () => {
        liveTest("nullsNotDistinct() makes a second NULL code a 23505 duplicate", async () => {
            const { rejection, stillUsable } = await withConnection(async (connection) => {
                await connection.insert(invites).values({ code: null }).execute();

                return {
                    rejection: await FailureCapture.rejection(() => connection.insert(invites).values({ code: null }).execute()),
                    stillUsable: await connection.from(invites).count(),
                };
            });

            expect(rejection).toBeInstanceOf(UniqueViolationError);
            expect((rejection as UniqueViolationError).sqlState).toBe("23505");

            // The server's own constraint field names the constraint the
            // declaration derived — compared as a field, never read out
            // of the (localised) message.
            expect((rejection as UniqueViolationError).constraintName).toBe(firstUniqueConstraintNameOf(invites.$definition));
            expect(stillUsable).toBe(1);
        });

        liveTest("a distinct-by-default unique takes two NULL codes as two rows", async () => {
            const total = await withConnection(async (connection) => {
                await connection.insert(distinctInvites).values([{ code: null }, { code: null }]).execute();

                return await connection.from(distinctInvites).count();
            });

            expect(total).toBe(2);
            expect((await harness.adminExecute("select count(*)::int as total from voltis_live_schema_invites_distinct")).rows).toEqual([{ total: 2 }]);
        });
    });

    describe("referential actions", () => {
        liveTest("onDelete 'set null' leaves the article with a NULL teamId once its team is deleted", async () => {
            const { before, after } = await withConnection(async (connection) => {
                const team = await connection.insert(teams).values({ name: "core" }).returning(teams.id).firstOrFail();
                const article = await connection.insert(articles).values({ title: "linked", teamId: team.id }).returning(articles.id).firstOrFail();

                const before = await connection.from(articles).select(articles.teamId).where(articles.id.eq(article.id)).firstOrFail();

                await connection.delete(teams).where(teams.id.eq(team.id)).execute();

                const after = await connection.from(articles).select(articles.teamId).where(articles.id.eq(article.id)).firstOrFail();

                return { before: before.teamId, after: after.teamId };
            });

            expect(before).toBe(1);
            expect(after).toBeNull();
            expect((await harness.adminExecute("select team_id from voltis_live_schema_articles")).rows).toEqual([{ team_id: null }]);
        });

        liveTest("onDelete 'cascade' removes the member row along with its team", async () => {
            const { before, after } = await withConnection(async (connection) => {
                const team = await connection.insert(teams).values({ name: "core" }).returning(teams.id).firstOrFail();

                await connection.insert(members).values({ userId: 7, teamId: team.id }).execute();

                const before = await connection.from(members).count();

                await connection.delete(teams).where(teams.id.eq(team.id)).execute();

                return { before, after: await connection.from(members).count() };
            });

            expect(before).toBe(1);
            expect(after).toBe(0);
            expect((await harness.adminExecute("select count(*)::int as total from voltis_live_schema_members")).rows).toEqual([{ total: 0 }]);
        });
    });

    describe("check constraints", () => {
        liveTest("a row breaking the declared check is refused as 23514, naming the declared constraint", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.insert(articles).values({ title: BOUND_SENTINEL, amount: "-1" }).execute()
                )
            );

            const refusal = expectServerRefusal(rejection, "23514");

            expect(refusal.message).toContain("voltis_live_schema_articles_amount_check");
        });
    });

    describe("length and precision", () => {
        liveTest("varchar(5) refuses a six-character value as 22001", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.insert(articles).values({ title: BOUND_SENTINEL, code: "abcdef" }).execute()
                )
            );

            expectServerRefusal(rejection, "22001");
        });

        liveTest("varchar(5) takes five multibyte characters — the server counts characters, never bytes", async () => {
            const written = await withConnection(
                async (connection) => await connection.insert(articles).values({ title: "five", code: "ééééé" }).returning(articles.code).firstOrFail()
            );

            expect(written.code).toBe("ééééé");

            const stored = await harness.adminExecute("select code, octet_length(code) as bytes, length(code) as characters from voltis_live_schema_articles");

            expect(stored.rows).toEqual([{ code: "ééééé", bytes: 10, characters: 5 }]);
        });

        liveTest("numeric(5, 2) refuses a value needing more than three integer digits as 22003", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.insert(articles).values({ title: BOUND_SENTINEL, amount: "1000.00" }).execute()
                )
            );

            expectServerRefusal(rejection, "22003");
        });

        liveTest("numeric(5, 2) rounds a third decimal on write — the value read back is the server's, not the one written", async () => {
            const written = await withConnection(
                async (connection) => await connection.insert(articles).values({ title: "rounded", amount: "123.456" }).returning(articles.amount).firstOrFail()
            );

            expect(written.amount).toBe("123.46");
            expect((await harness.adminExecute("select amount::text as amount from voltis_live_schema_articles")).rows).toEqual([{ amount: "123.46" }]);
        });
    });

    describe("timestamptz(3)", () => {
        liveTest("microseconds written raw are rounded to the declared precision, and the Instant read back carries the rounded millisecond", async () => {
            await harness.adminExecute(
                "insert into voltis_live_schema_articles (title, happened_at) values ($1, '2024-01-01 12:00:00.123456+00')",
                ["truncated"]
            );

            const readBack = await withConnection(
                async (connection) => await connection.from(articles).select(articles.happenedAt).firstOrFail()
            );

            expect(readBack.happenedAt).toBeInstanceOf(Instant);
            expect(readBack.happenedAt?.toEpochMilliseconds()).toBe(Instant.fromIso("2024-01-01T12:00:00.123Z").toEpochMilliseconds());

            const stored = await harness.adminExecute("select (happened_at at time zone 'UTC')::text as at from voltis_live_schema_articles");

            expect(stored.rows).toEqual([{ at: "2024-01-01 12:00:00.123" }]);
        });

        liveTest("the server ROUNDS a half-millisecond up on write — .1235 lands as .124, where the primitives would have truncated", async () => {
            await harness.adminExecute(
                "insert into voltis_live_schema_articles (title, happened_at) values ($1, '2024-01-01 12:00:00.1235+00')",
                ["rounded"]
            );

            const readBack = await withConnection(
                async (connection) => await connection.from(articles).select(articles.happenedAt).firstOrFail()
            );

            expect(readBack.happenedAt?.toEpochMilliseconds()).toBe(Instant.fromIso("2024-01-01T12:00:00.124Z").toEpochMilliseconds());

            const stored = await harness.adminExecute("select (happened_at at time zone 'UTC')::text as at from voltis_live_schema_articles");

            expect(stored.rows).toEqual([{ at: "2024-01-01 12:00:00.124" }]);
        });

        liveTest("a now()-defaulted createdAt round-trips exactly: the Instant read back matches the stored row when bound again", async () => {
            const { written, matchedWhenBoundBack } = await withConnection(async (connection) => {
                const written = (await connection.insert(articles).values({ title: "timed" }).returning(articles.createdAt).firstOrFail()).createdAt;

                return {
                    written,
                    matchedWhenBoundBack: await connection.from(articles).where(articles.createdAt.eq(written)).count(),
                };
            });

            expect(matchedWhenBoundBack).toBe(1);

            // The server's own millisecond count of what it generated
            // is the Instant's — precision 3 leaves nothing for the
            // primitive's millisecond resolution to drop.
            const stored = await harness.adminExecute(
                "select (extract(epoch from created_at) * 1000)::int8::text as milliseconds from voltis_live_schema_articles"
            );

            expect(stored.rows).toEqual([{ milliseconds: String(written.toEpochMilliseconds()) }]);
        });
    });

    describe("constraint and index naming", () => {
        liveTest("the constraint names table() derived are the names the server chose for the same DDL", async () => {
            const declared = [
                primaryKeyNameOf(named.$definition),
                ...named.$definition.uniqueConstraints.map((constraint) => constraint.name),
                ...named.$definition.foreignKeys.map((foreignKeyDefinition) => foreignKeyDefinition.name),
            ].sort();

            expect(declared).toEqual([
                "voltis_live_schema_named_email_key",
                "voltis_live_schema_named_pkey",
                "voltis_live_schema_named_team_id_email_key",
                "voltis_live_schema_named_team_id_fkey",
                "voltis_live_schema_named_user_id_team_id_fkey",
            ]);
            expect(await catalogueConstraintNames("voltis_live_schema_named")).toEqual(declared);
        });

        liveTest("the index names table() derived — column, function, expression and ordered pair — are the names the server chose", async () => {
            const declared = [
                primaryKeyNameOf(named.$definition),
                ...named.$definition.uniqueConstraints.map((constraint) => constraint.name),
                ...named.$definition.indexes.map((indexDefinition) => indexDefinition.name),
            ].sort();

            expect(declared).toEqual([
                "voltis_live_schema_named_email_key",
                "voltis_live_schema_named_expr_idx",
                "voltis_live_schema_named_lower_idx",
                "voltis_live_schema_named_pkey",
                "voltis_live_schema_named_team_id_created_at_idx",
                "voltis_live_schema_named_team_id_email_key",
                "voltis_live_schema_named_team_id_idx",
            ]);
            expect(await catalogueIndexNames("voltis_live_schema_named")).toEqual(declared);
        });

        liveTest("a named check() and a lifted foreignId() land in the catalogue under the declared and derived names", async () => {
            const declared = [
                primaryKeyNameOf(articles.$definition),
                ...articles.$definition.checkConstraints.map((constraint) => constraint.name),
                ...articles.$definition.foreignKeys.map((foreignKeyDefinition) => foreignKeyDefinition.name),
            ].sort();

            expect(declared).toEqual([
                "voltis_live_schema_articles_amount_check",
                "voltis_live_schema_articles_pkey",
                "voltis_live_schema_articles_team_id_fkey",
            ]);
            expect(await catalogueConstraintNames("voltis_live_schema_articles")).toEqual(declared);
        });

        /*
         * The declaration side — table() refusing two expression
         * indexes that derive one name — is pinned by the distinct-name
         * unit cases; this case proves only what the server does.
         */
        liveTest("the server de-duplicates a second raw expression index by suffixing the derived name with a number", async () => {
            await harness.adminExecuteRaw("create index on voltis_live_schema_named ((team_id + 2))");

            try
            {
                const indexNames = await catalogueIndexNames("voltis_live_schema_named");

                expect(indexNames).toContain("voltis_live_schema_named_expr_idx");
                expect(indexNames).toContain("voltis_live_schema_named_expr_idx1");
            }
            finally
            {
                await harness.adminExecuteRaw("drop index if exists voltis_live_schema_named_expr_idx1");
            }
        });
    });

    describe("the identifier limit", () => {
        liveTest("the server silently truncates a 65-byte primary key name to 63 bytes, where the declaration refuses it by byte count", async () => {
            await harness.adminExecuteRaw(`create table ${LONG_ASCII_TABLE_NAME} (id int primary key)`);

            const constraint = await primaryKeyConstraintOf(LONG_ASCII_TABLE_NAME);

            expect(constraint.bytes).toBe(63);
            expect(constraint.name).not.toBe(`${LONG_ASCII_TABLE_NAME}_pkey`);
            expect(constraint.name).toBe(`${LONG_ASCII_TABLE_NAME.slice(0, 58)}_pkey`);

            const refusal = captureSchemaDefinitionError(() => table(LONG_ASCII_TABLE_NAME, { id: integer().primaryKey() }));

            expect(refusal.message).toContain(
                `the generated primary key name '${LONG_ASCII_TABLE_NAME}_pkey' is 65 bytes — over Postgres's 63-byte identifier limit, `
                    + "so it would be truncated; shorten the table name"
            );
        });

        liveTest("a multibyte table name is truncated at a CHARACTER boundary by the server, and refused by the declaration by its byte count", async () => {
            expect(LONG_MULTIBYTE_TABLE_NAME.length).toBe(41);
            expect(new TextEncoder().encode(LONG_MULTIBYTE_TABLE_NAME).byteLength).toBe(63);

            await harness.adminExecuteRaw(`create table "${LONG_MULTIBYTE_TABLE_NAME}" (id int primary key)`);

            const constraint = await primaryKeyConstraintOf(`"${LONG_MULTIBYTE_TABLE_NAME}"`);

            // A byte clip would leave half an `é`; the server clips to
            // the last whole character instead, so the name lands UNDER
            // the limit and every character in it is whole.
            expect(constraint.bytes).toBeLessThanOrEqual(63);
            expect(constraint.name).not.toBe(`${LONG_MULTIBYTE_TABLE_NAME}_pkey`);
            expect(constraint.name).toBe(`voltis_live_schema_${"é".repeat(19)}_pkey`);
            expect(constraint.bytes).toBe(62);
            expect(constraint.characters).toBe(43);

            const refusal = captureSchemaDefinitionError(() => table(LONG_MULTIBYTE_TABLE_NAME, { id: integer().primaryKey() }));

            // 68, never 46: the guard measures UTF-8 bytes, not UTF-16
            // code units.
            expect(refusal.message).toContain(
                `the generated primary key name '${LONG_MULTIBYTE_TABLE_NAME}_pkey' is 68 bytes — over Postgres's 63-byte identifier limit, `
                    + "so it would be truncated; shorten the table name"
            );
        });
    });
});
