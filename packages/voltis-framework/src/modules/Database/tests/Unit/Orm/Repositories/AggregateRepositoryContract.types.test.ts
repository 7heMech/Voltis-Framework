import { describe, expect, test } from "bun:test";

import { AggregateRepository, idPrimaryKey, integer, softDeletes, table, text, uuid } from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { AggregateRepositoryContract } from "@voltis/modules/Database/Orm/Contracts/AggregateRepositoryContract";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * How `AggregateRepositoryContract` is typed: the finders and staging
 * verbs a module's repository contract extends, so its handlers depend
 * on the contract rather than on the repository class. Every aggregate
 * repository implements it with its own key; the key type defaults to
 * the root's id type, and a composite key names its key object; the
 * contract hides what a handler should not reach; a module's contract
 * adds its own finders, and any verb its table's options allow, in the
 * repository's own signature; and an in-memory stand-in that knows
 * nothing of the database implements it too.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const bookings = table("bookings", { id: uuid().primaryKey(), room: text() });

class Booking extends AggregateRoot<string>
{
    private constructor(identity: Identity<string>, private readonly room: string)
    {
        super(identity);
    }

    public static reconstitute(id: string, room: string): Booking
    {
        return new Booking(Identity.of(id), room);
    }

    public getRoom(): string
    {
        return this.room;
    }
}

interface BookingRepositoryInterface extends AggregateRepositoryContract<Booking>
{
    findForRoom(room: string): Promise<readonly Booking[]>;
}

class BookingRepository extends AggregateRepository<typeof bookings, Booking> implements BookingRepositoryInterface
{
    protected readonly table = bookings;

    public async findForRoom(room: string): Promise<readonly Booking[]>
    {
        return await this.query().where(bookings.room.eq(room)).get();
    }

    protected toDomain(row: InferRow<typeof bookings>): Booking
    {
        return Booking.reconstitute(row.id, row.room);
    }

    protected toRow(booking: Booking): InferInsert<typeof bookings>
    {
        return { id: booking.getId(), room: booking.getRoom() };
    }
}

/** A handler's test double: it implements the contract, and nothing in it touches the database. */
class InMemoryBookingRepository implements BookingRepositoryInterface
{
    private readonly bookingsById = new Map<string, Booking>();
    private readonly stagedBookings = new Set<Booking>();

    public async find(id: string): Promise<Booking | null>
    {
        return this.bookingsById.get(id) ?? null;
    }

    public async findOrFail(id: string): Promise<Booking>
    {
        const booking = this.bookingsById.get(id);

        if (booking === undefined)
        {
            throw new Error("No booking has that id.");
        }

        return booking;
    }

    public async findMany(ids: readonly string[]): Promise<readonly Booking[]>
    {
        return ids.flatMap((id) => this.bookingsById.get(id) ?? []);
    }

    public async findForRoom(room: string): Promise<readonly Booking[]>
    {
        return [...this.bookingsById.values()].filter((booking) => booking.getRoom() === room);
    }

    public stage(booking: Booking): void
    {
        this.bookingsById.set(booking.getId(), booking);
        this.stagedBookings.add(booking);
    }

    public remove(booking: Booking): void
    {
        this.bookingsById.delete(booking.getId());
        this.stagedBookings.add(booking);
    }

    public unstage(booking: Booking): void
    {
        this.stagedBookings.delete(booking);
    }
}

const invoices = table("invoices", { id: idPrimaryKey(), total: integer() });

class Invoice extends AggregateRoot<number>
{
    private constructor(identity: Identity<number>, private readonly total: number)
    {
        super(identity);
    }

    public static reconstitute(id: number, total: number): Invoice
    {
        return new Invoice(Identity.of(id), total);
    }

    public getTotal(): number
    {
        return this.total;
    }
}

class InvoiceRepository extends AggregateRepository<typeof invoices, Invoice>
{
    protected readonly table = invoices;

    protected toDomain(row: InferRow<typeof invoices>): Invoice
    {
        return Invoice.reconstitute(row.id, row.total);
    }

    protected toRow(invoice: Invoice): InferInsert<typeof invoices>
    {
        return { total: invoice.getTotal() };
    }
}

const seats = table("seats", { hallId: integer().primaryKey(), seatNo: integer().primaryKey(), label: text() });

type SeatKey = { readonly hallId: number; readonly seatNo: number };

class Seat extends AggregateRoot<string>
{
    private constructor(identity: Identity<string>, private readonly key: SeatKey, private readonly label: string)
    {
        super(identity);
    }

    public static reconstitute(key: SeatKey, label: string): Seat
    {
        return new Seat(Identity.of(`${key.hallId}:${key.seatNo}`), key, label);
    }

    public getKey(): SeatKey
    {
        return this.key;
    }

    public getLabel(): string
    {
        return this.label;
    }
}

interface SeatRepositoryInterface extends AggregateRepositoryContract<Seat, SeatKey>
{
}

class SeatRepository extends AggregateRepository<typeof seats, Seat> implements SeatRepositoryInterface
{
    protected readonly table = seats;

    protected toDomain(row: InferRow<typeof seats>): Seat
    {
        return Seat.reconstitute({ hallId: row.hallId, seatNo: row.seatNo }, row.label);
    }

    protected toRow(seat: Seat): InferInsert<typeof seats>
    {
        return { ...seat.getKey(), label: seat.getLabel() };
    }
}

const documents = table(
    "documents",
    { id: idPrimaryKey(), title: text(), version: integer().default(1), ...softDeletes() },
    { versionColumn: true, softDeletes: true }
);

class Document extends AggregateRoot<number>
{
    private constructor(identity: Identity<number>, private readonly title: string)
    {
        super(identity);
    }

    public static reconstitute(id: number, title: string): Document
    {
        return new Document(Identity.of(id), title);
    }

    public getTitle(): string
    {
        return this.title;
    }
}

interface DocumentRepositoryInterface extends AggregateRepositoryContract<Document>
{
    restore(document: Document): void;
    versionOf(document: Document): string;
    expectVersion(document: Document, expectedVersion: number | bigint | string): void;
}

class DocumentRepository extends AggregateRepository<typeof documents, Document> implements DocumentRepositoryInterface
{
    protected readonly table = documents;

    protected toDomain(row: InferRow<typeof documents>): Document
    {
        return Document.reconstitute(row.id, row.title);
    }

    protected toRow(document: Document): InferInsert<typeof documents>
    {
        return { title: document.getTitle() };
    }
}

// A one-column key the primaryKey option names, through a hand-written
// annotation that carries no marks, so the table type shows no key.
const tickets = table("tickets", { number: integer(), title: text() }, { primaryKey: ["number"] });
const annotatedTickets: TableReference<"tickets", (typeof tickets)["$definitions"]> = tickets;

class Ticket extends AggregateRoot<number>
{
    private constructor(identity: Identity<number>, private readonly title: string)
    {
        super(identity);
    }

    public static reconstitute(id: number, title: string): Ticket
    {
        return new Ticket(Identity.of(id), title);
    }

    public getTitle(): string
    {
        return this.title;
    }
}

/**
 * Its finders take either form of key, a bare cell among them, so it
 * still implements a contract keyed by its root's id. Regression: they
 * took an object alone, so the class failed to implement the contract.
 */
class TicketRepository extends AggregateRepository<typeof annotatedTickets, Ticket> implements AggregateRepositoryContract<Ticket>
{
    protected readonly table = annotatedTickets;

    protected toDomain(row: InferRow<typeof annotatedTickets>): Ticket
    {
        return Ticket.reconstitute(row.number, row.title);
    }

    protected toRow(ticket: Ticket): InferInsert<typeof annotatedTickets>
    {
        return { number: ticket.getId(), title: ticket.getTitle() };
    }
}

declare const bookingContract: BookingRepositoryInterface;
declare const booking: Booking;
declare const invoiceRepository: InvoiceRepository;
declare const seatContract: SeatRepositoryInterface;
declare const documentContract: DocumentRepositoryInterface;
declare const document: Document;

function contractShapes(): void
{
    type _Shapes = [
        Expect<Equal<Parameters<AggregateRepositoryContract<Booking>["find"]>[0], string>>,
        Expect<Equal<Parameters<AggregateRepositoryContract<Invoice>["find"]>[0], number>>,
        Expect<Equal<Parameters<AggregateRepositoryContract<Seat, SeatKey>["find"]>[0], SeatKey>>,
        Expect<Equal<ReturnType<BookingRepositoryInterface["find"]>, Promise<Booking | null>>>,
        Expect<Equal<ReturnType<BookingRepositoryInterface["findOrFail"]>, Promise<Booking>>>,
        Expect<Equal<ReturnType<BookingRepositoryInterface["findMany"]>, Promise<readonly Booking[]>>>,
        Expect<Equal<ReturnType<BookingRepositoryInterface["stage"]>, void>>,
    ];

    const shapesHold: _Shapes = [true, true, true, true, true, true, true];

    void shapesHold;
}

function everyRepositoryImplementsTheContract(): void
{
    const asContracts: readonly [
        AggregateRepositoryContract<Booking>,
        AggregateRepositoryContract<Invoice>,
        AggregateRepositoryContract<Seat, SeatKey>,
        DocumentRepositoryInterface,
        BookingRepositoryInterface,
        AggregateRepositoryContract<Ticket>,
    ] = [new BookingRepository(), invoiceRepository, new SeatRepository(), new DocumentRepository(), new InMemoryBookingRepository(), new TicketRepository()];

    void asContracts;
}

function handlersCallTheContract(): void
{
    void bookingContract.find("0192a7b4-0000-7000-8000-000000000000");
    void bookingContract.findOrFail("0192a7b4-0000-7000-8000-000000000000", { notFound: () => new Error("No such booking.") });
    void bookingContract.findMany(["0192a7b4-0000-7000-8000-000000000000"]);
    void bookingContract.findForRoom("Hall A");
    bookingContract.stage(booking);
    bookingContract.remove(booking);
    bookingContract.unstage(booking);

    void seatContract.find({ hallId: 1, seatNo: 12 });

    documentContract.restore(document);
    documentContract.expectVersion(document, documentContract.versionOf(document));
}

function refusedThroughTheContract(): void
{
    // @ts-expect-error — a key of the root's id type: a booking's id is a string
    void bookingContract.find(1);
    // @ts-expect-error — a composite key is its key object, never one cell
    void seatContract.find(1);
    // @ts-expect-error — and names every key column
    void seatContract.find({ hallId: 1 });
    // @ts-expect-error — a repository of invoices is no contract for bookings
    const wrongContract: AggregateRepositoryContract<Booking> = invoiceRepository;
    // @ts-expect-error — no query(): a screen reads through a read model
    void bookingContract.query();
    // @ts-expect-error — no all()
    void bookingContract.all();
    // @ts-expect-error — no hardDelete() unless a contract declares it
    bookingContract.hardDelete(booking);
    // @ts-expect-error — no routing pins
    void bookingContract.read;
    // @ts-expect-error — no table option verbs unless a contract declares them
    void bookingContract.versionOf(booking);

    void wrongContract;
}

describe("the aggregate repository contract's typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([
            typeof contractShapes,
            typeof everyRepositoryImplementsTheContract,
            typeof handlersCallTheContract,
            typeof refusedThroughTheContract,
        ]).toEqual(["function", "function", "function", "function"]);
    });
});
