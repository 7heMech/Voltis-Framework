import { PasswordResetMail } from "#voltis/modules/Auth/Mail/PasswordResetMail";

/**
 * A mail class for the password reset email whose body cannot be
 * rendered: its text body throws. The mail suites name it in
 * `Auth.configure()` to show that an email the app's own class could not
 * render is a send that failed, which takes back the link made for it.
 */
export class RenderFailingPasswordResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "RenderFailingPasswordResetMail";

    /** The message of the error the text body throws. */
    public static readonly RENDER_FAILURE_MESSAGE: string = "The password reset template could not be rendered.";

    public override subject(): string
    {
        return "Reset your password";
    }

    public override text(): string
    {
        throw new Error(RenderFailingPasswordResetMail.RENDER_FAILURE_MESSAGE);
    }
}
