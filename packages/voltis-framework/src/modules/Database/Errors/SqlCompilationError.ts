import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * The pure SQL layer could not compile a statement to its
 * `CompiledStatement` IR — before anything touched a driver.
 * The canonical cases: a `:name` placeholder with no matching
 * key in the parameters object, a parameters key with no placeholder,
 * or an interpolation the tagged compiler cannot represent.
 *
 * The compiler owns the message text because the failure modes are
 * heterogeneous; when the failure concerns one nameable parameter,
 * `parameterName` carries it structurally for programmatic use.
 */
export class SqlCompilationError extends DatabaseError
{
    public static override readonly displayName: string = "SqlCompilationError";

    public override readonly code = "database-sql-compilation-failed" as const;
    public readonly parameterName: string | null;

    public constructor(message: string, options?: { parameterName?: string; cause?: unknown })
    {
        super(message, options);
        this.name = "SqlCompilationError";
        this.parameterName = options?.parameterName ?? null;
    }
}
