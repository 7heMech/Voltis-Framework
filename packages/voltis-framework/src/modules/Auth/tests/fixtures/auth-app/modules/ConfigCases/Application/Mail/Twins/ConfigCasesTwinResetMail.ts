import { PasswordResetMail } from "#voltis/modules/Auth/Mail/PasswordResetMail";

/** The second of the two auth mail classes named `ConfigCasesTwinResetMail`: see the first, one folder up. */
export class ConfigCasesTwinResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "ConfigCasesTwinResetMail";

    public override subject(): string
    {
        return "The second twin";
    }

    public override text(): string
    {
        return this.props.resetUrl;
    }
}
