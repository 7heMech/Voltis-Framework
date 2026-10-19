import { afterEach, describe, expect, test } from "bun:test";

import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "@voltis/modules/Database/Orm/Types/ColumnOf";

/**
 * How a repository's `versionColumn` and `timestamps` are checked
 * against its table when it is first used: a column that cannot hold a
 * version or a stamped time, one of another table, `timestamps = true`
 * on a table without the conventional columns, and one column named for
 * two jobs are each refused with `RepositoryDefinitionError`, naming
 * the repository, the column, why it cannot work and the fix, before
 * any SQL. So is a setting a cast or plain JavaScript put past its type,
 * which would otherwise fail as a bare `TypeError` naming neither. A
 * refusal that fires late — at the first UPDATE, or never — would let a
 * version that never moves pass every check.
 */

const audits = table("audits", {
    id: idPrimaryKey(),
    label: text(),
    revision: integer().default(1),
    serialRevision: serial(),
    identityRevision: integer().identity({ generation: "by default" }),
    alwaysIdentityRevision: integer().identity(),
    nullableRevision: integer().nullable(),
    undefaultedRevision: integer(),
    computedRevision: integer().generatedAs(() => "1" as never),
    loggedAt: timestamp(3).nullable(),
    stampedAt: timestamptz(3).nullable(),
    otherStampedAt: timestamptz(3).nullable(),
    computedAt: timestamptz(3).generatedAs(() => "now()" as never),
    ...softDeletes(),
}, { softDeletes: true });
const auditsWithOnlyCreatedAt = table("audits", { id: idPrimaryKey(), createdAt: timestamptz(3).nullable() });
const ledgers = table("ledgers", { id: idPrimaryKey(), revision: integer().default(1), ...timestamps() });

type AuditColumn = ColumnOf<typeof audits>;

/**
 * A repository over `table` with the settings a case declares, named
 * like a real one. A setting the case names is passed through as given,
 * `null` and `undefined` included, so a case can hand over what only a
 * cast or plain JavaScript could; one it leaves out takes its default.
 */
function repositoryDeclaring(
    settings: { readonly versionColumn?: unknown; readonly timestamps?: unknown },
    declaredTable: AnyTable = audits
): TableRepository<AnyTable>
{
    class AuditRepository extends TableRepository<AnyTable>
    {
        protected readonly table = declaredTable;
        protected override readonly versionColumn = (Object.hasOwn(settings, "versionColumn") ? settings.versionColumn : null) as never;
        protected override readonly timestamps = (Object.hasOwn(settings, "timestamps") ? settings.timestamps : false) as never;
    }

    return new AuditRepository();
}

const boundDatabases: FakeOrmDatabase[] = [];

/** What the repository's first read does: the refusal it throws, before any SQL, or `null` once it reads. */
async function firstUseOf(repository: TableRepository<AnyTable>): Promise<RepositoryDefinitionError | null>
{
    const database = FakeOrmDatabase.bind().hold("audits", [{ id: 1, label: "a", revision: 1, serial_revision: 7, identity_revision: 3 }]);

    boundDatabases.push(database);

    try
    {
        await runInTestRequestScope(async () => await repository.all());
    }
    catch (failure)
    {
        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect(database.statements()).toEqual([]);

        return failure as RepositoryDefinitionError;
    }

    expect(database.statements()).toHaveLength(1);

    return null;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a versionColumn", () => {
    test.each([
        ["a nullable column", audits.nullableRevision, "is nullable, and a version must hold a number on every row"],
        ["a text column", audits.label, "is a text, and a version counts in an integer"],
        ["a primary-key column", audits.id, "is part of the primary key, which never changes"],
        ["a generated column", audits.computedRevision, "is generated, so the database computes it"],
        ["an identity generated always", audits.alwaysIdentityRevision, "is generated, so the database computes it"],
        ["a column without a default", audits.undefaultedRevision, "has no default, and an INSERT leaves the version to the database"],
    ] as const)("is refused when it is %s, naming the column, why, and the fix", async (_case, column: AuditColumn, expectedProblem) => {
        const refusal = await firstUseOf(repositoryDeclaring({ versionColumn: column }));

        expect(refusal?.repositoryName).toBe("AuditRepository");
        expect(refusal?.message).toContain(`its versionColumn '${column.$column}' ${expectedProblem}`);
        expect(refusal?.message).toContain("Declare the version as a NOT NULL integer column with a default, such as integer().default(1).");
    });

    test("is refused when it is another table's column, naming the repository's own table", async () => {
        const refusal = await firstUseOf(repositoryDeclaring({ versionColumn: ledgers.revision }));

        expect(refusal?.message).toContain("its versionColumn is not a column of its own table 'audits'");
    });

    test.each([
        ["an integer with a default", audits.revision],
        ["a serial(), whose sequence fills it", audits.serialRevision],
        ["an identity generated by default, whose sequence fills it and every UPDATE may write", audits.identityRevision],
    ] as const)("is accepted when it is %s", async (_case, column: AuditColumn) => {
        expect(await firstUseOf(repositoryDeclaring({ versionColumn: column }))).toBeNull();
    });
});

describe("timestamps", () => {
    test("timestamps = true on a table without createdAt and updatedAt is refused, naming both missing columns and the fix", async () => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: true }));

        expect(refusal?.message).toContain(
            "its timestamps = true stamps the createdAt and updatedAt columns, and table 'audits' declares no " +
            "'createdAt' or 'updatedAt'. Spread ...timestamps() into its columns, or name the two columns to stamp."
        );
    });

    test("timestamps = true on a table with createdAt alone names only the missing updatedAt", async () => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: true }, auditsWithOnlyCreatedAt));

        expect(refusal?.message).toContain("declares no 'updatedAt'.");
    });

    test.each([
        ["a timestamp, not a timestamptz", audits.loggedAt, "is a timestamp, and a stamped time is an instant"],
        ["generated", audits.computedAt, "is generated, so the database computes it"],
    ] as const)("a named column that is %s is refused, naming the setting and the fix", async (_case, column: AuditColumn, expectedProblem) => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: { createdAt: column, updatedAt: audits.stampedAt } as never }));

        expect(refusal?.message).toContain(`the column '${column.$column}' its timestamps.createdAt stamps ${expectedProblem}`);
        expect(refusal?.message).toContain("Declare it as timestamps() does, timestamptz(3).default(now()).");
    });

    test("a named column of another table is refused, naming the setting", async () => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: { createdAt: ledgers.createdAt, updatedAt: audits.stampedAt } as never }));

        expect(refusal?.message).toContain("its timestamps.createdAt is not a column of its own table 'audits'");
    });

    test("two named timestamptz columns of the table's own are accepted", async () => {
        const repository = repositoryDeclaring({ timestamps: { createdAt: audits.stampedAt, updatedAt: audits.otherStampedAt } as never });

        expect(await firstUseOf(repository)).toBeNull();
    });
});

describe("a setting a cast or plain JavaScript put past its type", () => {
    test.each([
        ["null", null],
        ["undefined", undefined],
        ["a column's name as a string", "stampedAt"],
        ["a number", 1],
        ["an array of two columns", [audits.stampedAt, audits.otherStampedAt]],
        ["an object missing updatedAt", { createdAt: audits.stampedAt }],
        ["an object with a key beside the two", { createdAt: audits.stampedAt, updatedAt: audits.otherStampedAt, deletedAt: audits.deletedAt }],
    ] as const)("timestamps given %s is refused, naming the forms it takes", async (_case, givenTimestamps) => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: givenTimestamps }));

        expect(refusal?.repositoryName).toBe("AuditRepository");
        expect(refusal?.message).toContain(
            "its timestamps is none of the forms it takes: false, true, or an object with exactly the keys " +
            "createdAt and updatedAt, each naming a column of its table 'audits'."
        );
    });

    test("the refusal never echoes the value it was given", async () => {
        const refusal = await firstUseOf(repositoryDeclaring({ timestamps: "a-value-from-somewhere" }));

        expect(refusal?.message).toContain("its timestamps is none of the forms it takes");
        expect(refusal?.message).not.toContain("a-value-from-somewhere");
    });

    test.each([
        ["timestamps.createdAt", "a column's name as a string", { timestamps: { createdAt: "stampedAt", updatedAt: "otherStampedAt" } }],
        ["timestamps.createdAt", "an empty object", { timestamps: { createdAt: {}, updatedAt: audits.otherStampedAt } }],
        ["timestamps.updatedAt", "undefined", { timestamps: { createdAt: audits.stampedAt, updatedAt: undefined } }],
        ["versionColumn", "a column's name as a string", { versionColumn: "revision" }],
        ["versionColumn", "undefined", { versionColumn: undefined }],
        ["versionColumn", "an empty object", { versionColumn: {} }],
        ["versionColumn", "a boolean", { versionColumn: true }],
    ] as const)("%s given %s is refused as not a column, naming the setting and how to write one", async (setting, _case, settings) => {
        const refusal = await firstUseOf(repositoryDeclaring(settings));

        expect(refusal?.message).toContain(
            `its ${setting} is not a column: name one of the columns of its own table 'audits', written as ` +
            "audits.<column>, rather than a column's name or any other value."
        );
    });

    test("a versionColumn of null is the default, no version, and is accepted", async () => {
        expect(await firstUseOf(repositoryDeclaring({ versionColumn: null }))).toBeNull();
    });
});

describe("when the checks run", () => {
    // Regression: the binding the checks live in was built only once a
    // read tracked a row, so a read over no rows, or outside any request
    // scope, let a misdeclared repository pass until its first write.
    test.each([
        ["over a table with no rows", true],
        ["outside any request scope", false],
    ] as const)("a read %s is refused too, before it sends any SQL", async (_case, runsInRequestScope) => {
        const database = FakeOrmDatabase.bind();
        const repository = repositoryDeclaring({ versionColumn: audits.label });
        let failure: unknown = null;

        boundDatabases.push(database);

        try
        {
            await (runsInRequestScope ? runInTestRequestScope(async () => await repository.all()) : repository.all());
        }
        catch (readFailure)
        {
            failure = readFailure;
        }

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("its versionColumn 'label' is a text");
        expect(database.statements()).toEqual([]);
    });

    test("a query() is refused when it is built, before it is run", () => {
        boundDatabases.push(FakeOrmDatabase.bind());

        expect(() => repositoryDeclaring({ versionColumn: audits.label }).query()).toThrow(RepositoryDefinitionError);
    });
});

describe("one column named for two jobs", () => {
    test.each([
        ["as both timestamps", { timestamps: { createdAt: audits.stampedAt, updatedAt: audits.stampedAt } as never }, "stampedAt"],
        ["as a timestamp and the soft-delete column", { timestamps: { createdAt: audits.stampedAt, updatedAt: audits.deletedAt } as never }, "deletedAt"],
    ] as const)("is refused when a column is named %s", async (_case, settings, repeatedColumn) => {
        const refusal = await firstUseOf(repositoryDeclaring(settings));

        expect(refusal?.message).toContain(
            `the column '${repeatedColumn}' is named for two jobs among its versionColumn, its timestamps and its table's softDeletes column`
        );
    });
});
