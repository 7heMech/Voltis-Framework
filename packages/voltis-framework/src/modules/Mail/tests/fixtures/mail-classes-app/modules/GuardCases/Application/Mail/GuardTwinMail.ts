import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * One of two mail classes of the same name in the tree, the other being
 * in `Twins/`. A class is found by its name in development, so the two
 * cannot be told apart: the case for the `ambiguous` reason a mail class
 * is refused with.
 */
export class GuardTwinMail extends MailMessage<{ readonly notice: string }>
{
    public static override readonly displayName: string = "GuardTwinMail";

    public override subject(): string
    {
        return "The first twin";
    }

    public override text(): string
    {
        return this.props.notice;
    }
}
