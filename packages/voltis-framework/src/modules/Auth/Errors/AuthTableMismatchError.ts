import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";
import type { AuthTableKey } from "#voltis/modules/Auth/Types/AuthTableKey";
import { SearchPathTableInspector } from "#voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableOwnerDescription } from "#voltis/modules/Database/Schema/Inspection/Types/TableOwnerDescription";
import type { UnusableTableInspection } from "#voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { UnusableTableMessage } from "#voltis/modules/Database/Schema/Inspection/UnusableTableMessage";

/**
 * Thrown by `auth:install-tables` when the name of one of auth's tables
 * reaches something auth cannot use: a table that lacks a column the
 * framework writes, or whose column for a user's id is not of the kind
 * the users table's declaration gives its key, or a relation that is
 * not a table. Nothing is changed, and none of auth's tables is
 * created: `create table if not exists` would silently keep a table of
 * another shape, and the install never alters a table that is already
 * there.
 */
export class AuthTableMismatchError extends AuthError
{
    public static override readonly displayName: string = "AuthTableMismatchError";

    public override readonly code = "auth-table-mismatch" as const;

    private static readonly INSTALL_COMMAND: string = "bun voltis auth:install-tables";

    /**
     * How a refusal names each of the three tables whose name is a
     * setting. The users table's name is its declaration's, so its
     * refusal is worded apart.
     */
    private static readonly NAMED_TABLE_DESCRIPTIONS: Readonly<Record<Exclude<AuthTableKey, "users">, TableOwnerDescription>> = {
        resetTokens: {
            owner: "auth",
            installCommand: AuthTableMismatchError.INSTALL_COMMAND,
            tableSetting: "auth.passwords.table",
            dropConsequence: "which ends every reset link and first-password link that has been sent",
        },
        magicLinks: {
            owner: "auth",
            installCommand: AuthTableMismatchError.INSTALL_COMMAND,
            tableSetting: "auth.magicLinks.table",
            dropConsequence: "which ends every magic sign-in link that has been sent",
        },
        verificationCodes: {
            owner: "auth",
            installCommand: AuthTableMismatchError.INSTALL_COMMAND,
            tableSetting: "auth.verification.table",
            dropConsequence: "which ends every verification code that has been sent",
        },
    };

    /** Which of auth's tables the name belongs to. */
    public readonly tableKey: AuthTableKey;

    public readonly tableName: string;

    /** The schema the table name reaches it in. */
    public readonly schemaName: string;

    /**
     * What the table name reaches: `table` for a table of another shape,
     * or a `view`, a `sequence` and the like.
     */
    public readonly relationKind: string;

    /** The columns the framework writes that the table lacks. */
    public readonly missingColumns: readonly string[];

    public constructor(
        tableKey: AuthTableKey,
        unusable: UnusableTableInspection,
        columnTypeProblem: string | null,
        options?: { cause?: unknown }
    )
    {
        super(
            tableKey === "users"
                ? AuthTableMismatchError.usersTableMessageFor(unusable, columnTypeProblem)
                : UnusableTableMessage.compose(
                    unusable,
                    AuthTableMismatchError.NAMED_TABLE_DESCRIPTIONS[tableKey],
                    columnTypeProblem === null ? null : `it is not in the shape auth needs, since ${columnTypeProblem}`
                ),
            options
        );
        this.name = "AuthTableMismatchError";
        this.tableKey = tableKey;
        this.tableName = unusable.tableName;
        this.schemaName = unusable.schemaName;
        this.relationKind = SearchPathTableInspector.relationKindOf(unusable);
        this.missingColumns = unusable.state === "mismatched" ? unusable.missingColumns : [];
    }

    private static usersTableMessageFor(unusable: UnusableTableInspection, keyTypeProblem: string | null): string
    {
        const qualifiedName = SearchPathTableInspector.qualifiedName(unusable.schemaName, unusable.tableName);
        const found = `Auth cannot use '${qualifiedName}', which the users table's name '${unusable.tableName}' reaches on the search path`;
        const placementNote = UnusableTableMessage.placementNoteFor(unusable, { installCommand: AuthTableMismatchError.INSTALL_COMMAND });

        if (unusable.state === "not-a-table")
        {
            return `${found}: it is a ${unusable.relationKind}, not a table. Nothing was changed.${placementNote} Remove or rename the ` +
                `${unusable.relationKind}, or declare the users table under another name.`;
        }

        const problem = unusable.missingColumns.length > 0
            ? `it lacks the columns ${unusable.missingColumns.join(", ")}`
            : keyTypeProblem ?? "it is not in the shape auth needs";

        return `${found}: ${problem}. Nothing was changed, since the install never alters a table that is already there.` +
            `${placementNote} Bring the table to the shape '${AuthTableMismatchError.INSTALL_COMMAND} --print' shows, or declare ` +
            "the users table under another name.";
    }
}
