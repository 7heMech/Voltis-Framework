import { Shelf } from "./Shelf";

// A class with a constructor dependency, so a container built over the
// scan must read its parameters to build it.
export class Catalogue
{
    public constructor(public readonly shelf: Shelf)
    {
    }
}
