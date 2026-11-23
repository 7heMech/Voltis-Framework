/**
 * Where a piece of trusted HTML came from, which decides where it can be
 * written:
 *
 * - `VouchedFor`: HTML the application or the framework vouches for,
 *   from `raw()` or one of the framework's helpers. It is written
 *   wherever a template's own markup could be.
 * - `Sanitised`: HTML a visitor wrote, cleaned by `sanitise()`. It was
 *   cleaned as HTML at a page's own level, so it is written only where a
 *   browser reads it by those rules, and never inside SVG or MathML.
 */
export const TrustedHtmlSource = {
    VouchedFor: "vouched-for",
    Sanitised: "sanitised",
} as const;

export type TrustedHtmlSource = typeof TrustedHtmlSource[keyof typeof TrustedHtmlSource];
