/**
 * The type-only mark a table declared with the `primaryKey` option
 * carries: the property names of its key's columns, so the types see a
 * key declared that way as they see one flagged with `.primaryKey()` on
 * its column. A table type without it — one declared with `.primaryKey()`
 * on its columns, or one whose type lost the mark to a hand-written
 * `TableReference<…>` annotation — reads its key from the columns'
 * flags. No value carries it at runtime; the definition's `primaryKey`
 * is the runtime fact.
 */
export type DeclaredPrimaryKeyTable<KeyName extends string> = {
    readonly $declaredPrimaryKey: KeyName;
};
