import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { SessionUserIdError } from "@voltis/modules/Session/Errors/SessionUserIdError";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Implements `voltis session:revoke`: signs one user out on every device
 * (`--user=<id>`), or signs out everyone the app has a session for
 * (`--everyone`), by deleting the sessions. Each stops working on its
 * next request. It runs whether or not sessions are on.
 *
 * `--everyone` deletes every session in the store, every user's and every
 * guest's, so it asks first, and fails when it cannot ask, unless
 * `--force` is passed.
 */
export class SessionRevokeCommand extends Command
{
    public static override readonly displayName: string = "SessionRevokeCommand";

    public static readonly signature = defineSignature("session:revoke")
        .option("user", {
            description: "Sign out one user, on every device, by the user's id",
        })
        .flag("everyone", {
            description: "Sign out EVERY user and guest: deletes every session in the store",
        })
        .flag("force", {
            description: "With --everyone, skip the confirmation",
        });

    public static readonly description = "Sign out one user (--user=<id>), or every user and guest (--everyone).";

    /** A user id given as digits is a number, as a `bigint` column's id is; anything else is passed on as text. */
    private static readonly DIGITS_PATTERN: RegExp = /^[0-9]+$/u;

    public async handle(input: Input<typeof SessionRevokeCommand.signature>): Promise<number>
    {
        const userIdText = input.option("user");
        const revokesEveryone = input.option("everyone");

        if ((userIdText !== undefined) === revokesEveryone)
        {
            this.fail(
                "Pass --user=<id> to sign out one user on every device, or --everyone to sign out every user and guest.",
                Command.INVALID
            );
        }

        const application = this.context.application;

        if (application === null)
        {
            this.fail("session:revoke needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        const sessions = await application.container.resolve(SessionManager);

        if (userIdText !== undefined)
        {
            return await this.revokeSessionsOfUser(sessions, userIdText);
        }

        if (input.option("force") === false && await this.confirmRevokingEveryone() === false)
        {
            this.io.comment("No session was revoked.");

            return Command.FAILURE;
        }

        const revokedCount = await sessions.revokeEverySession();

        this.io.success(`Signed out every user and guest: revoked all ${revokedCount} session(s) in the store.`);

        return ExitCode.Success;
    }

    private async revokeSessionsOfUser(sessions: SessionManager, userIdText: string): Promise<number>
    {
        const safeUserId = this.io.sanitise(userIdText);
        let revokedCount: number;

        try
        {
            revokedCount = await sessions.revokeAllForUser(SessionRevokeCommand.userIdOf(userIdText));
        }
        catch (failure)
        {
            if (failure instanceof SessionUserIdError)
            {
                const expectedForm = failure.expectedType === "bigint"
                    ? "a whole number no larger than 9007199254740991"
                    : "a uuid";

                this.fail(
                    `'${safeUserId}' is not a user id sessions can hold: session.userIdType is '${failure.expectedType}', ` +
                    `which takes ${expectedForm}.`,
                    Command.INVALID
                );
            }

            throw failure;
        }

        if (revokedCount === 0)
        {
            this.io.comment(`User '${safeUserId}' had no sessions to revoke.`);
        }
        else
        {
            this.io.success(`Revoked ${revokedCount} session(s) of user '${safeUserId}'.`);
        }

        return ExitCode.Success;
    }

    /** Asks before signing everyone out, failing when there is no one to ask. */
    private async confirmRevokingEveryone(): Promise<boolean>
    {
        if (this.io.interactive === false)
        {
            this.fail(
                "--everyone deletes every session in the store and signs out every user and guest. " +
                "Pass --force as well to do that without being asked."
            );
        }

        return await this.io.confirm(
            "Delete EVERY session in the store? Every user and every guest will be signed out, on every device.",
            { default: false }
        );
    }

    private static userIdOf(userIdText: string): SessionUserId
    {
        return SessionRevokeCommand.DIGITS_PATTERN.test(userIdText) ? Number(userIdText) : userIdText;
    }
}
