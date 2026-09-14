/**
 * The type-level twin of the encrypted family's runtime refusals. The
 * family phantom cannot exclude an encrypted expression from a
 * position — the base `Expression` declares `$family` as the whole
 * union so a subclass can narrow it, and an `Exclude` there would
 * reject every family-agnostic expression too — so ciphertext carries
 * a MARK instead, and a position that cannot take ciphertext
 * intersects `NoCiphertext`: a marked expression fails to assign, an
 * unmarked one passes untouched. `EncryptedColumn` declares the mark;
 * `single()` adds it when the one selected column is encrypted. The
 * runtime keeps its own refusals beside this — the doubled-refusal
 * rule, as everywhere on the encrypted family.
 */
export type CiphertextMark = {
    readonly $ciphertext: true;
};

/** What every ciphertext-refusing expression position intersects: a comparand, a single-column subquery (`in(single(…))`), a write value. An `in()` LIST holds values, never expressions, so it needs no mark. */
export type NoCiphertext = {
    readonly $ciphertext?: never;
};
