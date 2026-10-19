/**
 * Stubs for `create:repository` — a table repository under
 * `Infrastructure/Persistence/`, over the app's shared `TableRepository`
 * base. With `--table`, the stub imports the table's declaration by the
 * names `create:table` gives it, and compiles once that declaration
 * exists; without, it leaves a TODO to import the table under the
 * placeholder name `table`, and does not compile until that is done.
 * The two variants share their tail — the two steps that make the
 * repository an aggregate repository when its rows become domain
 * objects, and the class — so they can never drift apart.
 */
const repositoryTail: string = ` *
 * To make it an aggregate repository, when the rows become domain objects:
 *   1. extend AggregateRepository<typeof {{ tableReference }}, Root> from
 *      '@shared/Infrastructure/Persistence/AggregateRepository' instead;
 *   2. add toDomain(row) and toRow(root), mapping each row to its root
 *      and back.
 */
export class {{ className }} extends TableRepository<typeof {{ tableReference }}>
{
    protected readonly table = {{ tableReference }};
}
`;

export const repositoryStub: string = `import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { {{ tableReference }} } from '{{ tableImportPath }}';

/**
 * The {{ tableName }} table's repository: it finds the table's rows as
 * tracked objects, and stages the rows to insert, update and remove for
 * the request's commit to write.
${repositoryTail}`;

export const repositoryWithoutTableStub: string = `import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
// TODO: import the table this repository persists from its declaration
// under Schema/, and name it in place of \`table\` below — or regenerate
// with --table=<table name>, which writes both.

/**
 * A table repository: it finds the table's rows as tracked objects, and
 * stages the rows to insert, update and remove for the request's commit
 * to write.
${repositoryTail}`;
