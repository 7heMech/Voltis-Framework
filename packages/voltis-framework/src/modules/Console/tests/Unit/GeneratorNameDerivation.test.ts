import { describe, expect, test } from "bun:test";

import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { CommandCreateCommand } from "@voltis/modules/Console/Generators/CommandCreateCommand";
import { ControllerCreateCommand } from "@voltis/modules/Console/Generators/ControllerCreateCommand";
import { FacadeCreateCommand } from "@voltis/modules/Console/Generators/FacadeCreateCommand";
import { MiddlewareCreateCommand } from "@voltis/modules/Console/Generators/MiddlewareCreateCommand";
import { RequestCreateCommand } from "@voltis/modules/Console/Generators/RequestCreateCommand";
import { TableCreateCommand } from "@voltis/modules/Console/Generators/TableCreateCommand";

/**
 * The derivation methods are protected workflow steps on `Generator`;
 * each probe subclasses a concrete generator so the derivation runs
 * against that artefact's real suffix.
 */
class CommandNameProbe extends CommandCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }

    public kebab(className: string): string
    {
        return this.deriveKebabName(className);
    }
}

class ControllerNameProbe extends ControllerCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }
}

class MiddlewareNameProbe extends MiddlewareCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }
}

class RequestNameProbe extends RequestCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }
}

class FacadeNameProbe extends FacadeCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }

    public kebab(className: string): string
    {
        return this.deriveKebabName(className);
    }
}

/**
 * The table generator adds a second guard on top of the base grammar —
 * the const the file exports must be bindable — and derives that const
 * and the SQL name as stub tokens; `tokens()` exposes the token map so
 * both derivations are pinned where they are computed.
 */
class TableNameProbe extends TableCreateCommand
{
    public derive(rawName: string): string
    {
        return this.deriveClassName(rawName);
    }

    public kebab(className: string): string
    {
        return this.deriveKebabName(className);
    }

    public tokens(className: string): Readonly<Record<string, string>>
    {
        return this.stubTokens(className, null);
    }
}

type ClassNameDerivationProbe = {
    derive(rawName: string): string;
};

function deriveExpectingInvalidNameError(
    rawName: string,
    probe: ClassNameDerivationProbe = new CommandNameProbe()
): InvalidGeneratorNameError
{
    try
    {
        probe.derive(rawName);
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(InvalidGeneratorNameError);

        return error as InvalidGeneratorNameError;
    }

    throw new Error(`Expected deriveClassName(${JSON.stringify(rawName)}) to throw InvalidGeneratorNameError.`);
}

describe("Generator name derivation", () => {
    describe("deriveClassName — accepted shapes", () => {
        test("kebab-case becomes PascalCase with the artefact suffix appended", () => {
            expect(new CommandNameProbe().derive("sync-users")).toBe("SyncUsersCommand");
        });

        test("PascalCase input is kept as-is before suffixing", () => {
            expect(new CommandNameProbe().derive("SyncUsers")).toBe("SyncUsersCommand");
        });

        test("camelCase input keeps its interior humps — only the first letter is upper-cased", () => {
            expect(new CommandNameProbe().derive("syncUsers")).toBe("SyncUsersCommand");
        });

        test("snake_case and space-separated words are word separators like dashes", () => {
            expect(new CommandNameProbe().derive("send_emails")).toBe("SendEmailsCommand");
            expect(new CommandNameProbe().derive("sync users")).toBe("SyncUsersCommand");
        });

        test("mixed runs of separators collapse into single word boundaries", () => {
            expect(new CommandNameProbe().derive("sync--users__now")).toBe("SyncUsersNowCommand");
        });

        test("a single word gains the suffix", () => {
            expect(new CommandNameProbe().derive("deploy")).toBe("DeployCommand");
        });

        test("digits are valid identifier characters but never word boundaries", () => {
            expect(new CommandNameProbe().derive("v2")).toBe("V2Command");
            expect(new CommandNameProbe().derive("sync2users")).toBe("Sync2usersCommand");
        });

        test("underscore-only prefixes are stripped as separators — '__proto__' derives a plain identifier", () => {
            // Dunder input reduces to a safe class name; nothing about the
            // derivation touches object prototypes.
            expect(new CommandNameProbe().derive("__proto__")).toBe("ProtoCommand");
        });

        test("non-ASCII letters act as separators like any other non-[A-Za-z0-9] character", () => {
            // The word grammar is deliberately ASCII: 'café' splits at the
            // 'é' exactly as 'caf-e' would split at the dash (the trailing
            // fragment here is empty).
            expect(new CommandNameProbe().derive("café")).toBe("CafCommand");
        });
    });

    describe("deriveClassName — suffix handling", () => {
        test("an already-suffixed name is not double-suffixed", () => {
            expect(new CommandNameProbe().derive("SyncUsersCommand")).toBe("SyncUsersCommand");
            expect(new CommandNameProbe().derive("sync-users-command")).toBe("SyncUsersCommand");
        });

        test("a name equal to the suffix itself is rejected — the class would be named after its own artefact kind", () => {
            for (const suffixOnlyName of ["command", "Command", "COMMAND".toLowerCase()])
            {
                const error = deriveExpectingInvalidNameError(suffixOnlyName);

                expect(error.message).toContain("names only the artefact type");
                expect(error.message).toContain("'Command' suffix");
            }
        });

        test("every artefact rejects its own suffix word — controller, middleware, and request generators included", () => {
            expect(() => new ControllerNameProbe().derive("controller")).toThrow(InvalidGeneratorNameError);
            expect(() => new MiddlewareNameProbe().derive("middleware")).toThrow(InvalidGeneratorNameError);
            expect(() => new RequestNameProbe().derive("request")).toThrow(InvalidGeneratorNameError);
        });

        test("the suffix is only recognised at the end — a mid-name occurrence still gains the suffix", () => {
            expect(new CommandNameProbe().derive("CommandCentre")).toBe("CommandCentreCommand");
        });

        test("each artefact applies its own suffix", () => {
            expect(new ControllerNameProbe().derive("link")).toBe("LinkController");
            expect(new MiddlewareNameProbe().derive("audit")).toBe("AuditMiddleware");
            expect(new RequestNameProbe().derive("create-user")).toBe("CreateUserRequest");
        });

        test("each artefact recognises its own suffix and never doubles it", () => {
            expect(new ControllerNameProbe().derive("LinkController")).toBe("LinkController");
            expect(new MiddlewareNameProbe().derive("AuditMiddleware")).toBe("AuditMiddleware");
            expect(new RequestNameProbe().derive("CreateUserRequest")).toBe("CreateUserRequest");
        });

        test("suffixes are artefact-specific — another artefact's suffix is just part of the name", () => {
            // 'LinkController' handed to create:command is not "already
            // suffixed"; it gains the Command suffix like any other name.
            expect(new CommandNameProbe().derive("LinkController")).toBe("LinkControllerCommand");
        });
    });

    describe("deriveClassName — the facade generator's empty suffix", () => {
        test("facade names stay plain — no suffix is ever appended", () => {
            expect(new FacadeNameProbe().derive("cart")).toBe("Cart");
            expect(new FacadeNameProbe().derive("cart-totals")).toBe("CartTotals");
        });

        test("a name already ending in 'Facade' is kept verbatim — the empty suffix strips and doubles nothing", () => {
            expect(new FacadeNameProbe().derive("CartFacade")).toBe("CartFacade");
        });

        test("'facade' is a legal facade name — the suffix-only rejection cannot fire for an empty suffix", () => {
            // Deliberate: with no suffix there is no artefact word to
            // collide with, and a class named Facade is valid TypeScript.
            expect(new FacadeNameProbe().derive("facade")).toBe("Facade");
        });

        test("the invalid-name floor still holds with an empty suffix — and the rejection comes from the identifier regex, not the suffix-only guard", () => {
            // With an empty suffix, an empty name satisfies the
            // suffix-only comparison too ("" === ""), but the identifier
            // regex must reject first — pinned via the message, because
            // the suffix-only branch would render nonsense guidance here
            // ("nothing remains once the '' suffix is applied").
            for (const rawName of ["", "--"])
            {
                const error = deriveExpectingInvalidNameError(rawName, new FacadeNameProbe());

                expect(error.message).toContain(`Cannot derive a class name from '${rawName}'`);
                expect(error.message).not.toContain("names only the artefact type");
            }
        });

        test("deriveKebabName feeds the slot-key segment unchanged by the empty suffix", () => {
            expect(new FacadeNameProbe().kebab("Cart")).toBe("cart");
            expect(new FacadeNameProbe().kebab("CartTotals")).toBe("cart-totals");
        });
    });

    describe("deriveClassName — the table generator's Table suffix and const-name guard", () => {
        test("the Table suffix is appended once — plain, already-suffixed and kebab-case names all derive UsersTable / CalendarEventsTable", () => {
            expect(new TableNameProbe().derive("users")).toBe("UsersTable");
            expect(new TableNameProbe().derive("UsersTable")).toBe("UsersTable");
            expect(new TableNameProbe().derive("calendar-events")).toBe("CalendarEventsTable");
        });

        test.each(["table", "Table"])(
            "the bare artefact word (%j) is refused by the base suffix guard — the const-name guard never runs for it",
            (rawName) => {
                const error = deriveExpectingInvalidNameError(rawName, new TableNameProbe());

                expect(error.message).toContain(`'${rawName}' names only the artefact type`);
                expect(error.message).toContain("'Table' suffix");
                expect(error.message).not.toContain("would export the declaration");
            }
        );

        test("a name whose const would be a reserved word is refused with the table guidance and the invalid-generator-name code", () => {
            const error = deriveExpectingInvalidNameError("class", new TableNameProbe());

            expect(error.code).toBe("invalid-generator-name");
            expect(error.message).toContain("Cannot derive a class name from 'class'.");
            expect(error.message).toContain("'class' would export the declaration as 'class', which is a reserved word");
            expect(error.message).toContain("Name the table itself (e.g. 'Classes' or 'ClassRooms').");
        });

        test("a name that is a reserved word in upper case is lowered whole before the guard — NULL would export null and is refused", () => {
            // Regression: lowering only the first character would derive
            // `nULL`, a bindable identifier that slips past the refusal
            // list and exports an unreadable const; the whole-acronym rule
            // is what lets an upper-cased reserved word reach the guard.
            const error = deriveExpectingInvalidNameError("NULL", new TableNameProbe());

            expect(error.message).toContain("'NULL' would export the declaration as 'null'");
        });

        test.each([
            ["HTTPLogTable", "httpLog", "http_log"],
            ["HTMLParserTable", "htmlParser", "html_parser"],
            ["IDTable", "id", "id"],
            ["Null2Table", "null2", "null2"],
            ["CalendarEventsTable", "calendarEvents", "calendar_events"],
            ["UsersTable", "users", "users"],
        ])(
            "the stub tokens for %j derive the const %j — a leading acronym lowered as one word — and the snake_case table name %j",
            (className, constName, tableName) => {
                const tokens = new TableNameProbe().tokens(className);

                expect(tokens).toEqual({ className: className, constName: constName, tableName: tableName });
            }
        );

        test("a name that merely contains a refused word derives normally — Null2, Tables and TableTop are accepted", () => {
            expect(new TableNameProbe().derive("Null2")).toBe("Null2Table");
            expect(new TableNameProbe().derive("Tables")).toBe("TablesTable");
            expect(new TableNameProbe().derive("TableTop")).toBe("TableTopTable");
        });

        test("deriveKebabName strips the Table suffix and kebab-cases the rest", () => {
            expect(new TableNameProbe().kebab("UsersTable")).toBe("users");
            expect(new TableNameProbe().kebab("CalendarEventsTable")).toBe("calendar-events");
        });
    });

    describe("deriveClassName — rejected shapes throw InvalidGeneratorNameError", () => {
        test("the empty string is rejected, with the guidance message and error code pinned", () => {
            const error = deriveExpectingInvalidNameError("");

            expect(error).toBeInstanceOf(ConsoleError);
            expect(error.code).toBe("invalid-generator-name");
            expect(error.message).toContain("Cannot derive a class name from ''");
            expect(error.message).toContain("starting with a letter");
        });

        test("whitespace-only input reduces to nothing and is rejected", () => {
            const error = deriveExpectingInvalidNameError("   ");

            expect(error.message).toContain("Cannot derive a class name from '   '");
        });

        test("a leading digit is rejected — TypeScript identifiers cannot start with one", () => {
            for (const rawName of ["2fast", "-5", "1e5", "42"])
            {
                const error = deriveExpectingInvalidNameError(rawName);

                expect(error.message).toContain(`Cannot derive a class name from '${rawName}'`);
            }
        });

        test("separator-only input ('--', '!!!', '_') is rejected", () => {
            for (const rawName of ["--", "!!!", "_"])
            {
                const error = deriveExpectingInvalidNameError(rawName);

                expect(error.message).toContain(`Cannot derive a class name from '${rawName}'`);
            }
        });

        test("input that is only non-ASCII symbols (an emoji) reduces to nothing and is rejected", () => {
            const error = deriveExpectingInvalidNameError("🙂");

            expect(error.message).toContain("Cannot derive a class name from '🙂'");
        });
    });

    describe("deriveKebabName — the CLI-name suggestion embedded in stubs", () => {
        test("strips the suffix and kebab-cases the camel boundaries", () => {
            expect(new CommandNameProbe().kebab("SendEmailsCommand")).toBe("send-emails");
        });

        test("works on a class name that never had the suffix", () => {
            expect(new CommandNameProbe().kebab("SendEmails")).toBe("send-emails");
        });

        test("digits stay attached to their preceding word and start a boundary before an upper-case letter", () => {
            expect(new CommandNameProbe().kebab("V2Command")).toBe("v2");
            expect(new CommandNameProbe().kebab("Send2EmailsCommand")).toBe("send2-emails");
        });

        test("consecutive capitals (acronyms) collapse into one lower-cased word", () => {
            expect(new CommandNameProbe().kebab("SyncHTTPCommand")).toBe("sync-http");
        });

        test("only one trailing suffix is stripped — 'CommandCommand' keeps its first word", () => {
            expect(new CommandNameProbe().kebab("CommandCommand")).toBe("command");
        });
    });
});
