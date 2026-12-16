import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { SendingScopeMarker } from "../Services/SendingScopeMarker";

/**
 * A mail whose subject names the serial of the scope marker it was built
 * with, so a case reads from a sent mail which scope built it.
 */
export class SendingScopedMail extends MailMessage
{
    public static override readonly displayName: string = "SendingScopedMail";

    public constructor(private readonly marker: SendingScopeMarker)
    {
        super();
    }

    public override subject(): string
    {
        return `Built with scope marker ${this.marker.serial}`;
    }

    public override text(): string
    {
        return "A mail that shows which scope built it.";
    }
}
