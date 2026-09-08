import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { EncryptedColumnOptions } from "@voltis/modules/Database/Schema/Types/EncryptedColumnOptions";

/** The jsonb family (`json` rides it too): the declared shape is the truth, per the typed-lens principle. */
export class JsonColumnDefinition<State extends ColumnState, SqlType extends "jsonb" | "json">
    extends ScalarColumnDefinition<State, "jsonb", SqlType>
{
    public constructor(sqlType: SqlType, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Jsonb, sqlType, patch);
    }

    /**
     * Encrypt the column: the document is serialised and encrypted
     * before it is bound and decrypted, then parsed prototype-safe, when
     * rows are read. The stored column is `text` — the token — so no
     * JSON operator applies; see `EncryptedColumnDefinition`.
     */
    public encrypted(options: EncryptedColumnOptions = {}): EncryptedColumnDefinition<State>
    {
        return new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Json, purpose: options.purpose ?? null }, this.currentPatch());
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): JsonColumnDefinition<State, SqlType>
    {
        return new JsonColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
