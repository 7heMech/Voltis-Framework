// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbeMagicLinkMail.ts`.
import { MagicLinkMail } from "#voltis/modules/Auth/Mail/MagicLinkMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the magic link email, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbeMagicLinkMail extends MagicLinkMail
{
    public static override readonly displayName: string = "ProbeMagicLinkMail";

    public override subject(): string
    {
        return "magic-link";
    }

    public override text(): string
    {
        return text`
            KIND:magic-link
            LINK:${ this.props.signInUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }
}
