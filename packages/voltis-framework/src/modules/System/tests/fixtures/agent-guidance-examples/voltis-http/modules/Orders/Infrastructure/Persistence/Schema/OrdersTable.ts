import { foreignId, idPrimaryKey, integer, table, text, timestamps } from 'voltis/database';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export const orders = table('orders', {
    id: idPrimaryKey(),
    customerId: foreignId(() => users.id),
    sku: text(),
    quantity: integer(),
    note: text().nullable(),
    ...timestamps(),
}, { timestamps: true });
