import { MissingInputPrompter } from "@voltis/modules/Console/AutoPrompt/MissingInputPrompter";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type {
    ParsedArgumentValue,
    SignatureParseOutcome,
} from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { SignatureParseIssueKind } from "@voltis/modules/Console/Parsing/SignatureParseIssue";
import { ArgumentKind } from "@voltis/modules/Console/Signature/SignatureDefinitions";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";

/**
 * The auto-prompt pipeline slot: decides whether a failed parse may be
 * repaired interactively, and overlays the collected answers onto the
 * parsed values.
 *
 * The window is deliberately narrow (explicit over implicit):
 *
 * - EVERY issue must be a missing required argument (never options,
 *   never grammar errors);
 * - the command must opt in via `static promptForMissingInput = true`;
 * - the run must be interactive (`--no-interaction`, `--quiet`, and
 *   non-TTY streams all hard-disable it — a CI pipe never hangs).
 *
 * Prompting is UX sugar, not enforcement: the command's declared
 * validation still runs afterwards exactly as if the values had been
 * passed on the command line.
 */
export class MissingInputResolver
{
    public static readonly displayName: string = "MissingInputResolver";

    private readonly missingInputPrompter = new MissingInputPrompter();

    public shouldPrompt(
        parseOutcome: SignatureParseOutcome,
        commandClass: CommandClass,
        io: ConsoleIo
    ): boolean
    {
        return parseOutcome.issues.length > 0
            && parseOutcome.issues.every(
                (issue) => issue.kind === SignatureParseIssueKind.MissingRequiredArgument
            )
            && commandClass.promptForMissingInput === true
            && io.interactive;
    }

    public async resolve(
        parseOutcome: SignatureParseOutcome,
        commandClass: CommandClass,
        io: ConsoleIo
    ): Promise<SignatureParseOutcome>
    {
        const missingArgumentNames = parseOutcome.issues
            .map((issue) => issue.fieldName)
            .filter((fieldName): fieldName is string => fieldName !== null);

        const validationClass = commandClass.validation ?? null;

        const answers = await this.missingInputPrompter.collect({
            missingArgumentNames: missingArgumentNames,
            grammar: commandClass.signature,
            promptText: commandClass.promptText ?? {},
            providedValues: parseOutcome.values,
            validation: validationClass === null ? null : new validationClass(),
            io: io,
        });

        // Null-prototype container, matching the prompter's answers
        // record: argument names are assigned as keys, so a
        // prototype-member name from a hand-built grammar must land as
        // inert own data rather than hitting an inherited setter.
        const overlaidValues: Record<string, ParsedArgumentValue> = Object.assign(
            Object.create(null),
            parseOutcome.values
        );

        for (const argumentName of missingArgumentNames)
        {
            const answer = answers[argumentName];

            if (answer === undefined)
            {
                continue;
            }

            const argumentDefinition = commandClass.signature.argumentDefinitions.find(
                (definition) => definition.name === argumentName
            );

            overlaidValues[argumentName] = argumentDefinition?.kind === ArgumentKind.Array
                ? [answer]
                : answer;
        }

        return { values: overlaidValues, issues: [] };
    }
}
