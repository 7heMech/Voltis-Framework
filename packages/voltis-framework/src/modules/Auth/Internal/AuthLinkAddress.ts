import type { AuthPagesConfig } from "#voltis/modules/Auth/Config/AuthConfig";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthFrameworkModuleMissingError } from "#voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";

/**
 * An auth email whose link carries a token: the password reset, the
 * first password and the magic link. The emails that carry a code, and
 * the notice of a changed address, carry no token.
 */
export type LinkMailKind =
    | typeof AuthMailKind.PasswordReset
    | typeof AuthMailKind.FirstPassword
    | typeof AuthMailKind.MagicLink;

/**
 * Builds the address a mailed link opens: the full URL of the app's own
 * page for that link, on `app.url`. A link that resets a password, sets
 * a first one or signs a user in has its token as the `token` query
 * parameter. The verification email's link has no parameter at all: it
 * opens the page the signed-in user types their code into, and the
 * address proves nothing by itself. Nothing is built from a request, so
 * an address is the same whichever host the request that asked for the
 * email arrived on.
 *
 * The URL generator needs the app's routes, so it is resolved when the
 * first link is built, never as the module boots.
 */
export class AuthLinkAddress
{
    public static readonly displayName: string = "AuthLinkAddress";

    /** The query parameter a link's page reads its token from. */
    public static readonly TOKEN_PARAMETER: string = "token";

    public constructor(
        private readonly container: ServiceContainer,
        private readonly pages: AuthPagesConfig
    ) {}

    /** The address of the page a link of this kind opens, carrying the link's token. */
    public async of(mailKind: LinkMailKind, token: string): Promise<string>
    {
        return (await this.urlGenerator()).to(
            this.pagePathOf(mailKind),
            { [AuthLinkAddress.TOKEN_PARAMETER]: token },
            { absolute: true }
        );
    }

    /**
     * The address of the page a signed-in user types their verification
     * code into, `auth.pages.verifyEmail`, with no query parameter.
     */
    public async ofVerifyEmailPage(): Promise<string>
    {
        return (await this.urlGenerator()).to(this.pages.verifyEmail, {}, { absolute: true });
    }

    private async urlGenerator(): Promise<UrlGenerator>
    {
        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        const urlGeneratorToken = UrlGenerator as unknown as ServiceConstructor<UrlGenerator>;

        if (this.container.has(urlGeneratorToken) === false)
        {
            throw new AuthFrameworkModuleMissingError(
                "Http",
                "Auth builds the address a mailed link opens with the URL generator the Http module registers"
            );
        }

        return await this.container.resolve(urlGeneratorToken);
    }

    private pagePathOf(mailKind: LinkMailKind): string
    {
        switch (mailKind)
        {
            case AuthMailKind.PasswordReset:
                return this.pages.resetPassword;
            case AuthMailKind.FirstPassword:
                return this.pages.setPassword;
            case AuthMailKind.MagicLink:
                return this.pages.magicLink;
        }
    }
}
