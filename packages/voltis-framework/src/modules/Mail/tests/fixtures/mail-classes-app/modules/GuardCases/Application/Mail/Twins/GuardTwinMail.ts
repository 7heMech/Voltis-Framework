import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/** The second of the two mail classes named `GuardTwinMail`: see the first, one folder up. */
export class GuardTwinMail extends MailMessage<{ readonly notice: string }>
{
    public static override readonly displayName: string = "GuardTwinMail";

    public override subject(): string
    {
        return "The second twin";
    }

    public override text(): string
    {
        return this.props.notice;
    }
}
