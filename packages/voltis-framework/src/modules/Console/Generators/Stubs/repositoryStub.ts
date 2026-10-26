/**
 * Stubs for `create:repository` — a repository under
 * `Infrastructure/Persistence/`, over one of the app's shared bases: a
 * `TableRepository` by default, an `AggregateRepository` with
 * `--aggregate`. With `--table`, a stub imports the table's declaration
 * by the names `create:table` gives it, and compiles once that
 * declaration exists (and, for an aggregate repository, its root);
 * without, it leaves a TODO to import the table under the placeholder
 * name `table`, and does not compile until that is done. The variants
 * share their parts — the table's TODO and each kind's class — so they
 * can never drift apart.
 */
const tableImportTodo: string = `// TODO: import the table this repository persists from its declaration
// under Schema/, and name it in place of \`table\` below — or regenerate
// with --table=<table name>, which writes both.
`;

const tableRepositoryTail: string = ` *
 * To make it an aggregate repository, when the rows become domain objects:
 *   1. extend AggregateRepository<typeof {{ tableReference }}, Root> from
 *      '@shared/Infrastructure/Persistence/AggregateRepository' instead;
 *   2. add toDomain(row) and toRow(root), mapping each row to its root
 *      and back.
 */
export class {{ className }} extends TableRepository<typeof {{ tableReference }}>
{
    public static override readonly displayName: string = '{{ className }}';

    protected readonly table = {{ tableReference }};
}
`;

const aggregateRepositoryTail: string = ` *
 * If the root owns parts, declare them with parts(), pass their type as
 * the third type argument, and take them as toDomain()'s second argument.
 */
export class {{ className }} extends AggregateRepository<typeof {{ tableReference }}, {{ rootName }}>
{
    public static override readonly displayName: string = '{{ className }}';

    protected readonly table = {{ tableReference }};

    protected toDomain(_row: InferRow<typeof {{ tableReference }}>): {{ rootName }}
    {
        // TODO: rebuild the root from its row, through its reconstitute() factory.
        throw new Error('Not yet implemented.');
    }

    protected toRow(_root: {{ rootName }}): InferInsert<typeof {{ tableReference }}>
    {
        // TODO: return the root's fields under the row's property names.
        throw new Error('Not yet implemented.');
    }
}
`;

export const repositoryStub: string = `import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { {{ tableReference }} } from '{{ tableImportPath }}';

/**
 * The {{ tableName }} table's repository: it finds the table's rows as
 * tracked objects, and stages the rows to insert, update and remove for
 * the request's commit to write.
${tableRepositoryTail}`;

export const repositoryWithoutTableStub: string = `import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
${tableImportTodo}
/**
 * A table repository: it finds the table's rows as tracked objects, and
 * stages the rows to insert, update and remove for the request's commit
 * to write.
${tableRepositoryTail}`;

export const aggregateRepositoryStub: string = `import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import { {{ tableReference }} } from '{{ tableImportPath }}';
import type { {{ rootName }} } from '{{ rootImportPath }}';
import type { InferInsert, InferRow } from 'voltis/database';

/**
 * The {{ tableName }} table's aggregate repository: it finds the table's
 * rows as {{ rootName }} roots, mapped by toDomain() and back by toRow(),
 * and stages the roots to insert, update and remove for the request's
 * commit to write.
${aggregateRepositoryTail}`;

export const aggregateRepositoryWithoutTableStub: string = `import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import type { {{ rootName }} } from '{{ rootImportPath }}';
import type { InferInsert, InferRow } from 'voltis/database';
${tableImportTodo}
/**
 * An aggregate repository: it finds the table's rows as {{ rootName }}
 * roots, mapped by toDomain() and back by toRow(), and stages the roots
 * to insert, update and remove for the request's commit to write.
${aggregateRepositoryTail}`;
