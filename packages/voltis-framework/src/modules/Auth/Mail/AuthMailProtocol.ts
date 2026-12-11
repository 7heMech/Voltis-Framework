import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { MailProtocol } from "#voltis/modules/Mail/MailProtocol";

/**
 * How the Auth module tells which of its bases an app's mail class
 * extends: each base carries a brand of its own, a static property
 * every class that extends it inherits. It is read in place of
 * `instanceof` and of the class's name, so it holds in a minified
 * build and when the framework's code is loaded twice.
 */
export class AuthMailProtocol
{
    public static readonly displayName: string = "AuthMailProtocol";

    public static readonly PASSWORD_RESET_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.passwordReset");

    public static readonly FIRST_PASSWORD_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.firstPassword");

    public static readonly EMAIL_VERIFICATION_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.emailVerification");

    public static readonly MAGIC_LINK_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.magicLink");

    public static readonly EMAIL_CHANGE_CODE_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.emailChangeCode");

    public static readonly EMAIL_CHANGE_NOTICE_BRAND: unique symbol = Symbol.for("voltis.framework.AuthMailProtocol.emailChangeNotice");

    /**
     * Every auth email: the key `Auth.configure()` names its class
     * under, and the base that class extends.
     */
    private static readonly DESCRIPTIONS: Readonly<Record<AuthMailKind, {
        readonly declarationKey: string;
        readonly baseClassName: string;
        readonly brand: symbol;
    }>> = {
        [AuthMailKind.PasswordReset]: {
            declarationKey: "passwordReset",
            baseClassName: "PasswordResetMail",
            brand: AuthMailProtocol.PASSWORD_RESET_BRAND,
        },
        [AuthMailKind.FirstPassword]: {
            declarationKey: "firstPassword",
            baseClassName: "FirstPasswordMail",
            brand: AuthMailProtocol.FIRST_PASSWORD_BRAND,
        },
        [AuthMailKind.EmailVerification]: {
            declarationKey: "emailVerification",
            baseClassName: "EmailVerificationMail",
            brand: AuthMailProtocol.EMAIL_VERIFICATION_BRAND,
        },
        [AuthMailKind.MagicLink]: {
            declarationKey: "magicLink",
            baseClassName: "MagicLinkMail",
            brand: AuthMailProtocol.MAGIC_LINK_BRAND,
        },
        [AuthMailKind.EmailChangeCode]: {
            declarationKey: "emailChangeCode",
            baseClassName: "EmailChangeCodeMail",
            brand: AuthMailProtocol.EMAIL_CHANGE_CODE_BRAND,
        },
        [AuthMailKind.EmailChangeNotice]: {
            declarationKey: "emailChangeNotice",
            baseClassName: "EmailChangeNoticeMail",
            brand: AuthMailProtocol.EMAIL_CHANGE_NOTICE_BRAND,
        },
    };

    /** Every kind of auth email. */
    public static readonly KINDS: readonly AuthMailKind[] = Object.values(AuthMailKind);

    /**
     * The key of `Auth.configure()`'s `mail` object a kind's class is
     * named under, such as `passwordReset`.
     */
    public static declarationKeyOf(kind: AuthMailKind): string
    {
        return AuthMailProtocol.DESCRIPTIONS[kind].declarationKey;
    }

    /** The name of the framework's base a kind's class extends, such as `PasswordResetMail`. */
    public static baseClassNameOf(kind: AuthMailKind): string
    {
        return AuthMailProtocol.DESCRIPTIONS[kind].baseClassName;
    }

    /** Whether `candidate` is a value `AuthMailKind` holds. */
    public static isMailKind(candidate: unknown): candidate is AuthMailKind
    {
        return typeof candidate === "string" && (AuthMailProtocol.KINDS as readonly string[]).includes(candidate);
    }

    /** Whether `candidate` is a mail class that extends the base of this kind of auth email. */
    public static isMailClassOfKind(candidate: unknown, kind: AuthMailKind): boolean
    {
        return MailProtocol.isMailClass(candidate) && Reflect.get(candidate as object, AuthMailProtocol.DESCRIPTIONS[kind].brand) === true;
    }
}
