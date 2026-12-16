import { ArgvTokeniser, ArgvTokenKind, type ArgvToken } from "#voltis/modules/Console/Parsing/ArgvTokeniser";
import type {
    ParsedArgumentValue,
    SignatureParseOutcome,
} from "#voltis/modules/Console/Parsing/ParsedArgumentValues";
import {
    SignatureParseIssueKind,
    type SignatureParseIssue,
} from "#voltis/modules/Console/Parsing/SignatureParseIssue";
import {
    ArgumentKind,
    type OptionDefinition,
    type SignatureGrammarView,
} from "#voltis/modules/Console/Signature/SignatureDefinitions";

/**
 * Schema-driven argv parser: it already knows, from the command's
 * declared signature, exactly which options expect a value and which
 * are boolean flags, so all four valued forms parse without ambiguity —
 * `--queue redis`, `--queue=redis`, `-Q redis`, `-Q=redis`. The one
 * disallowed form is the smushed shortcut with no separator
 * (`-Qredis`), which reads poorly and is rejected with a precise issue.
 *
 * Problems are collected as issues rather than thrown: the kernel
 * renders them (exit code 2), or — when every issue is a missing
 * required argument — may open the auto-prompt window instead.
 */
export class SignatureArgvParser
{
    public static readonly displayName: string = "SignatureArgvParser";

    private readonly tokeniser = new ArgvTokeniser();

    public parse(signature: SignatureGrammarView, argumentVector: readonly string[]): SignatureParseOutcome
    {
        const tokens = this.tokeniser.tokenise(argumentVector);
        const issues: SignatureParseIssue[] = [];
        const values: Record<string, ParsedArgumentValue> = {};
        const positionalValues: string[] = [];
        const seenArrayOptionValues = new Map<string, string[]>();

        for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1)
        {
            const token = tokens[tokenIndex] as ArgvToken;

            if (token.kind === ArgvTokenKind.Positional)
            {
                positionalValues.push(token.raw);
                continue;
            }

            if (token.smushed)
            {
                issues.push({
                    kind: SignatureParseIssueKind.SmushedShortOption,
                    message:
                        `'${token.raw}' is not a valid option form — attach the value with '=' or a space ` +
                        `(e.g. '-${token.name}=value' or '-${token.name} value').`,
                    fieldName: null,
                });
                continue;
            }

            const optionDefinition = this.resolveOptionDefinition(signature, token);

            if (optionDefinition === null)
            {
                issues.push({
                    kind: SignatureParseIssueKind.UnknownOption,
                    message: `Unknown option '${token.raw}' for command '${signature.commandName}'.`,
                    fieldName: token.name,
                });
                continue;
            }

            if (optionDefinition.takesValue === false)
            {
                if (token.inlineValue !== null)
                {
                    issues.push({
                        kind: SignatureParseIssueKind.UnexpectedOptionValue,
                        message: `'--${optionDefinition.name}' is a flag and does not take a value.`,
                        fieldName: optionDefinition.name,
                    });
                    continue;
                }

                values[optionDefinition.name] = true;
                continue;
            }

            const consumed = this.consumeOptionValue(token, tokens, tokenIndex, optionDefinition, issues);

            if (consumed.value === null)
            {
                continue;
            }

            tokenIndex = consumed.nextTokenIndex;

            if (optionDefinition.array)
            {
                const collected = seenArrayOptionValues.get(optionDefinition.name) ?? [];
                collected.push(consumed.value);
                seenArrayOptionValues.set(optionDefinition.name, collected);
                continue;
            }

            values[optionDefinition.name] = consumed.value;
        }

        for (const [optionName, collectedValues] of seenArrayOptionValues)
        {
            values[optionName] = collectedValues;
        }

        this.fillOptionDefaults(signature, values, issues);
        this.assignPositionalArguments(signature, positionalValues, values, issues);

        return { values: values, issues: issues };
    }

    private resolveOptionDefinition(signature: SignatureGrammarView, token: ArgvToken): OptionDefinition | null
    {
        if (token.name === null)
        {
            return null;
        }

        if (token.kind === ArgvTokenKind.LongOption)
        {
            return signature.optionDefinitions.find((definition) => definition.name === token.name) ?? null;
        }

        return signature.optionDefinitions.find((definition) => definition.shortcut === token.name) ?? null;
    }

    private consumeOptionValue(
        token: ArgvToken,
        tokens: readonly ArgvToken[],
        tokenIndex: number,
        optionDefinition: OptionDefinition,
        issues: SignatureParseIssue[]
    ): { readonly value: string | null; readonly nextTokenIndex: number }
    {
        if (token.inlineValue !== null)
        {
            return { value: token.inlineValue, nextTokenIndex: tokenIndex };
        }

        const nextToken = tokens[tokenIndex + 1];

        // A value-expecting option followed by another option token is a
        // clear "expects a value" error, never a silent swallow of the
        // next flag as a literal string.
        if (nextToken === undefined || nextToken.kind !== ArgvTokenKind.Positional)
        {
            issues.push({
                kind: SignatureParseIssueKind.MissingOptionValue,
                message: `Option '${token.raw}' expects a value.`,
                fieldName: optionDefinition.name,
            });

            return { value: null, nextTokenIndex: tokenIndex };
        }

        return { value: nextToken.raw, nextTokenIndex: tokenIndex + 1 };
    }

    private fillOptionDefaults(
        signature: SignatureGrammarView,
        values: Record<string, ParsedArgumentValue>,
        issues: SignatureParseIssue[]
    ): void
    {
        for (const optionDefinition of signature.optionDefinitions)
        {
            if (values[optionDefinition.name] !== undefined)
            {
                continue;
            }

            if (optionDefinition.takesValue === false)
            {
                values[optionDefinition.name] = false;
                continue;
            }

            if (optionDefinition.array)
            {
                if (optionDefinition.required)
                {
                    issues.push({
                        kind: SignatureParseIssueKind.MissingRequiredOption,
                        message: `Option '--${optionDefinition.name}' is required at least once.`,
                        fieldName: optionDefinition.name,
                    });
                }

                values[optionDefinition.name] = [];
                continue;
            }

            if (optionDefinition.defaultValue !== null)
            {
                values[optionDefinition.name] = optionDefinition.defaultValue;
                continue;
            }

            if (optionDefinition.required)
            {
                issues.push({
                    kind: SignatureParseIssueKind.MissingRequiredOption,
                    message: `Option '--${optionDefinition.name}' is required.`,
                    fieldName: optionDefinition.name,
                });
                continue;
            }

            values[optionDefinition.name] = undefined;
        }
    }

    private assignPositionalArguments(
        signature: SignatureGrammarView,
        positionalValues: readonly string[],
        values: Record<string, ParsedArgumentValue>,
        issues: SignatureParseIssue[]
    ): void
    {
        let positionalIndex = 0;

        for (const argumentDefinition of signature.argumentDefinitions)
        {
            if (argumentDefinition.kind === ArgumentKind.Array)
            {
                const remaining = positionalValues.slice(positionalIndex);
                positionalIndex = positionalValues.length;

                if (remaining.length === 0 && argumentDefinition.required)
                {
                    issues.push({
                        kind: SignatureParseIssueKind.MissingRequiredArgument,
                        message: `Argument '${argumentDefinition.name}' requires at least one value.`,
                        fieldName: argumentDefinition.name,
                    });
                }

                values[argumentDefinition.name] = remaining;
                continue;
            }

            const positionalValue = positionalValues[positionalIndex];

            if (positionalValue !== undefined)
            {
                values[argumentDefinition.name] = positionalValue;
                positionalIndex += 1;
                continue;
            }

            if (argumentDefinition.defaultValue !== null)
            {
                values[argumentDefinition.name] = argumentDefinition.defaultValue;
                continue;
            }

            if (argumentDefinition.required)
            {
                issues.push({
                    kind: SignatureParseIssueKind.MissingRequiredArgument,
                    message: `Missing required argument '${argumentDefinition.name}'.`,
                    fieldName: argumentDefinition.name,
                });
                continue;
            }

            values[argumentDefinition.name] = undefined;
        }

        const unexpectedValues = positionalValues.slice(positionalIndex);

        for (const unexpectedValue of unexpectedValues)
        {
            issues.push({
                kind: SignatureParseIssueKind.UnexpectedArgument,
                message: `Unexpected argument '${unexpectedValue}' for command '${signature.commandName}'.`,
                fieldName: null,
            });
        }
    }
}
