import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { CommitInReadOnlyTransactionError } from "@voltis/modules/Database/Errors/CommitInReadOnlyTransactionError";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
import { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { UncopyableEntityError } from "@voltis/modules/Database/Errors/UncopyableEntityError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { UpsertRaceError } from "@voltis/modules/Database/Errors/UpsertRaceError";
import { WriteOrderCycleError } from "@voltis/modules/Database/Errors/WriteOrderCycleError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { copyOf } from "@voltis/modules/Database/Orm/Helpers/copyOf";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { EntityIdentityNotAssignedError } from "@voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { InvalidEntityKeyError } from "@voltis/modules/Domain/Errors/InvalidEntityKeyError";
import { Identity } from "@voltis/modules/Domain/Identity";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CommitSpansConnectionsReason } from "@voltis/modules/Database/Types/CommitSpansConnectionsDetails";
import type { ImmutableColumnKind } from "@voltis/modules/Database/Types/ImmutableColumnKind";
import type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";
import type { StaleEntityReason } from "@voltis/modules/Database/Types/StaleEntityReason";
import type { UnitOfWorkUnavailableReason } from "@voltis/modules/Database/Types/UnitOfWorkUnavailableReason";
import type { UntrackedRowReason } from "@voltis/modules/Database/Types/UntrackedRowReason";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Redaction across the ORM: every error the unit of work and the
 * repositories throw, and every record they log, names tables, columns,
 * classes, operations and counts, and never a value the application
 * handed them — a key, a cell, a document's key or value, an array's
 * element, a version, an upsert's values or a filter's parameter.
 *
 * Each scenario plants distinctive values in a fake database's rows and
 * in what the application passes, drives one error or one log path on
 * its real path, logging at the most verbose level, and scans what came
 * out: the error's name, message and fields, never its `cause`, and
 * every log record. Two causes are the module's exceptions on this
 * side, each pinned as such: the raw driver error a unique violation
 * keeps, whose DETAIL echoes the row, and the decode failure a lone
 * INSERT's `CommitIntegrityError` keeps, which quotes a numeric or
 * temporal cell it could not read — for a column the application set,
 * the value the commit bound. The server's primary message, which a
 * failed statement's error embeds, is pinned against the server itself.
 *
 * The scenarios are a table, so the guards at the end check them as
 * declared, with no reliance on the order the cases ran in: every ORM
 * error class, every reason of its reason unions and every place the
 * ORM logs has a scenario, and every error class the Database and
 * Domain modules declare is either swept here or named as left out,
 * with why.
 */

const notes = table("notes", {
    slug: text().primaryKey(),
    title: text(),
    document: jsonb<Record<string, string>>(),
    labels: text().array(),
    version: integer().default(1),
}, { versionColumn: true });
const entries = table("entries", { id: idPrimaryKey(), label: text(), wordCount: integer().generatedAs(() => "0" as never) });
const archivedEntries = table("archived_entries", { id: idPrimaryKey(), label: text() }, { connection: "archive" });
const authors = table("authors", { slug: text().primaryKey(), name: text() });
const books = table("books", { id: idPrimaryKey(), title: text(), authorSlug: text().references((): ReferencedColumn => authors.slug) });
const hens = table("hens", { id: idPrimaryKey(), name: text(), firstEggId: foreignId((): ReferencedColumn => eggs.id).nullable() });
const eggs = table("eggs", { id: idPrimaryKey(), label: text(), henId: foreignId((): ReferencedColumn => hens.id) });
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), sku: text() });
const shipments = table("shipments", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), note: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class EntryRepository extends TableRepository<typeof entries>
{
    protected readonly table = entries;
}

class ArchivedEntryRepository extends TableRepository<typeof archivedEntries>
{
    protected readonly table = archivedEntries;
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;

    public readonly relations = relations(books, {
        author: belongsTo(authors, books.authorSlug),
    });
}

class HenRepository extends TableRepository<typeof hens>
{
    protected readonly table = hens;
}

class EggRepository extends TableRepository<typeof eggs>
{
    protected readonly table = eggs;
}

/** The orders table read as plain rows: a second mapping over the aggregate's table. */
class OrderRowRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
}

class OrderLine extends Entity<number>
{
    private readonly sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static reconstitute(id: number, sku: string): OrderLine
    {
        return new OrderLine(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }
}

class Order extends AggregateRoot<number>
{
    private readonly reference: string;
    private readonly lines: OrderLine[];

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[])
    {
        super(identity);
        this.reference = reference;
        this.lines = lines;
    }

    public static create(reference: string): Order
    {
        return new Order(Identity.pending(), reference, []);
    }

    public static reconstitute(id: number, reference: string, lines: OrderLine[]): Order
    {
        return new Order(Identity.of(id), reference, lines);
    }

    public getReference(): string
    {
        return this.reference;
    }

    public getLines(): readonly OrderLine[]
    {
        return this.lines;
    }

    public add(line: OrderLine): void
    {
        this.lines.push(line);
    }
}

type OrderParts = { readonly lines: OrderLine[] };

class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku),
            toRow: (line) => ({ sku: line.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

/** An order mapping that hands back a key its table does not declare, holding a value. */
class UndeclaredKeyOrderRepository extends OrderRepository
{
    public constructor(private readonly undeclaredValue: string)
    {
        super();
    }

    protected override toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference(), notAColumn: this.undeclaredValue } as InferInsert<typeof orders>;
    }
}

class Shipment extends AggregateRoot<number>
{
    private readonly order: Order;
    private readonly note: string;

    private constructor(identity: Identity<number>, order: Order, note: string)
    {
        super(identity);
        this.order = order;
        this.note = note;
    }

    public static create(order: Order, note: string): Shipment
    {
        return new Shipment(Identity.pending(), order, note);
    }

    public getOrder(): Order
    {
        return this.order;
    }

    public getNote(): string
    {
        return this.note;
    }
}

class ShipmentRepository extends AggregateRepository<typeof shipments, Shipment>
{
    protected readonly table = shipments;

    protected toDomain(): Shipment
    {
        throw new Error("No shipment is read in this suite.");
    }

    // Reads the order's id, which a new order does not have until its commit.
    protected toRow(shipment: Shipment): InferInsert<typeof shipments>
    {
        return { orderId: shipment.getOrder().getId(), note: shipment.getNote() };
    }
}

/** The distinctive values one scenario plants, each found by the scans wherever it surfaces. */
type PlantedValues = {
    readonly key: string;
    readonly secondKey: string;
    readonly missingKey: string;
    readonly strangerKey: string;
    readonly cell: string;
    readonly editedCell: string;
    readonly documentKey: string;
    readonly documentValue: string;
    readonly label: string;
    readonly upsertValue: string;
    readonly narrowing: string;
    readonly version: string;
};

/**
 * What a scenario's work reaches: the fake database, its planted values
 * and the repositories over it.
 */
type SweepWorld = {
    readonly database: FakeOrmDatabase;
    readonly planted: PlantedValues;
    readonly notes: NoteRepository;
    readonly entries: EntryRepository;
    readonly archivedEntries: ArchivedEntryRepository;
    readonly books: BookRepository;
    readonly hens: HenRepository;
    readonly eggs: EggRepository;
    readonly orders: OrderRepository;
    readonly orderRows: OrderRowRepository;
    readonly shipments: ShipmentRepository;
};

type ErrorClass = abstract new (...constructorArguments: never[]) => Error;

/**
 * What a scenario fires, pinned so a scan never passes because an
 * earlier refusal fired instead: an error of its class, with the fields
 * and the message phrase only its path writes; or a log record at its
 * level, carrying its phrase.
 */
type ScenarioFiring =
    | {
        readonly kind: "error";
        readonly errorClass: ErrorClass;
        readonly fields?: Readonly<Record<string, unknown>>;
        readonly phrase?: string;
    }
    | {
        readonly kind: "log";
        readonly level: LogLevel;
        readonly phrase: string;
    };

type SweepScenario = {
    readonly fires: ScenarioFiring;
    readonly options?: FakeOrmDatabaseOptions;

    /**
     * Whether the work sends a statement binding a planted value, so the
     * scan reads a path the values travelled.
     */
    readonly sendsPlantedValues: boolean;

    /** The error the work produced, or `null` for a log path. */
    readonly run: (world: SweepWorld) => Promise<unknown>;
};

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

function plantValues(sentinels: RedactionSentinels): PlantedValues
{
    return {
        key: sentinels.plant("key"),
        secondKey: sentinels.plant("second-key"),
        missingKey: sentinels.plant("missing-key"),
        strangerKey: sentinels.plant("stranger-key"),
        cell: sentinels.plant("cell"),
        editedCell: sentinels.plant("edited-cell"),
        documentKey: sentinels.plant("document-key"),
        documentValue: sentinels.plant("document-value"),
        label: sentinels.plant("array-element"),
        upsertValue: sentinels.plant("upsert-value"),
        narrowing: sentinels.plant("filter-parameter"),
        version: sentinels.plant("version"),
    };
}

/** Captures every record logged at any level for the rest of the case. */
function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);
    log().setLevel(LogLevel.DEBUG);
    log().setFrameworkLevel(LogLevel.DEBUG);

    return transport;
}

/** The fake database, holding rows whose every text cell is a planted value. */
function bindWorld(planted: PlantedValues, options: FakeOrmDatabaseOptions = {}): SweepWorld
{
    const document = { [planted.documentKey]: planted.documentValue };
    const database = FakeOrmDatabase.bind(options)
        .hold("notes", [
            { slug: planted.key, title: planted.cell, document: document, labels: [planted.label], version: 1 },
            { slug: planted.secondKey, title: planted.cell, document: document, labels: [planted.label], version: 1 },
        ])
        .hold("entries", [{ id: 1, label: planted.label, word_count: 0 }])
        .hold("books", [{ id: 1, title: planted.cell, author_slug: planted.missingKey }])
        .hold("orders", [{ id: 1, reference: planted.cell }, { id: 2, reference: planted.cell }])
        .hold("order_lines", [{ id: 11, order_id: 1, sku: planted.label }]);

    boundDatabases.push(database);

    return {
        database: database,
        planted: planted,
        notes: new NoteRepository(),
        entries: new EntryRepository(),
        archivedEntries: new ArchivedEntryRepository(),
        books: new BookRepository(),
        hens: new HenRepository(),
        eggs: new EggRepository(),
        orders: new OrderRepository(),
        orderRows: new OrderRowRepository(),
        shipments: new ShipmentRepository(),
    };
}

/** A new note whose every cell is a planted value, under `slug`. */
function plantedNote(world: SweepWorld, slug: string): InferInsert<typeof notes>
{
    return {
        slug: slug,
        title: world.planted.cell,
        document: { [world.planted.documentKey]: world.planted.documentValue },
        labels: [world.planted.label],
    };
}

/**
 * A unique violation as the driver adapter raises one, its raw driver
 * error keeping the DETAIL that echoes the row.
 */
function uniqueViolation(constraintName: string, detail: string): UniqueViolationError
{
    const rawDriverError = Object.assign(new Error(`duplicate key value violates unique constraint "${constraintName}"`), { detail: detail });

    return new UniqueViolationError(
        `duplicate key value violates unique constraint "${constraintName}"`,
        { sqlState: "23505", sql: "insert into …", parameterCount: 5, constraintName: constraintName },
        { cause: rawDriverError }
    );
}

/** Whether a parameter is, or holds, a planted value: a relation binds its keys as one array. */
function holdsPlantedValue(parameter: unknown): boolean
{
    if (typeof parameter === "string")
    {
        return parameter.includes("sentinel-");
    }

    return Array.isArray(parameter) && parameter.some((element) => holdsPlantedValue(element));
}

/** Whether any statement sent bound a planted value among its parameters. */
function sentPlantedValues(database: FakeOrmDatabase): boolean
{
    return database.statements().some((statement) => statement.parameters.some((parameter) => holdsPlantedValue(parameter)));
}

/** The named fields of an error, for the firing's fields. */
function fieldsOf(error: Error, fieldNames: readonly string[]): Readonly<Record<string, unknown>>
{
    return Object.fromEntries(fieldNames.map((fieldName) => [fieldName, Reflect.get(error, fieldName)]));
}

const SCENARIOS: Readonly<Record<string, SweepScenario>> = {
    "EntityNotFoundError, from findOrFail() of a key no row holds": {
        fires: { kind: "error", errorClass: EntityNotFoundError, fields: { operation: "findOrFail()", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await world.notes.findOrFail(world.planted.missingKey))),
    },
    "EntityNotFoundError, from a query's firstOrFail() whose filter matches nothing": {
        fires: { kind: "error", errorClass: EntityNotFoundError, fields: { operation: "firstOrFail()", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await world.notes.query().where(notes.title.eq(world.planted.narrowing)).firstOrFail())
        ),
    },
    "EntityNotFoundError, from a query filtered by a narrowed relation that no row passes": {
        fires: { kind: "error", errorClass: EntityNotFoundError, fields: { operation: "firstOrFail()", tableName: "books" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            // The fake evaluates no subquery, so it answers as the server would: no book has such an author.
            world.database.answerNoRowsToNextStatementContaining('select "books"');

            return await runInTestRequestScope(async () =>
                await FailureCapture.rejection(async () =>
                    await world.books.query().where(world.books.relations.author.where(authors.name.eq(world.planted.narrowing)).exists()).firstOrFail()
                )
            );
        },
    },
    "QueryBuildError, from a key argument naming a column besides the key": {
        fires: { kind: "error", errorClass: QueryBuildError, phrase: "find() takes the value of the key column 'slug' of 'notes'" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            // Deliberately adversarial: a key object holds the key's columns alone.
            await FailureCapture.rejection(async () => await world.notes.find({ slug: world.planted.key, title: world.planted.cell } as never))
        ),
    },
    "RelationIntegrityError, from a belongsTo() whose key points at no row": {
        fires: { kind: "error", errorClass: RelationIntegrityError, fields: { relationName: "author", tableName: "books", relatedTableName: "authors" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await world.books.with(world.books.relations.author).findOrFail(1))
        ),
    },
    "RepositoryDefinitionError, from a stored row with no value in its key column": {
        fires: { kind: "error", errorClass: RepositoryDefinitionError, fields: { repositoryName: "NoteRepository" } },
        sendsPlantedValues: false,
        run: async (world) =>
        {
            world.database.hold("notes", [{ slug: null, title: world.planted.cell, document: {}, labels: [world.planted.label], version: 1 }]);

            return await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await world.notes.all()));
        },
    },
    "UnitOfWorkUnavailableError, no-scope, from staging outside any request scope": {
        fires: { kind: "error", errorClass: UnitOfWorkUnavailableError, fields: { reason: "no-scope", operation: "stage()" } },
        sendsPlantedValues: false,
        run: async (world) => FailureCapture.thrown(() => world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)))),
    },
    "UnitOfWorkUnavailableError, scope-ended, from a find after its scope ended": {
        fires: { kind: "error", errorClass: UnitOfWorkUnavailableError, fields: { reason: "scope-ended", operation: "findOrFail()" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const endedStore = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () => await world.notes.findOrFail(world.planted.key), { store: endedStore });
            endedStore.dispose({ outcome: "completed" });

            return await runInTestRequestScope(
                async () => await FailureCapture.rejection(async () => await world.notes.findOrFail(world.planted.key)),
                { store: endedStore }
            );
        },
    },
    "CrossRequestEntityError, from a command called in-process staging its caller's row": {
        fires: { kind: "error", errorClass: CrossRequestEntityError, fields: { tableName: "notes", entityName: null } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const callersNote = await world.notes.findOrFail(world.planted.key);

            callersNote.title = world.planted.editedCell;

            // A frame naming its caller's is a command called in-process:
            // the same request, with a unit of work of its own.
            return await runInTestRequestScope(
                async () => FailureCapture.thrown(() => world.notes.stage(callersNote)),
                { parentFrame: RequestScope.currentFrame() }
            );
        }),
    },
    "RequestOwnedObjectError, outside-request, from code no request runs reading a loaded row": {
        fires: { kind: "error", errorClass: RequestOwnedObjectError, fields: { reason: "outside-request", tableName: "notes", entityName: null } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const loadedInRequest = await runInTestRequestScope(async () => await world.notes.findOrFail(world.planted.key));

            return FailureCapture.thrown(() => loadedInRequest.title);
        },
    },
    "RequestOwnedObjectError, other-request, from another request reading a loaded row": {
        fires: { kind: "error", errorClass: RequestOwnedObjectError, fields: { reason: "other-request", tableName: "notes", entityName: null } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const loadedElsewhere = await runInTestRequestScope(async () => await world.notes.findOrFail(world.planted.key));

            return await runInTestRequestScope(async () => FailureCapture.thrown(() => loadedElsewhere.title));
        },
    },
    "RequestOwnedObjectError, request-ended, from reading a row after its request ended": {
        fires: { kind: "error", errorClass: RequestOwnedObjectError, fields: { reason: "request-ended", tableName: "notes", entityName: null } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const loadedInEndedRequest = await runInEndingTestRequestScope(async () => await world.notes.findOrFail(world.planted.key));

            return FailureCapture.thrown(() => loadedInEndedRequest.title);
        },
    },
    "UntrackedRowError, not-request-owned, from staging a plain object holding planted values": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "not-request-owned", tableName: "notes" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            FailureCapture.thrown(() => world.notes.stage({ slug: world.planted.key, title: world.planted.cell }))
        ),
    },
    "UntrackedRowError, value-of-another-object, from staging a loaded row's planted document through another table's repository": {
        fires: {
            kind: "error",
            errorClass: UntrackedRowError,
            fields: { reason: "value-of-another-object", tableName: "entries" },
            phrase: "a value read off an object it handed out",
        },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const note = await world.notes.findOrFail(world.planted.key);

            // Deliberately adversarial: a document's type shares no column with an entry.
            return FailureCapture.thrown(() => world.entries.stage(note.document as never));
        }),
    },
    "UntrackedRowError, carries-generated-key, from a new row given a key the database generates": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "carries-generated-key", tableName: "entries" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            // Deliberately adversarial: the types leave out a key the database generates.
            FailureCapture.thrown(() => world.entries.stage(world.entries.make({ id: 7, label: world.planted.label } as never)))
        ),
    },
    "UntrackedRowError, other-table, from persisted() of a loaded row holding planted values through another table's repository": {
        fires: {
            kind: "error",
            errorClass: UntrackedRowError,
            fields: { reason: "other-table", tableName: "entries", otherTableName: "notes" },
            phrase: "through a repository of table 'entries'",
        },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const note = await world.notes.findOrFail(world.planted.key);

            return FailureCapture.thrown(() => world.entries.persisted(note as never));
        }),
    },
    "UntrackedRowError, tracked-elsewhere, from staging an aggregate through a second mapping of its table": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "tracked-elsewhere", tableName: "orders" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const order = await world.orders.findOrFail(1);

            return FailureCapture.thrown(() => world.orderRows.stage(order as never));
        }),
    },
    "UntrackedRowError, part-owned-elsewhere, from a part another loaded order holds": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "part-owned-elsewhere", tableName: "order_lines" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const owningOrder = await world.orders.findOrFail(1);
            const otherOrder = await world.orders.findOrFail(2);

            otherOrder.add(owningOrder.getLines()[0]!);
            world.orders.stage(otherOrder);

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "UntrackedRowError, primary-key-collision, from a new row's INSERT meeting a stored key": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "primary-key-collision", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.failNextStatementContaining('insert into "notes"', uniqueViolation("notes_pkey", `Key (slug)=(${world.planted.missingKey}) already exists.`));

            const refusal = await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

                return await FailureCapture.rejection(async () => await world.database.engine.commit(), UntrackedRowError);
            });

            // The documented exception: the raw driver error kept as the
            // violation's cause carries the DETAIL that echoes the key.
            expect(((refusal.cause as Error).cause as { readonly detail: string }).detail).toContain(world.planted.missingKey);

            return refusal;
        },
    },
    "UntrackedRowError, not-tracked, from versionOf() on a row no request loaded": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "not-tracked", tableName: "notes" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            FailureCapture.thrown(() => world.notes.versionOf(world.notes.make(plantedNote(world, world.planted.missingKey))))
        ),
    },
    "UntrackedRowError, deleted-by-commit, from staging a row this request's commit deleted": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "deleted-by-commit", tableName: "entries" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const entry = await world.entries.findOrFail(1);

            world.entries.hardDelete(entry);
            await world.database.engine.commit();
            entry.label = world.planted.editedCell;

            return FailureCapture.thrown(() => world.entries.stage(entry));
        }),
    },
    "UntrackedRowError, row-written-twice, from a note read again after clear() and written through both objects": {
        fires: { kind: "error", errorClass: UntrackedRowError, fields: { reason: "row-written-twice", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const keptNote = await world.notes.findOrFail(world.planted.key);

            world.database.engine.clear();

            const freshNote = await world.notes.findOrFail(world.planted.key);

            keptNote.title = world.planted.editedCell;
            freshNote.title = world.planted.editedCell;
            world.notes.stage(keptNote);
            world.notes.stage(freshNote);

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "StagedWritesPendingError, from clear() with writes staged": {
        fires: { kind: "error", errorClass: StagedWritesPendingError },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

            const refusal = FailureCapture.thrown(() => world.database.engine.clear());

            world.database.engine.discard();

            return refusal;
        }),
    },
    "RowNotPersistedError, from persisted() of a row never committed": {
        fires: { kind: "error", errorClass: RowNotPersistedError },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            FailureCapture.thrown(() => world.notes.persisted(world.notes.make(plantedNote(world, world.planted.missingKey))))
        ),
    },
    "UncopyableEntityError, from copyOf() of an aggregate root holding planted values": {
        fires: { kind: "error", errorClass: UncopyableEntityError, fields: { entityName: "Order" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const order = await world.orders.findOrFail(1);

            return FailureCapture.thrown(() => copyOf(order));
        }),
    },
    "ImmutableColumnChangedError, primary-key, from a loaded row's key changed": {
        fires: { kind: "error", errorClass: ImmutableColumnChangedError, fields: { columnKind: "primary-key", columnName: "slug", isNewObject: false } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const note = await world.notes.findOrFail(world.planted.key);

            note.slug = world.planted.missingKey;
            world.notes.stage(note);

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "ImmutableColumnChangedError, generated, from a loaded row's generated column changed": {
        fires: { kind: "error", errorClass: ImmutableColumnChangedError, fields: { columnKind: "generated", columnName: "wordCount", isNewObject: false } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const entry = await world.entries.findOrFail(1);

            entry.label = world.planted.editedCell;
            entry.wordCount = 99;
            world.entries.stage(entry);

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "ImmutableColumnChangedError, version, from a new row holding one": {
        fires: { kind: "error", errorClass: ImmutableColumnChangedError, fields: { columnKind: "version", columnName: "version", isNewObject: true } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            // Deliberately adversarial: a new row's version is the column's default.
            world.notes.stage(world.notes.make({ ...plantedNote(world, world.planted.missingKey), version: 5 } as never));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "WriteOrderCycleError, from rows whose foreign keys form a cycle": {
        fires: { kind: "error", errorClass: WriteOrderCycleError, fields: { tableNames: ["eggs", "hens"] } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.eggs.stage(world.eggs.make({ label: world.planted.label, henId: 1 }));
            world.hens.stage(world.hens.make({ name: world.planted.cell, firstEggId: null }));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "CommitSpansConnectionsError, staged-writes, from rows for tables on two connections": {
        fires: { kind: "error", errorClass: CommitSpansConnectionsError, fields: { reason: "staged-writes", connectionNames: ["archive", "primary"] } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.archivedEntries.stage(world.archivedEntries.make({ label: world.planted.label }));
            world.entries.stage(world.entries.make({ label: world.planted.cell }));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "CommitSpansConnectionsError, ambient-transaction, from writes inside a transaction open on another connection": {
        fires: { kind: "error", errorClass: CommitSpansConnectionsError, fields: { reason: "ambient-transaction", connectionNames: ["archive", "primary"] } },
        options: { extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            await world.database.engine.transactional(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

                const refusal = await FailureCapture.rejection(async () => await world.database.engine.commit());

                world.database.engine.discard();

                return refusal;
            }, { connection: "archive" })
        ),
    },
    "CommitInReadOnlyTransactionError, from writes inside a read-only transaction open on their connection": {
        fires: { kind: "error", errorClass: CommitInReadOnlyTransactionError, fields: { connectionName: "primary", side: "write" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            await world.database.engine.transactional(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

                const refusal = await FailureCapture.rejection(async () => await world.database.engine.commit());

                world.database.engine.discard();

                return refusal;
            }, { readOnly: true })
        ),
    },
    "ManualTransactionOpenError, from a commit beside a beginTransaction() handle": {
        fires: { kind: "error", errorClass: ManualTransactionOpenError, fields: { connectionName: "primary" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

            const refusal = await FailureCapture.rejection(async () => await world.database.engine.commit());

            world.database.engine.discard();
            await handle.rollback();

            return refusal;
        }),
    },
    "CommitIntegrityError, from an INSERT answering with a key the commit never sent": {
        fires: { kind: "error", errorClass: CommitIntegrityError, fields: { rolledBack: false } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, c0: world.planted.strangerKey })),
            }));

            return await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

                return await FailureCapture.rejection(async () => await world.database.engine.commit());
            });
        },
    },
    "CommitIntegrityError, from a lone INSERT whose returned key cannot be decoded": {
        fires: { kind: "error", errorClass: CommitIntegrityError, fields: { rolledBack: false }, phrase: "the INSERT returned a row that could not be decoded" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            // The key comes back holding a planted value the asNumber() key
            // column cannot decode, so the decode failure quotes it.
            world.database.reshapeAnswerToNextStatementContaining('insert into "entries"', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, c0: world.planted.strangerKey })),
            }));

            const rejection = await runInTestRequestScope(async () =>
            {
                world.entries.stage(world.entries.make({ label: world.planted.label }));

                return await FailureCapture.rejection(async () => await world.database.engine.commit());
            });

            // The planted key reached the error's cause, so the scan of the
            // error itself reads a path the key travelled.
            expect(String((rejection as Error).cause)).toContain(world.planted.strangerKey);

            return rejection;
        },
    },
    "StaleEntityError, update-affected-no-row, from a save whose UPDATE found no row": {
        fires: { kind: "error", errorClass: StaleEntityError, fields: { reason: "update-affected-no-row", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.answerNoRowsToNextStatementContaining('update "notes"');

            return await runInTestRequestScope(async () =>
            {
                const note = await world.notes.findOrFail(world.planted.key);

                note.title = world.planted.editedCell;
                world.notes.stage(note);

                return await FailureCapture.rejection(async () => await world.database.engine.commit());
            });
        },
    },
    "StaleEntityError, expected-version-mismatch, from expectVersion() given another version": {
        fires: { kind: "error", errorClass: StaleEntityError, fields: { reason: "expected-version-mismatch", tableName: "notes" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const note = await world.notes.findOrFail(world.planted.key);

            return FailureCapture.thrown(() => world.notes.expectVersion(note, 41));
        }),
    },
    "QueryBuildError, from expectVersion() given a version that is no integer": {
        fires: { kind: "error", errorClass: QueryBuildError, phrase: "expectVersion() takes the version the caller saw as an integer" },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const note = await world.notes.findOrFail(world.planted.key);

            return FailureCapture.thrown(() => world.notes.expectVersion(note, world.planted.version));
        }),
    },
    "TransactionSettledError, unit-of-work change, from work a committed transaction left running staging a row holding planted values": {
        fires: {
            kind: "error",
            errorClass: TransactionSettledError,
            fields: { work: "unit-of-work change", settledOutcome: "committed", connectionName: "primary" },
            phrase: "by work the transaction on connection 'primary' started and did not await",
        },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            let releaseLeftOverWork: () => void = () => undefined;
            const leftOverWorkMayRun = new Promise<void>((resolve) =>
            {
                releaseLeftOverWork = resolve;
            });
            let leftOverWork: Promise<unknown> = Promise.resolve(null);

            await world.database.engine.transactional(async () =>
            {
                const note = await world.notes.findOrFail(world.planted.key);

                note.title = world.planted.editedCell;
                // Started and not awaited, so it stages only once the transaction has committed.
                leftOverWork = (async () =>
                {
                    await leftOverWorkMayRun;
                    world.notes.stage(note);
                })().then(() => null, (leftOverFailure: unknown) => leftOverFailure);
            });

            releaseLeftOverWork();

            return await leftOverWork;
        }),
    },
    "TransactionSettledError, tracked read, from a read a committed transaction left running for a row holding planted values": {
        fires: {
            kind: "error",
            errorClass: TransactionSettledError,
            fields: { work: "tracked read", settledOutcome: "committed", connectionName: "primary" },
            phrase: "from a read it started and did not await",
        },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            let leftOverRead: Promise<unknown> = Promise.resolve(null);

            await world.database.engine.transactional(async () =>
            {
                // Started and not awaited, so its rows come back once the transaction has settled.
                leftOverRead = world.notes.findOrFail(world.planted.key).then(() => null, (leftOverFailure: unknown) => leftOverFailure);
            });

            return await leftOverRead;
        }),
    },
    "QueryBuildError, from a new row holding an undefined cell": {
        fires: { kind: "error", errorClass: QueryBuildError, phrase: "undefined" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            // Deliberately adversarial: undefined is no database value.
            world.notes.stage(world.notes.make({ ...plantedNote(world, world.planted.missingKey), title: undefined } as never));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "QueryBuildError, from an upsert's values naming the version": {
        fires: { kind: "error", errorClass: QueryBuildError, phrase: "version" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            // Deliberately adversarial: an upsert's values may not name the version.
            await FailureCapture.rejection(async () => await world.notes.updateOrCreate(
                { slug: world.planted.key },
                { title: world.planted.upsertValue, document: {}, labels: [], version: 3 } as never
            ))
        ),
    },
    "QueryBuildError, from an upsert matching by a column its table does not declare": {
        fires: { kind: "error", errorClass: QueryBuildError, phrase: "notAColumn" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
            // Deliberately adversarial: the match names an undeclared column.
            await FailureCapture.rejection(async () => await world.notes.firstOrCreate({ slug: world.planted.key, notAColumn: world.planted.upsertValue } as never))
        ),
    },
    "UpsertRaceError, from firstOrCreate() whose matching row is gone before each read": {
        fires: { kind: "error", errorClass: UpsertRaceError, fields: { operation: "firstOrCreate()" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.answerNoRowsToStatementsContaining('select "notes"');

            return await runInTestRequestScope(async () =>
                await FailureCapture.rejection(async () => await world.notes.firstOrCreate(
                    { slug: world.planted.key },
                    { title: world.planted.upsertValue, document: { [world.planted.documentKey]: world.planted.upsertValue }, labels: [world.planted.upsertValue] }
                ))
            );
        },
    },
    "RepositoryDefinitionError, from a version column holding no integer": {
        fires: { kind: "error", errorClass: RepositoryDefinitionError, fields: { repositoryName: "NoteRepository" }, phrase: "holds no integer" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.hold("notes", [{ slug: world.planted.missingKey, title: world.planted.cell, document: {}, labels: [], version: world.planted.version }]);

            return await runInTestRequestScope(async () =>
            {
                const note = await world.notes.findOrFail(world.planted.missingKey);

                note.title = world.planted.editedCell;
                world.notes.stage(note);

                return await FailureCapture.rejection(async () => await world.database.engine.commit());
            });
        },
    },
    "RepositoryDefinitionError, from a toRow() handing back a key its table does not declare": {
        fires: { kind: "error", errorClass: RepositoryDefinitionError, fields: { repositoryName: "UndeclaredKeyOrderRepository" }, phrase: "notAColumn" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            const repository = new UndeclaredKeyOrderRepository(world.planted.upsertValue);

            repository.stage(Order.create(world.planted.cell));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "EntityIdentityNotAssignedError, from a toRow() reading the id of an entity not saved yet": {
        fires: { kind: "error", errorClass: EntityIdentityNotAssignedError, fields: { entityName: "Order" } },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.shipments.stage(Shipment.create(Order.create(world.planted.cell), world.planted.label));

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "InvalidEntityKeyError, from an id holding a lone surrogate": {
        fires: { kind: "error", errorClass: InvalidEntityKeyError, fields: { reason: "lone-surrogate" } },
        sendsPlantedValues: false,
        run: async (world) => FailureCapture.thrown(() => Identity.of(`${world.planted.key}\uD800`)),
    },
    "UniqueViolationError, from an INSERT violating a key no repository translates": {
        fires: { kind: "error", errorClass: UniqueViolationError, fields: { constraintName: "notes_title_key" } },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.failNextStatementContaining('insert into "notes"', uniqueViolation("notes_title_key", `Key (title)=(${world.planted.cell}) already exists.`));

            const violation = await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

                return await FailureCapture.rejection(async () => await world.database.engine.commit(), UniqueViolationError);
            });

            // The documented exception, as above.
            expect((violation.cause as { readonly detail: string }).detail).toContain(world.planted.cell);

            return violation;
        },
    },
    "ConnectionLostError, from a commit whose COMMIT was sent and lost": {
        fires: { kind: "error", errorClass: ConnectionLostError },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "lost while committing"));

            return await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                world.entries.stage(world.entries.make({ label: world.planted.label }));

                return await FailureCapture.rejection(async () => await world.database.engine.commit());
            });
        },
    },
    "AfterCommitHookError, from an afterCommit callback failing under the throw policy": {
        fires: { kind: "error", errorClass: AfterCommitHookError, fields: { connectionName: "primary", hookPosition: 1 } },
        options: { transactions: { afterCommitHookFailure: "throw" } },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
            world.database.engine.afterCommit(() =>
            {
                throw new Error("the callback's own failure");
            });

            return await FailureCapture.rejection(async () => await world.database.engine.commit());
        }),
    },
    "the request-end report of writes staged and never committed": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "staged write that was never committed" },
        sendsPlantedValues: false,
        run: async (world) =>
        {
            await runInEndingTestRequestScope(() =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
            });

            return null;
        },
    },
    "the request-end report of after-commit callbacks no commit took": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "after-commit callback still waiting" },
        sendsPlantedValues: false,
        run: async (world) =>
        {
            await runInEndingTestRequestScope(() =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                world.database.engine.afterCommit(() => undefined);
            });

            return null;
        },
    },
    "the transaction-end report of writes staged inside the transaction that no commit took": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "staged write that no commit() inside it took" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            await world.database.engine.transactional(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
            });

            return null;
        }),
    },
    "the rollback warning for a write staged outside the transaction that a commit inside it took": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "staged outside the transaction" },
        sendsPlantedValues: true,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));

            await world.database.engine.transactional(async () =>
            {
                await world.database.engine.commit();

                throw new Error("the work fails after its commit");
            }).catch((failure: unknown) =>
            {
                if ((failure as Error).message !== "the work fails after its commit")
                {
                    throw failure;
                }
            });

            return null;
        }),
    },
    "the transaction-end report of callbacks queued inside the transaction that no commit took": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "after-commit callback queued inside it that no commit() inside it took" },
        sendsPlantedValues: false,
        run: async (world) => await runInTestRequestScope(async () =>
        {
            await world.database.engine.transactional(async () =>
            {
                world.database.engine.afterCommit(() => undefined);
            });

            return null;
        }),
    },
    "the request-end report of loaded rows changed and never staged": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "changed" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            await runInEndingTestRequestScope(async () =>
            {
                const note = await world.notes.findOrFail(world.planted.key);

                note.title = world.planted.editedCell;
                note.document = { [world.planted.documentKey]: world.planted.editedCell };
            });

            return null;
        },
    },
    "the tracking warning past its threshold": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "more than its warning threshold" },
        options: { orm: { trackedObjectWarningThreshold: 1 } },
        sendsPlantedValues: false,
        run: async (world) =>
        {
            await runInTestRequestScope(async () => await world.notes.all());

            return null;
        },
    },
    "the warning for an object a commit's INSERT displaced": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "That object is no longer tracked" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            await runInTestRequestScope(async () =>
            {
                await world.notes.findOrFail(world.planted.key);
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.key)));
                await world.database.engine.commit();
            });

            return null;
        },
    },
    "the warning for a commit whose COMMIT was sent and lost": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "lost its connection on 'primary' after its writes were sent" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            world.database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "lost while committing"));

            await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                world.entries.stage(world.entries.make({ label: world.planted.label }));
                await FailureCapture.rejection(async () => await world.database.engine.commit(), ConnectionLostError);
            });

            return null;
        },
    },
    "the warning for a commit still running when its request scope ended": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "was still running when its request scope ended" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const heldInsert = world.database.holdNextStatementContaining("insert");
            const lateCommits: Promise<unknown>[] = [];

            await runInEndingTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                lateCommits.push(world.database.engine.commit().then(() => null, (failure: unknown) => failure));
                await heldInsert.reached;
            });

            heldInsert.release();

            expect(await lateCommits[0]).toBeInstanceOf(UnitOfWorkUnavailableError);

            return null;
        },
    },
    "the warning for a transactional() still running when its request scope ended": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "transactional() on 'primary' was still running when its request scope ended" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const workResumes = Promise.withResolvers<void>();
            const committedInside = Promise.withResolvers<void>();
            const lateTransactions: Promise<unknown>[] = [];

            await runInEndingTestRequestScope(async () =>
            {
                lateTransactions.push(world.database.engine.transactional(async () =>
                {
                    world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                    await world.database.engine.commit();
                    committedInside.resolve();
                    await workResumes.promise;
                }).then(() => null, (failure: unknown) => failure));
                await committedInside.promise;
            });

            workResumes.resolve();

            expect(await lateTransactions[0]).toBeInstanceOf(UnitOfWorkUnavailableError);

            return null;
        },
    },
    "the warning for a transaction committed after the request scope settling it ended": {
        fires: { kind: "log", level: LogLevel.WARN, phrase: "committed after the request scope settling it had ended" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            const heldCommit = world.database.holdNextStatementContaining("commit");
            const lateTransactions: Promise<unknown>[] = [];

            await runInEndingTestRequestScope(async () =>
            {
                lateTransactions.push(db().transaction(async () =>
                {
                    world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                    world.database.engine.afterCommit(() => undefined);
                    await world.database.engine.commit();
                }));
                await heldCommit.reached;
            });

            heldCommit.release();
            await lateTransactions[0];

            return null;
        },
    },
    "the log of an afterCommit callback failing under the log policy": {
        fires: { kind: "log", level: LogLevel.ERROR, phrase: "An afterCommit hook (position 1) on 'primary' failed" },
        sendsPlantedValues: true,
        run: async (world) =>
        {
            await runInTestRequestScope(async () =>
            {
                world.notes.stage(world.notes.make(plantedNote(world, world.planted.missingKey)));
                world.database.engine.afterCommit(() =>
                {
                    throw new Error("the callback's own failure");
                });
                await world.database.engine.commit();
            });

            return null;
        },
    },
};

/**
 * Every ORM error class, swept above. A class the ORM comes to throw is
 * added here, and the guard below fails until it has a scenario.
 */
const ORM_ERROR_CLASSES: readonly ErrorClass[] = [
    AfterCommitHookError,
    CommitInReadOnlyTransactionError,
    CommitIntegrityError,
    CommitSpansConnectionsError,
    ConnectionLostError,
    CrossRequestEntityError,
    EntityIdentityNotAssignedError,
    EntityNotFoundError,
    ImmutableColumnChangedError,
    InvalidEntityKeyError,
    ManualTransactionOpenError,
    QueryBuildError,
    RelationIntegrityError,
    RepositoryDefinitionError,
    RequestOwnedObjectError,
    RowNotPersistedError,
    StagedWritesPendingError,
    StaleEntityError,
    TransactionSettledError,
    UncopyableEntityError,
    UniqueViolationError,
    UnitOfWorkUnavailableError,
    UntrackedRowError,
    UpsertRaceError,
    WriteOrderCycleError,
];

/**
 * The error classes the Database and Domain modules declare that this
 * sweep leaves out: the module's foundation — connections, pools,
 * configuration, the builder's own refusals, streams, cursors,
 * transactions and the install commands' check of a table's schema —
 * whose own suites own them; the abstract bases;
 * `QueryExecutionError`, whose one exception, the server's primary
 * message, is pinned against the server itself; and
 * `DomainEventNotReleasedError`, which a domain event throws when read
 * before its commit released it, never the ORM, naming only the event's
 * class.
 */
const ERROR_CLASSES_OUTSIDE_THE_SWEEP: readonly string[] = [
    "AmbiguousColumnError",
    "ColumnDecryptionError",
    "ConnectionAcquireTimeoutError",
    "ConnectionFailedError",
    "CursorDirectionError",
    "DatabaseBootCheckFailedError",
    "DatabaseClosedError",
    "DatabaseConfigInvalidError",
    "DatabaseConfigMissingError",
    "DatabaseEnvInvalidError",
    "DatabaseError",
    "DatabaseNotConfiguredError",
    "DeadlockDetectedError",
    "DomainEventNotReleasedError",
    "DomainModelError",
    "EmptyResultError",
    "InvalidCursorError",
    "LockNotAvailableError",
    "LockOutsideTransactionError",
    "NoCreationSchemaError",
    "PoolClosedError",
    "QueryExecutionError",
    "RecordNotFoundError",
    "SavepointScopeConflictError",
    "SchemaDefinitionError",
    "SearchPathSchemaMissingError",
    "SerializationFailureError",
    "SqlCompilationError",
    "StatementTimeoutError",
    "StreamIdleTimeoutError",
    "TransactionAbortedError",
    "TransactionOptionsInvalidError",
    "TransactionStreamOpenError",
    "UnknownConnectionError",
    "UnrepresentableNumericValueError",
    "UnrepresentableTemporalValueError",
    "UnrestrictedWriteError",
];

/**
 * The scenarios covering each place the ORM logs, by file: a log call
 * added to the ORM fails the guard below until a scenario drives it.
 * The afterCommit callbacks' failure log belongs to the transactions
 * layer, which the unit of work hands its callbacks to.
 */
const ORM_LOG_SITES: Readonly<Record<string, readonly string[]>> = {
    "UnitOfWork/CommitApplier.ts": ["the warning for an object a commit's INSERT displaced"],
    "UnitOfWork/CommitExecutor.ts": [
        "the warning for a commit whose COMMIT was sent and lost",
        "the warning for a commit still running when its request scope ended",
    ],
    "UnitOfWork/ScopeEndReporter.ts": [
        "the request-end report of writes staged and never committed",
        "the request-end report of after-commit callbacks no commit took",
        "the request-end report of loaded rows changed and never staged",
    ],
    "UnitOfWork/TransactionHookQueue.ts": ["the warning for a transaction committed after the request scope settling it ended"],
    "UnitOfWork/TransactionEndReporter.ts": [
        "the transaction-end report of writes staged inside the transaction that no commit took",
        "the transaction-end report of callbacks queued inside the transaction that no commit took",
        "the rollback warning for a write staged outside the transaction that a commit inside it took",
    ],
    "UnitOfWork/UnitOfWorkEngine.ts": ["the warning for a transactional() still running when its request scope ended"],
    "UnitOfWork/UnitOfWorkState.ts": ["the tracking warning past its threshold"],
};

/**
 * Every reason of the ORM's reason unions, keyed so a reason added to
 * one fails to compile here.
 */
const EVERY_REASON: {
    readonly untrackedRow: Readonly<Record<UntrackedRowReason, true>>;
    readonly staleEntity: Readonly<Record<StaleEntityReason, true>>;
    readonly commitSpansConnections: Readonly<Record<CommitSpansConnectionsReason, true>>;
    readonly unitOfWorkUnavailable: Readonly<Record<UnitOfWorkUnavailableReason, true>>;
    readonly immutableColumn: Readonly<Record<ImmutableColumnKind, true>>;
    readonly requestOwnedObject: Readonly<Record<RequestOwnedObjectReason, true>>;
} = {
    untrackedRow: {
        "not-request-owned": true,
        "value-of-another-object": true,
        "carries-generated-key": true,
        "other-table": true,
        "tracked-elsewhere": true,
        "part-owned-elsewhere": true,
        "primary-key-collision": true,
        "not-tracked": true,
        "deleted-by-commit": true,
        "row-written-twice": true,
    },
    staleEntity: { "update-affected-no-row": true, "expected-version-mismatch": true },
    commitSpansConnections: { "staged-writes": true, "ambient-transaction": true },
    unitOfWorkUnavailable: { "no-scope": true, "scope-ended": true },
    immutableColumn: { "primary-key": true, "generated": true, "version": true },
    requestOwnedObject: { "other-request": true, "outside-request": true, "request-ended": true },
};

/** The value each scenario of `errorClass` declares it fires under `fieldName`. */
function declaredFieldValues(errorClass: ErrorClass, fieldName: string): readonly unknown[]
{
    return Object.values(SCENARIOS).flatMap((scenario) =>
        scenario.fires.kind === "error" && scenario.fires.errorClass === errorClass && scenario.fires.fields !== undefined && fieldName in scenario.fires.fields
            ? [scenario.fires.fields[fieldName]]
            : []
    );
}

/** How many times each file under `Database/Orm/` logs, by its path there. */
function logCallsByOrmFile(): Readonly<Record<string, number>>
{
    const ormRoot = fileURLToPath(new URL("../../Orm/", import.meta.url));
    const counts: Record<string, number> = {};
    const visitDirectory = (directory: string): void =>
    {
        for (const entry of readdirSync(directory))
        {
            const fullPath = join(directory, entry);

            if (statSync(fullPath).isDirectory())
            {
                visitDirectory(fullPath);
            }
            else if (entry.endsWith(".ts"))
            {
                const logCallCount = readFileSync(fullPath, "utf-8").split("log().channel(").length - 1;

                if (logCallCount > 0)
                {
                    counts[relative(ormRoot, fullPath).split(sep).join("/")] = logCallCount;
                }
            }
        }
    };

    visitDirectory(ormRoot);

    return counts;
}

/** The class names a module's `Errors/` directory declares, one class per file. */
function errorClassNamesIn(errorsDirectory: URL): readonly string[]
{
    return readdirSync(fileURLToPath(errorsDirectory))
        .filter((entry) => entry.endsWith(".ts"))
        .map((entry) => entry.slice(0, -".ts".length));
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("what the ORM writes carries no value the application handed it", () => {
    test.each(Object.entries(SCENARIOS))("%s", async (_name, scenario) => {
        const sentinels = new RedactionSentinels();
        const planted = plantValues(sentinels);
        const transport = captureLogs();
        const world = bindWorld(planted, scenario.options);

        const outcome = await scenario.run(world);

        await log().flush();

        const firing = scenario.fires;

        if (firing.kind === "error")
        {
            expect(outcome).toBeInstanceOf(firing.errorClass);

            const error = outcome as Error;

            if (firing.fields !== undefined)
            {
                expect(fieldsOf(error, Object.keys(firing.fields))).toEqual(firing.fields);
            }

            if (firing.phrase !== undefined)
            {
                expect(error.message).toContain(firing.phrase);
            }

            sentinels.assertAbsentFromError(error);
        }
        else
        {
            expect(outcome).toBeNull();
            expect(transport.records().some((record) => record.level === firing.level && record.message.includes(firing.phrase))).toBe(true);
        }

        expect(sentPlantedValues(world.database)).toBe(scenario.sendsPlantedValues);
        sentinels.assertAbsentFromLogRecords(transport.records());
    });
});

describe("the sweep covers what the ORM throws", () => {
    test("every ORM error class has a scenario", () => {
        const sweptClasses = new Set(Object.values(SCENARIOS).flatMap((scenario) => scenario.fires.kind === "error" ? [scenario.fires.errorClass] : []));

        expect(ORM_ERROR_CLASSES.filter((errorClass) => sweptClasses.has(errorClass) === false)).toEqual([]);
    });

    test("every place the ORM logs has a scenario driving it, and every scenario named for one logs", () => {
        const declaredSites = Object.fromEntries(Object.entries(ORM_LOG_SITES).map(([filePath, scenarioNames]) => [filePath, scenarioNames.length]));

        expect(logCallsByOrmFile()).toEqual(declaredSites);
        expect(Object.values(ORM_LOG_SITES).flat().filter((scenarioName) => SCENARIOS[scenarioName]?.fires.kind !== "log")).toEqual([]);
    });

    test("every reason of the ORM's reason unions has a scenario", () => {
        expect([...declaredFieldValues(UntrackedRowError, "reason")].sort()).toEqual(Object.keys(EVERY_REASON.untrackedRow).sort());
        expect([...declaredFieldValues(StaleEntityError, "reason")].sort()).toEqual(Object.keys(EVERY_REASON.staleEntity).sort());
        expect([...declaredFieldValues(CommitSpansConnectionsError, "reason")].sort()).toEqual(Object.keys(EVERY_REASON.commitSpansConnections).sort());
        expect([...declaredFieldValues(UnitOfWorkUnavailableError, "reason")].sort()).toEqual(Object.keys(EVERY_REASON.unitOfWorkUnavailable).sort());
        expect([...declaredFieldValues(ImmutableColumnChangedError, "columnKind")].sort()).toEqual(Object.keys(EVERY_REASON.immutableColumn).sort());
        expect([...declaredFieldValues(RequestOwnedObjectError, "reason")].sort()).toEqual(Object.keys(EVERY_REASON.requestOwnedObject).sort());
    });

    test("every error class the Database and Domain modules declare is swept here or named as outside the sweep", () => {
        const declaredClassNames = [
            ...errorClassNamesIn(new URL("../../Errors/", import.meta.url)),
            ...errorClassNamesIn(new URL("../../../Domain/Errors/", import.meta.url)),
        ];
        const sweptClassNames = new Set(ORM_ERROR_CLASSES.map((errorClass) => errorClass.name));
        const classified = new Set([...sweptClassNames, ...ERROR_CLASSES_OUTSIDE_THE_SWEEP]);

        expect(declaredClassNames.filter((className) => classified.has(className) === false)).toEqual([]);
        expect(ERROR_CLASSES_OUTSIDE_THE_SWEEP.filter((className) => declaredClassNames.includes(className) === false)).toEqual([]);
    });
});
