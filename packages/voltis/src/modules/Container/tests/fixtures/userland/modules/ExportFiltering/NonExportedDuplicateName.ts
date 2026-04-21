// Non-exported class whose name collides with the exported `DuplicateName` classes
// under modules/Collisions/FirstHome/ and modules/Collisions/SecondHome/.
//
// Before the export-filter fix in DependencyMapCompiler, this declaration would be
// added to the dependency map and classNameIndex, causing classNameIndex.get("DuplicateName")
// to return three entries — a spurious 3-way ambiguity that DependencyResolver
// would surface as an "Ambiguous class name" error, even though the non-exported
// class can never actually be resolved by the container (importedModule["DuplicateName"]
// is undefined for this file).
//
// With the fix in place, classNameIndex.get("DuplicateName") stays at exactly the
// two exported occurrences.
class DuplicateName
{
    public identify(): string
    {
        return "non-exported-duplicate";
    }
}

void DuplicateName;
