import type { SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";

/**
 * Structured help text for one command, derived entirely from its
 * signature grammar. Composition (this class) is plain strings and
 * rows; styling and layout belong to the IO-side renderers, so the
 * same content serves the styled `--help` view and plain error output.
 */
export type CommandHelpText = {
    readonly usageLine: string;
    readonly argumentRows: readonly (readonly [string, string])[];
    readonly optionRows: readonly (readonly [string, string])[];
};

export class SignatureUsageComposer
{
    public static readonly displayName: string = "SignatureUsageComposer";

    public composeUsageLine(signature: SignatureGrammarView): string
    {
        const segments: string[] = ["voltis", signature.commandName];

        for (const argumentDefinition of signature.argumentDefinitions)
        {
            const displayName = argumentDefinition.kind === ArgumentKind.Array
                ? `${argumentDefinition.name}...`
                : argumentDefinition.name;

            segments.push(argumentDefinition.required ? `<${displayName}>` : `[${displayName}]`);
        }

        if (signature.optionDefinitions.length > 0)
        {
            segments.push("[options]");
        }

        return segments.join(" ");
    }

    public composeCommandHelp(signature: SignatureGrammarView): CommandHelpText
    {
        return {
            usageLine: this.composeUsageLine(signature),
            argumentRows: signature.argumentDefinitions.map((argumentDefinition) => [
                argumentDefinition.kind === ArgumentKind.Array
                    ? `${argumentDefinition.name}...`
                    : argumentDefinition.name,
                this.describeWithDefault(
                    argumentDefinition.description,
                    argumentDefinition.defaultValue,
                    argumentDefinition.required
                ),
            ] as const),
            optionRows: signature.optionDefinitions.map((optionDefinition) => [
                this.composeOptionFlags(
                    optionDefinition.name,
                    optionDefinition.shortcut,
                    optionDefinition.takesValue
                ),
                this.describeWithDefault(
                    optionDefinition.description,
                    optionDefinition.defaultValue,
                    optionDefinition.required
                ),
            ] as const),
        };
    }

    private composeOptionFlags(name: string, shortcut: string | null, takesValue: boolean): string
    {
        const longForm = takesValue ? `--${name}=<value>` : `--${name}`;

        if (shortcut === null)
        {
            return `    ${longForm}`;
        }

        return `-${shortcut}, ${longForm}`;
    }

    private describeWithDefault(description: string | null, defaultValue: string | null, required: boolean): string
    {
        const parts: string[] = [];

        if (description !== null)
        {
            parts.push(description);
        }

        if (defaultValue !== null)
        {
            parts.push(`[default: ${defaultValue}]`);
        }
        else if (required)
        {
            parts.push("[required]");
        }

        return parts.join(" ");
    }
}
