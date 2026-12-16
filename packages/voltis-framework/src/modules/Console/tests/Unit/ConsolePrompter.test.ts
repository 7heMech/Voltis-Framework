import { describe, expect, test } from "bun:test";

import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";
import { NonInteractivePromptError } from "#voltis/modules/Console/Errors/NonInteractivePromptError";
import { PromptCancelledError } from "#voltis/modules/Console/Errors/PromptCancelledError";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { ConsolePrompter, type ChoiceOption } from "#voltis/modules/Console/Prompts/ConsolePrompter";

/** Broken-library warnings are exercised in LazyLibraryDegradation.test.ts — these tests discard them. */
const discardWarning = (_message: string): void => {};

/**
 * ConsolePrompter coverage: non-interactive semantics for every prompt
 * kind, the lazy-clack degradation path, delegation to the clack
 * module, and the single cancellation funnel into PromptCancelledError.
 *
 * The interactive tests never touch a TTY: `clackModulePromise` is the
 * lazy-import cache the class consults before importing, so pre-seeding
 * it with a fake module (or with `null`, the exact value a failed
 * import resolves to) drives the full public prompt path against a
 * scripted stand-in.
 */
const CANCEL_SENTINEL = Symbol("fake-clack-cancel");

type RecordedClackCall = {
    readonly method: string;
    readonly config: Record<string, unknown>;
};

type FakeClackHarness = {
    readonly prompter: ConsolePrompter;
    readonly calls: RecordedClackCall[];
    readonly isCancelInputs: unknown[];
};

type ClackCacheSeam = {
    clackModulePromise: Promise<unknown> | null;
};

function readClackCache(prompter: ConsolePrompter): Promise<unknown> | null
{
    return (prompter as unknown as ClackCacheSeam).clackModulePromise;
}

function primeClackCache(prompter: ConsolePrompter, resolvedModule: unknown): void
{
    (prompter as unknown as ClackCacheSeam).clackModulePromise = Promise.resolve(resolvedModule);
}

function createInteractivePrompter(scriptedAnswers: readonly unknown[]): FakeClackHarness
{
    const calls: RecordedClackCall[] = [];
    const isCancelInputs: unknown[] = [];
    const remainingAnswers = [...scriptedAnswers];

    const nextAnswer = (method: string, config: Record<string, unknown>): Promise<unknown> =>
    {
        calls.push({ method: method, config: config });

        if (remainingAnswers.length === 0)
        {
            throw new Error(`Fake clack script exhausted at '${method}'.`);
        }

        return Promise.resolve(remainingAnswers.shift());
    };

    const fakeClackModule = {
        text: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("text", config);
        },
        password: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("password", config);
        },
        confirm: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("confirm", config);
        },
        autocomplete: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("autocomplete", config);
        },
        select: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("select", config);
        },
        multiselect: function (config: Record<string, unknown>): Promise<unknown>
        {
            return nextAnswer("multiselect", config);
        },
        isCancel: function (value: unknown): boolean
        {
            isCancelInputs.push(value);

            return value === CANCEL_SENTINEL;
        },
    };

    const prompter = new ConsolePrompter(true, discardWarning);
    primeClackCache(prompter, fakeClackModule);

    return { prompter: prompter, calls: calls, isCancelInputs: isCancelInputs };
}

async function captureRejection(run: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await run();
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the prompt to reject, but it resolved.");
}

function createNonTtyStreams(): ConsoleIoStreams
{
    const silentStream = {
        isTTY: false,
        write: function (): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return { stdout: silentStream, stderr: silentStream };
}

describe("ConsolePrompter", () => {
    describe("non-interactive prompts with a declared default answer silently", () => {
        test("ask returns the default without ever touching the clack import cache", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const answer = await prompter.ask("Deploy target?", { default: "production" });

            expect(answer).toBe("production");
            // The cache slot is only assigned when an import is attempted —
            // null afterwards pins that no clack import was even started.
            expect(readClackCache(prompter)).toBeNull();
        });

        test("an empty-string default is a declared default, not an absence — ask returns it", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const answer = await prompter.ask("Optional suffix?", { default: "" });

            expect(answer).toBe("");
        });

        test("suggest returns the default and never consults the suggestion list", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const answer = await prompter.suggest("Which region?", ["eu-west", "us-east"], { default: "eu-west" });

            expect(answer).toBe("eu-west");
            expect(readClackCache(prompter)).toBeNull();
        });

        test("choice returns the declared default value", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const answer = await prompter.choice("Which queue?", ["default", "priority"], { default: "priority" });

            expect(answer).toBe("priority");
        });

        test("a multiple choice returns the declared default selection — even an empty one", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const populated = await prompter.choice("Which features?", ["a", "b", "c"], {
                multiple: true,
                default: ["a", "c"],
            });
            const empty = await prompter.choice("Which features?", ["a", "b", "c"], {
                multiple: true,
                default: [],
            });

            expect(populated).toEqual(["a", "c"]);
            expect(empty).toEqual([]);
        });

        test("confirm honours its default and falls back to false without one — it never throws", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            expect(await prompter.confirm("Overwrite?", { default: true })).toBe(true);
            expect(await prompter.confirm("Overwrite?", { default: false })).toBe(false);
            expect(await prompter.confirm("Overwrite?")).toBe(false);
        });
    });

    describe("non-interactive prompts without a fallback fail loud with NonInteractivePromptError", () => {
        test("ask without a default names the question and the remediation in the error", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const error = await captureRejection(() => prompter.ask("Deploy target?"));

            expect(error).toBeInstanceOf(NonInteractivePromptError);
            expect(error).toBeInstanceOf(ConsoleError);
            expect((error as NonInteractivePromptError).code).toBe("non-interactive-prompt");
            expect((error as Error).message).toContain("Cannot prompt for 'Deploy target?'");
            expect((error as Error).message).toContain("remove --no-interaction");
        });

        test("secret always throws — a secret has no default channel", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const error = await captureRejection(() => prompter.secret("Signing key?"));

            expect(error).toBeInstanceOf(NonInteractivePromptError);
            expect((error as Error).message).toContain("Cannot prompt for 'Signing key?'");
        });

        test("suggest without a default throws", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const error = await captureRejection(() => prompter.suggest("Which region?", ["eu-west"]));

            expect(error).toBeInstanceOf(NonInteractivePromptError);
            expect((error as Error).message).toContain("Cannot prompt for 'Which region?'");
        });

        test("choice without a default throws — single and multiple alike", async () => {
            const prompter = new ConsolePrompter(false, discardWarning);

            const singleError = await captureRejection(() => prompter.choice("Which queue?", ["default"]));
            const multipleError = await captureRejection(() =>
                prompter.choice("Which features?", ["a", "b"], { multiple: true })
            );

            expect(singleError).toBeInstanceOf(NonInteractivePromptError);
            expect((singleError as Error).message).toContain("Cannot prompt for 'Which queue?'");
            expect(multipleError).toBeInstanceOf(NonInteractivePromptError);
            expect((multipleError as Error).message).toContain("Cannot prompt for 'Which features?'");
        });
    });

    describe("a failed clack import degrades to exactly non-interactive semantics", () => {
        // A failed dynamic import resolves the cache to `null` — the same
        // value pre-seeded here — so an externalised bundle answers from
        // defaults instead of crashing.
        test("with a default the prompt answers silently", async () => {
            const prompter = new ConsolePrompter(true, discardWarning);
            primeClackCache(prompter, null);

            const answer = await prompter.ask("Deploy target?", { default: "production" });

            expect(answer).toBe("production");
        });

        test("without a default it fails loud with NonInteractivePromptError", async () => {
            const prompter = new ConsolePrompter(true, discardWarning);
            primeClackCache(prompter, null);

            const askError = await captureRejection(() => prompter.ask("Deploy target?"));
            const secretError = await captureRejection(() => prompter.secret("Signing key?"));

            expect(askError).toBeInstanceOf(NonInteractivePromptError);
            expect(secretError).toBeInstanceOf(NonInteractivePromptError);
        });
    });

    describe("interactive prompts delegate to the clack module", () => {
        test("ask forwards the question, default value, and placeholder, and returns the raw answer", async () => {
            const harness = createInteractivePrompter(["typed-answer"]);

            const answer = await harness.prompter.ask("Deploy target?", { default: "production" });

            expect(answer).toBe("typed-answer");
            expect(harness.calls).toHaveLength(1);

            const call = harness.calls[0] as RecordedClackCall;
            expect(call.method).toBe("text");
            expect(call.config["message"]).toBe("Deploy target?");
            expect(call.config["defaultValue"]).toBe("production");
            expect(call.config["placeholder"]).toBe("production");
        });

        test("ask without a default omits the defaultValue and placeholder keys entirely", async () => {
            const harness = createInteractivePrompter(["typed-answer"]);

            await harness.prompter.ask("Deploy target?");

            const call = harness.calls[0] as RecordedClackCall;
            expect("defaultValue" in call.config).toBe(false);
            expect("placeholder" in call.config).toBe(false);
            expect("validate" in call.config).toBe(false);
        });

        test("the validate adapter bridges the null-or-message option to clack's undefined-or-message contract", async () => {
            const validateInputs: string[] = [];
            const harness = createInteractivePrompter(["fine"]);

            await harness.prompter.ask("Deploy target?", {
                validate: (value) =>
                {
                    validateInputs.push(value);

                    return value === "bad" ? "That value is bad." : null;
                },
            });

            const adapted = (harness.calls[0] as RecordedClackCall).config["validate"] as (
                value: string | undefined
            ) => string | undefined;

            expect(adapted("bad")).toBe("That value is bad.");
            expect(adapted("good")).toBeUndefined();
            adapted(undefined);

            // Clack may hand the validator undefined — the adapter must
            // normalise it to "" before the userland callback sees it.
            expect(validateInputs).toEqual(["bad", "good", ""]);
        });

        test("secret routes to the password prompt", async () => {
            const harness = createInteractivePrompter(["hunter2"]);

            const answer = await harness.prompter.secret("Signing key?");

            expect(answer).toBe("hunter2");
            const call = harness.calls[0] as RecordedClackCall;
            expect(call.method).toBe("password");
            expect(call.config["message"]).toBe("Signing key?");
        });

        test("confirm passes the default as initialValue (false when omitted) and returns the boolean answer", async () => {
            const withDefault = createInteractivePrompter([false]);
            const withoutDefault = createInteractivePrompter([true]);

            const declined = await withDefault.prompter.confirm("Overwrite?", { default: true });
            const accepted = await withoutDefault.prompter.confirm("Overwrite?");

            expect(declined).toBe(false);
            expect((withDefault.calls[0] as RecordedClackCall).config["initialValue"]).toBe(true);
            expect(accepted).toBe(true);
            expect((withoutDefault.calls[0] as RecordedClackCall).config["initialValue"]).toBe(false);
        });

        test("suggest maps every suggestion to a value/label pair for the autocomplete prompt", async () => {
            const harness = createInteractivePrompter(["eu-west"]);

            const answer = await harness.prompter.suggest("Which region?", ["eu-west", "us-east"]);

            expect(answer).toBe("eu-west");
            const call = harness.calls[0] as RecordedClackCall;
            expect(call.method).toBe("autocomplete");
            expect(call.config["options"]).toEqual([
                { value: "eu-west", label: "eu-west" },
                { value: "us-east", label: "us-east" },
            ]);
        });

        test("choice normalises string options, passes ChoiceOption objects through untouched, and seeds the default", async () => {
            const harness = createInteractivePrompter(["b"]);
            const richOption: ChoiceOption = { value: "b", label: "Bee", hint: "the letter" };

            const answer = await harness.prompter.choice("Pick one", ["a", richOption], { default: "b" });

            expect(answer).toBe("b");
            const call = harness.calls[0] as RecordedClackCall;
            expect(call.method).toBe("select");
            expect(call.config["initialValue"]).toBe("b");

            const passedOptions = call.config["options"] as readonly unknown[];
            expect(passedOptions[0]).toEqual({ value: "a", label: "a" });
            expect(passedOptions[1]).toBe(richOption);
        });

        test("a multiple choice routes to multiselect with a defensive copy of the default selection", async () => {
            const harness = createInteractivePrompter([["a", "c"]]);
            const defaults: readonly string[] = ["a"];

            const answer = await harness.prompter.choice("Which features?", ["a", "b", "c"], {
                multiple: true,
                default: defaults,
            });

            expect(answer).toEqual(["a", "c"]);
            const call = harness.calls[0] as RecordedClackCall;
            expect(call.method).toBe("multiselect");
            expect(call.config["initialValues"]).toEqual(["a"]);
            expect(call.config["initialValues"]).not.toBe(defaults);
        });

        test("a non-cancel answer is checked against isCancel with the exact raw value", async () => {
            const harness = createInteractivePrompter(["plain-answer"]);

            await harness.prompter.ask("Deploy target?");

            expect(harness.isCancelInputs).toEqual(["plain-answer"]);
        });
    });

    describe("cancellation funnels into PromptCancelledError on every prompt kind", () => {
        test("ask, secret, confirm, suggest, choice, and multiple choice all map the cancel sentinel", async () => {
            const cancellablePromptRuns: readonly {
                readonly kind: string;
                readonly run: (prompter: ConsolePrompter) => Promise<unknown>;
            }[] = [
                { kind: "ask", run: (prompter) => prompter.ask("q") },
                { kind: "secret", run: (prompter) => prompter.secret("q") },
                { kind: "confirm", run: (prompter) => prompter.confirm("q") },
                { kind: "suggest", run: (prompter) => prompter.suggest("q", ["a"]) },
                { kind: "choice", run: (prompter) => prompter.choice("q", ["a"]) },
                { kind: "multiple choice", run: (prompter) => prompter.choice("q", ["a"], { multiple: true }) },
            ];

            for (const cancellable of cancellablePromptRuns)
            {
                const harness = createInteractivePrompter([CANCEL_SENTINEL]);
                const error = await captureRejection(() => cancellable.run(harness.prompter));

                if (!(error instanceof PromptCancelledError))
                {
                    throw new Error(`Expected '${cancellable.kind}' to throw PromptCancelledError.`);
                }
            }
        });

        test("PromptCancelledError carries exit code 130 and the stable prompt-cancelled code", async () => {
            const harness = createInteractivePrompter([CANCEL_SENTINEL]);

            const error = await captureRejection(() => harness.prompter.ask("Deploy target?"));

            expect(error).toBeInstanceOf(PromptCancelledError);
            expect(error).toBeInstanceOf(ConsoleError);
            expect((error as PromptCancelledError).exitCode).toBe(130);
            expect((error as PromptCancelledError).code).toBe("prompt-cancelled");
            expect((error as Error).message).toBe("Prompt cancelled by user.");
            expect(PromptCancelledError.displayName).toBe("PromptCancelledError");
        });
    });

    describe("prompt values pass through untouched", () => {
        test("an answer containing ANSI escape sequences is returned verbatim", async () => {
            // Written as \u001B escapes in source — a raw ESC byte would turn the
            // file git-binary; charCodeAt pins the intended byte.
            const ansiAnswer = "\u001B[31mred\u001B[0m";
            const harness = createInteractivePrompter([ansiAnswer]);

            const answer = await harness.prompter.ask("Deploy target?");

            expect(answer).toBe(ansiAnswer);
            expect(answer.charCodeAt(0)).toBe(27);
        });

        test("a question containing emoji and combining marks is forwarded byte-identical", async () => {
            // "🚀" is a surrogate pair (length 2) and "é" is a
            // combining sequence — neither may be normalised or truncated
            // on the way to the prompt library.
            const question = "Deploy \u{1F680} to région?";
            const harness = createInteractivePrompter(["ok"]);

            await harness.prompter.ask(question);

            expect((harness.calls[0] as RecordedClackCall).config["message"]).toBe(question);
        });
    });

    describe("the ConsoleIo facade enforces the non-interactive contract for piped sessions", () => {
        // The full interactivity-derivation matrix (verbosity, config
        // flag, TTY probes) belongs to ConsoleIo's own suite; these two
        // cases pin only the prompt-facing guarantee — a piped session
        // can never hang waiting on stdin.
        test("secret through a non-TTY session rejects with NonInteractivePromptError", async () => {
            const io = new ConsoleIo(
                { verbosity: Verbosity.Normal, interactive: true, ansiMode: AnsiMode.Never },
                createNonTtyStreams()
            );

            const error = await captureRejection(() => io.secret("Signing key?"));

            expect(error).toBeInstanceOf(NonInteractivePromptError);
            expect((error as Error).message).toContain("Cannot prompt for 'Signing key?'");
        });

        test("ask through a non-TTY session answers from its declared default silently", async () => {
            const io = new ConsoleIo(
                { verbosity: Verbosity.Normal, interactive: true, ansiMode: AnsiMode.Never },
                createNonTtyStreams()
            );

            const answer = await io.ask("Deploy target?", { default: "production" });

            expect(answer).toBe("production");
        });
    });
});
