import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";

/**
 * `bigint()` / `bigserial()`: the pinned int8 contract arrives as a
 * string, and this declaration is where the two decodes are declared —
 * `asNumber()` guarded past the safe-integer ceiling, `asBigInt()`
 * exact.
 */
export class BigintColumnDefinition<State extends ColumnState, SqlType extends string>
    extends NumericColumnDefinition<State, SqlType>
{
    public asNumber(): BigintColumnDefinition<Override<State, { type: number }>, SqlType>
    {
        return this.retype(this.declareDecode(DeclaredDecode.Number));
    }

    public asBigInt(): BigintColumnDefinition<Override<State, { type: bigint }>, SqlType>
    {
        return this.retype(this.declareDecode(DeclaredDecode.BigInt));
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): BigintColumnDefinition<State, SqlType>
    {
        return new BigintColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
