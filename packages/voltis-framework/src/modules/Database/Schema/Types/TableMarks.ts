import type { DeclaredPrimaryKeyTable } from "#voltis/modules/Database/Schema/Types/DeclaredPrimaryKeyTable";
import type { NoSoftDeletesTable } from "#voltis/modules/Database/Schema/Types/NoSoftDeletesTable";
import type { NoTimestampsTable } from "#voltis/modules/Database/Schema/Types/NoTimestampsTable";
import type { NoVersionColumnTable } from "#voltis/modules/Database/Schema/Types/NoVersionColumnTable";

/**
 * The type-only marks `table()` gives a table for each option it was
 * declared without: `softDeletes`, `timestamps` and `versionColumn`.
 * Each type parameter is the option's type as `table()` inferred it,
 * so `undefined` means the option was left out. A declared option leaves
 * its mark off, which `unknown` keeps out of the intersection. The
 * `primaryKey` option works the other way: declared, it marks the table
 * with its key's names (`DeclaredPrimaryKeyTable`), and left out, it
 * leaves the key to the columns' `.primaryKey()` flags.
 */
export type TableMarks<SoftDeleteSetting, TimestampsSetting, VersionSetting, PrimaryKeySetting = undefined> =
    & (SoftDeleteSetting extends undefined ? NoSoftDeletesTable : unknown)
    & (TimestampsSetting extends undefined ? NoTimestampsTable : unknown)
    & (VersionSetting extends undefined ? NoVersionColumnTable : unknown)
    & (PrimaryKeySetting extends readonly (infer KeyName extends string)[] ? DeclaredPrimaryKeyTable<KeyName> : unknown);

/** The marks `alias()` keeps: every one its source table carries. */
export type KeptTableMarks<SourceTable> =
    & (SourceTable extends NoSoftDeletesTable ? NoSoftDeletesTable : unknown)
    & (SourceTable extends NoTimestampsTable ? NoTimestampsTable : unknown)
    & (SourceTable extends NoVersionColumnTable ? NoVersionColumnTable : unknown)
    & (SourceTable extends DeclaredPrimaryKeyTable<infer KeyName> ? DeclaredPrimaryKeyTable<KeyName> : unknown);
