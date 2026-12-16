import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { ConnectionTargetDescriber } from "#voltis/modules/Database/Internal/ConnectionTargetDescriber";
import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

function targetWith(password: string | null): ResolvedConnectionTarget
{
    return {
        connectionName: "primary",
        side: ConnectionSide.Write,
        host: "db.example.test",
        port: 6543,
        database: "app_db",
        username: "app_user",
        password,
        ssl: null,
        applicationName: "app",
        searchPath: null,
        statementTimeoutMs: null,
        connectTimeoutMs: null,
    };
}

describe("ConnectionTargetDescriber", () => {
    describe("describeTarget — the ONE redacted rendering every message uses", () => {
        test("a password renders as *** and the literal value is absent", () => {
            const description = ConnectionTargetDescriber.describeTarget(targetWith("s3cret-value"));

            expect(description).toBe("postgres://app_user:***@db.example.test:6543/app_db");
            expect(description).not.toContain("s3cret-value");
        });

        test("a null password renders with no colon at all — nothing suggests a credential exists", () => {
            const description = ConnectionTargetDescriber.describeTarget(targetWith(null));

            expect(description).toBe("postgres://app_user@db.example.test:6543/app_db");
        });

        test("redaction is content-independent — passwords containing @ or : still render as exactly ***", () => {
            // A password shaped like URL syntax must not distort the
            // rendering or leak through it.
            const trickyPassword = "p@ss:word@";
            const description = ConnectionTargetDescriber.describeTarget(targetWith(trickyPassword));

            expect(description).toBe("postgres://app_user:***@db.example.test:6543/app_db");
            expect(description).not.toContain(trickyPassword);
        });

        test("an empty-string password still redacts — present is present, whatever its length", () => {
            expect(ConnectionTargetDescriber.describeTarget(targetWith("")))
                .toBe("postgres://app_user:***@db.example.test:6543/app_db");
        });
    });

    describe("describeUnresolvedEntry — failures before a target exists", () => {
        test("names the config entry by connection name and side", () => {
            expect(ConnectionTargetDescriber.describeUnresolvedEntry("primary", ConnectionSide.Read))
                .toBe("connection 'primary' (read)");
            expect(ConnectionTargetDescriber.describeUnresolvedEntry("analytics", ConnectionSide.Write))
                .toBe("connection 'analytics' (write)");
        });
    });
});
