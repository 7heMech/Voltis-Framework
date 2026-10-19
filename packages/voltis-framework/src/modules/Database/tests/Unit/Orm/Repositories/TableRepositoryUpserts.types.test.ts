import { describe, expect, test } from "bun:test";

import { AggregateRepository, idPrimaryKey, table, TableRepository, text } from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { MutableRow } from "@voltis/modules/Database/main";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * How `firstOrCreate()` and `updateOrCreate()` are typed. The match
 * names columns of the table's insert shape and nothing else; the
 * values are the rest of the insert shape, so a column the match names
 * cannot appear in them, and `firstOrCreate()` lets them be left out
 * only when every column the match leaves is optional. Both hand back
 * the table's row. An aggregate repository has neither method.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const subscribers = table("subscribers", {
    id: idPrimaryKey(),
    email: text().unique(),
    name: text(),
    plan: text().default("free"),
    note: text().nullable(),
});

class SubscriberRepository extends TableRepository<typeof subscribers>
{
    protected readonly table = subscribers;
}

class Subscriber extends AggregateRoot<number>
{
    public static reconstitute(id: number): Subscriber
    {
        return new Subscriber(Identity.of(id));
    }
}

class SubscriberAggregateRepository extends AggregateRepository<typeof subscribers, Subscriber>
{
    protected readonly table = subscribers;

    protected toDomain(row: InferRow<typeof subscribers>): Subscriber
    {
        return Subscriber.reconstitute(row.id);
    }

    protected toRow(_subscriber: Subscriber): InferInsert<typeof subscribers>
    {
        return { email: "e", name: "n" };
    }
}

declare const subscriberRepository: SubscriberRepository;
declare const subscriberAggregates: SubscriberAggregateRepository;

async function upsertShapes(): Promise<void>
{
    const found = await subscriberRepository.firstOrCreate({ email: "ann@example.com" }, { name: "Ann" });
    const foundWithEveryValue = await subscriberRepository.firstOrCreate({ email: "ann@example.com" }, { name: "Ann", plan: "pro", note: null });
    // The match leaves only optional columns, so the values may be left out.
    const foundWithoutValues = await subscriberRepository.firstOrCreate({ email: "ann@example.com", name: "Ann" });
    const updated = await subscriberRepository.updateOrCreate({ email: "ann@example.com" }, { name: "Ann", plan: "pro" });

    type _Shapes = [
        Expect<Equal<typeof found, MutableRow<typeof subscribers>>>,
        Expect<Equal<typeof foundWithEveryValue, MutableRow<typeof subscribers>>>,
        Expect<Equal<typeof foundWithoutValues, MutableRow<typeof subscribers>>>,
        Expect<Equal<typeof updated, MutableRow<typeof subscribers>>>,
    ];

    const shapesHold: _Shapes = [true, true, true, true];

    void shapesHold;
}

async function refusedUpserts(): Promise<void>
{
    // @ts-expect-error — the match names a column the table does not have
    await subscriberRepository.firstOrCreate({ emial: "ann@example.com" }, { name: "Ann" });
    // @ts-expect-error — nor beside a column it does have
    await subscriberRepository.firstOrCreate({ email: "ann@example.com", emial: "ann@example.com" }, { name: "Ann" });
    // @ts-expect-error — a match cell of the wrong type
    await subscriberRepository.firstOrCreate({ email: 1 }, { name: "Ann" });
    // @ts-expect-error — the values leave out the required name, which the match leaves to them
    await subscriberRepository.firstOrCreate({ email: "ann@example.com" });
    // @ts-expect-error — nor may they be an empty object
    await subscriberRepository.firstOrCreate({ email: "ann@example.com" }, {});
    // @ts-expect-error — a column the match names cannot appear in the values too
    await subscriberRepository.firstOrCreate({ email: "ann@example.com" }, { email: "bob@example.com", name: "Ann" });
    // @ts-expect-error — the values name a column the table does not have
    await subscriberRepository.firstOrCreate({ email: "ann@example.com" }, { name: "Ann", nmae: "Ann" });

    // @ts-expect-error — updateOrCreate() always takes its values
    await subscriberRepository.updateOrCreate({ email: "ann@example.com" });
    // @ts-expect-error — the values leave out the required name
    await subscriberRepository.updateOrCreate({ email: "ann@example.com" }, { plan: "pro" });
    // @ts-expect-error — a column the match names cannot appear in the values too
    await subscriberRepository.updateOrCreate({ email: "ann@example.com" }, { email: "bob@example.com", name: "Ann" });
    // @ts-expect-error — the match names a column the table does not have
    await subscriberRepository.updateOrCreate({ emial: "ann@example.com" }, { name: "Ann" });
    // @ts-expect-error — nor beside a column it does have
    await subscriberRepository.updateOrCreate({ email: "ann@example.com", emial: "ann@example.com" }, { name: "Ann" });

    // @ts-expect-error — an aggregate repository has no firstOrCreate()
    void subscriberAggregates.firstOrCreate;
    // @ts-expect-error — nor updateOrCreate()
    void subscriberAggregates.updateOrCreate;
}

describe("the table repository's upsert typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof upsertShapes, typeof refusedUpserts]).toEqual(["function", "function"]);
    });
});
