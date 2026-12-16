import type { CustomerContactDTO } from '@modules/Orders/Application/DTOs/CustomerContactDTO';

export interface CustomerContactReadModelInterface
{
    forCustomer(customerId: number): Promise<CustomerContactDTO>;
}
