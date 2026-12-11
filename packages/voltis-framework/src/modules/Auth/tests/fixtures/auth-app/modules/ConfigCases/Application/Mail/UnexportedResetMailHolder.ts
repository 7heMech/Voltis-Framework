import { PasswordResetMail } from "#voltis/modules/Auth/Mail/PasswordResetMail";

/**
 * An auth mail class the scan finds but that its file does not export,
 * so a built app could not find it again. `Auth.configure()` takes it,
 * since it is on the right base, and the check made as the server
 * starts must refuse it: otherwise the first person to ask for a reset
 * link would find it, and a failed reset email is not reported to them.
 * A test reaches it through the function below, which is not a static
 * export of the class.
 */
class ConfigCasesUnexportedResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "ConfigCasesUnexportedResetMail";

    public override subject(): string
    {
        return "Reset your password";
    }

    public override text(): string
    {
        return this.props.resetUrl;
    }
}

export function unexportedResetMailClass(): typeof ConfigCasesUnexportedResetMail
{
    return ConfigCasesUnexportedResetMail;
}
