import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { CommitSpansConnectionsError } from "#voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ImmutableColumnChangedError } from "#voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { UntrackedRowError } from "#voltis/modules/Database/Errors/UntrackedRowError";
import { WriteOrderCycleError } from "#voltis/modules/Database/Errors/WriteOrderCycleError";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { EntityIdentityNotAssignedError } from "#voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { MutableRow } from "#voltis/modules/Database/Orm/Types/MutableRow";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { FakeOrmAnswer } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * How a commit is planned, seen from outside: a tracked row's UPDATE
 * writes only what changed and an unchanged row writes nothing, a
 * `Date` counting by the time it holds, so one edited in place inside a
 * document is written; a key, a generated column or an `undefined` cell
 * that could never be written is refused before any SQL; the values
 * written are the ones planned, whatever the object does while the
 * commit runs; one commit writes through one connection, a table naming
 * none going through the default one; an aggregate's `toRow()` runs
 * when the commit is planned; the writes go out in their write order;
 * one scope's commits take turns, each planning what is staged when its
 * turn comes; an object whose row a commit of the request deleted is
 * refused, naming the deletion, where its key cannot be inserted again,
 * and is new again where the application assigns its key; and a commit
 * writes a stored row through one object, so a row the request holds as
 * two — read again after a release, or read through two repositories —
 * is refused before any SQL when both are written, at either tier, a
 * part's row included, an aggregate's object writing its row whenever
 * the commit writes one of its parts.
 */

const articles = table("articles", {
    id: idPrimaryKey(),
    title: text(),
    body: text(),
    meta: jsonb<{ labels: string[] }>(),
    wordCount: integer().generatedAs(() => "0" as never),
});
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const codes = table("codes", { code: text().primaryKey(), label: text() });
const ledgers = table("ledgers", { id: bigint().primaryKey(), entry: text() });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });
const namedNotes = table("named_notes", { id: idPrimaryKey(), body: text() }, { connection: "primary" });
const notes = table("notes", { id: idPrimaryKey(), body: text() });
const customers = table("customers", { id: idPrimaryKey(), name: text() });
const purchases = table("purchases", { id: idPrimaryKey(), customerId: foreignId((): ReferencedColumn => customers.id), reference: text() });
const hens = table("hens", { id: idPrimaryKey(), firstEggId: foreignId((): ReferencedColumn => eggs.id).nullable() });
const eggs = table("eggs", { id: idPrimaryKey(), henId: foreignId((): ReferencedColumn => hens.id) });
const drafts = table("drafts", {
    id: idPrimaryKey(),
    reviewId: foreignId((): ReferencedColumn => reviews.id, { deferrable: ConstraintDeferrability.InitiallyDeferred }).nullable(),
});
const reviews = table("reviews", { id: idPrimaryKey(), draftId: foreignId((): ReferencedColumn => drafts.id) });
const badges = table("badges", { id: uuid().primaryKey(), label: text() });
const pages = table("pages", { id: idPrimaryKey(), title: text(), version: integer().default(1) }, { versionColumn: true });
const comments = table("comments", { id: idPrimaryKey(), body: text(), ...softDeletes() }, { softDeletes: true });
const baskets = table("baskets", { id: idPrimaryKey(), label: text(), version: integer().default(1) }, { versionColumn: true });
const shelves = table("shelves", { id: idPrimaryKey(), label: text() });
const shelfItems = table("shelf_items", { id: idPrimaryKey(), shelfId: foreignId((): ReferencedColumn => shelves.id), sku: text() });
const crates = table("crates", { id: idPrimaryKey(), label: text(), version: integer().default(1) }, { versionColumn: true });
const crateSlots = table("crate_slots", { id: idPrimaryKey(), crateId: foreignId((): ReferencedColumn => crates.id), sku: text() });
const cabinets = table("cabinets", { id: idPrimaryKey(), label: text() });
const drawers = table("drawers", { id: idPrimaryKey(), cabinetId: foreignId((): ReferencedColumn => cabinets.id), label: text() });
const trays = table("trays", { id: idPrimaryKey(), drawerId: foreignId((): ReferencedColumn => drawers.id), label: text() });

/** A reminder's dates as code holds them: one at the top of the document, one nested in an object, and some in an array. */
type ReminderSchedule = { at: Date; window: { start: Date }; remindAt: Date[] };

const reminders = table("reminders", { id: idPrimaryKey(), schedule: jsonb<ReminderSchedule>() });
const deadlines = table("deadlines", { id: idPrimaryKey(), due: jsonb<Date>() });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
}

class NamedNoteRepository extends TableRepository<typeof namedNotes>
{
    protected readonly table = namedNotes;
}

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class HenRepository extends TableRepository<typeof hens>
{
    protected readonly table = hens;
}

class EggRepository extends TableRepository<typeof eggs>
{
    protected readonly table = eggs;
}

class DraftRepository extends TableRepository<typeof drafts>
{
    protected readonly table = drafts;
}

class ReviewRepository extends TableRepository<typeof reviews>
{
    protected readonly table = reviews;
}

class PageRepository extends TableRepository<typeof pages>
{
    protected readonly table = pages;
}

class CommentRepository extends TableRepository<typeof comments>
{
    protected readonly table = comments;
}

/** The shelves table read as plain rows: a second mapping over the aggregate's table. */
class ShelfRowRepository extends TableRepository<typeof shelves>
{
    protected readonly table = shelves;
}

/** The shelves' items read as plain rows: a table repository over the aggregate's part table. */
class ShelfItemRowRepository extends TableRepository<typeof shelfItems>
{
    protected readonly table = shelfItems;
}

/** The reminders table read as plain rows, each schedule document as the row holds it. */
class ReminderRowRepository extends TableRepository<typeof reminders>
{
    protected readonly table = reminders;
}

/** A basket on a table with the `versionColumn` option, which its repository keeps. */
class Basket extends AggregateRoot<number>
{
    private label: string;

    private constructor(identity: Identity<number>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static reconstitute(id: number, label: string): Basket
    {
        return new Basket(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }
}

class BasketRepository extends AggregateRepository<typeof baskets, Basket>
{
    protected readonly table = baskets;

    protected toDomain(row: InferRow<typeof baskets>): Basket
    {
        return Basket.reconstitute(row.id, row.label);
    }

    // The entity never sees its version: the repository keeps it.
    protected toRow(basket: Basket): InferInsert<typeof baskets>
    {
        return { label: basket.getLabel() };
    }
}

class ShelfItem extends Entity<number>
{
    private sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static create(sku: string): ShelfItem
    {
        return new ShelfItem(Identity.pending(), sku);
    }

    public static reconstitute(id: number, sku: string): ShelfItem
    {
        return new ShelfItem(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public recode(sku: string): void
    {
        this.sku = sku;
    }
}

/**
 * A shelf owning its items, on tables with no version or timestamps,
 * so a change to an item alone writes no row of the shelf's own.
 */
class Shelf extends AggregateRoot<number>
{
    private label: string;
    private readonly items: ShelfItem[];

    private constructor(identity: Identity<number>, label: string, items: ShelfItem[])
    {
        super(identity);
        this.label = label;
        this.items = items;
    }

    public static reconstitute(id: number, label: string, items: ShelfItem[]): Shelf
    {
        return new Shelf(Identity.of(id), label, items);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }

    public getItems(): readonly ShelfItem[]
    {
        return this.items;
    }

    public addItem(item: ShelfItem): void
    {
        this.items.push(item);
    }
}

type ShelfParts = { readonly items: ShelfItem[] };

class ShelfRepository extends AggregateRepository<typeof shelves, Shelf, ShelfParts>
{
    protected readonly table = shelves;

    protected override readonly parts = parts(shelves, {
        items: ownsMany(shelfItems, {
            via: shelfItems.shelfId,
            children: (shelf: Shelf) => shelf.getItems(),
            toDomain: (row) => ShelfItem.reconstitute(row.id, row.sku),
            toRow: (item) => ({ sku: item.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof shelves>, shelfParts: ShelfParts): Shelf
    {
        return Shelf.reconstitute(row.id, row.label, shelfParts.items);
    }

    protected toRow(shelf: Shelf): InferInsert<typeof shelves>
    {
        return { label: shelf.getLabel() };
    }
}

class CrateSlot extends Entity<number>
{
    private sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static reconstitute(id: number, sku: string): CrateSlot
    {
        return new CrateSlot(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public recode(sku: string): void
    {
        this.sku = sku;
    }
}

/**
 * A crate owning its slots, on a table with the `versionColumn` option,
 * so a change to a slot alone moves the crate's version.
 */
class Crate extends AggregateRoot<number>
{
    private label: string;
    private readonly slots: CrateSlot[];

    private constructor(identity: Identity<number>, label: string, slots: CrateSlot[])
    {
        super(identity);
        this.label = label;
        this.slots = slots;
    }

    public static reconstitute(id: number, label: string, slots: CrateSlot[]): Crate
    {
        return new Crate(Identity.of(id), label, slots);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }

    public getSlots(): readonly CrateSlot[]
    {
        return this.slots;
    }
}

type CrateParts = { readonly slots: CrateSlot[] };

class CrateRepository extends AggregateRepository<typeof crates, Crate, CrateParts>
{
    protected readonly table = crates;

    protected override readonly parts = parts(crates, {
        slots: ownsMany(crateSlots, {
            via: crateSlots.crateId,
            children: (crate: Crate) => crate.getSlots(),
            toDomain: (row) => CrateSlot.reconstitute(row.id, row.sku),
            toRow: (slot) => ({ sku: slot.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof crates>, crateParts: CrateParts): Crate
    {
        return Crate.reconstitute(row.id, row.label, crateParts.slots);
    }

    // The crate never sees its version: the repository keeps it.
    protected toRow(crate: Crate): InferInsert<typeof crates>
    {
        return { label: crate.getLabel() };
    }
}

/** A drawer's tray: a part of a part. */
class Tray extends Entity<number>
{
    private label: string;

    private constructor(identity: Identity<number>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static create(label: string): Tray
    {
        return new Tray(Identity.pending(), label);
    }

    public static reconstitute(id: number, label: string): Tray
    {
        return new Tray(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }
}

/** A cabinet's drawer: a part that owns trays of its own. */
class Drawer extends Entity<number>
{
    private readonly label: string;
    private readonly trays: Tray[];

    private constructor(identity: Identity<number>, label: string, drawerTrays: Tray[])
    {
        super(identity);
        this.label = label;
        this.trays = drawerTrays;
    }

    public static reconstitute(id: number, label: string, drawerTrays: Tray[]): Drawer
    {
        return new Drawer(Identity.of(id), label, drawerTrays);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public getTrays(): readonly Tray[]
    {
        return this.trays;
    }

    public addTray(tray: Tray): void
    {
        this.trays.push(tray);
    }
}

/**
 * A cabinet owning drawers that own trays, on tables with no version or
 * timestamps, so a change to a tray alone writes no row of a drawer's
 * or the cabinet's own.
 */
class Cabinet extends AggregateRoot<number>
{
    private readonly label: string;
    private readonly drawers: Drawer[];

    private constructor(identity: Identity<number>, label: string, cabinetDrawers: Drawer[])
    {
        super(identity);
        this.label = label;
        this.drawers = cabinetDrawers;
    }

    public static reconstitute(id: number, label: string, cabinetDrawers: Drawer[]): Cabinet
    {
        return new Cabinet(Identity.of(id), label, cabinetDrawers);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public getDrawers(): readonly Drawer[]
    {
        return this.drawers;
    }
}

type CabinetParts = { readonly drawers: Drawer[] };

class CabinetRepository extends AggregateRepository<typeof cabinets, Cabinet, CabinetParts>
{
    protected readonly table = cabinets;

    protected override readonly parts = parts(cabinets, {
        drawers: ownsMany(drawers, {
            via: drawers.cabinetId,
            children: (cabinet: Cabinet) => cabinet.getDrawers(),
            toDomain: (row, drawerParts) => Drawer.reconstitute(row.id, row.label, drawerParts.trays),
            toRow: (drawer) => ({ label: drawer.getLabel() }),
            parts: {
                trays: ownsMany(trays, {
                    via: trays.drawerId,
                    children: (drawer: Drawer) => drawer.getTrays(),
                    toDomain: (row) => Tray.reconstitute(row.id, row.label),
                    toRow: (tray) => ({ label: tray.getLabel() }),
                }),
            },
        }),
    });

    protected toDomain(row: InferRow<typeof cabinets>, cabinetParts: CabinetParts): Cabinet
    {
        return Cabinet.reconstitute(row.id, row.label, cabinetParts.drawers);
    }

    protected toRow(cabinet: Cabinet): InferInsert<typeof cabinets>
    {
        return { label: cabinet.getLabel() };
    }
}

class Customer extends AggregateRoot<number>
{
    private readonly name: string;

    private constructor(identity: Identity<number>, name: string)
    {
        super(identity);
        this.name = name;
    }

    public static create(name: string): Customer
    {
        return new Customer(Identity.pending(), name);
    }

    public static reconstitute(id: number, name: string): Customer
    {
        return new Customer(Identity.of(id), name);
    }

    public getName(): string
    {
        return this.name;
    }
}

/** A badge whose id the application assigns, as a uuid it may spell any way the server reads. */
class Badge extends AggregateRoot<string>
{
    private label: string;

    private constructor(identity: Identity<string>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static create(id: string, label: string): Badge
    {
        return new Badge(Identity.of(id), label);
    }

    public static reconstitute(id: string, label: string): Badge
    {
        return new Badge(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }
}

class BadgeRepository extends AggregateRepository<typeof badges, Badge>
{
    protected readonly table = badges;

    protected toDomain(row: InferRow<typeof badges>): Badge
    {
        return Badge.reconstitute(row.id, row.label);
    }

    protected toRow(badge: Badge): InferInsert<typeof badges>
    {
        return { id: badge.getId(), label: badge.getLabel() };
    }
}

/** A purchase records its customer by the customer's id, which `toRow()` reads. */
class Purchase extends AggregateRoot<number>
{
    private readonly customer: Customer;
    private readonly reference: string;

    private constructor(identity: Identity<number>, customer: Customer, reference: string)
    {
        super(identity);
        this.customer = customer;
        this.reference = reference;
    }

    public static create(customer: Customer, reference: string): Purchase
    {
        return new Purchase(Identity.pending(), customer, reference);
    }

    public getCustomer(): Customer
    {
        return this.customer;
    }

    public getReference(): string
    {
        return this.reference;
    }
}

class CustomerRepository extends AggregateRepository<typeof customers, Customer>
{
    protected readonly table = customers;

    protected toDomain(row: InferRow<typeof customers>): Customer
    {
        return Customer.reconstitute(row.id, row.name);
    }

    protected toRow(customer: Customer): InferInsert<typeof customers>
    {
        return { name: customer.getName() };
    }
}

class PurchaseRepository extends AggregateRepository<typeof purchases, Purchase>
{
    protected readonly table = purchases;

    protected toDomain(_row: InferRow<typeof purchases>): Purchase
    {
        throw new Error("No purchase is read back in this suite.");
    }

    protected toRow(purchase: Purchase): InferInsert<typeof purchases>
    {
        return { customerId: purchase.getCustomer().getId(), reference: purchase.getReference() };
    }
}

/** A reminder holding its dates as `Date`s, which its repository maps into the schedule document. */
class Reminder extends AggregateRoot<number>
{
    private readonly dueAt: Date;
    private readonly windowStart: Date;
    private readonly remindAt: Date[];

    private constructor(identity: Identity<number>, dueAt: Date, windowStart: Date, remindAt: Date[])
    {
        super(identity);
        this.dueAt = dueAt;
        this.windowStart = windowStart;
        this.remindAt = remindAt;
    }

    public static create(dueAt: Date, windowStart: Date, remindAt: Date[]): Reminder
    {
        return new Reminder(Identity.pending(), dueAt, windowStart, remindAt);
    }

    public static reconstitute(id: number, dueAt: Date, windowStart: Date, remindAt: Date[]): Reminder
    {
        return new Reminder(Identity.of(id), dueAt, windowStart, remindAt);
    }

    public getDueAt(): Date
    {
        return this.dueAt;
    }

    public getWindowStart(): Date
    {
        return this.windowStart;
    }

    public getRemindAt(): readonly Date[]
    {
        return this.remindAt;
    }
}

/** A deadline whose date its repository maps as the whole of a `jsonb<Date>` cell. */
class Deadline extends AggregateRoot<number>
{
    private readonly due: Date;

    private constructor(identity: Identity<number>, due: Date)
    {
        super(identity);
        this.due = due;
    }

    public static reconstitute(id: number, due: Date): Deadline
    {
        return new Deadline(Identity.of(id), due);
    }

    public getDue(): Date
    {
        return this.due;
    }
}

class DeadlineRepository extends AggregateRepository<typeof deadlines, Deadline>
{
    protected readonly table = deadlines;

    // The document is stored as JSON, so the date comes back as its ISO text.
    protected toDomain(row: InferRow<typeof deadlines>): Deadline
    {
        return Deadline.reconstitute(row.id, new Date(row.due));
    }

    protected toRow(deadline: Deadline): InferInsert<typeof deadlines>
    {
        return { due: deadline.getDue() };
    }
}

class ReminderRepository extends AggregateRepository<typeof reminders, Reminder>
{
    protected readonly table = reminders;

    // A jsonb document is stored as JSON, so its dates come back as the
    // ISO text JSON writes them as.
    protected toDomain(row: InferRow<typeof reminders>): Reminder
    {
        return Reminder.reconstitute(
            row.id,
            new Date(row.schedule.at),
            new Date(row.schedule.window.start),
            row.schedule.remindAt.map((remindAt) => new Date(remindAt))
        );
    }

    protected toRow(reminder: Reminder): InferInsert<typeof reminders>
    {
        return {
            schedule: { at: reminder.getDueAt(), window: { start: reminder.getWindowStart() }, remindAt: [...reminder.getRemindAt()] },
        };
    }
}

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake per case: article 1, a membership, a text key spelled "null", and a ledger keyed by int8 digits. */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("articles", [{ id: 1, title: "Draft", body: "As loaded", meta: { labels: ["draft"] }, word_count: 2 }])
        .hold("memberships", [{ team_id: 7, user_id: 1, role: "owner" }])
        .hold("codes", [{ code: "null", label: "a key spelled null" }])
        .hold("ledgers", [{ id: "5", entry: "opening balance" }]);

    boundDatabases.push(database);

    return database;
}

/** The unit of work a scope's store holds, to read what it recorded. */
function unitOfWorkStateIn(store: RequestScopedInstanceStore): UnitOfWorkState
{
    const state = store.get(UnitOfWorkState.STORE_KEY);

    if ((state instanceof UnitOfWorkState) === false)
    {
        throw new Error("The scope's unit of work has not been used yet.");
    }

    return state;
}

/** Every statement a case sent after its reads: the writes, and any transaction around them. */
function writesAndTransactionsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false);
}

/**
 * A fresh fake per case where one row is held as two objects: notes 1
 * to 3, a page and a basket on tables with the `versionColumn` option,
 * a live comment and a retired one on a table with the `softDeletes`
 * option, a shelf holding one item, a crate on a versioned table
 * holding one slot, and a cabinet holding one drawer holding one tray.
 */
function bindRowsHeldTwice(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("notes", [{ id: 1, body: "First" }, { id: 2, body: "Second" }, { id: 3, body: "Third" }])
        .hold("pages", [{ id: 1, title: "Home", version: 4 }])
        .hold("comments", [
            { id: 1, body: "As posted", deleted_at: null },
            { id: 2, body: "Retired", deleted_at: "2026-01-01T00:00:00.000Z" },
        ])
        .hold("baskets", [{ id: 1, label: "Weekly", version: 2 }, { id: 2, label: "Monthly", version: 1 }])
        .hold("shelves", [{ id: 1, label: "Top" }])
        .hold("shelf_items", [{ id: 11, shelf_id: 1, sku: "A-1" }])
        .hold("crates", [{ id: 1, label: "Spares", version: 3 }])
        .hold("crate_slots", [{ id: 21, crate_id: 1, sku: "S-1" }])
        .hold("cabinets", [{ id: 1, label: "Tools" }])
        .hold("drawers", [{ id: 31, cabinet_id: 1, label: "Top drawer" }])
        .hold("trays", [{ id: 41, drawer_id: 31, label: "Screws" }]);

    boundDatabases.push(database);

    return database;
}

/** An aggregate's one part of a kind: every aggregate `bindRowsHeldTwice()` holds has one of each. */
function onlyPartOf<PartType>(heldParts: readonly PartType[]): PartType
{
    const [onlyPart, ...otherParts] = heldParts;

    if (onlyPart === undefined || otherParts.length > 0)
    {
        throw new Error("Every aggregate this suite holds has one part of each kind.");
    }

    return onlyPart;
}

/** The phrase only the refusal of one row written through two objects writes. */
const ROW_WRITTEN_TWICE_PHRASE = "this commit already writes its row through another object";

/** Reminder 1's schedule as stored: JSON holds each date as its ISO text. */
const STORED_SCHEDULE = { at: "2026-10-01T10:00:00.000Z", window: { start: "2026-10-01T09:00:00.000Z" }, remindAt: ["2026-10-01T09:45:00.000Z"] };

/** The schedule a case assigns, a month after the stored one, as a commit writes it: each date as its ISO text. */
const ASSIGNED_SCHEDULE = { at: "2026-11-01T10:00:00.000Z", window: { start: "2026-11-01T09:00:00.000Z" }, remindAt: ["2026-11-01T09:45:00.000Z"] };

/** The assigned schedule as code holds it, each date a `Date`. */
function assignedScheduleOfDates(): ReminderSchedule
{
    return {
        at: new Date(ASSIGNED_SCHEDULE.at),
        window: { start: new Date(ASSIGNED_SCHEDULE.window.start) },
        remindAt: ASSIGNED_SCHEDULE.remindAt.map((remindAt) => new Date(remindAt)),
    };
}

/** A fresh fake per case, holding reminder 1. */
function bindReminders(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("reminders", [{ id: 1, schedule: STORED_SCHEDULE }]);

    boundDatabases.push(database);

    return database;
}

/** The schedule each UPDATE of reminders wrote, read back from the JSON text it was bound as. */
function schedulesUpdated(database: FakeOrmDatabase): readonly unknown[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith('update "reminders"'))
        .map((statement) => JSON.parse(String(statement.parameters[0])) as unknown);
}

/**
 * A reminder INSERT's answer as Postgres gives it: the schedule it
 * stored, each date as its ISO text. The fake answers null for a cell
 * bound with a cast, as a jsonb cell is, so the case says what the
 * server sends.
 */
function answeredWithAssignedScheduleStored(answer: FakeOrmAnswer): FakeOrmAnswer
{
    // c1 is the schedule: the second column the INSERT returns.
    return { ...answer, rows: answer.rows.map((row) => ({ ...row, c1: ASSIGNED_SCHEDULE })) };
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("what a commit writes for a tracked row", () => {
    test("an UPDATE sets only the columns that changed, the row found by the key it was loaded with", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "articles" set "title" = $1 where "articles"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["Edited", 1]);
    });

    test("a row staged unchanged writes nothing: no statement, not even a transaction", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(1));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a row changed and changed back writes nothing", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            article.meta.labels.push("published");
            article.title = "Draft";
            article.meta.labels.pop();
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("a Date counts by the time it holds, so one edited in place inside a document is written", () => {
    // Regression: the snapshot held a Date inside a document by reference,
    // and the comparison took a Date as equal only to itself, so an edit
    // made in place to the date changed the snapshot with it: the object
    // read the new time, and the next commit wrote nothing.
    test.each<[string, (schedule: ReminderSchedule) => void, Record<string, unknown>]>([
        [
            "at the top of the document",
            (schedule) => schedule.at.setUTCHours(15),
            { ...ASSIGNED_SCHEDULE, at: "2026-11-01T15:00:00.000Z" },
        ],
        [
            "nested in an object inside it",
            (schedule) => schedule.window.start.setUTCHours(14),
            { ...ASSIGNED_SCHEDULE, window: { start: "2026-11-01T14:00:00.000Z" } },
        ],
        [
            "in an array inside it",
            (schedule) => schedule.remindAt[0]!.setUTCMinutes(50),
            { ...ASSIGNED_SCHEDULE, remindAt: ["2026-11-01T09:50:00.000Z"] },
        ],
    ])("a row's Date %s, edited in place, is written by the next commit", async (_position, editInPlace, editedSchedule) => {
        const database = bindReminders();
        const repository = new ReminderRowRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = await repository.findOrFail(1);

            reminder.schedule = assignedScheduleOfDates();
            repository.stage(reminder);
            await database.engine.commit();

            editInPlace(reminder.schedule);
            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(schedulesUpdated(database)).toEqual([ASSIGNED_SCHEDULE, editedSchedule]);
    });

    test("a row's Date replaced by assignment is written when it holds another time, and leaves nothing to write when it holds the same time", async () => {
        const database = bindReminders();
        const repository = new ReminderRowRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = await repository.findOrFail(1);

            reminder.schedule = assignedScheduleOfDates();
            repository.stage(reminder);
            await database.engine.commit();

            reminder.schedule.at = new Date(ASSIGNED_SCHEDULE.at);
            repository.stage(reminder);
            await database.engine.commit();

            reminder.schedule.at = new Date("2026-11-02T08:00:00.000Z");
            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(schedulesUpdated(database)).toEqual([ASSIGNED_SCHEDULE, { ...ASSIGNED_SCHEDULE, at: "2026-11-02T08:00:00.000Z" }]);
    });

    test("an entity's Date, mapped into the document by toRow() and edited in place through the entity, is written by the next commit", async () => {
        const database = bindReminders();
        const repository = new ReminderRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = await repository.findOrFail(1);

            repository.stage(reminder);
            await database.engine.commit();

            reminder.getDueAt().setUTCHours(15);
            reminder.getRemindAt()[0]!.setUTCMinutes(30);
            repository.stage(reminder);
            await database.engine.commit();
        });

        // The first commit found nothing changed since the load.
        expect(schedulesUpdated(database)).toEqual([{ ...STORED_SCHEDULE, at: "2026-10-01T15:00:00.000Z", remindAt: ["2026-10-01T09:30:00.000Z"] }]);
    });

    test("an entity's Date mapped by toRow() as the whole of a jsonb<Date> cell, edited in place through the entity, is written by the next commit", async () => {
        const database = FakeOrmDatabase.bind().hold("deadlines", [{ id: 1, due: "2026-10-01T10:00:00.000Z" }]);
        const repository = new DeadlineRepository();

        boundDatabases.push(database);

        await runInTestRequestScope(async () =>
        {
            const deadline = await repository.findOrFail(1);

            repository.stage(deadline);
            await database.engine.commit();

            deadline.getDue().setUTCHours(15);
            repository.stage(deadline);
            await database.engine.commit();
        });

        // The first commit found nothing changed since the load.
        expect(database.statements().filter((statement) => statement.text.startsWith('update "deadlines"')).map((statement) => statement.parameters[0])).toEqual([
            JSON.stringify("2026-10-01T15:00:00.000Z"),
        ]);
    });

    test("an entity inserted with Dates in its document, one then edited in place, is written by the next commit", async () => {
        const database = bindReminders();
        const repository = new ReminderRepository();

        await runInTestRequestScope(async () =>
        {
            const schedule = assignedScheduleOfDates();
            const reminder = Reminder.create(schedule.at, schedule.window.start, schedule.remindAt);

            repository.stage(reminder);
            await database.engine.commit();

            reminder.getWindowStart().setUTCHours(8);
            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(schedulesUpdated(database)).toEqual([{ ...ASSIGNED_SCHEDULE, window: { start: "2026-11-01T08:00:00.000Z" } }]);
    });

    test("a new row's dates, unchanged since its INSERT was planned, are judged unchanged by the time they hold when the INSERT returns the document, so the next commit writes nothing", async () => {
        const database = bindReminders();
        const repository = new ReminderRowRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = repository.make({ schedule: assignedScheduleOfDates() });

            repository.stage(reminder);
            database.reshapeAnswerToNextStatementContaining('insert into "reminders"', answeredWithAssignedScheduleStored);
            await database.engine.commit();

            expect(JSON.parse(JSON.stringify(reminder.schedule)) as unknown).toEqual(ASSIGNED_SCHEDULE);

            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual(['insert into "reminders"']);
    });
});

describe("a key a row carries that its table does not declare never reaches SQL", () => {
    // A table repository hands out the row itself, writable, so input
    // spread onto one can carry any key a client sent. A commit writes the
    // declared columns alone, read by their property names, so another key
    // is never written, whatever it is called: a column's SQL spelling
    // (`word_count`, where the property is `wordCount`) included. The keys
    // reach the rows here past the types, as spread input does: make()
    // refuses them only at compile time.

    test("a new row's INSERT sends its declared columns alone", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({
                title: "New",
                body: "Kept",
                meta: { labels: [] },
                isAdmin: true,
                word_count: 999,
            } as never));
            await database.engine.commit();
        });

        const insert = database.statements().find((statement) => statement.text.startsWith("insert "));

        expect(insert?.text.split(" values ")[0]).toBe('insert into "articles" ("title", "body", "meta")');
        expect(insert?.parameters).toEqual(["New", "Kept", "{\"labels\":[]}"]);
    });

    test("a loaded row given such a key has nothing to write, so the commit sends no statement", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            Object.assign(article, { isAdmin: true, word_count: 999 });
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("beside a real change, the UPDATE writes the change alone", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            Object.assign(article, { title: "Edited", isAdmin: true, word_count: 999 });
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "articles" set "title" = $1 where "articles"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["Edited", 1]);
    });
});

describe("a change no UPDATE could write is refused before any SQL", () => {
    test.each<[string, (database: FakeOrmDatabase) => Promise<unknown>, string, string]>([
        [
            "a cell of a composite key changed",
            async () =>
            {
                const repository = new MembershipRepository();
                const membership = await repository.findOrFail({ teamId: 7, userId: 1 });

                membership.userId = 2;
                repository.stage(membership);

                return membership;
            },
            "memberships",
            "userId",
        ],
        [
            "a key emptied to null",
            async () =>
            {
                const repository = new ArticleRepository();
                const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

                article["id"] = null;
                repository.stage(article as never);

                return article;
            },
            "articles",
            "id",
        ],
        [
            "a key the object no longer holds",
            async () =>
            {
                const repository = new ArticleRepository();
                const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

                delete article["id"];
                repository.stage(article as never);

                return article;
            },
            "articles",
            "id",
        ],
        [
            "a text key spelled 'null' emptied to SQL NULL, which reads the same as text",
            async () =>
            {
                const repository = new CodeRepository();
                const code = await repository.findOrFail("null") as unknown as Record<string, unknown>;

                code["code"] = null;
                repository.stage(code as never);

                return code;
            },
            "codes",
            "code",
        ],
    ])("%s is refused as a changed primary-key column", async (_description, changeKey, tableName, columnName) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
        {
            await changeKey(database);

            return await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);
        });

        expect([refusal.columnKind, refusal.tableName, refusal.columnName, refusal.entityName]).toEqual(["primary-key", tableName, columnName, null]);
        expect(refusal.message).toContain(`its primary-key column '${columnName}' changed since it was loaded`);
        expect(refusal.message).toContain("A key decides which row an UPDATE lands on, so it never changes");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a key read as a string and held as a number of the same value is unchanged: nothing is refused, and the UPDATE finds the row by the key as loaded", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5") as unknown as Record<string, unknown>;

            ledger["id"] = 5;
            repository.stage(ledger as never);
            await database.engine.commit();

            ledger["entry"] = "corrected balance";
            repository.stage(ledger as never);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "ledgers" set "entry" = $1 where "ledgers"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["corrected balance", "5"]);
    });

    test("a key re-spelled another way the server reads, leading zeros on an integer, is the same key: nothing is refused, and the UPDATE finds the row by the key as loaded", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            ledger.id = "005";
            ledger.entry = "corrected balance";
            repository.stage(ledger);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "ledgers" set "entry" = $1 where "ledgers"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["corrected balance", "5"]);
    });

    test("an entity holding its id spelled another way the server reads keeps that spelling, is tracked under the form its INSERT returned, and its next commit updates that row rather than refusing a changed key", async () => {
        const database = bindDatabase();
        const repository = new BadgeRepository();
        const storedId = "f0eebc99-9c0b-4ef8-bb6d-6bb9bd380a16";

        await runInTestRequestScope(async () =>
        {
            const badge = Badge.create(storedId.toUpperCase(), "first");

            repository.stage(badge);
            // The server hands the key back as it stores it.
            database.reshapeAnswerToNextStatementContaining('insert into "badges"', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, c0: storedId })),
            }));
            await database.engine.commit();

            expect(badge.getId()).toBe(storedId.toUpperCase());
            expect(await repository.find(storedId)).toBe(badge);

            badge.relabel("second");
            repository.stage(badge);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).at(-1)).toBe('update "badges" set "label" = $1 where "badges"."id" = $2');
        expect(database.statements().at(-1)?.parameters).toEqual(["second", storedId]);
    });

    test("a generated column changed is refused, since the database computes it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

            article["wordCount"] = 99;
            repository.stage(article as never);

            return await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);
        });

        expect([refusal.columnKind, refusal.columnName]).toEqual(["generated", "wordCount"]);
        expect(refusal.message).toContain("The database computes a generated column, so the application never writes it: leave it as loaded.");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("undefined is never a value", () => {
    test("a new row holding undefined in a column is refused, pointing at leaving it out or null", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ title: "New", body: undefined as never, meta: { labels: [] } }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);
        });

        expect(refusal.message).toContain("commit() found column 'body' of a row of table 'articles' undefined, and undefined is never a value");
        expect(refusal.message).toContain("leave the property out to let the column take its default, or set it to null for SQL NULL");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, (article: Record<string, unknown>) => void]>([
        ["set to undefined", (article) => { article["body"] = undefined; }],
        ["deleted, so the object no longer holds a column its row has", (article) => { delete article["body"]; }],
    ])("a loaded row's column %s is refused, pointing at null", async (_description, emptyBody) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

            emptyBody(article);
            repository.stage(article as never);

            return await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);
        });

        expect(refusal.message).toContain("commit() found column 'body' of a row of table 'articles' undefined, and undefined is never a value: set it to null for SQL NULL");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("the values a commit writes are the ones it planned", () => {
    test("an edit made while the commit's UPDATE runs is not written, and the next commit writes it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            repository.stage(article);
            database.whileAnsweringNextStatementContaining('update "articles"', () =>
            {
                article.title = "Edited while the commit ran";
                article.meta.labels.push("mid-commit");
            });
            await database.engine.commit();

            repository.stage(article);
            await database.engine.commit();
        });

        const updates = database.statements().filter((statement) => statement.text.startsWith('update "articles"'));

        expect(updates.map((update) => [update.text, update.parameters])).toEqual([
            ['update "articles" set "title" = $1 where "articles"."id" = $2', ["Edited", 1]],
            [
                'update "articles" set "title" = $1, "meta" = $2::jsonb where "articles"."id" = $3',
                ["Edited while the commit ran", JSON.stringify({ labels: ["draft", "mid-commit"] }), 1],
            ],
        ]);
    });

    // Regression: the plan held a Date inside a document by reference, so
    // an edit made in place while the commit ran moved the date the plan
    // and the snapshot held too, and the edit was never written.
    test("a Date edited in place while the commit's UPDATE runs is not written by it, and the next commit writes it", async () => {
        const database = bindReminders();
        const repository = new ReminderRowRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = await repository.findOrFail(1);

            reminder.schedule = assignedScheduleOfDates();
            repository.stage(reminder);
            database.whileAnsweringNextStatementContaining('update "reminders"', () =>
            {
                reminder.schedule.at.setUTCHours(15);
            });
            await database.engine.commit();

            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(schedulesUpdated(database)).toEqual([ASSIGNED_SCHEDULE, { ...ASSIGNED_SCHEDULE, at: "2026-11-01T15:00:00.000Z" }]);
    });

    test("a Date edited in place while a new row's INSERT runs stays on the row, though the INSERT returned the document as planned, and the next commit writes it", async () => {
        const database = bindReminders();
        const repository = new ReminderRowRepository();

        await runInTestRequestScope(async () =>
        {
            const reminder = repository.make({ schedule: assignedScheduleOfDates() });

            repository.stage(reminder);
            database
                .whileAnsweringNextStatementContaining('insert into "reminders"', () =>
                {
                    reminder.schedule.at.setUTCHours(15);
                })
                .reshapeAnswerToNextStatementContaining('insert into "reminders"', answeredWithAssignedScheduleStored);
            await database.engine.commit();

            expect(reminder.schedule.at).toBeInstanceOf(Date);
            expect(JSON.parse(JSON.stringify(reminder.schedule)) as unknown).toEqual({ ...ASSIGNED_SCHEDULE, at: "2026-11-01T15:00:00.000Z" });

            repository.stage(reminder);
            await database.engine.commit();
        });

        expect(schedulesUpdated(database)).toEqual([{ ...ASSIGNED_SCHEDULE, at: "2026-11-01T15:00:00.000Z" }]);
    });
});

describe("a commit writes a stored row through one object", () => {
    // Regression: a row released by chunk() or dropped by clear() and read
    // again is a second object for the row, and one commit wrote both: two
    // UPDATEs, the later winning silently, or on a versioned table the
    // second affecting no row, so the commit failed as stale; a removal
    // beside an update deleted the row the UPDATE had just written.

    test("a row a chunk() walk released and read again is two objects: written through both, the commit is refused before any SQL, naming the table, and both stay staged, so unstaging one lets the next commit write the other's change", async () => {
        const database = bindRowsHeldTwice();
        const repository = new NoteRepository();
        const store = new RequestScopedInstanceStore();

        const outcome = await runInTestRequestScope(async () =>
        {
            const keptNotes: MutableRow<typeof notes>[] = [];

            for await (const batch of repository.query().chunk(2))
            {
                keptNotes.push(...batch.filter((note) => note.id === 1));
            }

            const [keptNote] = keptNotes;

            if (keptNote === undefined)
            {
                throw new Error("The walk reads note 1 in its first batch.");
            }

            const freshNote = await repository.findOrFail(1);

            keptNote.body = "Edited through the kept object";
            freshNote.body = "Edited through the fresh object";
            repository.stage(keptNote);
            repository.stage(freshNote);

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
            const sentByTheRefusedCommit = writesAndTransactionsOf(database);
            const stagedAfterTheRefusal = unitOfWorkStateIn(store).stagedSet.size;

            repository.unstage(keptNote);
            await database.engine.commit();

            return {
                isSecondObject: freshNote !== keptNote,
                refusal: refusal,
                sentByTheRefusedCommit: sentByTheRefusedCommit,
                stagedAfterTheRefusal: stagedAfterTheRefusal,
            };
        }, { store: store });

        expect(outcome.isSecondObject).toBe(true);
        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.entityName]).toEqual(["row-written-twice", "notes", null]);
        expect(outcome.refusal.message).toContain(ROW_WRITTEN_TWICE_PHRASE);
        expect(outcome.sentByTheRefusedCommit).toEqual([]);
        expect(outcome.stagedAfterTheRefusal).toBe(2);
        expect(writesAndTransactionsOf(database)).toEqual(['update "notes" set "body" = $1 where "notes"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["Edited through the fresh object", 1]);
    });

    test("after clear(), on a table with the versionColumn option, the two UPDATEs requiring the version loaded are refused before any SQL, so neither is sent to fail against the version the other moved on", async () => {
        const database = bindRowsHeldTwice();
        const repository = new PageRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptPage = await repository.findOrFail(1);

            database.engine.clear();

            const freshPage = await repository.findOrFail(1);

            keptPage.title = "Edited through the kept object";
            freshPage.title = "Edited through the fresh object";
            repository.stage(keptPage);
            repository.stage(freshPage);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "pages", null]);
        expect(refusal.message).toContain(ROW_WRITTEN_TWICE_PHRASE);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, "removal" | "update"]>([
        ["the removal staged first", "removal"],
        ["the update staged first", "update"],
    ])("a removal through one object and an update through the other are refused before any SQL, %s, so the DELETE never takes the update with it", async (_order, stagedFirst) => {
        const database = bindRowsHeldTwice();
        const repository = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptNote = await repository.findOrFail(1);

            database.engine.clear();

            const freshNote = await repository.findOrFail(1);

            freshNote.body = "Edited through the fresh object";

            if (stagedFirst === "removal")
            {
                repository.remove(keptNote);
                repository.stage(freshNote);
            }
            else
            {
                repository.stage(freshNote);
                repository.remove(keptNote);
            }

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "notes", null]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("on a table with the softDeletes option, a retirement through one object and an update through the other are refused before any SQL", async () => {
        const database = bindRowsHeldTwice();
        const repository = new CommentRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptComment = await repository.findOrFail(1);

            database.engine.clear();

            const freshComment = await repository.findOrFail(1);

            freshComment.body = "Edited through the fresh object";
            repository.remove(keptComment);
            repository.stage(freshComment);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "comments", null]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("on a table with the softDeletes option, a restore through one object and an edit through the other are refused before any SQL, though the restore writes only the retirement it clears", async () => {
        const database = bindRowsHeldTwice();
        const repository = new CommentRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptComment = await repository.query().withTrashed().where(comments.id.eq(2)).firstOrFail();

            database.engine.clear();

            const freshComment = await repository.query().withTrashed().where(comments.id.eq(2)).firstOrFail();

            freshComment.body = "Edited through the fresh object";
            repository.restore(keptComment);
            repository.stage(freshComment);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "comments", null]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("an aggregate root a chunk() callback released and read again is two objects: on a table with the versionColumn option, writing both is refused before any SQL, naming its class", async () => {
        const database = bindRowsHeldTwice();
        const repository = new BasketRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptBaskets: Basket[] = [];

            await repository.query().chunk(1, (batch) =>
            {
                keptBaskets.push(...batch.filter((basket) => basket.getId() === 1));
            });

            const [keptBasket] = keptBaskets;

            if (keptBasket === undefined)
            {
                throw new Error("The walk reads basket 1 in its first batch.");
            }

            const freshBasket = await repository.findOrFail(1);

            keptBasket.relabel("Relabelled through the kept object");
            freshBasket.relabel("Relabelled through the fresh object");
            repository.stage(keptBasket);
            repository.stage(freshBasket);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "baskets", "Basket"]);
        expect(refusal.message).toContain(ROW_WRITTEN_TWICE_PHRASE);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("an aggregate root read again after clear() is two objects: writing both is refused before any SQL, naming its class", async () => {
        const database = bindRowsHeldTwice();
        const repository = new ShelfRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptShelf = await repository.findOrFail(1);

            database.engine.clear();

            const freshShelf = await repository.findOrFail(1);

            keptShelf.relabel("Relabelled through the kept object");
            freshShelf.relabel("Relabelled through the fresh object");
            repository.stage(keptShelf);
            repository.stage(freshShelf);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelves", "Shelf"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, "row" | "entity", string | null]>([
        ["the row staged first names the entity", "row", "Shelf"],
        ["the entity staged first names the row", "entity", null],
    ])("a row and an entity of one row, read through a table repository and an aggregate repository, are two objects with no release at all: writing both is refused before any SQL, and %s, the object planned second", async (_description, stagedFirst, namedEntity) => {
        const database = bindRowsHeldTwice();
        const rows = new ShelfRowRepository();
        const aggregates = new ShelfRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const shelfRow = await rows.findOrFail(1);
            const shelf = await aggregates.findOrFail(1);

            shelfRow.label = "Relabelled through the row";
            shelf.relabel("Relabelled through the entity");

            if (stagedFirst === "row")
            {
                rows.stage(shelfRow);
                aggregates.stage(shelf);
            }
            else
            {
                aggregates.stage(shelf);
                rows.stage(shelfRow);
            }

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelves", namedEntity]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("two objects of one aggregate each changing its part write the part's row twice: refused before any SQL, naming the part, though neither writes a row of the aggregate's own", async () => {
        const database = bindRowsHeldTwice();
        const repository = new ShelfRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptShelf = await repository.findOrFail(1);

            database.engine.clear();

            const freshShelf = await repository.findOrFail(1);

            onlyPartOf(keptShelf.getItems()).recode("Recoded through the kept shelf");
            onlyPartOf(freshShelf.getItems()).recode("Recoded through the fresh shelf");
            repository.stage(keptShelf);
            repository.stage(freshShelf);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelf_items", "ShelfItem"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("on a table with the versionColumn option, a root edit through one object and a part change through the other are refused before any SQL, naming the aggregate: the part change moves the root's version, so both write the root's row", async () => {
        const database = bindRowsHeldTwice();
        const repository = new CrateRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptCrate = await repository.findOrFail(1);

            database.engine.clear();

            const freshCrate = await repository.findOrFail(1);

            keptCrate.relabel("Relabelled through the kept crate");
            onlyPartOf(freshCrate.getSlots()).recode("Recoded through the fresh crate");
            repository.stage(keptCrate);
            repository.stage(freshCrate);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "crates", "Crate"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, "removal" | "update"]>([
        ["the removal staged first", "removal"],
        ["the part's change staged first", "update"],
    ])("removing one object of an aggregate deletes its parts' rows, so changing a part through the other object is refused before any SQL, %s, naming the part", async (_order, stagedFirst) => {
        const database = bindRowsHeldTwice();
        const repository = new ShelfRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptShelf = await repository.findOrFail(1);

            database.engine.clear();

            const freshShelf = await repository.findOrFail(1);

            onlyPartOf(freshShelf.getItems()).recode("Recoded through the fresh shelf");

            if (stagedFirst === "removal")
            {
                repository.remove(keptShelf);
                repository.stage(freshShelf);
            }
            else
            {
                repository.stage(freshShelf);
                repository.remove(keptShelf);
            }

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelf_items", "ShelfItem"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, "removal" | "update", string | null]>([
        ["the removal staged first names the row, the object planned second", "removal", null],
        ["the row staged first names the part, the object planned second", "update", "ShelfItem"],
    ])("a part's row read through a table repository and changed, while the aggregate holding the part is removed, is refused before any SQL: the removal's part DELETE takes the row, and %s", async (_order, stagedFirst, namedEntity) => {
        const database = bindRowsHeldTwice();
        const aggregates = new ShelfRepository();
        const itemRows = new ShelfItemRowRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const shelf = await aggregates.findOrFail(1);
            const itemRow = await itemRows.findOrFail(11);

            itemRow.sku = "Recoded through the row";

            if (stagedFirst === "removal")
            {
                aggregates.remove(shelf);
                itemRows.stage(itemRow);
            }
            else
            {
                itemRows.stage(itemRow);
                aggregates.remove(shelf);
            }

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelf_items", namedEntity]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    // Regression: an object of an aggregate whose parts alone changed, on
    // tables with no version or timestamps, planned no write of its row,
    // so it was never counted: the other object's removal deleted every
    // part row by its via column, taking with it the part the first had
    // just inserted or updated, which then stayed tracked for a row that
    // was gone.
    test.each<[string, "removal" | "addition"]>([
        ["the removal staged first", "removal"],
        ["the addition staged first", "addition"],
    ])("removing one object of an aggregate while a part is added through the other is refused before any SQL, %s, naming the aggregate, though the other object writes no row of the aggregate's own: the removal's part DELETE would take the new part", async (_order, stagedFirst) => {
        const database = bindRowsHeldTwice();
        const repository = new ShelfRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const keptShelf = await repository.findOrFail(1);

            database.engine.clear();

            const freshShelf = await repository.findOrFail(1);
            const addedItem = ShelfItem.create("B-2");

            freshShelf.addItem(addedItem);

            if (stagedFirst === "removal")
            {
                repository.remove(keptShelf);
                repository.stage(freshShelf);
            }
            else
            {
                repository.stage(freshShelf);
                repository.remove(keptShelf);
            }

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);

            return { refusal: refusal, isAddedItemTracked: database.engine.isTracked(addedItem) };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.entityName]).toEqual(["row-written-twice", "shelves", "Shelf"]);
        expect(outcome.refusal.message).toContain(ROW_WRITTEN_TWICE_PHRASE);
        expect(outcome.isAddedItemTracked).toBe(false);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a part row added since one object of an aggregate was read, changed through the other while the first is removed, is refused before any SQL, naming the aggregate, though the removed object never loaded that part", async () => {
        const database = bindRowsHeldTwice();
        const repository = new ShelfRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptShelf = await repository.findOrFail(1);

            // Another request adds an item to the shelf meanwhile.
            database.hold("shelf_items", [{ id: 12, shelf_id: 1, sku: "B-2" }]);
            database.engine.clear();

            const freshShelf = await repository.findOrFail(1);
            const laterItem = freshShelf.getItems().find((item) => item.getId() === 12);

            if (laterItem === undefined || keptShelf.getItems().length !== 1)
            {
                throw new Error("Only the second read holds item 12.");
            }

            laterItem.recode("Recoded through the fresh shelf");
            repository.remove(keptShelf);
            repository.stage(freshShelf);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "shelves", "Shelf"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a part of a part changed through one object while the other removes the aggregate is refused before any SQL, naming the nested part: the removal's DELETE takes the rows of the nested parts its parts hold", async () => {
        const database = bindRowsHeldTwice();
        const repository = new CabinetRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptCabinet = await repository.findOrFail(1);

            database.engine.clear();

            const freshCabinet = await repository.findOrFail(1);

            onlyPartOf(onlyPartOf(freshCabinet.getDrawers()).getTrays()).relabel("Relabelled through the fresh cabinet");
            repository.remove(keptCabinet);
            repository.stage(freshCabinet);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "trays", "Tray"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a tray added to a drawer through one object while the other removes the aggregate is refused before any SQL, naming the drawer: a part whose own parts are written counts as writing its row, at every level", async () => {
        const database = bindRowsHeldTwice();
        const repository = new CabinetRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const keptCabinet = await repository.findOrFail(1);

            database.engine.clear();

            const freshCabinet = await repository.findOrFail(1);

            onlyPartOf(freshCabinet.getDrawers()).addTray(Tray.create("Washers"));
            repository.remove(keptCabinet);
            repository.stage(freshCabinet);

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["row-written-twice", "drawers", "Drawer"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("the one object of each aggregate whose parts changed is written, its root's version moved where it has one: counting its row never refuses an object for writing through itself", async () => {
        const database = bindRowsHeldTwice();
        const shelfRepository = new ShelfRepository();
        const crateRepository = new CrateRepository();
        const cabinetRepository = new CabinetRepository();

        await runInTestRequestScope(async () =>
        {
            const shelf = await shelfRepository.findOrFail(1);
            const crate = await crateRepository.findOrFail(1);
            const cabinet = await cabinetRepository.findOrFail(1);

            shelf.addItem(ShelfItem.create("B-2"));
            onlyPartOf(crate.getSlots()).recode("S-2");
            onlyPartOf(onlyPartOf(cabinet.getDrawers()).getTrays()).relabel("Bolts");
            shelfRepository.stage(shelf);
            crateRepository.stage(crate);
            cabinetRepository.stage(cabinet);
            await database.engine.commit();
        });

        const sent = writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0]?.split(" set ")[0]);

        expect([sent.at(0), sent.at(-1)]).toEqual(["begin", "commit"]);
        expect(sent.slice(1, -1).sort()).toEqual(['insert into "shelf_items"', 'update "crate_slots"', 'update "crates"', 'update "trays"']);
    });

    test("inside a transaction the refusal comes before the flush sends anything, so the transaction carries on, and a commit of one of the objects writes inside it", async () => {
        const database = bindRowsHeldTwice();
        const repository = new NoteRepository();

        const outcome = await runInTestRequestScope(async () => await database.engine.transactional(async () =>
        {
            const keptNote = await repository.findOrFail(1);

            database.engine.clear();

            const freshNote = await repository.findOrFail(1);

            keptNote.body = "Edited through the kept object";
            freshNote.body = "Edited through the fresh object";
            repository.stage(keptNote);
            repository.stage(freshNote);

            const statementsBefore = database.statements().length;
            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
            const statementsSentByTheRefusedCommit = database.statements().length - statementsBefore;

            repository.unstage(keptNote);
            await database.engine.commit();

            return { refusal: refusal, statementsSentByTheRefusedCommit: statementsSentByTheRefusedCommit };
        }));

        expect(outcome.refusal.reason).toBe("row-written-twice");
        expect(outcome.statementsSentByTheRefusedCommit).toBe(0);
        // The refused commit opened no savepoint: the one that follows is the first.
        expect(writesAndTransactionsOf(database)).toEqual([
            "begin",
            'savepoint "voltis_savepoint_1"',
            'update "notes" set "body" = $1 where "notes"."id" = $2',
            'release savepoint "voltis_savepoint_1"',
            "commit",
        ]);
        expect(database.statements().find((statement) => statement.text.startsWith("update "))?.parameters).toEqual(["Edited through the fresh object", 1]);
    });

    test("the refusal is per commit: the two objects written in two commits each send their UPDATE", async () => {
        const database = bindRowsHeldTwice();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const keptNote = await repository.findOrFail(1);

            database.engine.clear();

            const freshNote = await repository.findOrFail(1);

            keptNote.body = "Edited through the kept object";
            repository.stage(keptNote);
            await database.engine.commit();

            freshNote.body = "Edited through the fresh object";
            repository.stage(freshNote);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([
            'update "notes" set "body" = $1 where "notes"."id" = $2',
            'update "notes" set "body" = $1 where "notes"."id" = $2',
        ]);
        expect(database.statements().filter((statement) => statement.text.startsWith("update ")).map((statement) => statement.parameters)).toEqual([
            ["Edited through the kept object", 1],
            ["Edited through the fresh object", 1],
        ]);
    });
});

describe("one commit writes through one connection", () => {
    test("rows made for tables on two connections are refused before any SQL", async () => {
        const database = bindDatabase();
        const archived = new ArchivedNoteRepository();
        const current = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            archived.stage(archived.make({ body: "Archived" }));
            current.stage(current.make({ body: "Current" }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), CommitSpansConnectionsError);
        });

        expect([refusal.reason, refusal.connectionNames]).toEqual(["staged-writes", ["archive", "primary"]]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a table naming no connection goes through the default one, so it commits beside a table naming the default by name, in one transaction", async () => {
        const database = bindDatabase();
        const named = new NamedNoteRepository();
        const current = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            named.stage(named.make({ body: "Named" }));
            current.stage(current.make({ body: "Current" }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            "begin",
            'insert into "named_notes"',
            'insert into "notes"',
            "commit",
        ]);
    });
});

describe("an aggregate's toRow() runs when the commit is planned", () => {
    test("a root whose toRow() reads a new entity's id, not assigned yet, fails with EntityIdentityNotAssignedError before any SQL", async () => {
        const database = bindDatabase();
        const purchaseRepository = new PurchaseRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            purchaseRepository.stage(Purchase.create(Customer.create("Ann"), "P-1"));

            return await FailureCapture.rejection(async () => await database.engine.commit(), EntityIdentityNotAssignedError);
        });

        expect(refusal.entityName).toBe("Customer");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("committing the entity first gives it its id, and the root's commit then sends it", async () => {
        const database = bindDatabase();
        const customerRepository = new CustomerRepository();
        const purchaseRepository = new PurchaseRepository();

        await runInTestRequestScope(async () =>
        {
            const customer = Customer.create("Ann");

            customerRepository.stage(customer);
            await database.engine.commit();
            purchaseRepository.stage(Purchase.create(customer, "P-1"));
            await database.engine.commit();
        });

        const [, purchaseInsert] = database.insertedRowsSoFar();

        expect(purchaseInsert?.tableName).toBe("purchases");
        expect(purchaseInsert?.cells.get("customer_id")).toBe(101);
    });
});

describe("a commit's writes go out in their write order", () => {
    test("rows made for tables whose foreign keys form a cycle are refused before any SQL, naming the cycle", async () => {
        const database = bindDatabase();
        const henRepository = new HenRepository();
        const eggRepository = new EggRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            eggRepository.stage(eggRepository.make({ henId: 1 }));
            henRepository.stage(henRepository.make({ firstEggId: null }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), WriteOrderCycleError);
        });

        expect(refusal.tableNames).toEqual(["eggs", "hens"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("the refusal's other remedy holds: two commits inside one transactional() each write one of the tables, so neither has a cycle to order", async () => {
        const database = bindDatabase();
        const henRepository = new HenRepository();
        const eggRepository = new EggRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                const hen = henRepository.make({ firstEggId: null });

                henRepository.stage(hen);
                await database.engine.commit();
                eggRepository.stage(eggRepository.make({ henId: henRepository.persisted(hen).id }));
                await database.engine.commit();
            });
        });

        const statementsSent = writesAndTransactionsOf(database);

        expect(statementsSent.at(0)).toBe("begin");
        expect(statementsSent.at(-1)).toBe("commit");
        expect(database.insertedRowsSoFar().map((inserted) => inserted.tableName)).toEqual(["hens", "eggs"]);
    });

    test("with one of the keys checked at COMMIT, the rows go out in order in one transaction, the other key's table first", async () => {
        const database = bindDatabase();
        const draftRepository = new DraftRepository();
        const reviewRepository = new ReviewRepository();

        await runInTestRequestScope(async () =>
        {
            reviewRepository.stage(reviewRepository.make({ draftId: 1 }));
            draftRepository.stage(draftRepository.make({ reviewId: null }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            "begin",
            'insert into "drafts"',
            'insert into "reviews"',
            "commit",
        ]);
    });
});

describe("one scope's commits take turns", () => {
    test("two commits called back to back run in the order called, the second planning what was staged by the time its turn came", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            const firstCommit = database.engine.commit();
            repository.stage(repository.make({ body: "second" }));
            const secondCommit = database.engine.commit();
            repository.stage(repository.make({ body: "staged before the second's turn" }));

            await Promise.all([firstCommit, secondCommit]);
        });

        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual([
            "first",
            "second",
            "staged before the second's turn",
        ]);
        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            'insert into "notes"',
            "begin",
            'insert into "notes"',
            'insert into "notes"',
            "commit",
        ]);
    });

    test("a failed commit does not stop the next one, and its failure reaches its own caller alone", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const failure = new Error("The first commit's INSERT failed.");

        database.failNextStatementContaining('insert into "notes"', failure);

        const outcomes = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            const firstCommit = database.engine.commit();
            repository.stage(repository.make({ body: "second" }));
            const secondCommit = database.engine.commit();

            return [
                await firstCommit.then(() => "committed", (rejection: unknown) => rejection),
                await secondCommit.then(() => "committed", (rejection: unknown) => rejection),
            ];
        });

        expect(outcomes).toEqual([failure, "committed"]);
        // The first commit's row stayed staged when it failed, so the next
        // commit, planned at its turn, writes it beside its own.
        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual(["first", "second"]);
    });

    test("a row staged while a commit's statement runs waits for the next commit", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const afterFirstCommit = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.whileAnsweringNextStatementContaining('insert into "notes"', () =>
            {
                repository.stage(repository.make({ body: "staged mid-commit" }));
            });
            await database.engine.commit();

            const insertedByFirst = database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"));

            await database.engine.commit();

            return insertedByFirst;
        });

        expect(afterFirstCommit).toEqual(["first"]);
        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual(["first", "staged mid-commit"]);
    });
});

describe("an object whose row a commit of this request deleted", () => {
    test.each<["stage" | "remove" | "hardDelete"]>([["stage"], ["remove"], ["hardDelete"]])(
        "on a table whose key the database generates, %s() refuses it as deleted-by-commit, before any SQL",
        async (verb) => {
            const database = bindDatabase();
            const repository = new ArticleRepository();

            const refusal = await runInTestRequestScope(async () =>
            {
                const article = await repository.findOrFail(1);

                repository.remove(article);
                await database.engine.commit();

                return FailureCapture.thrown(() => repository[verb](article), UntrackedRowError);
            });

            expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["deleted-by-commit", "articles", null]);
            expect(refusal.message).toBe(
                "The unit of work no longer holds a row of table 'articles': a commit of this request deleted its stored " +
                "row, so it has no stored columns or version to read, and no row to change. To store its values again, " +
                "create a new object. On a table whose key the application assigns, staging this one again also inserts " +
                "its row again; a key the database generated cannot be inserted again."
            );
            expect(writesAndTransactionsOf(database)).toEqual(['delete from "articles" where "articles"."id" = any($1)']);
        }
    );

    test.each<[string, (repository: ArticleRepository, article: { title: string }) => void]>([
        ["an edit", (repository, article) =>
        {
            article.title = "Edited while the deletion ran";
            repository.stage(article as never);
        }],
        ["a hard delete", (repository, article) => repository.hardDelete(article as never)],
    ])("%s staged while an earlier commit deletes the row is refused as deleted-by-commit when its own commit is planned, before any SQL", async (_description, stageMidCommit) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            repository.remove(article);
            database.whileAnsweringNextStatementContaining('delete from "articles"', () =>
            {
                stageMidCommit(repository, article);
            });
            await database.engine.commit();

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect(refusal.reason).toBe("deleted-by-commit");
        expect(writesAndTransactionsOf(database)).toEqual(['delete from "articles" where "articles"."id" = any($1)']);
    });

    test("a deletion its transaction rolls back is withdrawn with it: the object is tracked again, and no deletion stays recorded for it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                repository.remove(article);
                await database.engine.commit();

                expect(unitOfWorkStateIn(store).wasDeletedByCommit(article)).toBe(true);

                throw new Error("The work after the deletion failed, so its transaction rolls back.");
            }), Error);

            expect(failure.message).toBe("The work after the deletion failed, so its transaction rolls back.");

            expect(database.engine.isTracked(article)).toBe(true);
            expect(unitOfWorkStateIn(store).wasDeletedByCommit(article)).toBe(false);
        }, { store: store });
    });

    test("a deletion its transaction rolls back, of an object clear() had let go of, tracks it again but leaves it out of the identity map, so a read builds the row afresh", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            database.engine.clear();

            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                repository.remove(article);
                await database.engine.commit();

                throw new Error("The work after the deletion failed, so its transaction rolls back.");
            }), Error);

            expect(failure.message).toBe("The work after the deletion failed, so its transaction rolls back.");
            expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" where")[0])).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                'delete from "articles"',
                'release savepoint "voltis_savepoint_1"',
                "rollback",
            ]);

            const selectsBefore = database.statements().filter((statement) => statement.text.startsWith("select ")).length;
            const articleReadAgain = await repository.findOrFail(1);

            expect(database.engine.isTracked(article)).toBe(true);
            expect(articleReadAgain).not.toBe(article);
            expect(database.statements().filter((statement) => statement.text.startsWith("select ")).length - selectsBefore).toBe(1);
        });
    });

    test("on a table whose key the application assigns, it is new again: stage() inserts its row again under the same key, and no deletion stays recorded for it", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            await database.engine.commit();

            expect(unitOfWorkStateIn(store).wasDeletedByCommit(ledger)).toBe(true);

            repository.stage(ledger);
            await database.engine.commit();

            expect(repository.persisted(ledger)).toBe(ledger);
            expect(unitOfWorkStateIn(store).wasDeletedByCommit(ledger)).toBe(false);
        }, { store: store });

        expect(writesAndTransactionsOf(database)).toEqual([
            'delete from "ledgers" where "ledgers"."id" = any($1)',
            'insert into "ledgers" ("id", "entry") values ($1, $2) returning "ledgers"."id" as "c0", "ledgers"."entry" as "c1"',
        ]);
        expect(database.statements().at(-1)?.parameters).toEqual(["5", "opening balance"]);
    });

    test("on a table whose key the application assigns, removing it again does nothing, at the call or when a commit plans it: nothing is stored to remove", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            database.whileAnsweringNextStatementContaining('delete from "ledgers"', () =>
            {
                repository.hardDelete(ledger);
            });
            await database.engine.commit();
            await database.engine.commit();

            repository.remove(ledger);
            repository.hardDelete(ledger);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['delete from "ledgers" where "ledgers"."id" = any($1)']);
    });

    test("an insert again that its transaction rolls back leaves the deletion recorded with the place it was deleted from, so persisted() names it, and a repository of another table refuses it", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();
        const articleRepository = new ArticleRepository();

        const refusals = await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            await database.engine.commit();

            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                repository.stage(ledger);
                await database.engine.commit();

                throw new Error("The work after the insert failed, so its transaction rolls back.");
            }), Error);

            expect(failure.message).toBe("The work after the insert failed, so its transaction rolls back.");
            expect(writesAndTransactionsOf(database).slice(-5).map((statementText) => statementText.split(" (")[0])).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                'insert into "ledgers"',
                'release savepoint "voltis_savepoint_1"',
                "rollback",
            ]);

            return [
                FailureCapture.thrown(() => repository.persisted(ledger), UntrackedRowError),
                FailureCapture.thrown(() => articleRepository.persisted(ledger as never), UntrackedRowError),
            ];
        });

        expect(refusals.map((refusal) => [refusal.reason, refusal.tableName, refusal.otherTableName])).toEqual([
            ["deleted-by-commit", "ledgers", null],
            ["other-table", "articles", "ledgers"],
        ]);
    });
});
