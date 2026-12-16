import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import type { SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { ArgvSchemaCoercer } from "#voltis/modules/Console/Validation/ArgvSchemaCoercer";
import type { CommandValidation } from "#voltis/modules/Console/Validation/CommandValidation";

export type MissingInputCollectionOptions = {
    /** Names of the missing required arguments, in signature order. */
    readonly missingArgumentNames: readonly string[];
    readonly grammar: SignatureGrammarView;
    /** Per-field question overrides declared on the command class. */
    readonly promptText: Readonly<Record<string, string>>;
    /** The values already parsed from argv, for cross-field rules during inline validation. */
    readonly providedValues: Readonly<Record<string, unknown>>;
    /** The command's declared validation, when it has one — enables inline re-asking. */
    readonly validation: CommandValidation | null;
    readonly io: ConsoleIo;
};

/**
 * Collects answers for missing required arguments interactively —
 * the UX half of opt-in auto-prompt. Question text resolves in
 * priority order: the command's `promptText` override, the argument's
 * declared description, then a plain "What is the <name>?" fallback.
 *
 * When the command declares a `CommandValidation`, each answer is
 * checked inline against the schema (errors filtered to the answered
 * field) and re-asked on failure — a bad interactive answer is caught
 * at the prompt instead of failing the whole run afterwards. Inline
 * checking is UX sugar only: the authoritative validation still runs
 * before `handle()`, and any hiccup in the inline pass simply accepts
 * the answer and defers to that authoritative run.
 *
 * Only ever invoked when `MissingInputResolver` has already confirmed
 * the run is interactive; cancellation propagates as
 * `PromptCancelledError` through the ordinary prompt path.
 */
export class MissingInputPrompter
{
    public static readonly displayName: string = "MissingInputPrompter";

    public async collect(options: MissingInputCollectionOptions): Promise<Readonly<Record<string, string>>>
    {
        // Null-prototype answers + own-key promptText reads mirror the
        // coercer's prototype-safety contract: argument names flow in as
        // record keys, and the signature builder's field-name rejection
        // is backed up here so even a hand-built grammar with a
        // prototype-member name can neither drop an answer into an
        // inherited setter nor pull `Object.prototype` state as a
        // question.
        const answers: Record<string, string> = Object.create(null);

        for (const argumentName of options.missingArgumentNames)
        {
            const argumentDefinition = options.grammar.argumentDefinitions.find(
                (definition) => definition.name === argumentName
            );

            const promptTextOverride = Object.hasOwn(options.promptText, argumentName)
                ? options.promptText[argumentName]
                : undefined;

            const question = promptTextOverride
                ?? argumentDefinition?.description
                ?? `What is the ${argumentName}?`;

            answers[argumentName] = await this.askUntilValid(question, argumentName, answers, options);
        }

        return answers;
    }

    private async askUntilValid(
        question: string,
        argumentName: string,
        answersSoFar: Readonly<Record<string, string>>,
        options: MissingInputCollectionOptions
    ): Promise<string>
    {
        // The re-ask loop is unbounded by design: the exit paths are a
        // valid answer or Ctrl+C (PromptCancelledError → exit 130).
        while (true)
        {
            const answer = await options.io.ask(question);

            if (options.validation === null)
            {
                return answer;
            }

            const fieldErrors = await this.findInlineFieldErrors(
                options.validation,
                { ...options.providedValues, ...answersSoFar, [argumentName]: answer },
                argumentName
            );

            if (fieldErrors.length === 0)
            {
                return answer;
            }

            options.io.error(fieldErrors[0] as string);
        }
    }

    /**
     * Runs the full schema over the merged values and filters the
     * failures to the answered field only — other fields may still be
     * legitimately missing mid-collection. Defensive by contract: any
     * error in the inline pass accepts the answer and defers to the
     * authoritative pre-handle validation.
     */
    private async findInlineFieldErrors(
        validation: CommandValidation,
        mergedValues: Readonly<Record<string, unknown>>,
        argumentName: string
    ): Promise<readonly string[]>
    {
        try
        {
            const schema = validation.resolveSchema();
            const coercedValues = ArgvSchemaCoercer.coerce(mergedValues, schema);
            const preparedValues = await validation.prepare(coercedValues);
            const result = await schema.validateWithoutThrow(preparedValues);

            if (result.success)
            {
                return [];
            }

            const allErrors: Readonly<Record<string, string[]>> = result.errors.all();

            return Object.entries(allErrors)
                .filter(([fieldPath]) => fieldPath === argumentName || fieldPath.startsWith(`${argumentName}.`))
                .flatMap(([, messages]) => messages);
        }
        catch
        {
            return [];
        }
    }
}
