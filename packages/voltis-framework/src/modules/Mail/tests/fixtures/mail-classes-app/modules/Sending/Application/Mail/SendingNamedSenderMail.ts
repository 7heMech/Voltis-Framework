import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import type { MailAddressInput } from "#voltis/modules/Mail/Types/MailAddressInput";

/** A mail class that names its own sender, which goes over `mail.from` and under the call's `from()`. */
export class SendingNamedSenderMail extends MailMessage
{
    public static override readonly displayName: string = "SendingNamedSenderMail";

    public override subject(): string
    {
        return "From the billing team";
    }

    public override text(): string
    {
        return "A mail that names its own sender.";
    }

    public override from(): MailAddressInput
    {
        return { address: "billing@class.example.test", name: "Billing" };
    }
}
