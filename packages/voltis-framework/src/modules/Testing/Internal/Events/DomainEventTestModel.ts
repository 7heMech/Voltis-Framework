import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The aggregate the event suites commit: a basket that records a domain
 * event when it is created, renamed or discarded, and owns its items as
 * parts, over a table declaring the `softDeletes` option, so `remove()`
 * retires the row and `hardDelete()` and `restore()` apply. Beside it, a
 * plain table a listener writes to, and an application event a commit
 * declares. Shared by the suites so each reads its own cases, not a
 * copy of the model.
 */

export const baskets = table("baskets", {
    id: idPrimaryKey(),
    label: text(),
    ...softDeletes(),
}, { softDeletes: true });

export const basketItems = table("basket_items", {
    id: idPrimaryKey(),
    basketId: foreignId((): ReferencedColumn => baskets.id),
    quantity: integer(),
});

export const auditNotes = table("audit_notes", { id: idPrimaryKey(), body: text() });

export class BasketCreated extends DomainEvent
{
    public constructor(public readonly label: string)
    {
        super();
    }
}

export class BasketRenamed extends DomainEvent
{
    public constructor(public readonly label: string)
    {
        super();
    }
}

export class BasketDiscarded extends DomainEvent {}

export class BasketReportedEvent extends ApplicationEvent
{
    public constructor(public readonly basketId: number)
    {
        super();
    }
}

export class BasketItem extends Entity<number>
{
    private readonly quantity: number;

    private constructor(identity: Identity<number>, quantity: number)
    {
        super(identity);
        this.quantity = quantity;
    }

    public static create(quantity: number): BasketItem
    {
        return new BasketItem(Identity.pending(), quantity);
    }

    public static reconstitute(id: number, quantity: number): BasketItem
    {
        return new BasketItem(Identity.of(id), quantity);
    }

    public getQuantity(): number
    {
        return this.quantity;
    }
}

export class Basket extends AggregateRoot<number>
{
    private label: string;
    private readonly items: BasketItem[];

    private constructor(identity: Identity<number>, label: string, items: BasketItem[])
    {
        super(identity);
        this.label = label;
        this.items = items;
    }

    /** A new basket, its id assigned by the INSERT, recording `BasketCreated`. */
    public static create(label: string): Basket
    {
        const basket = new Basket(Identity.pending(), label, []);

        basket.addDomainEvent(new BasketCreated(label));

        return basket;
    }

    public static reconstitute(id: number, label: string, items: BasketItem[]): Basket
    {
        return new Basket(Identity.of(id), label, items);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public getItems(): readonly BasketItem[]
    {
        return this.items;
    }

    /**
     * Changes the label, so a commit writes an UPDATE, recording
     * `BasketRenamed`, which it returns for a test to follow.
     */
    public rename(label: string): BasketRenamed
    {
        const renamed = new BasketRenamed(label);

        this.label = label;
        this.addDomainEvent(renamed);

        return renamed;
    }

    /**
     * Records `BasketRenamed`, and returns it, without changing anything
     * a commit writes.
     */
    public announceLabel(): BasketRenamed
    {
        const renamed = new BasketRenamed(this.label);

        this.addDomainEvent(renamed);

        return renamed;
    }

    /**
     * Records an event it was handed, one pulled from it earlier
     * included, without changing anything a commit writes.
     */
    public recordAgain(event: BasketRenamed): void
    {
        this.addDomainEvent(event);
    }

    /** Adds an item, so a commit writes its part's INSERT beside the basket's. */
    public addItem(quantity: number): void
    {
        this.items.push(BasketItem.create(quantity));
    }

    /** Records `BasketDiscarded`, and returns it, for a basket about to be removed. */
    public discard(): BasketDiscarded
    {
        const discarded = new BasketDiscarded();

        this.addDomainEvent(discarded);

        return discarded;
    }
}

type BasketParts = { readonly items: BasketItem[] };

export class BasketRepository extends AggregateRepository<typeof baskets, Basket, BasketParts>
{
    protected readonly table = baskets;

    protected override readonly parts = parts(baskets, {
        items: ownsMany(basketItems, {
            via: basketItems.basketId,
            children: (basket: Basket) => basket.getItems(),
            toDomain: (row) => BasketItem.reconstitute(row.id, row.quantity),
            toRow: (item) => ({ quantity: item.getQuantity() }),
        }),
    });

    protected toDomain(row: { readonly id: number; readonly label: string }, basketParts: BasketParts): Basket
    {
        return Basket.reconstitute(row.id, row.label, basketParts.items);
    }

    protected toRow(basket: Basket): { readonly label: string }
    {
        return { label: basket.getLabel() };
    }
}

export class AuditNoteRepository extends TableRepository<typeof auditNotes>
{
    protected readonly table = auditNotes;
}
