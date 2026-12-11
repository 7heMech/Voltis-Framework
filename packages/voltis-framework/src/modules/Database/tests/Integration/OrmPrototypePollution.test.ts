import { afterEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * Keys that would rewrite a prototype — an own `__proto__`, or a
 * `constructor` — reaching the ORM as data. `JSON.parse` makes either an
 * object's own key, so input parsed from a request or a stored document
 * carries them as they are built here. Every path leaves
 * `Object.prototype` as it was: a new row keeps them as inert own keys
 * and writes only its declared columns; a document cell keeps them as
 * data through its snapshot, its comparison and its commit — what a
 * commit's RETURNING hands back is the driver's, which strips the key
 * from a stored document as it reads it, pinned in its own suite; a key
 * object and an upsert's match and values are refused for naming a
 * column the table does not declare; and a related row, or a relation
 * a repository names `constructor`, is attached as the row's own
 * property.
 */

const documents = table("documents", { id: idPrimaryKey(), title: text(), meta: jsonb<Record<string, unknown>>() });
const memberships = table("memberships", { teamId: integer(), userId: integer(), role: text() }, { primaryKey: ["teamId", "userId"] });
const tags = table("tags", { id: idPrimaryKey(), slug: text().unique(), title: text() });
const authors = table("authors", { id: idPrimaryKey(), profile: jsonb<Record<string, unknown>>() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => authors.id) });

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(authors, posts.authorId),
    });
}

/**
 * A post repository whose relation is named as the property every object
 * inherits from its prototype.
 */
class ConstructorRelationPostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        constructor: belongsTo(authors, posts.authorId),
    });
}

/** An object whose own `__proto__` key holds a payload, as `JSON.parse` builds one. */
const PROTO_PAYLOAD_JSON = '{"__proto__":{"polluted":true},"kept":"as data"}';

/** An object whose own `constructor` key holds a payload reaching for `prototype`. */
const CONSTRUCTOR_PAYLOAD_JSON = '{"constructor":{"prototype":{"polluted":true}},"kept":"as data"}';

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("documents", [{ id: 1, title: "stored", meta: JSON.parse(PROTO_PAYLOAD_JSON) }])
        .hold("memberships", [{ team_id: 1, user_id: 2, role: "owner" }])
        .hold("tags", [{ id: 1, slug: "news", title: "News" }])
        .hold("authors", [{ id: 1, profile: JSON.parse(PROTO_PAYLOAD_JSON) }])
        .hold("posts", [{ id: 1, title: "one", author_id: 1 }]);

    boundDatabases.push(database);

    return database;
}

/** What `Object.prototype` holds: each own property's name and descriptor. */
function prototypeFingerprint(): string
{
    return Object.getOwnPropertyNames(Object.prototype)
        .map((propertyName) => `${propertyName}:${String(Object.getOwnPropertyDescriptor(Object.prototype, propertyName)?.value)}`)
        .join("|");
}

/** `Object.prototype` exactly as it was, and no fresh object inheriting the payload. */
function expectPrototypeUntouched(fingerprintBefore: string): void
{
    expect(prototypeFingerprint()).toBe(fingerprintBefore);
    expect(Reflect.get({}, "polluted")).toBeUndefined();
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a new row given keys that would rewrite a prototype", () => {
    test("make() keeps its prototype, holds own __proto__ and constructor keys as inert data, and its INSERT sends the declared columns alone", async () => {
        const database = bindDatabase();
        const repository = new DocumentRepository();
        const fingerprintBefore = prototypeFingerprint();

        await runInTestRequestScope(async () =>
        {
            // The types refuse an undeclared key; parsed input is not typed.
            const row = repository.make({ ...JSON.parse(PROTO_PAYLOAD_JSON), ...JSON.parse(CONSTRUCTOR_PAYLOAD_JSON), title: "new", meta: {} } as never);

            expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
            expect([Object.hasOwn(row, "__proto__"), Object.hasOwn(row, "constructor")]).toEqual([true, true]);
            expect(Reflect.get(row, "polluted")).toBeUndefined();

            repository.stage(row);
            await database.engine.commit();
        });

        const [insert] = database.statements().filter((statement) => statement.text.startsWith("insert "));

        expect(insert?.text).toStartWith('insert into "documents" ("title", "meta") values ($1, $2::jsonb)');
        expect(insert?.parameters).toEqual(["new", "{}"]);
        expectPrototypeUntouched(fingerprintBefore);
    });
});

describe("a document cell holding an own __proto__ key", () => {
    test("a new row's document is written with the key as data", async () => {
        const database = bindDatabase();
        const repository = new DocumentRepository();
        const fingerprintBefore = prototypeFingerprint();
        const meta = JSON.parse(PROTO_PAYLOAD_JSON) as Record<string, unknown>;

        await runInTestRequestScope(async () =>
        {
            const row = repository.make({ title: "new", meta: meta });

            repository.stage(row);
            await database.engine.commit();
        });

        const [insert] = database.statements().filter((statement) => statement.text.startsWith("insert "));

        expect(insert?.parameters).toEqual(["new", PROTO_PAYLOAD_JSON]);
        expectPrototypeUntouched(fingerprintBefore);
    });

    test("a loaded row's document keeps the key through its snapshot: an edit beside it is one UPDATE writing it as data, and the next commit sends nothing", async () => {
        const database = bindDatabase();
        const repository = new DocumentRepository();
        const fingerprintBefore = prototypeFingerprint();

        await runInTestRequestScope(async () =>
        {
            const row = await repository.findOrFail(1);

            (row.meta as Record<string, unknown>)["kept"] = "edited";
            repository.stage(row);
            await database.engine.commit();

            repository.stage(row);
            await database.engine.commit();
        });

        const updates = database.statements().filter((statement) => statement.text.startsWith("update "));

        expect(updates.map((statement) => statement.parameters)).toEqual([['{"__proto__":{"polluted":true},"kept":"edited"}', 1]]);
        expectPrototypeUntouched(fingerprintBefore);
    });

    test("a change to the value under the key is a change like any other, written as data", async () => {
        const database = bindDatabase();
        const repository = new DocumentRepository();
        const fingerprintBefore = prototypeFingerprint();

        await runInTestRequestScope(async () =>
        {
            const row = await repository.findOrFail(1);

            // Assigning through the key would call the setter, so it is redefined.
            Object.defineProperty(row.meta as object, "__proto__", { value: { polluted: "changed" }, enumerable: true, writable: true, configurable: true });
            repository.stage(row);
            await database.engine.commit();
        });

        const updates = database.statements().filter((statement) => statement.text.startsWith("update "));

        expect(updates.map((statement) => statement.parameters)).toEqual([['{"__proto__":{"polluted":"changed"},"kept":"as data"}', 1]]);
        expectPrototypeUntouched(fingerprintBefore);
    });
});

describe("key objects and upserts carrying keys that would rewrite a prototype", () => {
    test.each([
        ["an own __proto__", '{"teamId":1,"userId":2,"__proto__":{"polluted":true}}'],
        ["a constructor", '{"teamId":1,"userId":2,"constructor":{"prototype":{"polluted":true}}}'],
    ])("a composite key object holding %s is refused for naming more than the key's columns", async (_case, keyJson) => {
        bindDatabase();
        const repository = new MembershipRepository();
        const fingerprintBefore = prototypeFingerprint();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await repository.find(JSON.parse(keyJson)), QueryBuildError));

        expect(refusal.message).toContain("find() takes an object naming every key column of 'memberships' and nothing else: 'teamId', 'userId'");
        expectPrototypeUntouched(fingerprintBefore);
    });

    test("an upsert matching by an own __proto__ key is refused, the match being no unique key the table declares", async () => {
        bindDatabase();
        const repository = new TagRepository();
        const fingerprintBefore = prototypeFingerprint();

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await repository.firstOrCreate(JSON.parse('{"slug":"news","__proto__":{"polluted":true}}')), QueryBuildError)
        );

        expect(refusal.message).toContain("firstOrCreate() matches by 'slug', '__proto__', which is not one unique key table 'tags' declares");
        expectPrototypeUntouched(fingerprintBefore);
    });

    test.each([
        ["an own __proto__", '{"title":"Fresh","__proto__":{"polluted":true}}', "__proto__"],
        ["a constructor", '{"title":"Fresh","constructor":{"prototype":{"polluted":true}}}', "constructor"],
    ])("an upsert's values holding %s are refused for naming a column the table does not declare", async (_case, valuesJson, columnName) => {
        const database = bindDatabase();
        const repository = new TagRepository();
        const fingerprintBefore = prototypeFingerprint();

        const refusals = await runInTestRequestScope(async () => [
            await FailureCapture.rejection(async () => await repository.firstOrCreate({ slug: "fresh" }, JSON.parse(valuesJson)), QueryBuildError),
            await FailureCapture.rejection(async () => await repository.updateOrCreate({ slug: "fresh" }, JSON.parse(valuesJson)), QueryBuildError),
        ]);

        expect(refusals.map((refusal) => refusal.message)).toEqual([
            `The query cannot be built: table 'tags' (as 'tags') declares no column '${columnName}'`,
            `The query cannot be built: table 'tags' (as 'tags') declares no column '${columnName}'`,
        ]);
        expect(database.writeStatements()).toEqual([]);
        expectPrototypeUntouched(fingerprintBefore);
    });
});

describe("relations carrying keys that would rewrite a prototype", () => {
    test("a related row whose document holds an own __proto__ key is attached as the row's own property, its document keeping the key as data", async () => {
        bindDatabase();
        const repository = new PostRepository();
        const fingerprintBefore = prototypeFingerprint();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.author).findOrFail(1);

            expect(Object.hasOwn(post, "author")).toBe(true);
            expect(Object.hasOwn(post.author.profile as object, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(post.author.profile)).toBe(Object.prototype);
            expectPrototypeUntouched(fingerprintBefore);
        });
    });

    test("a relation a repository names constructor is the row's own property, shadowing the inherited one and leaving the row's prototype alone", async () => {
        bindDatabase();
        const repository = new ConstructorRelationPostRepository();
        const fingerprintBefore = prototypeFingerprint();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.with(repository.relations.constructor).findOrFail(1);

            expect(Object.hasOwn(post, "constructor")).toBe(true);
            expect(Object.getPrototypeOf(post)).toBe(Object.prototype);
            expect(Reflect.get(post, "constructor")).toMatchObject({ id: 1 });
            expectPrototypeUntouched(fingerprintBefore);
        });
    });
});
