import { afterEach, describe, expect, test } from "bun:test";

import { CommandValidation } from "@voltis/modules/Console/Validation/CommandValidation";
import { FakeRuleDatabase } from "@voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import { Input } from "@voltis/modules/Console/Input/Input";
import { MissingInputPrompter } from "@voltis/modules/Console/AutoPrompt/MissingInputPrompter";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { v } from "@voltis/modules/Validation/Helpers/v";
import { accounts, teams } from "@voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";
import { ArgumentKind, type SignatureGrammarView } from "@voltis/modules/Console/Signature/SignatureDefinitions";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";

/**
 * The database rules run the same on both channels: an HTTP form
 * request and a console command's validation both reach the checks
 * through the one validation pipeline, after each channel has coerced
 * its wire strings — so a form body's `teamId=7` and an argv `7` are
 * checked as the number 7, never as the string. On the console, the
 * `Input` memo and the auto-prompt decide how often the checks run:
 * once per validation class, and once per prompted answer.
 */

const TAKEN_EMAIL = "taken@example.com";
const FREE_EMAIL = "free@example.com";
const EXISTING_TEAM_ID = 7;
const MISSING_TEAM_ID = 8;

class RegisterAccountRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().bail().email().unique(accounts.email),
            teamId: v.number().bail().integer().exists(teams.id),
        });
    }

    public override messages(): Record<string, string>
    {
        return { "email.unique": "That address is already registered." };
    }
}

class AssignTeamValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().bail().email().exists(accounts.email),
            team: v.number().bail().integer().exists(teams.id),
        });
    }
}

let database: FakeRuleDatabase;

afterEach(async () => {
    await database.release();
});

function bindDatabase(): FakeRuleDatabase
{
    database = FakeRuleDatabase.bind().holdValues(TAKEN_EMAIL, EXISTING_TEAM_ID);

    return database;
}

function formPost(body: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body,
    }));
}

async function captureValidationErrors(work: () => Promise<unknown>): Promise<Readonly<Record<string, string[]>>>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        if (thrown instanceof ValidationException)
        {
            return thrown.errors;
        }

        throw thrown;
    }

    throw new Error("expected validation to fail with a ValidationException, but it passed");
}

type ScriptedIo = {
    readonly io: ConsoleIo;
    readonly errorsWritten: string[];
};

/** Feeds queued answers to the prompter and records the error lines it writes. */
function scriptedIo(answers: readonly string[]): ScriptedIo
{
    const remainingAnswers = [...answers];
    const errorsWritten: string[] = [];

    const io = {
        ask: async function (question: unknown): Promise<string>
        {
            const answer = remainingAnswers.shift();

            if (answer === undefined)
            {
                throw new Error(`the scripted io ran out of answers at '${String(question)}'`);
            }

            return answer;
        },
        error: function (message: string): void
        {
            errorsWritten.push(message);
        },
    } as unknown as ConsoleIo;

    return { io, errorsWritten };
}

function promptGrammar(...argumentNames: readonly string[]): SignatureGrammarView
{
    return {
        commandName: "accounts:assign-team",
        argumentDefinitions: argumentNames.map((name) => ({
            name,
            kind: ArgumentKind.Single,
            required: true,
            defaultValue: null,
            description: null,
        })),
        optionDefinitions: [],
    };
}

describe("the database rules across channels", () => {
    describe("HTTP", () => {
        test("a form body's wire strings are coerced before the check — teamId=7 is checked as the number 7", async () => {
            bindDatabase();

            const data = await formPost(`email=${encodeURIComponent(FREE_EMAIL)}&teamId=${EXISTING_TEAM_ID}`).validate(RegisterAccountRequest);

            expect(data).toEqual({ email: FREE_EMAIL, teamId: EXISTING_TEAM_ID });
            expect(database.checks().map((check) => check.parameters)).toEqual([[FREE_EMAIL], [EXISTING_TEAM_ID]]);
        });

        test("a failing check surfaces as the form request's ValidationException, with the request's own message override", async () => {
            bindDatabase();

            const errors = await captureValidationErrors(() =>
                formPost(`email=${encodeURIComponent(TAKEN_EMAIL)}&teamId=${MISSING_TEAM_ID}`).validate(RegisterAccountRequest));

            expect(errors).toEqual({
                email: ["That address is already registered."],
                teamId: ["The selected team id is invalid."],
            });
        });

        test("a per-request ignore is built inline, where the id is in scope — body.as() runs the check with it", async () => {
            bindDatabase();
            const editedAccountId = 42;

            const email = await formPost(`email=${encodeURIComponent(FREE_EMAIL)}`).body.as(
                "email",
                v.string().unique(accounts.email, { ignore: editedAccountId })
            );

            expect(email).toBe(FREE_EMAIL);
            expect(database.checks().map((check) => check.parameters)).toEqual([[FREE_EMAIL, editedAccountId]]);
        });
    });

    describe("console", () => {
        test("argv strings are coerced before the check — an argument of \"7\" is checked as the number 7", async () => {
            bindDatabase();

            const data = await new AssignTeamValidation().validateParsedInput({ email: TAKEN_EMAIL, team: String(EXISTING_TEAM_ID) });

            expect(data).toEqual({ email: TAKEN_EMAIL, team: EXISTING_TEAM_ID });
            expect(database.checks().map((check) => check.parameters)).toEqual([[TAKEN_EMAIL], [EXISTING_TEAM_ID]]);
        });

        test("a failing check throws the command validation's ValidationException, keyed by argument name", async () => {
            bindDatabase();

            const errors = await captureValidationErrors(() =>
                new AssignTeamValidation().validateParsedInput({ email: FREE_EMAIL, team: String(MISSING_TEAM_ID) }));

            expect(errors).toEqual({
                email: ["The selected email is invalid."],
                team: ["The selected team is invalid."],
            });
        });

        test("a handler validating the same class twice through its Input runs the checks once — the Input memoises the whole run", async () => {
            bindDatabase();
            const signature = defineSignature("accounts:assign-team").argument("email").argument("team");
            const input = new Input({ signature, values: { email: TAKEN_EMAIL, team: String(EXISTING_TEAM_ID) } });

            const firstRun = await input.validate(AssignTeamValidation);
            const secondRun = await input.validate(AssignTeamValidation);

            expect(secondRun).toBe(firstRun);
            expect(database.checks()).toHaveLength(2);
        });

        test("the auto-prompt re-asks on a failed check, checking each answer afresh", async () => {
            bindDatabase();
            const scripted = scriptedIo([String(MISSING_TEAM_ID), String(EXISTING_TEAM_ID)]);

            const answers = await new MissingInputPrompter().collect({
                io: scripted.io,
                missingArgumentNames: ["team"],
                grammar: promptGrammar("email", "team"),
                promptText: {},
                providedValues: { email: TAKEN_EMAIL },
                validation: new AssignTeamValidation(),
            });

            expect(answers).toEqual({ team: String(EXISTING_TEAM_ID) });
            expect(scripted.errorsWritten).toEqual(["The selected team is invalid."]);
            expect(database.checks().filter((check) => check.text.includes("\"teams\"")).map((check) => check.parameters)).toEqual([
                [MISSING_TEAM_ID],
                [EXISTING_TEAM_ID],
            ]);
        });

        test("each prompted answer re-runs the whole schema, so an earlier field's check runs again with every later answer", async () => {
            bindDatabase();
            const scripted = scriptedIo([TAKEN_EMAIL, String(EXISTING_TEAM_ID)]);

            await new MissingInputPrompter().collect({
                io: scripted.io,
                missingArgumentNames: ["email", "team"],
                grammar: promptGrammar("email", "team"),
                promptText: {},
                providedValues: {},
                validation: new AssignTeamValidation(),
            });

            // First answer: email alone (team is still to be asked).
            // Second answer: the whole schema again, email included.
            expect(database.checks().map((check) => check.parameters)).toEqual([[TAKEN_EMAIL], [TAKEN_EMAIL], [EXISTING_TEAM_ID]]);
        });
    });
});
