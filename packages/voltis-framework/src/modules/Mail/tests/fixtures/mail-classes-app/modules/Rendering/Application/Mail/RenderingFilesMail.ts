import { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { RenderingFilesMailView } from "./Views/RenderingFilesMailView";

export type RenderingFilesMailProps = {
    readonly logoPath: string;
    readonly badgePath: string;
    readonly noticePath: string;
};

/**
 * A mail that carries files every way a mail class can: two its views
 * embed, one it attaches by its path, and one it builds as bytes when it
 * is sent.
 */
export class RenderingFilesMail extends MailMessage<RenderingFilesMailProps>
{
    public static override readonly displayName: string = "RenderingFilesMail";

    public override subject(): string
    {
        return "Files";
    }

    public override html(): RenderingFilesMailView
    {
        return new RenderingFilesMailView({ logoPath: this.props.logoPath, badgePath: this.props.badgePath });
    }

    public override async attachments(): Promise<readonly MailAttachment[]>
    {
        return [
            MailAttachment.fromPath(this.props.noticePath),
            MailAttachment.fromBytes(new TextEncoder().encode("a,b\n1,2\n"), { name: "report.csv", mediaType: "text/csv" }),
        ];
    }
}
