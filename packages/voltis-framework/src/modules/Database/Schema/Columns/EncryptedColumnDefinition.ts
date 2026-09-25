import { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnEncryption, EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnOwner } from "@voltis/modules/Database/Schema/Types/ColumnOwner";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { GeneratedColumnOptions } from "@voltis/modules/Database/Schema/Types/GeneratedColumnOptions";
import type { GeneratedExpression } from "@voltis/modules/Database/Schema/Types/GeneratedExpression";
import type { ReferenceOptions } from "@voltis/modules/Database/Schema/Types/ReferenceOptions";
import type { ReferencesThunk } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/** What distinguishes one encrypted declaration from another. */
export type EncryptedColumnFacts = {
    readonly plaintextKind: EncryptedPlaintextKind;

    /** The explicit purpose, or `null` for the column-bound default. */
    readonly purpose: string | null;
};

/**
 * The encrypted family — what `.encrypted()` on a text or JSON
 * declaration becomes. The cell type stays the plaintext's; the stored
 * column is `text`, holding the Encryption module's token. Values are
 * encrypted at the execution boundary before they are bound and
 * decrypted after rows are assembled, under a purpose bound to the
 * column — declared once, honoured by every read and write that goes
 * through the builder. The raw verbs and templates see the column as
 * it is stored: that is the manual path, `Lockbox` in hand.
 *
 * Refused, at declaration: a default (a plaintext the database would
 * store in the clear); a primary key, a reference, a unique constraint
 * or an index (ciphertext is random per write, so it identifies,
 * matches and indexes nothing); a `oneOf()` refinement or a
 * collation (a check or an ordering over ciphertext checks and orders
 * nothing); and a generation expression (the database would compute
 * and store its value in the clear).
 */
export class EncryptedColumnDefinition<State extends ColumnState> extends ColumnDefinition<State, "encrypted", "text">
{
    public static readonly DEFAULT_PURPOSE_PREFIX: string = "database.column";

    public readonly plaintextKind: EncryptedPlaintextKind;
    public readonly purpose: string | null;

    public constructor(facts: EncryptedColumnFacts, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Encrypted, "text", patch);

        if (facts.purpose !== null && (facts.purpose.length === 0 || facts.purpose.includes("\0")))
        {
            throw new SchemaDefinitionError(
                "encrypted({ purpose }) needs a non-empty purpose without NUL characters",
                { tableName: null, columnName: null }
            );
        }

        if (this.defaultValue !== null)
        {
            throw EncryptedColumnDefinition.refusal("a default — the database would store that plaintext in the clear for every row that omits the column");
        }

        if (this.isPrimary)
        {
            throw EncryptedColumnDefinition.refusal("a primary key — ciphertext is random per write and identifies nothing");
        }

        if (this.reference !== null)
        {
            throw EncryptedColumnDefinition.refusal("a reference — ciphertext is random per write and matches nothing");
        }

        if (this.isUnique)
        {
            throw EncryptedColumnDefinition.refusal("a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing");
        }

        if (this.isIndexed)
        {
            throw EncryptedColumnDefinition.refusal("an index — ciphertext is random per write, so an index over it serves no lookup");
        }

        if (this.generation !== null)
        {
            throw EncryptedColumnDefinition.refusal("a generation expression — the database would compute and store its value in the clear");
        }

        this.plaintextKind = facts.plaintextKind;
        this.purpose = facts.purpose;
    }

    /**
     * The cipher facts a reference to this column carries, its purpose
     * resolved against the column's OWNER — the schema it was declared
     * under as well as the table, because two schemas holding the same
     * table name are two different columns and a token lifted from one
     * must not decrypt as the other's. An unqualified table derives the
     * bare `table.column` form.
     *
     * Each name is escaped before it joins the path: Postgres admits a
     * dot inside a quoted identifier, so a table literally named
     * `tenant.users` and the table `users` under the schema `tenant`
     * are two different columns whose purposes must not collide, or a
     * token copied from one would decrypt as the other's. A name
     * holding neither `.` nor `\` derives exactly the path it reads as.
     */
    public encryptionFor(owner: ColumnOwner, columnName: string): ColumnEncryption
    {
        const pathSegments = owner.schemaName === null
            ? [owner.tableName, columnName]
            : [owner.schemaName, owner.tableName, columnName];
        const qualifiedColumn = pathSegments
            .map((segment) => EncryptedColumnDefinition.escapePurposeSegment(segment))
            .join(".");

        return {
            purpose: this.purpose ?? `${EncryptedColumnDefinition.DEFAULT_PURPOSE_PREFIX}:${qualifiedColumn}`,
            plaintextKind: this.plaintextKind,
        };
    }

    public override default(_value: State["type"] | Expression<State["type"], never, boolean>): never
    {
        throw EncryptedColumnDefinition.refusal("a default — the database would store that plaintext in the clear for every row that omits the column");
    }

    public override primaryKey(): never
    {
        throw EncryptedColumnDefinition.refusal("a primary key — ciphertext is random per write and identifies nothing");
    }

    public override references(_target: ReferencesThunk, _options?: ReferenceOptions): never
    {
        throw EncryptedColumnDefinition.refusal("a reference — ciphertext is random per write and matches nothing");
    }

    public override unique(): never
    {
        throw EncryptedColumnDefinition.refusal("a unique constraint — ciphertext is random per write, so equal plaintexts never collide and the constraint constrains nothing");
    }

    public override index(): never
    {
        throw EncryptedColumnDefinition.refusal("an index — ciphertext is random per write, so an index over it serves no lookup");
    }

    public override generatedAs(_expression: () => GeneratedExpression<State["type"]>, _options?: GeneratedColumnOptions): never
    {
        throw EncryptedColumnDefinition.refusal("a generation expression — the database would compute and store its value in the clear");
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): EncryptedColumnDefinition<State>
    {
        return new EncryptedColumnDefinition(
            { plaintextKind: this.plaintextKind, purpose: this.purpose },
            { ...this.currentPatch(), ...patch }
        );
    }

    /** A backslash doubles and a dot takes a backslash, so the joined path reads back to exactly one (schema, table, column) tuple. */
    private static escapePurposeSegment(name: string): string
    {
        return name.replace(/[\\.]/g, (character) => `\\${character}`);
    }

    private static refusal(what: string): SchemaDefinitionError
    {
        return new SchemaDefinitionError(`an encrypted column cannot carry ${what}`, { tableName: null, columnName: null });
    }
}
