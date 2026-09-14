import type { ArrayColumn } from "@voltis/modules/Database/Query/Expressions/Columns/ArrayColumn";
import type { BinaryColumn } from "@voltis/modules/Database/Query/Expressions/Columns/BinaryColumn";
import type { BooleanColumn } from "@voltis/modules/Database/Query/Expressions/Columns/BooleanColumn";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { EncryptedColumn } from "@voltis/modules/Database/Query/Expressions/Columns/EncryptedColumn";
import type { EnumColumn } from "@voltis/modules/Database/Query/Expressions/Columns/EnumColumn";
import type { JsonColumn } from "@voltis/modules/Database/Query/Expressions/Columns/JsonColumn";
import type { JsonLeafColumn } from "@voltis/modules/Database/Query/Expressions/Columns/JsonLeafColumn";
import type { NumericColumn } from "@voltis/modules/Database/Query/Expressions/Columns/NumericColumn";
import type { OpaqueColumn } from "@voltis/modules/Database/Query/Expressions/Columns/OpaqueColumn";
import type { TemporalColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TemporalColumn";
import type { TextColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TextColumn";
import type { TsVectorColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TsVectorColumn";
import type { VectorColumn } from "@voltis/modules/Database/Query/Expressions/Columns/VectorColumn";

/** The runtime union of every column class — what a table reference or a named query holds and the factory returns. */
export type ColumnExpression =
    | NumericColumn<string, string, ColumnState, string>
    | TextColumn<string, string, ColumnState, string>
    | EnumColumn<string, string, ColumnState, string>
    | BooleanColumn<string, string, ColumnState, string>
    | TemporalColumn<string, string, ColumnState, string>
    | JsonColumn<string, string, ColumnState, string>
    | JsonLeafColumn<string, string, ColumnState, string>
    | BinaryColumn<string, string, ColumnState, string>
    | ArrayColumn<string, string, ColumnState, string>
    | VectorColumn<string, string, ColumnState, string>
    | TsVectorColumn<string, string, ColumnState, string>
    | OpaqueColumn<string, string, ColumnState, string>
    | EncryptedColumn<string, string, ColumnState, string>;
