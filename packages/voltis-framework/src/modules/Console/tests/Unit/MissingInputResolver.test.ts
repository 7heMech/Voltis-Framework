import { describe, expect, test } from "bun:test";

import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { MissingInputResolver } from "@voltis/modules/Console/Invocation/MissingInputResolver";
import type { SignatureParseOutcome } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import {
    SignatureParseIssueKind,
    type SignatureParseIssue,
} from "@voltis/modules/Console/Parsing/SignatureParseIssue";
import {
    ArgumentKind,
    type ArgumentDefinition,
    type SignatureGrammarView,
} from "@voltis/modules/Console/Signature/SignatureDefinitions";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import { CommandValidation } from "@voltis/modules/Console/Validation/CommandValidation";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * MissingInputResolver coverage: the three-gate `shouldPrompt` matrix
 * (every issue must be a missing required argument, the command must
 * opt in, the session must be interactive) and the `resolve` overlay
 * that turns collected answers back into a clean parse outcome.
 *
 * `shouldPrompt` and `resolve` read only static declarations from the
 * command class and `ask` / `error` / `interactive` from the IO
 * facade, so both collaborators are scripted stand-ins — the command
 * class is never constructed.
 */
type ScriptedResolverIo = {
    readonly io: ConsoleIo;
    readonly questionsAsked: unknown[];
    readonly errorsWritten: string[];
};

function createResolverIo(interactive: boolean, answers: readonly string[] = []): ScriptedResolverIo
{
    const questionsAsked: unknown[] = [];
    const errorsWritten: string[] = [];
    const remainingAnswers = [...answers];

    const io = {
        interactive: interactive,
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

function issueOf(kind: SignatureParseIssueKind, fieldName: string | null = null): SignatureParseIssue
{
    return { kind: kind, message: `parse issue for ${fieldName ?? "(none)"}`, fieldName: fieldName };
}

function missingArgumentIssue(fieldName: string | null): SignatureParseIssue
{
    return issueOf(SignatureParseIssueKind.MissingRequiredArgument, fieldName);
}

function singleArgument(name: string, description: string | null = null): ArgumentDefinition
{
    return {
        name: name,
        kind: ArgumentKind.Single,
        required: true,
        defaultValue: null,
        description: description,
    };
}

function arrayArgument(name: string): ArgumentDefinition
{
    return {
        name: name,
        kind: ArgumentKind.Array,
        required: true,
        defaultValue: null,
        description: null,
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

type CommandClassConfig = {
    readonly grammar?: SignatureGrammarView;
    readonly promptForMissingInput?: boolean;
    readonly promptText?: Readonly<Record<string, string>>;
    readonly validation?: new () => CommandValidation;
};

function commandClassOf(config: CommandClassConfig = {}): CommandClass
{
    return {
        signature: config.grammar ?? grammarOf(singleArgument("target")),
        ...(config.promptForMissingInput === undefined
            ? {}
            : { promptForMissingInput: config.promptForMissingInput }),
        ...(config.promptText === undefined ? {} : { promptText: config.promptText }),
        ...(config.validation === undefined ? {} : { validation: config.validation }),
    } as unknown as CommandClass;
}

function outcomeOf(
    values: SignatureParseOutcome["values"],
    issues: readonly SignatureParseIssue[]
): SignatureParseOutcome
{
    return { values: values, issues: issues };
}

class TargetValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            target: v.string().required().min(3),
        });
    }
}

const nonMissingIssueKinds = Object.values(SignatureParseIssueKind).filter(
    (kind) => kind !== SignatureParseIssueKind.MissingRequiredArgument
);

describe("MissingInputResolver", () => {
    describe("shouldPrompt — the auto-prompt window's three gates", () => {
        test("the window opens when every issue is a missing required argument, the command opts in, and the session is interactive", () => {
            const resolver = new MissingInputResolver();
            const outcome = outcomeOf({}, [missingArgumentIssue("target"), missingArgumentIssue("replicas")]);
            const commandClass = commandClassOf({ promptForMissingInput: true });

            expect(resolver.shouldPrompt(outcome, commandClass, createResolverIo(true).io)).toBe(true);
        });

        test("a clean parse (no issues) keeps the window shut — there is nothing to repair", () => {
            const resolver = new MissingInputResolver();
            const outcome = outcomeOf({ target: "production" }, []);
            const commandClass = commandClassOf({ promptForMissingInput: true });

            expect(resolver.shouldPrompt(outcome, commandClass, createResolverIo(true).io)).toBe(false);
        });

        test.each(nonMissingIssueKinds)(
            "a single '%s' issue keeps the window shut even with opt-in and interactivity",
            (issueKind) => {
                const resolver = new MissingInputResolver();
                const outcome = outcomeOf({}, [issueOf(issueKind, "target")]);
                const commandClass = commandClassOf({ promptForMissingInput: true });

                expect(resolver.shouldPrompt(outcome, commandClass, createResolverIo(true).io)).toBe(false);
            }
        );

        test("one non-missing issue among genuine missing-argument issues defects the whole set", () => {
            const resolver = new MissingInputResolver();
            const outcome = outcomeOf({}, [
                missingArgumentIssue("target"),
                issueOf(SignatureParseIssueKind.UnknownOption, null),
            ]);
            const commandClass = commandClassOf({ promptForMissingInput: true });

            expect(resolver.shouldPrompt(outcome, commandClass, createResolverIo(true).io)).toBe(false);
        });

        test("a command that does not opt in keeps the window shut — absent and explicit false alike", () => {
            const resolver = new MissingInputResolver();
            const outcome = outcomeOf({}, [missingArgumentIssue("target")]);

            expect(resolver.shouldPrompt(outcome, commandClassOf(), createResolverIo(true).io)).toBe(false);
            expect(
                resolver.shouldPrompt(
                    outcome,
                    commandClassOf({ promptForMissingInput: false }),
                    createResolverIo(true).io
                )
            ).toBe(false);
        });

        test("a non-interactive session keeps the window shut even when everything else qualifies", () => {
            const resolver = new MissingInputResolver();
            const outcome = outcomeOf({}, [missingArgumentIssue("target")]);
            const commandClass = commandClassOf({ promptForMissingInput: true });

            expect(resolver.shouldPrompt(outcome, commandClass, createResolverIo(false).io)).toBe(false);
        });
    });

    describe("resolve — collected answers overlay the parsed values", () => {
        test("a scalar answer lands under the argument name, provided values survive, and the issues clear", async () => {
            const resolver = new MissingInputResolver();
            const originalValues = { verbose: true };
            const outcome = outcomeOf(originalValues, [missingArgumentIssue("target")]);
            const scripted = createResolverIo(true, ["production"]);

            const resolved = await resolver.resolve(outcome, commandClassOf({ promptForMissingInput: true }), scripted.io);

            expect(resolved.values).toEqual({ verbose: true, target: "production" });
            expect(resolved.issues).toEqual([]);
            // The input outcome is read, never mutated.
            expect(resolved.values).not.toBe(originalValues);
            expect(Object.keys(originalValues)).toEqual(["verbose"]);
        });

        test("an array-kind argument wraps the single answer in an array", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                grammar: grammarOf(arrayArgument("files")),
                promptForMissingInput: true,
            });
            const scripted = createResolverIo(true, ["a.txt"]);

            const resolved = await resolver.resolve(outcomeOf({}, [missingArgumentIssue("files")]), commandClass, scripted.io);

            expect(resolved.values["files"]).toEqual(["a.txt"]);
        });

        test("an argument unknown to the grammar overlays defensively as a scalar", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({ grammar: grammarOf(), promptForMissingInput: true });
            const scripted = createResolverIo(true, ["anything"]);

            const resolved = await resolver.resolve(outcomeOf({}, [missingArgumentIssue("ghost")]), commandClass, scripted.io);

            expect(resolved.values["ghost"]).toBe("anything");
        });

        test("multiple missing arguments are collected in issue order and all overlaid", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                grammar: grammarOf(singleArgument("target"), singleArgument("replicas")),
                promptForMissingInput: true,
            });
            const scripted = createResolverIo(true, ["production", "3"]);

            const resolved = await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("target"), missingArgumentIssue("replicas")]),
                commandClass,
                scripted.io
            );

            expect(scripted.questionsAsked).toEqual(["What is the target?", "What is the replicas?"]);
            expect(resolved.values).toEqual({ target: "production", replicas: "3" });
            expect(resolved.issues).toEqual([]);
        });
    });

    describe("resolve — prompt plumbing", () => {
        test("a promptText override on the command class reaches the prompt", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                promptForMissingInput: true,
                promptText: { target: "Which target should we deploy to?" },
            });
            const scripted = createResolverIo(true, ["production"]);

            await resolver.resolve(outcomeOf({}, [missingArgumentIssue("target")]), commandClass, scripted.io);

            expect(scripted.questionsAsked).toEqual(["Which target should we deploy to?"]);
        });

        test("a command without promptText falls back to the plain question — the absent static defaults to an empty map", async () => {
            const resolver = new MissingInputResolver();
            const scripted = createResolverIo(true, ["production"]);

            await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("target")]),
                commandClassOf({ promptForMissingInput: true }),
                scripted.io
            );

            expect(scripted.questionsAsked).toEqual(["What is the target?"]);
        });

        test("a declared validation class is instantiated and drives the inline re-ask loop", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                promptForMissingInput: true,
                validation: TargetValidation,
            });
            const scripted = createResolverIo(true, ["ab", "abcd"]);

            const resolved = await resolver.resolve(outcomeOf({}, [missingArgumentIssue("target")]), commandClass, scripted.io);

            expect(scripted.questionsAsked).toHaveLength(2);
            expect(scripted.errorsWritten).toEqual(["Must be at least 3 characters."]);
            expect(resolved.values["target"]).toBe("abcd");
        });

        test("without a validation class no inline checking runs — an empty answer is accepted on the first ask", async () => {
            // "" would fail TargetValidation's min(3); acceptance here
            // pins that an absent static resolves to a null validation.
            const resolver = new MissingInputResolver();
            const scripted = createResolverIo(true, [""]);

            const resolved = await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("target")]),
                commandClassOf({ promptForMissingInput: true }),
                scripted.io
            );

            expect(scripted.questionsAsked).toHaveLength(1);
            expect(scripted.errorsWritten).toEqual([]);
            expect(resolved.values["target"]).toBe("");
        });
    });

    describe("resolve — defensive edges", () => {
        test("an issue with a null fieldName prompts nothing and leaves the values unchanged", async () => {
            // The parser always names the field on a missing-argument
            // issue; the resolver still skips unnamed ones rather than
            // asking an unanswerable question.
            const resolver = new MissingInputResolver();
            const scripted = createResolverIo(true);

            const resolved = await resolver.resolve(
                outcomeOf({ verbose: true }, [missingArgumentIssue(null)]),
                commandClassOf({ promptForMissingInput: true }),
                scripted.io
            );

            expect(scripted.questionsAsked).toEqual([]);
            expect(resolved.values).toEqual({ verbose: true });
            expect(resolved.issues).toEqual([]);
        });

        test("dash-shaped answers land as literal values — the window overlays values and never re-tokenises argv", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                grammar: grammarOf(singleArgument("target"), singleArgument("replicas")),
                promptForMissingInput: true,
            });
            const scripted = createResolverIo(true, ["--force", "-5"]);

            const resolved = await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("target"), missingArgumentIssue("replicas")]),
                commandClass,
                scripted.io
            );

            expect(resolved.values["target"]).toBe("--force");
            expect(resolved.values["replicas"]).toBe("-5");
            expect(resolved.issues).toEqual([]);
        });

        test("an emoji answer passes through byte-identical", async () => {
            const emojiAnswer = "\u{1F680}-production";
            const resolver = new MissingInputResolver();
            const scripted = createResolverIo(true, [emojiAnswer]);

            const resolved = await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("target")]),
                commandClassOf({ promptForMissingInput: true }),
                scripted.io
            );

            expect(resolved.values["target"]).toBe(emojiAnswer);
            expect((resolved.values["target"] as string).length).toBe(13);
        });

        // TODO: an argument named "__proto__" loses its answer: the
        // `overlaidValues[argumentName] = ...` assignment on a plain
        // object is a silent no-op for string values (the __proto__
        // setter ignores them), so the collected answer never reaches
        // the parse outcome. Same root cause as the skipped case in
        // MissingInputPrompter.test.ts — the fix needs a judgement call
        // (reject prototype-key field names in CommandSignature, or use
        // null-prototype records here and in the prompter). Unskip once
        // one lands.
        test.skip("an argument named __proto__ has its answer overlaid under a literal own key", async () => {
            const resolver = new MissingInputResolver();
            const commandClass = commandClassOf({
                grammar: grammarOf(singleArgument("__proto__")),
                promptForMissingInput: true,
            });
            const scripted = createResolverIo(true, ["polluting-answer"]);

            const resolved = await resolver.resolve(
                outcomeOf({}, [missingArgumentIssue("__proto__")]),
                commandClass,
                scripted.io
            );

            expect(Object.keys(resolved.values)).toEqual(["__proto__"]);
        });
    });
});
