import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// Every export here except `things` is something the scan must pass
// over without a finding: a factory, strings, numbers, `null`, plain
// objects, a non-enum column definition, a table reference nested
// inside an object, and a default export that is not a declaration.
export function declareThings<Name extends string>(tableName: Name)
{
    return table(tableName, {
        id: idPrimaryKey(),
        label: text(),
    });
}

export const things = declareThings("things");

export const thingsCreateStatement = "create table if not exists things (id bigint generated always as identity primary key, label text not null)";

export const thingsSettings = { retentionDays: 30 };

export const optionalNote = text().nullable();

export const thingsVersion = 3;

export const nothing = null;

export const nested = { inner: declareThings("nested_things") };

// eslint-disable-next-line no-restricted-syntax -- a default export that is no declaration must be passed over; only the banned form proves it
export default "not a table";
