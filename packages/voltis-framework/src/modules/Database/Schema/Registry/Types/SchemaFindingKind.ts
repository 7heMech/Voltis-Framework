/**
 * What a schema validation finding reports.
 *
 *   ImportFailed             — the file threw while importing: a
 *                              declaration-time refusal, or any other
 *                              error at module scope.
 *   ImportNeedsApplication   — the file, or something it imports, read
 *                              config, env or a facade at module scope;
 *                              the command runs bootless.
 *   OutsideRoot              — the file's real path escapes the app root
 *                              (a symlink out of the tree); not imported.
 *   ForeignCopy              — the file exported a table reference built
 *                              by a second copy of the framework.
 *   DuplicateTable           — one table identity declared in more than
 *                              one place.
 *   ReferenceUnresolvable    — a foreign key's target thunk threw, or
 *                              returned something that is not a column.
 *   ReferenceTargetUnknown   — no scanned table matches the target.
 *   ReferenceTargetAmbiguous — several scanned tables carry the target's
 *                              name and none owns the column object.
 *   ReferenceColumnUnknown   — the target table declares no such column.
 *   ReferenceNotKey          — the target columns are neither the
 *                              table's primary key nor a unique
 *                              constraint.
 *   EnumConflict             — one enum type name declared with two
 *                              different value lists.
 */
export const SchemaFindingKind = {
    ImportFailed: "import-failed",
    ImportNeedsApplication: "import-needs-application",
    OutsideRoot: "outside-root",
    ForeignCopy: "foreign-copy",
    DuplicateTable: "duplicate-table",
    ReferenceUnresolvable: "reference-unresolvable",
    ReferenceTargetUnknown: "reference-target-unknown",
    ReferenceTargetAmbiguous: "reference-target-ambiguous",
    ReferenceColumnUnknown: "reference-column-unknown",
    ReferenceNotKey: "reference-not-key",
    EnumConflict: "enum-conflict",
} as const;

export type SchemaFindingKind = typeof SchemaFindingKind[keyof typeof SchemaFindingKind];
