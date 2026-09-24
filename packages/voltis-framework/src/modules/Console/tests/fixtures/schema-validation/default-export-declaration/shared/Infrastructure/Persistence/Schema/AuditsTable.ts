import { idPrimaryKey, table, text, timestamptz } from "@voltis/modules/Database/main";

// The shared-only root: nothing under `modules/`, and the one
// declaration is registered under the export name `default`.
// eslint-disable-next-line no-restricted-syntax -- a default-exported declaration registers like a named one; only the banned form proves it
export default table("audits", {
    id: idPrimaryKey(),
    action: text(),
    recordedAt: timestamptz("recorded_at"),
});
