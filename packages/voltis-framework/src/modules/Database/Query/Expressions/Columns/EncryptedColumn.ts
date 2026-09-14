import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";

/**
 * The column reference of the encrypted family — its own lens as well
 * as its runtime class. The database holds only ciphertext, so the
 * column exposes what ciphertext honestly supports (its identity, the
 * null tests, aliasing, counting) and refuses the rest twice over: the
 * refused members take `never`, so a call is a compile error, and
 * they throw, so a call past the types meets the same wall. Refused:
 * a comparison by value (a plaintext bound for the server to compare
 * against tokens matches nothing and would cross the wire in the
 * clear), an ordering (tokens have no meaningful order), every
 * expression over it (the family factory refuses those, in every
 * argument position, and the base refuses it as an operand), and a
 * splice into a tagged template or `sql` fragment (the template path
 * binds as written and never encrypts).
 *
 * Assignment is the one direction a plain value is welcome: it binds
 * carrying the column's cipher facts, and the execution boundary
 * replaces it with a token before the driver sees it. The only
 * expression an assignment accepts is `excluded()` of a column sealed
 * under the same purpose — in practice the column itself — because
 * that is a token the statement itself bound, and any other
 * expression would store whatever the database computed, in the
 * clear. The check is purpose equality, not column identity: a
 * sibling pinned to the same explicit purpose shares its key domain.
 */
export class EncryptedColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends Expression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $family: "encrypted";
    public declare readonly $sqlType: SqlType;

    /** The ciphertext mark: every position that cannot take ciphertext refuses this column at compile time — see `CiphertextMark`. */
    public declare readonly $ciphertext: true;

    public readonly $table: Alias;
    public readonly $column: Name;

    public constructor(identity: ColumnIdentity<Alias, Name>, parts: ExpressionParts)
    {
        super(parts);

        if (parts.encryption === undefined)
        {
            throw new QueryBuildError(`the encrypted column '${identity.propertyName}' of '${identity.tableAlias}' was built without its cipher facts`);
        }

        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override eq(_value: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override ne(_value: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override in(_values: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override notIn(_values: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override isDistinctFrom(_value: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: an encrypted column cannot be compared by value — the database holds only its ciphertext. */
    public override isNotDistinctFrom(_value: never): never
    {
        throw this.comparisonRefusal();
    }

    /** Refused: ciphertext has no meaningful order — order by another column. */
    public override asc(): never
    {
        throw this.refusal("cannot order rows — ciphertext has no meaningful order; order by another column");
    }

    /** Refused: ciphertext has no meaningful order — order by another column. */
    public override desc(): never
    {
        throw this.refusal("cannot order rows — ciphertext has no meaningful order; order by another column");
    }

    /**
     * Refused: a tagged template or `sql` fragment splices a column as
     * its identifier, and the text around it binds as written — never
     * encrypting, never decrypting — so it would compute over the
     * ciphertext or compare a plaintext against it in the clear.
     */
    public override [SPLICE_INTO](_sink: SpliceSink, _dialect: SqlDialect): never
    {
        throw this.refusal(
            "cannot be spliced into a tagged template or sql fragment — the template binds as written and never encrypts, so it " +
            "would compute over the ciphertext or compare a plaintext against it in the clear; read the rows and work in the application"
        );
    }

    protected override bindComparand(_value: DatabaseValue): never
    {
        throw this.comparisonRefusal();
    }

    protected override bindComparandList(_values: readonly DatabaseValue[]): never
    {
        throw this.comparisonRefusal();
    }

    protected override assignmentNode(value: unknown): ExpressionNode
    {
        const cipher = this.cipherFacts();

        if (value instanceof Expression)
        {
            const isOwnExcludedToken = value.node.kind === "excluded"
                && value.encryption !== null
                && value.encryption.purpose === cipher.purpose;

            if (isOwnExcludedToken)
            {
                return value.node;
            }

            throw this.refusal(
                "takes a plain value, encrypted before it is bound, or excluded() of the same column — any other expression would " +
                "store whatever the database computes, in the clear"
            );
        }

        if (value === null)
        {
            return { kind: "bind", value: null, castTo: null };
        }

        this.requirePlaintextOfKind(value, cipher.plaintextKind);

        return { kind: "bind", value: value as DatabaseValue, castTo: null, encryption: cipher };
    }

    private cipherFacts(): ColumnEncryption
    {
        if (this.encryption === null)
        {
            throw new QueryBuildError(`the encrypted column '${this.$column}' of '${this.$table}' carries no cipher facts`);
        }

        return this.encryption;
    }

    private requirePlaintextOfKind(value: unknown, plaintextKind: EncryptedPlaintextKind): void
    {
        if (plaintextKind === EncryptedPlaintextKind.Text && typeof value !== "string")
        {
            throw this.refusal(`takes a string — received ${typeof value}`);
        }

        const isSerialisable = value !== undefined && typeof value !== "function" && typeof value !== "symbol" && typeof value !== "bigint";

        if (plaintextKind === EncryptedPlaintextKind.Json && isSerialisable === false)
        {
            throw this.refusal(`takes a JSON-serialisable document — received ${typeof value}`);
        }
    }

    private comparisonRefusal(): QueryBuildError
    {
        return this.refusal(
            "cannot be compared by value — the database holds only ciphertext, so the comparison would match nothing and the " +
            "plaintext would cross the wire in the clear; read the rows and compare in the application, or keep a searchable " +
            "column beside it"
        );
    }

    private refusal(what: string): QueryBuildError
    {
        return new QueryBuildError(`the encrypted column '${this.$column}' of '${this.$table}' ${what}`);
    }
}
