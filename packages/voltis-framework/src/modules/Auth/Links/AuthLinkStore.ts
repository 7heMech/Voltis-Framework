import { AuthLinkKind } from "#voltis/modules/Auth/Enums/AuthLinkKind";
import type { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { MissingAuthTable } from "#voltis/modules/Auth/Internal/MissingAuthTable";
import { AuthLinksTable } from "#voltis/modules/Auth/Links/AuthLinksTable";
import { AuthLinkTokenFormat } from "#voltis/modules/Auth/Links/AuthLinkTokenFormat";
import { UserIdReferenceColumn } from "#voltis/modules/Auth/Schema/UserIdReferenceColumn";
import type { DeclaredAuthLinksTable } from "#voltis/modules/Auth/Types/DeclaredAuthLinksTable";
import type { IssuedLink } from "#voltis/modules/Auth/Types/IssuedLink";
import type { LockedUserRow } from "#voltis/modules/Auth/Types/LockedUserRow";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Hasher } from "#voltis/modules/Hashing/Hasher";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * The one class that reads and writes the two tables of mailed links:
 * the reset links, which a first-password link is one of, and the magic
 * links.
 *
 * - **Only a token's hash is stored.** The token is handed back once,
 *   as the link is made, for the email.
 * - **A link works once.** It is used by one `DELETE … RETURNING`
 *   statement, which also checks that it has not expired and that it
 *   was mailed to the address its user still has. Two requests with one
 *   token cannot both delete the row.
 * - **Every time is the database's own.** A link's expiry is computed
 *   in the statement that inserts it, and both the wait before another
 *   link is sent and a link's expiry are judged against the database's
 *   clock, so the
 *   clocks of an app's servers never have to agree.
 * - **Making and using a link are done under a lock on the user's
 *   row,** which the caller takes first with `UsersTable.lockRow()`.
 *   The methods that need it take the locked row, so they cannot be
 *   called without it.
 * - **Every statement goes through the query builder,** with every
 *   value bound, on the write side of the users table's connection.
 */
export class AuthLinkStore
{
    public static readonly displayName: string = "AuthLinkStore";

    private readonly tablesByKind: Readonly<Record<AuthLinkKind, DeclaredAuthLinksTable>>;

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        tableNames: { readonly resetTokens: string; readonly magicLinks: string },
        userIdType: UserIdType
    )
    {
        this.tablesByKind = {
            [AuthLinkKind.PasswordReset]: AuthLinksTable.declare(tableNames.resetTokens, userIdType),
            [AuthLinkKind.MagicLink]: AuthLinksTable.declare(tableNames.magicLinks, userIdType),
        };
    }

    /**
     * Whether a link of this kind was made for the user less than
     * `resendAfterMs` ago.
     */
    public async wasIssuedWithin(kind: AuthLinkKind, userId: SessionUserId, resendAfterMs: number): Promise<boolean>
    {
        const links = this.tablesByKind[kind];
        const connection = await this.writeConnection();

        return await MissingAuthTable.naming(links.$definition.name, async () => await connection.from(links)
            .where(links.userId.eq(UserIdReferenceColumn.cellOf(userId)))
            .where(links.createdAt.gt(now().minus(Duration.ofMilliseconds(resendAfterMs))))
            .exists());
    }

    /**
     * Makes a link of this kind for a locked user: it replaces the
     * user's earlier links of the kind, and lasts `lifetimeMs`. Nothing
     * is made when one was made less than `resendAfterMs` ago.
     */
    public async issue(lockedUser: LockedUserRow, kind: AuthLinkKind, lifetimeMs: number, resendAfterMs: number): Promise<IssuedLink>
    {
        if (await this.wasIssuedWithin(kind, lockedUser.id, resendAfterMs))
        {
            return { outcome: "too-soon" };
        }

        const links = this.tablesByKind[kind];
        const connection = await this.writeConnection();
        const tokenPair = AuthLinkTokenFormat.generate();

        await connection.delete(links)
            .where(links.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .execute();

        const insertedLink = await connection.insert(links)
            .values({
                id: Hasher.randomUuid(),
                userId: UserIdReferenceColumn.cellOf(lockedUser.id),
                email: lockedUser.emailAddress,
                tokenHash: tokenPair.hash,
                expiresAt: now().plus(Duration.ofMilliseconds(lifetimeMs)),
            })
            .returning(links.id, links.expiresAt)
            .firstOrFail();

        return {
            outcome: "issued",
            linkId: insertedLink.id,
            token: tokenPair.token,
            expiresAt: insertedLink.expiresAt,
        };
    }

    /**
     * The id of the user a link that still works was made for, or
     * `null` when no such link has this token hash. It only finds whose
     * row to lock: the link is used, and judged, by `use()`.
     */
    public async findUserIdOfUsableLink(kind: AuthLinkKind, tokenHash: string): Promise<SessionUserId | null>
    {
        const links = this.tablesByKind[kind];
        const connection = await this.writeConnection();

        const usableLink = await MissingAuthTable.naming(links.$definition.name, async () => await connection.from(links)
            .select(links.userId)
            .where(links.tokenHash.eq(tokenHash))
            .where(links.expiresAt.gt(now()))
            .first());

        return usableLink === null ? null : UserIdReferenceColumn.userIdOf(usableLink.userId);
    }

    /**
     * Uses a locked user's link, and answers whether there was one to
     * use: a link with this token hash that is theirs, has not expired,
     * and was mailed to the address they still have. The link is
     * deleted by the statement that finds it, so it is used once.
     */
    public async use(lockedUser: LockedUserRow, kind: AuthLinkKind, tokenHash: string): Promise<boolean>
    {
        const links = this.tablesByKind[kind];
        const connection = await this.writeConnection();

        const usedLink = await connection.delete(links)
            .where(links.tokenHash.eq(tokenHash))
            .where(links.expiresAt.gt(now()))
            .where(links.userId.eq(UserIdReferenceColumn.cellOf(lockedUser.id)))
            .where(links.email.eq(lockedUser.emailAddress))
            .returning(links.id)
            .first();

        return usedLink !== null;
    }

    /** Deletes one link, by its row's id: the one whose email could not be sent. */
    public async deleteById(kind: AuthLinkKind, linkId: string): Promise<void>
    {
        const links = this.tablesByKind[kind];

        await (await this.writeConnection()).delete(links).where(links.id.eq(linkId)).execute();
    }

    /** Deletes every link of a user, of both kinds. */
    public async deleteEveryLinkOf(userId: SessionUserId): Promise<void>
    {
        const connection = await this.writeConnection();

        for (const links of Object.values(this.tablesByKind))
        {
            await MissingAuthTable.naming(links.$definition.name, async () => await connection.delete(links)
                .where(links.userId.eq(UserIdReferenceColumn.cellOf(userId)))
                .execute());
        }
    }

    /** Deletes every link that has expired, of both kinds, and answers how many it deleted. */
    public async deleteExpired(): Promise<number>
    {
        const connection = await this.writeConnection();
        let deletedCount = 0;

        for (const links of Object.values(this.tablesByKind))
        {
            deletedCount += await MissingAuthTable.naming(links.$definition.name, async () => await connection.delete(links)
                .where(links.expiresAt.lte(now()))
                .execute());
        }

        return deletedCount;
    }

    private async writeConnection(): Promise<DatabaseConnection["write"]>
    {
        return await this.configuredAuth.usersTable("An auth link").writeConnection();
    }
}
