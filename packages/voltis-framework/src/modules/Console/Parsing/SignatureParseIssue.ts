/** The closed set of ways argv can fail to satisfy a command signature. */
export const SignatureParseIssueKind = {
    MissingRequiredArgument: "missing-required-argument",
    UnexpectedArgument: "unexpected-argument",
    UnknownOption: "unknown-option",
    MissingOptionValue: "missing-option-value",
    MissingRequiredOption: "missing-required-option",
    SmushedShortOption: "smushed-short-option",
    UnexpectedOptionValue: "unexpected-option-value",
} as const;

export type SignatureParseIssueKind = (typeof SignatureParseIssueKind)[keyof typeof SignatureParseIssueKind];

/**
 * Describes a single parse problem the parser found in argv.
 *
 * Issues are collected, not thrown — the kernel decides what to do
 * with them: when every issue is a missing required argument it may
 * open the auto-prompt window; anything else renders and exits with
 * code 2 (`ExitCode.INVALID`).
 */
export type SignatureParseIssue = {
    readonly kind: SignatureParseIssueKind;
    /** Ready-to-print, names the offending field or token. */
    readonly message: string;
    /** The signature field the issue relates to, when one applies. */
    readonly fieldName: string | null;
};
