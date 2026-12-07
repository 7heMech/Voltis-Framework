import type { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import type { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthAlreadyConfiguredError } from "@voltis/modules/Auth/Errors/AuthAlreadyConfiguredError";
import { AuthConfiguredTooLateError } from "@voltis/modules/Auth/Errors/AuthConfiguredTooLateError";
import { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthUsersTableError } from "@voltis/modules/Auth/Errors/AuthUsersTableError";
import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import type { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { AuthMailClassReader } from "@voltis/modules/Auth/Internal/AuthMailClassReader";
import { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import { UsersTableGuard } from "@voltis/modules/Auth/Internal/UsersTableGuard";
import type { FrameworkUsersTable } from "@voltis/modules/Auth/Types/FrameworkUsersTable";
import type { ImpersonationRule } from "@voltis/modules/Auth/Types/ImpersonationRule";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";

/**
 * What the app told the framework with `Auth.configure()`, kept for the
 * boot: which table is the users table, which of its mail classes is
 * each of auth's emails, and its rule for who may sign in as another
 * user. Everything in the Auth module that reads or
 * writes a user asks here for the table, and is refused with
 * `AuthNotConfiguredError` while nothing was configured.
 *
 * It holds a table, mail classes and a rule, and nothing about any
 * request or any user.
 */
export class ConfiguredAuth
{
    public static readonly displayName: string = "ConfiguredAuth";

    private configuredUsersTable: UsersTable | null = null;

    private configuredMailClasses: ReadonlyMap<AuthMailKind, MailClass> = new Map();

    private configuredImpersonationRule: ImpersonationRule | null = null;

    /** Whether every module has booted, after which nothing more is configured. */
    private isClosed: boolean = false;

    public constructor(
        private readonly database: AuthDatabaseSource,
        private readonly sessionUserIdType: UserIdType
    ) {}

    public get isConfigured(): boolean
    {
        return this.configuredUsersTable !== null;
    }

    /** Refuses every later declaration. The kernel calls it once every module has booted. */
    public close(): void
    {
        this.isClosed = true;
    }

    /**
     * Takes the app's declaration, once, while the modules boot. The
     * table, the mail classes and the rule are checked at the call, so a
     * table that cannot be the users table, a class that is not on its
     * email's base, or a rule that is not a function, fails the boot of
     * the module that declared it, naming the column or the key. Nothing
     * is kept from a declaration that is refused.
     */
    public configure(declaration: unknown): void
    {
        if (this.configuredUsersTable !== null)
        {
            throw new AuthAlreadyConfiguredError();
        }

        if (this.isClosed)
        {
            throw new AuthConfiguredTooLateError();
        }

        if (typeof declaration !== "object" || declaration === null)
        {
            throw new AuthUsersTableError(null, "Auth.configure() takes one object naming the users table, as in { users }.");
        }

        const declaredTable: unknown = Reflect.get(declaration, "users");

        UsersTableGuard.requireUsableTable(declaredTable, this.sessionUserIdType);

        const declaredMailClasses = AuthMailClassReader.read(Reflect.get(declaration, "mail"));
        const declaredRule: unknown = Reflect.get(declaration, "allowImpersonationWhen");

        if (declaredRule !== undefined && typeof declaredRule !== "function")
        {
            throw new InvalidAuthOptionError(
                "Auth.configure()",
                "allowImpersonationWhen",
                "must be a function, given the signed-in user and the user to sign in as, that answers true to allow it."
            );
        }

        this.configuredUsersTable = new UsersTable(declaredTable as FrameworkUsersTable, this.database);
        this.configuredMailClasses = declaredMailClasses;
        this.configuredImpersonationRule = declaredRule === undefined ? null : declaredRule as ImpersonationRule;
    }

    /** The app's rule for who may sign in as another user, or `null` when it gave none. */
    public get impersonationRule(): ImpersonationRule | null
    {
        return this.configuredImpersonationRule;
    }

    /** The app's mail class for one of auth's emails, or `null` when it named none. */
    public mailClassFor(mailKind: AuthMailKind): MailClass | null
    {
        return this.configuredMailClasses.get(mailKind) ?? null;
    }

    /** Every auth email the app named a mail class for, with that class. */
    public get mailClasses(): ReadonlyMap<AuthMailKind, MailClass>
    {
        return this.configuredMailClasses;
    }

    /**
     * The users table, for `usedBy`, which is what needs it: named in
     * the error an app that configured nothing is given.
     */
    public usersTable(usedBy: string): UsersTable
    {
        if (this.configuredUsersTable === null)
        {
            throw new AuthNotConfiguredError(usedBy);
        }

        return this.configuredUsersTable;
    }
}
