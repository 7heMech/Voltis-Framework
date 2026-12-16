import type { AggregateRepositoryContract } from 'voltis/application';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
{
}
