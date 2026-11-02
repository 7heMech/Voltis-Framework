// Composed over `live-app` as `modules/Wiki/Interface/Controllers/WikiController.ts`.
import { Controller, HttpStatus, bindController } from "@voltis/modules/Http/main";
import type { Context, HttpResponse } from "@voltis/modules/Http/main";
import { StaleEntityError, db } from "@voltis/modules/Database/main";
import { app } from "@voltis/modules/System/main";
import { RewritePageAction } from "../../Application/Actions/RewritePage/RewritePageAction";
import { RewritePageHandler } from "../../Application/Actions/RewritePage/RewritePageHandler";
import { WritePageAction } from "../../Application/Actions/WritePage/WritePageAction";
import { WritePageHandler } from "../../Application/Actions/WritePage/WritePageHandler";
import { ShowPageHandler } from "../../Application/Queries/ShowPage/ShowPageHandler";
import { ShowPageQuery } from "../../Application/Queries/ShowPage/ShowPageQuery";
import { RecentPages } from "../../Application/Services/RecentPages";
import { wikiRevisions } from "../../Infrastructure/Persistence/Schema/WikiRevisionsTable";
import { WikiRevisionRepository } from "../../Infrastructure/Persistence/WikiRevisionRepository";
import { WritePageCommand } from "../Commands/WritePageCommand";
import { WritePageUnscopedCommand } from "../Commands/WritePageUnscopedCommand";
import { WriteRevisionRequest } from "../Requests/WriteRevisionRequest";

// The wiki over HTTP. Pages change through the module's handlers and its
// RecentPages service, each of which commits its own work; the revision
// log is the controller's own, staged through its table repository and
// committed by the controller. The import actions call a console command
// in-process, beside the request's own unit of work.
export class WikiControllerDefinition extends Controller
{
    public constructor(
        private readonly writePage: WritePageHandler,
        private readonly showPage: ShowPageHandler,
        private readonly rewritePage: RewritePageHandler,
        private readonly recentPages: RecentPages,
        private readonly revisions: WikiRevisionRepository,
    )
    {
        super();
    }

    // POST /wiki/pages: a new page, written by its handler's commit.
    public async write(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly slug: string; readonly body: string }>();
        const pageId = await this.writePage.handle(new WritePageAction(submission.slug, submission.body));

        return context.response.json({ id: pageId }, HttpStatus.CREATED);
    }

    // GET /wiki/pages/:id: the page as its editor sees it, with the
    // version they submit an edit against.
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json(await this.showPage.handle(new ShowPageQuery(Number(context.request.params.id))));
    }

    // PUT /wiki/pages/:id: an editor's rewrite, from the version they
    // saw. A page saved since they saw it is a 409 naming why.
    public async rewrite(context: Context): Promise<HttpResponse>
    {
        const edit = await context.request.json<{ readonly body: string; readonly version: string }>();

        try
        {
            const version = await this.rewritePage.handle(
                new RewritePageAction(Number(context.request.params.id), edit.body, edit.version)
            );

            return context.response.json({ version: version });
        }
        catch (rewriteError)
        {
            if (rewriteError instanceof StaleEntityError)
            {
                return context.response.json({ code: rewriteError.code, reason: rewriteError.reason }, HttpStatus.CONFLICT);
            }

            throw rewriteError;
        }
    }

    // POST /wiki/recent/rewrite: rewrites the page viewed most recently,
    // through the singleton that kept it.
    public async rewriteRecent(context: Context): Promise<HttpResponse>
    {
        const edit = await context.request.json<{ readonly body: string }>();

        await this.recentPages.rewriteLatest(edit.body);

        return context.response.json({ rewritten: true });
    }

    // POST /wiki/revisions: a revision from a client's form. Only the
    // fields its request's schema declares come back from validate(), so
    // spreading them onto the row can set no other column.
    public async writeRevision(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.validate(WriteRevisionRequest);

        this.revisions.stage(this.revisions.make({ ...submission }));
        await this.commit();

        return context.response.json({ written: true }, HttpStatus.CREATED);
    }

    // POST /wiki/imports: stages the import's revision, has wiki:write
    // write the page, counts the revisions stored while the command ran,
    // then commits the revision.
    public async importPage(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly slug: string; readonly body: string }>();

        this.revisions.stage(this.revisions.make({ slug: submission.slug, note: "imported" }));

        const commandResult = await app().callCommand(WritePageCommand, [submission.slug, submission.body]);
        const revisionsWhileCommandRan = await db().write.from(wikiRevisions).count();

        await this.commit();

        return context.response.json({ exitCode: commandResult.exitCode, revisionsWhileCommandRan: revisionsWhileCommandRan });
    }

    // POST /wiki/imports/after-revision: commits the import's revision
    // first, then has wiki:write write the page.
    public async importPageAfterRevision(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly slug: string; readonly body: string }>();

        this.revisions.stage(this.revisions.make({ slug: submission.slug, note: "imported" }));
        await this.commit();

        const commandResult = await app().callCommand(WritePageCommand, [submission.slug, submission.body]);

        return context.response.json({ exitCode: commandResult.exitCode });
    }

    // POST /wiki/imports/in-transaction: has wiki:write write the page
    // while the request holds a beginTransaction() handle on the same
    // connection, then rolls the handle back.
    public async importPageInsideTransaction(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly slug: string; readonly body: string }>();
        const transaction = await db().beginTransaction();

        try
        {
            const commandResult = await app().callCommand(WritePageCommand, [submission.slug, submission.body]);

            return context.response.json({ exitCode: commandResult.exitCode });
        }
        finally
        {
            await transaction.rollback();
        }
    }

    // POST /wiki/imports/unscoped: stages the import's revision, has
    // wiki:write-unscoped try to write the page, then commits the
    // revision whatever the command did.
    public async importPageUnscoped(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly slug: string; readonly body: string }>();

        this.revisions.stage(this.revisions.make({ slug: submission.slug, note: "imported" }));

        const commandResult = await app().callCommand(WritePageUnscopedCommand, [submission.slug, submission.body]);

        await this.commit();

        return context.response.json({ exitCode: commandResult.exitCode });
    }
}

export const WikiController = bindController(WikiControllerDefinition);
