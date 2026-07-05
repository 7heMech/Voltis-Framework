import { describe, expect, test } from "bun:test";

import {
    MissingInputPrompter,
    type MissingInputCollectionOptions,
} from "@voltis/modules/Console/AutoPrompt/MissingInputPrompter";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import {
    ArgumentKind,
    type ArgumentDefinition,
    type SignatureGrammarView,
} from "@voltis/modules/Console/Signature/SignatureDefinitions";
import { CommandValidation } from "@voltis/modules/Console/Validation/CommandValidation";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * MissingInputPrompter coverage: question-text precedence, the inline
 * validation re-ask loop, per-field error filtering, and the defensive
 * catch that defers any inline hiccup to the authoritative pre-handle
 * validation.
 *
 * The prompter only reads `ask` and `error` from the IO facade, so a
 * scripted stand-in records every question and error line while feeding
 * queued answers back — no TTY involved.
 */
type ScriptedIo = {
    readonly io: ConsoleIo;
    readonly questionsAsked: unknown[];
    readonly errorsWritten: string[];
};

function createScriptedIo(answers: readonly string[]): ScriptedIo
{
    const questionsAsked: unknown[] = [];
    const errorsWritten: string[] = [];
    const remainingAnswers = [...answers];

    const io = {
        ask: async function (question: unknown): Promise<string>
        {
            questionsAsked.push(question);

            if (remainingAnswers.length === 0)
            {
                throw new Error(`Scripted io exhausted at question '${String(question)}'.`);
            }

            return remainingAnswers.shift() as string;
        },
        error: function (message: string): void
        {
            errorsWritten.push(message);
        },
    } as unknown as ConsoleIo;

    return { io: io, questionsAsked: questionsAsked, errorsWritten: errorsWritten };
}

function requiredArgument(name: string, description: string | null = null): ArgumentDefinition
{
    return {
        name: name,
        kind: ArgumentKind.Single,
        required: true,
        defaultValue: null,
        description: description,
    };
}

function grammarOf(...argumentDefinitions: readonly ArgumentDefinition[]): SignatureGrammarView
{
    return {
        commandName: "deploy",
        argumentDefinitions: argumentDefinitions,
        optionDefinitions: [],
    };
}

function collectionOptions(
    overrides: Partial<MissingInputCollectionOptions> & Pick<MissingInputCollectionOptions, "io">
): MissingInputCollectionOptions
{
    return {
        missingArgumentNames: ["target"],
        grammar: grammarOf(requiredArgument("target")),
        promptText: {},
        providedValues: {},
        validation: null,
        ...overrides,
    };
}

class DeployValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            target: v.string().required().min(3),
            replicas: v.number().required().min(1),
        });
    }
}

class ThrowingSchemaValidation extends CommandValidation
{
    public override schema(): never
    {
        throw new Error("schema construction failed");
    }
}

class ThrowingPrepareValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            target: v.string().required().min(3),
        });
    }

    public override async prepare(): Promise<unknown>
    {
        throw new Error("prepare failed");
    }
}

describe("MissingInputPrompter", () => {
    describe("question text precedence", () => {
        test("a promptText override beats the argument's declared description", async () => {
            const scripted = createScriptedIo(["production"]);

            await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    grammar: grammarOf(requiredArgument("target", "The deploy target")),
                    promptText: { target: "Which target should we deploy to?" },
                })
            );

            expect(scripted.questionsAsked).toEqual(["Which target should we deploy to?"]);
        });

        test("the argument's declared description is asked when no override exists", async () => {
            const scripted = createScriptedIo(["production"]);

            await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    grammar: grammarOf(requiredArgument("target", "The deploy target")),
                })
            );

            expect(scripted.questionsAsked).toEqual(["The deploy target"]);
        });

        test("with neither an override nor a description the plain fallback question is asked", async () => {
            const scripted = createScriptedIo(["production"]);

            await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    grammar: grammarOf(requiredArgument("target", null)),
                })
            );

            expect(scripted.questionsAsked).toEqual(["What is the target?"]);
        });

        test("an argument missing from the grammar entirely still gets the fallback question", async () => {
            const scripted = createScriptedIo(["anything"]);

            await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    missingArgumentNames: ["ghost"],
                    grammar: grammarOf(),
                })
            );

            expect(scripted.questionsAsked).toEqual(["What is the ghost?"]);
        });
    });

    describe("collection without declared validation", () => {
        test("the first answer is accepted verbatim with no error output", async () => {
            const scripted = createScriptedIo(["production"]);

            const answers = await new MissingInputPrompter().collect(collectionOptions({ io: scripted.io }));

            expect(answers).toEqual({ target: "production" });
            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
        });

        test("an empty-string answer is accepted verbatim — there is no content rule to defer to", async () => {
            const scripted = createScriptedIo([""]);

            const answers = await new MissingInputPrompter().collect(collectionOptions({ io: scripted.io }));

            expect(answers).toEqual({ target: "" });
            expect(scripted.questionsAsked).toHaveLength(1);
        });

        test("multiple missing arguments are asked in the given order and keyed by name", async () => {
            const scripted = createScriptedIo(["production", "3"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    missingArgumentNames: ["target", "replicas"],
                    grammar: grammarOf(requiredArgument("target"), requiredArgument("replicas")),
                })
            );

            expect(scripted.questionsAsked).toEqual(["What is the target?", "What is the replicas?"]);
            expect(answers).toEqual({ target: "production", replicas: "3" });
            expect(Object.keys(answers)).toEqual(["target", "replicas"]);
        });
    });

    describe("inline validation — the re-ask loop", () => {
        test("an invalid first answer re-asks the same question with the field's own message — the minimum-length rule fires, not required", async () => {
            const scripted = createScriptedIo(["ab", "abcd"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    providedValues: { replicas: "2" },
                    validation: new DeployValidation(),
                })
            );

            expect(scripted.questionsAsked).toEqual(["What is the target?", "What is the target?"]);
            expect(scripted.errorsWritten).toEqual(["Must be at least 3 characters."]);
            expect(answers).toEqual({ target: "abcd" });
        });

        test("an empty-string answer for a field requiring content is re-asked, not silently accepted", async () => {
            const scripted = createScriptedIo(["", "abcd"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    providedValues: { replicas: "2" },
                    validation: new DeployValidation(),
                })
            );

            expect(scripted.questionsAsked).toHaveLength(2);
            expect(scripted.errorsWritten).toEqual(["Must be at least 3 characters."]);
            expect(answers).toEqual({ target: "abcd" });
        });

        test("a valid first answer is accepted with a single ask and zero error output", async () => {
            const scripted = createScriptedIo(["abcd"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    providedValues: { replicas: "2" },
                    validation: new DeployValidation(),
                })
            );

            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
            expect(answers).toEqual({ target: "abcd" });
        });
    });

    describe("inline validation — errors filter to the answered field only", () => {
        test("a required error on a still-uncollected field never blocks the current answer", async () => {
            // replicas is legitimately missing mid-collection — its
            // required error must be filtered out, or collection could
            // never make progress on the first field.
            const scripted = createScriptedIo(["abcd"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    providedValues: {},
                    validation: new DeployValidation(),
                })
            );

            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
            expect(answers).toEqual({ target: "abcd" });
        });

        test("a later field is validated against earlier answers, coerced per the schema, and re-asked on its own rule", async () => {
            // replicas "0" coerces to the number 0 for the inline check
            // and fails min(1); the collected answer stays the raw
            // string — coercion is inline-only, never persisted.
            const scripted = createScriptedIo(["abcd", "0", "2"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    missingArgumentNames: ["target", "replicas"],
                    grammar: grammarOf(requiredArgument("target"), requiredArgument("replicas")),
                    validation: new DeployValidation(),
                })
            );

            expect(scripted.questionsAsked).toEqual([
                "What is the target?",
                "What is the replicas?",
                "What is the replicas?",
            ]);
            expect(scripted.errorsWritten).toEqual(["Must be at least 1."]);
            expect(answers).toEqual({ target: "abcd", replicas: "2" });
        });
    });

    describe("inline validation — the defensive catch accepts the answer and defers", () => {
        test("a schema() that throws never blocks collection — the answer is accepted as-is", async () => {
            const scripted = createScriptedIo(["ab"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    validation: new ThrowingSchemaValidation(),
                })
            );

            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
            expect(answers).toEqual({ target: "ab" });
        });

        test("a prepare() that throws accepts even a schema-invalid answer — the authoritative pre-handle validation owns the failure", async () => {
            // "ab" would fail min(3) if the inline pass ran, so this
            // pins that the catch spans the whole inline pipeline, not
            // just schema construction.
            const scripted = createScriptedIo(["ab"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    validation: new ThrowingPrepareValidation(),
                })
            );

            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
            expect(answers).toEqual({ target: "ab" });
        });
    });

    describe("adversarial answers", () => {
        test("an answer containing ANSI escape sequences passes through verbatim", async () => {
            const ansiAnswer = "\u001B[31mred\u001B[0m";
            const scripted = createScriptedIo([ansiAnswer]);

            const answers = await new MissingInputPrompter().collect(collectionOptions({ io: scripted.io }));

            expect(answers["target"]).toBe(ansiAnswer);
            expect((answers["target"] as string).charCodeAt(0)).toBe(27);
        });

        test("an answer with emoji and combining marks passes through byte-identical", async () => {
            // "🚀" is a surrogate pair and "é" a combining sequence —
            // the pinned length guards against silent normalisation.
            const decoratedAnswer = "\u{1F680} déploy";
            const scripted = createScriptedIo([decoratedAnswer]);

            const answers = await new MissingInputPrompter().collect(collectionOptions({ io: scripted.io }));

            expect(answers["target"]).toBe(decoratedAnswer);
            expect((answers["target"] as string).length).toBe(10);
        });

        // TODO: an argument named "__proto__" loses its answer: the
        // `answers[argumentName] = ...` assignment on a plain object is
        // a silent no-op (the __proto__ setter ignores string values),
        // and the `promptText[argumentName]` lookup surfaces
        // Object.prototype as the question. The signature builder does
        // not currently reject prototype-key field names, so this is
        // reachable in principle. Candidate fixes need a judgement
        // call — reject such names in CommandSignature, or build the
        // answers record (here and in MissingInputResolver.resolve)
        // with a null prototype. Unskip once one lands.
        test.skip("an argument named __proto__ has its answer collected under a literal own key", async () => {
            const scripted = createScriptedIo(["polluting-answer"]);

            const answers = await new MissingInputPrompter().collect(
                collectionOptions({
                    io: scripted.io,
                    missingArgumentNames: ["__proto__"],
                    grammar: grammarOf(requiredArgument("__proto__")),
                })
            );

            expect(Object.keys(answers)).toEqual(["__proto__"]);
            expect(scripted.questionsAsked).toEqual(["What is the __proto__?"]);
        });
    });
});
