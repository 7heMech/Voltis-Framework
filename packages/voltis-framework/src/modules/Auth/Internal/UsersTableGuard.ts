import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthUsersTableError } from "#voltis/modules/Auth/Errors/AuthUsersTableError";
import type { RequiredUserColumn } from "#voltis/modules/Auth/Types/RequiredUserColumn";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * Checks, when `Auth.configure()` is called, that the table it was
 * given can be the users table. The types refuse a table that lacks an
 * auth column where the app is compiled. This is the same check at
 * runtime, for a JavaScript caller and for a table passed through a
 * cast, and it adds what no type can see: that the key is the kind
 * `session.userIdType` names, since a session keeps its user's id.
 *
 * It reads the declaration's own facts and nothing from the database:
 * whether the table exists there, with these columns, is the install
 * command's to check.
 */
export class UsersTableGuard
{
    public static readonly displayName: string = "UsersTableGuard";

    /** The SQL type `userColumns()` gives the key, for each kind of user id. */
    private static readonly KEY_SQL_TYPES: Readonly<Record<UserIdType, string>> = {
        [UserIdType.Bigint]: "int8",
        [UserIdType.Uuid]: "uuid",
    };

    private static readonly REQUIRED_COLUMNS: readonly RequiredUserColumn[] = [
        { propertyName: "id", sqlTypes: ["int8", "uuid"], isNullable: false },
        { propertyName: "email", sqlTypes: ["citext"], isNullable: false },
        { propertyName: "passwordHash", sqlTypes: ["text"], isNullable: true },
        { propertyName: "emailVerifiedAt", sqlTypes: ["timestamptz"], isNullable: true },
        { propertyName: "sessionsInvalidatedStamp", sqlTypes: ["text"], isNullable: false },
    ];

    /**
     * Refuses a table `Auth.configure()` was given that auth cannot
     * use, with `AuthUsersTableError`, naming the column that is
     * missing or wrong.
     */
    public static requireUsableTable(usersTable: unknown, sessionUserIdType: UserIdType): void
    {
        const definition = UsersTableGuard.definitionOf(usersTable);

        for (const requiredColumn of UsersTableGuard.REQUIRED_COLUMNS)
        {
            UsersTableGuard.requireColumn(definition, requiredColumn);
        }

        UsersTableGuard.requireKey(definition, sessionUserIdType);
        UsersTableGuard.requireUniqueEmail(definition);
        UsersTableGuard.requireStampFillsItself(definition);
    }

    /**
     * Read by its shape and not with `instanceof`: an app's schema file
     * can hold a table built by another copy of the Database module
     * than the one this code imports. Every part of the definition the
     * checks below read is part of the shape, so an object that has
     * only some of them is refused here, as not a table, and never
     * fails later on a part it lacks.
     */
    private static definitionOf(usersTable: unknown): TableDefinition
    {
        const definition: unknown = typeof usersTable === "object" && usersTable !== null
            ? Reflect.get(usersTable, "$definition")
            : undefined;

        if (typeof definition !== "object"
            || definition === null
            || typeof Reflect.get(definition, "name") !== "string"
            || Array.isArray(Reflect.get(definition, "columns")) === false
            || Array.isArray(Reflect.get(definition, "primaryKey")) === false
            || Array.isArray(Reflect.get(definition, "uniqueConstraints")) === false
            || typeof Reflect.get(definition, "hasColumn") !== "function"
            || typeof Reflect.get(definition, "column") !== "function")
        {
            throw new AuthUsersTableError(null, "`users` is not a table declared with table() from 'voltis/database'.");
        }

        return definition as TableDefinition;
    }

    private static requireColumn(definition: TableDefinition, requiredColumn: RequiredUserColumn): void
    {
        if (definition.hasColumn(requiredColumn.propertyName) === false)
        {
            throw new AuthUsersTableError(
                requiredColumn.propertyName,
                `the table '${definition.name}' has no '${requiredColumn.propertyName}' column.`
            );
        }

        const column = UsersTableGuard.columnOf(definition, requiredColumn.propertyName);

        if (requiredColumn.sqlTypes.includes(column.sqlType) === false)
        {
            throw new AuthUsersTableError(
                requiredColumn.propertyName,
                `its '${requiredColumn.propertyName}' column has the SQL type '${column.sqlType}', and must have ` +
                `${requiredColumn.sqlTypes.map((sqlType) => `'${sqlType}'`).join(" or ")}.`
            );
        }

        if (column.isNullable !== requiredColumn.isNullable)
        {
            throw new AuthUsersTableError(
                requiredColumn.propertyName,
                `its '${requiredColumn.propertyName}' column ${requiredColumn.isNullable ? "must be nullable" : "must not be nullable"}.`
            );
        }
    }

    private static requireKey(definition: TableDefinition, sessionUserIdType: UserIdType): void
    {
        if (definition.primaryKey.length !== 1 || definition.primaryKey[0] !== "id")
        {
            throw new AuthUsersTableError("id", "its primary key must be the 'id' column alone.");
        }

        const keySqlType = UsersTableGuard.columnOf(definition, "id").sqlType;

        if (keySqlType !== UsersTableGuard.KEY_SQL_TYPES[sessionUserIdType])
        {
            throw new AuthUsersTableError(
                "id",
                `its 'id' column has the SQL type '${keySqlType}', while session.userIdType in config/session.ts is ` +
                `'${sessionUserIdType}'. A session keeps its user's id, so the two must be the same kind: declare the table ` +
                `with userColumns({ id: '${sessionUserIdType}' }), or change session.userIdType.`
            );
        }
    }

    /**
     * An address must name one user, so the table must refuse a second
     * row with it. `createUser()` also relies on that constraint to
     * tell a taken address from a new one.
     */
    private static requireUniqueEmail(definition: TableDefinition): void
    {
        const hasUniqueEmail = definition.uniqueConstraints.some(
            (uniqueConstraint) => uniqueConstraint.columns.length === 1 && uniqueConstraint.columns[0]?.propertyName === "email"
        );

        if (hasUniqueEmail === false)
        {
            throw new AuthUsersTableError("email", "its 'email' column must be unique by itself.");
        }
    }

    /** `createUser()` leaves the stamp out of its insert, so the column must fill itself. */
    private static requireStampFillsItself(definition: TableDefinition): void
    {
        if (UsersTableGuard.columnOf(definition, "sessionsInvalidatedStamp").defaultValue === null)
        {
            throw new AuthUsersTableError(
                "sessionsInvalidatedStamp",
                "its 'sessionsInvalidatedStamp' column must have a default that gives each row a random value, as " +
                "userColumns() declares it: text().default(genRandomUuid())."
            );
        }
    }

    private static columnOf(definition: TableDefinition, propertyName: string): ColumnDefinition<ColumnState, ColumnFamily, string>
    {
        return definition.column(propertyName).definition;
    }
}
