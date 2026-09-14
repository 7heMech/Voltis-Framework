/** The redaction-safe identity of a statement for logs and errors: its text and its parameter COUNT, never a value. */
export type StatementDescription = {
    readonly sql: string;
    readonly parameterCount: number;
};
