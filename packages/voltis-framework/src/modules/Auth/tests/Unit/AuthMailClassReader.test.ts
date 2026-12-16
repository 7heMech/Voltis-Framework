import { describe, expect, test } from "bun:test";

import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailClassError } from "#voltis/modules/Auth/Errors/AuthMailClassError";
import { AuthMailClassReader } from "#voltis/modules/Auth/Internal/AuthMailClassReader";
import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { AuthMailClasses } from "#voltis/modules/Auth/Types/AuthMailClasses";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { AccountsEmailChangeCodeMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailChangeCodeMail";
import { AccountsEmailChangeNoticeMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailChangeNoticeMail";
import { AccountsEmailVerificationMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailVerificationMail";
import { AccountsFirstPasswordMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsFirstPasswordMail";
import { AccountsMagicLinkMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsMagicLinkMail";
import { AccountsPasswordResetMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsPasswordResetMail";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * How `Auth.configure()` reads the `mail` object an app gives it, as
 * untyped input. Each class is checked against the framework's base for
 * its email by the brand that base carries, never by its name, since a
 * class sent as the wrong email would carry its props to the wrong
 * template: a reset link rendered as a magic link signs nobody in, and
 * the other way round it would. Each refusal is pinned by the key it
 * names. The type check of this file pins the same rule at compile time.
 */

/** The fixture's class for each auth email, by the key `Auth.configure()` names it under. */
const CLASS_FOR_KEY = {
    passwordReset: AccountsPasswordResetMail,
    firstPassword: AccountsFirstPasswordMail,
    emailVerification: AccountsEmailVerificationMail,
    magicLink: AccountsMagicLinkMail,
    emailChangeCode: AccountsEmailChangeCodeMail,
    emailChangeNotice: AccountsEmailChangeNoticeMail,
} as const;

/** For each key, a class on another auth base, which must be refused there. */
const WRONG_BASE_FOR_KEY = {
    passwordReset: AccountsMagicLinkMail,
    firstPassword: AccountsPasswordResetMail,
    emailVerification: AccountsEmailChangeCodeMail,
    magicLink: AccountsPasswordResetMail,
    emailChangeCode: AccountsEmailVerificationMail,
    emailChangeNotice: AccountsFirstPasswordMail,
} as const;

const KEYS = Object.keys(CLASS_FOR_KEY) as (keyof typeof CLASS_FOR_KEY)[];

/** A mail class on the Mail module's base alone, which is no auth email. */
class PlainWelcomeMail extends MailMessage<{ readonly name: string }>
{
    public override subject(): string
    {
        return "Welcome";
    }
}

function refusalOf(declaredMail: unknown): AuthMailClassError
{
    return FailureCapture.thrown(() => AuthMailClassReader.read(declaredMail), AuthMailClassError);
}

describe("AuthMailClassReader — what it takes", () =>
{
    test("no mail object at all is no mail class, which is allowed: an app may send no auth email", () =>
    {
        expect(AuthMailClassReader.read(undefined).size).toBe(0);
    });

    test("every class on its own base is taken, keyed by the email it sends", () =>
    {
        const mailClasses = AuthMailClassReader.read(CLASS_FOR_KEY);

        expect([...mailClasses.entries()]).toEqual([
            [AuthMailKind.PasswordReset, AccountsPasswordResetMail],
            [AuthMailKind.FirstPassword, AccountsFirstPasswordMail],
            [AuthMailKind.EmailVerification, AccountsEmailVerificationMail],
            [AuthMailKind.MagicLink, AccountsMagicLinkMail],
            [AuthMailKind.EmailChangeCode, AccountsEmailChangeCodeMail],
            [AuthMailKind.EmailChangeNotice, AccountsEmailChangeNoticeMail],
        ]);
    });

    test("a mail object naming some of the emails takes those, and the rest are left out, to be refused by the call that would send one", () =>
    {
        const mailClasses = AuthMailClassReader.read({ passwordReset: AccountsPasswordResetMail });

        expect([...mailClasses.keys()]).toEqual([AuthMailKind.PasswordReset]);
    });

    test("an empty mail object names no class, and a key given undefined is left out like one not written", () =>
    {
        expect(AuthMailClassReader.read({}).size).toBe(0);
        expect([...AuthMailClassReader.read({ passwordReset: undefined, magicLink: AccountsMagicLinkMail }).keys()]).toEqual([AuthMailKind.MagicLink]);
    });

    test("only the object's own keys are read: a class on its prototype is no class the app named, so it is left out", () =>
    {
        const inheritedOnly = Object.create({ passwordReset: AccountsPasswordResetMail }) as object;
        const ownBesideInherited = Object.assign(Object.create({ passwordReset: AccountsPasswordResetMail }) as object, { magicLink: AccountsMagicLinkMail });

        expect(AuthMailClassReader.read(inheritedOnly).size).toBe(0);
        expect([...AuthMailClassReader.read(ownBesideInherited).keys()]).toEqual([AuthMailKind.MagicLink]);
    });

    test("a class is told by its base's brand, which every subclass inherits, so a class two levels down is taken", () =>
    {
        class BrandedResetMail extends AccountsPasswordResetMail {}

        expect(AuthMailClassReader.read({ passwordReset: BrandedResetMail }).get(AuthMailKind.PasswordReset)).toBe(BrandedResetMail);
    });
});

describe("AuthMailClassReader — a mail object it refuses as a whole", () =>
{
    test.each([
        ["null", null],
        ["text", "PasswordResetMail"],
        ["a number", 1],
        ["an array of classes", [AccountsPasswordResetMail]],
        ["a class, not an object naming one", AccountsPasswordResetMail],
    ])("mail given as %s is refused, naming no key", (_label, declaredMail) =>
    {
        const refusal = refusalOf(declaredMail);

        expect(refusal.declarationKey).toBeNull();
        expect(refusal.message).toContain("`mail` must be an object that names a mail class for each auth email the app sends");
    });
});

describe("AuthMailClassReader — a key it refuses", () =>
{
    test.each([
        ["a misspelt email", "passwordRest"],
        ["an email's kind written as its value", "password-reset"],
        ["the Mail module's word for a class", "welcome"],
    ])("%s is refused by its key, listing the emails there are", (_label, givenKey) =>
    {
        const refusal = refusalOf({ ...CLASS_FOR_KEY, [givenKey]: AccountsPasswordResetMail });

        expect(refusal.declarationKey).toBe(givenKey);
        expect(refusal.message).toContain(`\`mail.${givenKey}\` names no auth email.`);
        expect(refusal.message).toContain("passwordReset, firstPassword, emailVerification, magicLink, emailChangeCode, emailChangeNotice");
    });

    test("an unknown key is refused before any class is judged, so a typo is named even beside a class on the wrong base", () =>
    {
        expect(refusalOf({ passwordReset: AccountsMagicLinkMail, magicLinks: AccountsMagicLinkMail }).declarationKey).toBe("magicLinks");
    });

    test.each(KEYS)("%s given a class on another auth base is refused by its key, naming the base it must extend", (declarationKey) =>
    {
        const refusal = refusalOf({ [declarationKey]: WRONG_BASE_FOR_KEY[declarationKey] });
        const mailKind = AuthMailProtocol.KINDS.find((kind) => AuthMailProtocol.declarationKeyOf(kind) === declarationKey) as AuthMailKind;

        expect(refusal.declarationKey).toBe(declarationKey);
        expect(refusal.message).toContain(`\`mail.${declarationKey}\` must be a mail class that extends ${AuthMailProtocol.baseClassNameOf(mailKind)} from 'voltis/auth'`);
    });

    test.each(KEYS)("%s given a class on MailMessage alone, which is no auth email, is refused by its key", (declarationKey) =>
    {
        expect(refusalOf({ [declarationKey]: PlainWelcomeMail }).declarationKey).toBe(declarationKey);
    });

    test.each(KEYS)("%s given an instance of its own class is refused by its key: the container builds the mail", (declarationKey) =>
    {
        const refusal = refusalOf({ [declarationKey]: new CLASS_FOR_KEY[declarationKey]() });

        expect(refusal.declarationKey).toBe(declarationKey);
        expect(refusal.message).toContain("the class itself, never an instance of it.");
    });

    test.each([
        ["its name as text", "AccountsPasswordResetMail"],
        ["null", null],
        ["a function that returns the class", (): unknown => AccountsPasswordResetMail],
        ["an object carrying the brand", { [AuthMailProtocol.PASSWORD_RESET_BRAND]: true }],
        ["a plain class carrying the brand, not on MailMessage", class { public static readonly [AuthMailProtocol.PASSWORD_RESET_BRAND]: true = true; }],
    ])("passwordReset given %s is refused by its key", (_label, givenValue) =>
    {
        expect(refusalOf({ passwordReset: givenValue }).declarationKey).toBe("passwordReset");
    });
});

describe("AuthMailClasses — the same rule where the call is compiled", () =>
{
    test("a class on its own base compiles, and a class on another auth base is a compile error at the key", () =>
    {
        const declared: AuthMailClasses = { passwordReset: AccountsPasswordResetMail, magicLink: AccountsMagicLinkMail };

        // @ts-expect-error -- a magic link's class is not a password reset's.
        const wrongBase: AuthMailClasses = { passwordReset: AccountsMagicLinkMail };

        // @ts-expect-error -- a class on MailMessage alone is no auth email.
        const plainMail: AuthMailClasses = { emailVerification: PlainWelcomeMail };

        // @ts-expect-error -- the key names no auth email.
        const unknownKey: AuthMailClasses = { passwordRest: AccountsPasswordResetMail };

        expect([declared, wrongBase, plainMail, unknownKey].length).toBe(4);
    });
});
