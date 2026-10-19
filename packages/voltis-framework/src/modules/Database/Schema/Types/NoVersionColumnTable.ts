/**
 * The type-only mark a table declared without the `versionColumn`
 * option carries: its rows hold no version, so a repository over it has
 * none to hand out or check, and `versionOf()` / `expectVersion()` are
 * compile errors. The mark is the promise, and its absence the
 * permissive reading: a table type without it — one declared with the
 * option, or one whose type lost the mark to a hand-written
 * `TableReference<…>` annotation — compiles, and the call refuses at
 * runtime what its table cannot honour. No value carries it at runtime;
 * the definition's `versionColumn` is the runtime fact.
 */
export type NoVersionColumnTable = {
    readonly $noVersionColumn: true;
};
