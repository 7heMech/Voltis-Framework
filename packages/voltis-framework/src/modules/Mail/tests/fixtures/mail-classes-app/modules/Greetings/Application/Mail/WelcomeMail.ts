import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { text } from "#voltis/modules/Mail/Helpers/text";
import { GreetingWording } from "../Services/GreetingWording";
import { WelcomeMailView } from "./Views/WelcomeMailView";

export type WelcomeMailProps = {
    readonly name: string;
};

/** A mail class with a constructor dependency, an HTML body from a mail view, and a text body from the `text` tag. */
export class WelcomeMail extends MailMessage<WelcomeMailProps>
{
    public static override readonly displayName: string = "WelcomeMail";

    public constructor(private readonly wording: GreetingWording)
    {
        super();
    }

    public override subject(): string
    {
        return `Welcome, ${this.props.name}`;
    }

    public override html(): WelcomeMailView
    {
        return new WelcomeMailView({ opening: this.wording.openingFor(this.props.name), accentColour: "#3b82f6" });
    }

    public override text(): string
    {
        return text`
            ${ this.wording.openingFor(this.props.name) }

            Thank you for joining.
        `;
    }
}
