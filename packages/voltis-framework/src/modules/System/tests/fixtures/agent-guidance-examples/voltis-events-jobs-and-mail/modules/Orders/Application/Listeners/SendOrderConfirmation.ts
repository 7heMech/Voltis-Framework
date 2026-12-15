import { MailManager } from 'voltis/mail';
import { Listener } from '@shared/Application/Listeners/Listener';
import type { CustomerContactReadModelInterface } from '@modules/Orders/Application/Contracts/CustomerContactReadModelInterface';
import { OrderConfirmationMail } from '@modules/Orders/Application/Mail/OrderConfirmationMail';
import type { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';

export class SendOrderConfirmation extends Listener
{
    public constructor(
        private readonly contacts: CustomerContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(event: OrderPlaced): Promise<void>
    {
        const contact = await this.contacts.forCustomer(event.customerId);

        await this.mail.to(contact.email).queue(OrderConfirmationMail, { name: contact.name, orderId: event.orderId });
    }
}
