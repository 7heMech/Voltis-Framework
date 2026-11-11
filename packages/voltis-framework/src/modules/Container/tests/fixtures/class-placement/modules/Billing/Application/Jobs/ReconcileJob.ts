// Shares its name with the Reports module's exported ReconcileJob, but is
// declared without an export, reached only through the function below.
class ReconcileJob
{
    public describe(): string
    {
        return "reconcile-billing";
    }
}

export function billingReconcileJobClass(): typeof ReconcileJob
{
    return ReconcileJob;
}
