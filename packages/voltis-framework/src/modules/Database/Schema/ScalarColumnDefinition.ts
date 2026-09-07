import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/**
 * Every family but the array family itself: `.array()` lifts the
 * declaration into the array family over this element type. It lives
 * here rather than on the base because the base module must never
 * import a module that extends it — an ESM load-order failure, not a
 * type error.
 */
export abstract class ScalarColumnDefinition<State extends ColumnState, Family extends ColumnFamily, SqlType extends string>
    extends ColumnDefinition<State, Family, SqlType>
{
    /** A fresh array declaration over this element type (one dimension); nullability and defaults are declared on the array. */
    public array(): ArrayColumnDefinition<Fresh<readonly State["type"][]>>
    {
        return new ArrayColumnDefinition(this, {});
    }
}
