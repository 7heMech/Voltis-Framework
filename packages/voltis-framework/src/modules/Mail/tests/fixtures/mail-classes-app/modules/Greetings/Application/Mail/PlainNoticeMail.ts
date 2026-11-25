import { MailMessage } from "@voltis/modules/Mail/MailMessage";

export type PlainNoticeMailProps = {
    readonly notice: string;
};

/** A mail class with no dependencies and a text body alone. */
export class PlainNoticeMail extends MailMessage<PlainNoticeMailProps>
{
    public static override readonly displayName: string = "PlainNoticeMail";

    public override subject(): string
    {
        return `Notice: ${this.props.notice}`;
    }

    public override text(): string
    {
        return this.props.notice;
    }
}
