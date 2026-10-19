/**
 * Stubs for `create:table` — a `table()` declaration under
 * `Infrastructure/Persistence/Schema/`, the one place an app's tables
 * are declared: a key column and the `timestamps()` pair, which
 * repository commits and query-builder writes stamp through the
 * `timestamps: true` option, with the columns left as a TODO. The two
 * variants share their docblock and their tail, and differ only in the
 * key line and the import that serves it — `idPrimaryKey()` by
 * default, `uuidPrimaryKey()` with `--uuid` — so they can never drift
 * apart.
 */
const tableDeclarationDocblock: string = `/**
 * The {{ tableName }} table as the query builder types it — a
 * declaration, not a migration: table() emits no DDL, so the database
 * must be kept in step with what is declared here.
 */
`;

const tableDeclarationTail: string = `    // TODO: declare the table's columns.
    ...timestamps(),
}, { timestamps: true });
`;

export const tableStub: string = `import { idPrimaryKey, table, timestamps } from 'voltis/database';

${tableDeclarationDocblock}export const {{ constName }} = table('{{ tableName }}', {
    id: idPrimaryKey(),
${tableDeclarationTail}`;

export const tableWithUuidKeyStub: string = `import { table, timestamps, uuidPrimaryKey } from 'voltis/database';

${tableDeclarationDocblock}export const {{ constName }} = table('{{ tableName }}', {
    id: uuidPrimaryKey(),
${tableDeclarationTail}`;
