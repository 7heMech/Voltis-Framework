import type { SignatureParseIssue } from "@voltis/modules/Console/Parsing/SignatureParseIssue";

/**
 * The flat result of parsing argv against a command signature: field
 * name → wire-level value. Single arguments and valued options are
 * strings (or `undefined` when an optional option was omitted), array
 * fields are string arrays, flags are booleans. Typed access on top of
 * this record is `Input`'s job; typed *validation and coercion* is
 * `CommandValidation`'s.
 */
export type ParsedArgumentValue = string | readonly string[] | boolean | undefined;

export type ParsedArgumentValues = Readonly<Record<string, ParsedArgumentValue>>;

export type SignatureParseOutcome = {
    readonly values: ParsedArgumentValues;
    readonly issues: readonly SignatureParseIssue[];
};
