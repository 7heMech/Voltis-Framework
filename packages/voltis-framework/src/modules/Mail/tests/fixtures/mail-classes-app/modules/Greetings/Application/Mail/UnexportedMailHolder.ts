import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * A mail class the scan finds but that its file does not export, so a
 * built app could not find it again: the case for the `unexported` reason
 * a mail class is refused with. A test reaches it through the function
 * below, which is not a static export of the class.
 */
class UnexportedMail extends MailMessage<{ readonly notice: string }>
{
    public static override readonly displayName: string = "UnexportedMail";

    public override subject(): string
    {
        return "Unexported";
    }

    public override text(): string
    {
        return this.props.notice;
    }
}

export function unexportedMailClass(): typeof UnexportedMail
{
    return UnexportedMail;
}
