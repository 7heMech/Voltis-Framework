import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

export class OrderRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
}
