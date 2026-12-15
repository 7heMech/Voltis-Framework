import { foreignId, table, text, timestamps, uuid } from 'voltis/database';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export const orders = table('orders', {
    id: uuid().primaryKey(),
    customerId: foreignId(() => users.id),
    status: text(),
    ...timestamps(),
}, { timestamps: true });
