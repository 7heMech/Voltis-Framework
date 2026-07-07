import { NonInteractivePromptError } from "@voltis/modules/Console/Errors/NonInteractivePromptError";
import { PromptCancelledError } from "@voltis/modules/Console/Errors/PromptCancelledError";
import { OptionalLibraryImporter } from "@voltis/modules/Console/Io/OptionalLibraryImporter";

export type AskOptions = {
    readonly default?: string;
    /** Returns an error message to re-ask with, or `null` when the value is acceptable. */
    readonly validate?: (value: string) => string | null;
};

export type ConfirmOptions = {
    readonly default?: boolean;
};

export type ChoiceOption = {
    readonly value: string;
    readonly label?: string;
    readonly hint?: string;
};

export type SingleChoiceConfig = {
    readonly multiple?: false;
    readonly default?: string;
};

export type MultipleChoiceConfig = {
    readonly multiple: true;
    readonly default?: readonly string[];
};

type ClackModule = typeof import("@clack/prompts");

/**
 * The interactive-prompt seam wrapping `@clack/prompts`. Every prompt
 * shares three guarantees:
 *
 * - **Lazy library**: clack loads via dynamic `import()` on first use,
 *   so it never reaches the HTTP production bundle. An import failure
 *   behaves exactly like a non-interactive run.
 * - **Non-interactive safety**: with interactivity off, a prompt with
 *   a default returns it silently, `confirm` falls back to `false`,
 *   and anything else throws `NonInteractivePromptError` — a CI pipe
 *   never hangs on stdin.
 * - **One cancellation path**: clack's cancel sentinel is funnelled
 *   into `PromptCancelledError` on every prompt, so Ctrl+C can never
 *   leak a library symbol or an unhandled rejection.
 */
export class ConsolePrompter
{
    public static readonly displayName: string = "ConsolePrompter";

    private readonly interactive: boolean;
    private readonly writeWarning: (message: string) => void;
    private readonly importLibrary: () => Promise<ClackModule>;
    private clackModulePromise: Promise<ClackModule | null> | null = null;

    public constructor(
        interactive: boolean,
        writeWarning: (message: string) => void,
        // The literal specifier stays here so the bundler's static
        // analysis (and --external marking) sees it; tests inject a
        // failing importer through this seam.
        importLibrary: () => Promise<ClackModule> = () => import("@clack/prompts")
    )
    {
        this.interactive = interactive;
        this.writeWarning = writeWarning;
        this.importLibrary = importLibrary;
    }

    public async ask(question: string, options?: AskOptions): Promise<string>
    {
        const clackModule = await this.resolveClackForPrompt();

        if (clackModule === null)
        {
            return this.fallbackToDefault(question, options?.default);
        }

        const validate = this.adaptValidate(options?.validate);

        const answer = await clackModule.text({
            message: question,
            ...(options?.default === undefined ? {} : { defaultValue: options.default, placeholder: options.default }),
            ...(validate === undefined ? {} : { validate: validate }),
        });

        return this.unwrapCancellable(clackModule, answer);
    }

    public async secret(question: string): Promise<string>
    {
        const clackModule = await this.resolveClackForPrompt();

        if (clackModule === null)
        {
            throw new NonInteractivePromptError(question);
        }

        const answer = await clackModule.password({ message: question });

        return this.unwrapCancellable(clackModule, answer);
    }

    public async confirm(question: string, options?: ConfirmOptions): Promise<boolean>
    {
        const clackModule = await this.resolveClackForPrompt();

        if (clackModule === null)
        {
            return options?.default ?? false;
        }

        const answer = await clackModule.confirm({
            message: question,
            initialValue: options?.default ?? false,
        });

        return this.unwrapCancellable(clackModule, answer);
    }

    public async suggest(question: string, suggestions: readonly string[], options?: AskOptions): Promise<string>
    {
        const clackModule = await this.resolveClackForPrompt();

        if (clackModule === null)
        {
            return this.fallbackToDefault(question, options?.default);
        }

        const answer = await clackModule.autocomplete({
            message: question,
            options: suggestions.map((suggestion) => ({ value: suggestion, label: suggestion })),
        });

        return this.unwrapCancellable(clackModule, answer);
    }

    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config?: SingleChoiceConfig
    ): Promise<string>;
    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config: MultipleChoiceConfig
    ): Promise<readonly string[]>;
    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config?: SingleChoiceConfig | MultipleChoiceConfig
    ): Promise<string | readonly string[]>
    {
        const normalisedOptions = options.map((option) =>
            typeof option === "string" ? { value: option, label: option } : option
        );

        const clackModule = await this.resolveClackForPrompt();

        if (config?.multiple === true)
        {
            if (clackModule === null)
            {
                if (config.default !== undefined)
                {
                    return config.default;
                }

                throw new NonInteractivePromptError(question);
            }

            const answers = await clackModule.multiselect({
                message: question,
                options: normalisedOptions,
                ...(config.default === undefined ? {} : { initialValues: [...config.default] }),
            });

            return this.unwrapCancellable(clackModule, answers);
        }

        if (clackModule === null)
        {
            return this.fallbackToDefault(question, config?.default);
        }

        const answer = await clackModule.select<string>({
            message: question,
            options: normalisedOptions,
            ...(config?.default === undefined ? {} : { initialValue: config.default }),
        });

        return this.unwrapCancellable(clackModule, answer);
    }

    /**
     * Resolves the clack module only when prompting is actually
     * possible: non-interactive runs and import failures both resolve
     * to `null`, which every prompt treats as "answer from defaults or
     * fail loud".
     */
    private async resolveClackForPrompt(): Promise<ClackModule | null>
    {
        if (this.interactive === false)
        {
            return null;
        }

        if (this.clackModulePromise === null)
        {
            this.clackModulePromise = OptionalLibraryImporter.import(
                "@clack/prompts",
                this.importLibrary,
                this.writeWarning
            );
        }

        return this.clackModulePromise;
    }

    private fallbackToDefault(question: string, defaultValue: string | undefined): string
    {
        if (defaultValue !== undefined)
        {
            return defaultValue;
        }

        throw new NonInteractivePromptError(question);
    }

    private unwrapCancellable<AnswerType>(clackModule: ClackModule, answer: AnswerType | symbol): AnswerType
    {
        if (clackModule.isCancel(answer))
        {
            throw new PromptCancelledError();
        }

        return answer as AnswerType;
    }

    private adaptValidate(
        validate: ((value: string) => string | null) | undefined
    ): ((value: string | undefined) => string | undefined) | undefined
    {
        if (validate === undefined)
        {
            return undefined;
        }

        return (value: string | undefined): string | undefined => {
            const message = validate(value ?? "");

            return message === null ? undefined : message;
        };
    }
}
