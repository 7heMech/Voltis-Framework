import { PasswordResetMail } from "#voltis/modules/Auth/Mail/PasswordResetMail";

/**
 * The first of two auth mail classes named `ConfigCasesTwinResetMail`;
 * the second is in `Twins/`. Development finds a class by its name, so
 * it cannot tell the two apart, and the check made as the server starts
 * must refuse either one named in `Auth.configure()` as ambiguous.
 */
export class ConfigCasesTwinResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "ConfigCasesTwinResetMail";

    public override subject(): string
    {
        return "The first twin";
    }

    public override text(): string
    {
        return this.props.resetUrl;
    }
}
