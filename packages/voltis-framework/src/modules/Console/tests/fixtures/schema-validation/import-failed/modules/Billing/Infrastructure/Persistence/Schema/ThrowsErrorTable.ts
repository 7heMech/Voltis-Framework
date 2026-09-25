// The class name and the instance's `name` deliberately differ: what
// reaches the report is the instance field, which survives a minifier
// mangling the class.
class Custom extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "CustomFailure";
    }
}

throw new Custom("the declaration threw while being imported");
