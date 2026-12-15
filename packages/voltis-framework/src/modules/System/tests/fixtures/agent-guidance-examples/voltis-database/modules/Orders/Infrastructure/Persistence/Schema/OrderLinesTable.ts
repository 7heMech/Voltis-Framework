import { integer, table, text, uuid } from 'voltis/database';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

export const orderLines = table('order_lines', {
    id: uuid().primaryKey(),
    orderId: uuid().references(() => orders.id),
    sku: text(),
    quantity: integer(),
});
