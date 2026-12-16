import type { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { EmailChangeCodeMailProps } from "#voltis/modules/Auth/Types/EmailChangeCodeMailProps";
import type { EmailChangeNoticeMailProps } from "#voltis/modules/Auth/Types/EmailChangeNoticeMailProps";
import type { EmailVerificationMailProps } from "#voltis/modules/Auth/Types/EmailVerificationMailProps";
import type { FirstPasswordMailProps } from "#voltis/modules/Auth/Types/FirstPasswordMailProps";
import type { MagicLinkMailProps } from "#voltis/modules/Auth/Types/MagicLinkMailProps";
import type { PasswordResetMailProps } from "#voltis/modules/Auth/Types/PasswordResetMailProps";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";

/**
 * The app's own mail classes for the emails auth sends, as
 * `Auth.configure()` takes them. Each is a class that extends the
 * framework's base for that email, and each may be left out: the call
 * that would send an email with no class throws
 * `AuthMailNotConfiguredError`, naming the key to add.
 */
export type AuthMailClasses = {
    /** The password reset email: a class that extends `PasswordResetMail`. */
    readonly passwordReset?: MailClass<PasswordResetMailProps> & { readonly [AuthMailProtocol.PASSWORD_RESET_BRAND]: true };

    /**
     * The first-password email, for an account made with no password: a
     * class that extends `FirstPasswordMail`.
     */
    readonly firstPassword?: MailClass<FirstPasswordMailProps> & { readonly [AuthMailProtocol.FIRST_PASSWORD_BRAND]: true };

    /** The email that carries a verification code: a class that extends `EmailVerificationMail`. */
    readonly emailVerification?: MailClass<EmailVerificationMailProps> & { readonly [AuthMailProtocol.EMAIL_VERIFICATION_BRAND]: true };

    /** The magic sign-in email: a class that extends `MagicLinkMail`. */
    readonly magicLink?: MailClass<MagicLinkMailProps> & { readonly [AuthMailProtocol.MAGIC_LINK_BRAND]: true };

    /**
     * The email that carries the code for a change of address, sent to
     * the new address: a class that extends `EmailChangeCodeMail`.
     */
    readonly emailChangeCode?: MailClass<EmailChangeCodeMailProps> & { readonly [AuthMailProtocol.EMAIL_CHANGE_CODE_BRAND]: true };

    /**
     * The notice that an address was changed, sent to the address the
     * account had before: a class that extends `EmailChangeNoticeMail`.
     */
    readonly emailChangeNotice?: MailClass<EmailChangeNoticeMailProps> & { readonly [AuthMailProtocol.EMAIL_CHANGE_NOTICE_BRAND]: true };
};
