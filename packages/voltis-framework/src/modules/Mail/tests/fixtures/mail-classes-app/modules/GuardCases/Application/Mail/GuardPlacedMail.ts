import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * A mail class the scan finds once and its file exports, so the
 * container can find it again by its key alone: the case every check of
 * a mail class passes.
 */
export class GuardPlacedMail extends MailMessage<{ readonly notice: string }>
{
    public static override readonly displayName: string = "GuardPlacedMail";

    public override subject(): string
    {
        return "Placed";
    }

    public override text(): string
    {
        return this.props.notice;
    }
}
