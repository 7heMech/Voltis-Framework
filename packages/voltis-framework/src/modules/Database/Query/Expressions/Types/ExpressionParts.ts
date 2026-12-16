import type { ColumnEncryption } from "#voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * What every expression is constructed from — the node and the
 * runtime facts the grammar, decoder and projection read. `Key` is the
 * default output key's literal type, so `count()` carries `"count"`
 * in its class type and the selection machinery reads it with no cast.
 */
export type ExpressionParts<Key extends string | null = string | null> = {
    readonly node: ExpressionNode;
    readonly referencedAliases: readonly string[];
    readonly family: ColumnFamily;
    readonly decode: DeclaredDecode;
    readonly isNeverNull: boolean;

    /** The key a bare expression lands under in a projection (`count` for `count()`); `null` when `.as()` is required. */
    readonly defaultKey: Key;

    /** Set for an encrypted column (and whatever carries its cell onward): the cipher facts its value travels with. */
    readonly encryption?: ColumnEncryption;
};
