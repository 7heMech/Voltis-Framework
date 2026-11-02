/**
 * Stubs for `create:resource` — an API resource under
 * `Interface/Resources/`, extending `Resource` from `voltis/http`. With
 * `--table`, the resource shapes the table's rows, typed by importing
 * the table's declaration under the names `create:table` gives it, and
 * compiles once that declaration exists; without, its input is a
 * placeholder alias over `object`, named after the resource, which a
 * TODO says to replace with the type it shapes. Both leave `toJson()`'s
 * fields as a TODO, and share their class body, so they can never drift
 * apart.
 */
const resourceClass: string = `export class {{ className }} extends Resource<{{ inputType }}>
{
    public static readonly displayName: string = '{{ className }}';

    public toJson({{ inputParameter }}: {{ inputType }})
    {
        return {
            // TODO: name each field a response carries, e.g. id: {{ inputParameter }}.id.
        };
    }
}
`;

export const resourceStub: string = `import { Resource } from 'voltis/http';

// TODO: replace this alias with the type the resource shapes — a DTO, a
// domain object, or a table's row, which --table=<table name> writes.
type {{ inputType }} = object;

/**
 * {{ inputType }} values as a response carries them: toJson() builds a
 * fresh object holding only the fields it names, so nothing reaches a
 * client until it is named there.
 */
${resourceClass}`;

export const resourceForTableStub: string = `import { Resource } from 'voltis/http';
import type { InferRow } from 'voltis/database';
import type { {{ tableReference }} } from '{{ tableImportPath }}';

/** A {{ tableName }} row, as the query builder and the table's repository hand it back. */
type {{ inputType }} = InferRow<typeof {{ tableReference }}>;

/**
 * The {{ tableName }} table's rows as a response carries them: toJson()
 * builds a fresh object holding only the fields it names, so a column
 * the table gains reaches no client until it is named there.
 */
${resourceClass}`;
