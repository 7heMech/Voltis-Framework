import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

export class InMemoryOrderRepository implements OrderRepositoryInterface
{
    public readonly staged: Order[] = [];
    public readonly removed: Order[] = [];

    private readonly stored: Map<string, Order> = new Map();

    public async find(key: string): Promise<Order | null>
    {
        return this.stored.get(key) ?? null;
    }

    public async findOrFail(key: string): Promise<Order>
    {
        const order = this.stored.get(key);

        if (order === undefined)
        {
            throw new Error(`No order has the id '${key}'.`);
        }

        return order;
    }

    public async findMany(keys: readonly string[]): Promise<readonly Order[]>
    {
        return [...new Set(keys)].sort().flatMap((key) => this.stored.get(key) ?? []);
    }

    public stage(order: Order): void
    {
        this.staged.push(order);
        this.stored.set(order.getId(), order);
    }

    public remove(order: Order): void
    {
        this.removed.push(order);
        this.stored.delete(order.getId());
    }

    public unstage(order: Order): void
    {
        const position = this.staged.indexOf(order);

        if (position !== -1)
        {
            this.staged.splice(position, 1);
        }
    }
}
