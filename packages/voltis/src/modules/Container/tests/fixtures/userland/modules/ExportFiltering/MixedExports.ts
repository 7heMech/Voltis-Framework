export class ExportedFromMixed
{
    public identify(): string
    {
        return "mixed-exported";
    }
}

// Deliberately not exported. DependencyMapCompiler must skip non-exported class
// declarations so they are not added to the dependency map or the classNameIndex.
// Indexing them would pollute classNameIndex with entries that DependencyResolver
// could never instantiate (importedModule[className] is undefined for anything not
// named-exported) and would trigger spurious "Ambiguous class name" errors whenever
// a userland class shares a name with an internal non-exported helper.
class NonExportedHelper
{
    public identify(): string
    {
        return "non-exported-helper";
    }
}

// Referenced at module scope so `noUnusedLocals` does not flag the non-exported
// declaration — the TypeScript AST still contains the class declaration for the
// compiler to observe.
void NonExportedHelper;
