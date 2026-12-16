// Composed over `live-app` as `modules/Wiki/Application/Contracts/WikiPageRepositoryInterface.ts`.
import type { AggregateRepositoryContract } from "#voltis/modules/Application/main";

import type { WikiPage } from "../../Domain/Entities/WikiPage";

// The pages the Application layer changes, in the repository's own
// verbs, with the two the table's version column adds: versionOf() to
// hand an editor the version they saw, and expectVersion() to check it
// when they save. WikiPageRepository implements it, and
// WikiServiceProvider binds the two.
export interface WikiPageRepositoryInterface extends AggregateRepositoryContract<WikiPage>
{
    versionOf(page: WikiPage): string;

    expectVersion(page: WikiPage, expectedVersion: number | bigint | string): void;
}
