import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { text } from "#voltis/modules/Mail/Helpers/text";

export type RenderingRouteNamedMailProps = {
    /** The name of the route the mail links to, or a path when `linksToPath` is set. */
    readonly target: string;
    readonly linksToPath: boolean;
};

/** A mail whose text body is one link, to the route or the path its props name. */
export class RenderingRouteNamedMail extends MailMessage<RenderingRouteNamedMailProps>
{
    public static override readonly displayName: string = "RenderingRouteNamedMail";

    public override subject(): string
    {
        return "One link";
    }

    public override text(): string
    {
        return text`${ this.props.linksToPath ? this.url(this.props.target) : this.route(this.props.target) }`;
    }
}
