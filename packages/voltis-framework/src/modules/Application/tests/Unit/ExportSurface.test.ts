import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import * as applicationBarrel from "@voltis/modules/Application/main";
import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Handler } from "@voltis/modules/Application/Handler";
import { Job } from "@voltis/modules/Application/Job";
import { Listener } from "@voltis/modules/Application/Listener";
import { Publisher } from "@voltis/modules/Application/Publisher";
import { Service } from "@voltis/modules/Application/Service";
import { Subscriber } from "@voltis/modules/Application/Subscriber";
import type { AggregateRepositoryContract, TransactionalOptions } from "@voltis/modules/Application/main";
import type { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";

describe("voltis/application export surface", () => {
    test("the runtime surface is exactly the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every VALUE
        // the barrel ships. A new export is a public-API decision and
        // must be made here deliberately.
        expect(Object.keys(applicationBarrel).sort()).toEqual([
            "ApplicationEvent",
            "Handler",
            "Job",
            "Listener",
            "Publisher",
            "Service",
            "Subscriber",
        ]);
    });

    test("the barrel re-exports the same bases the framework declares — one identity, one prototype chain", () => {
        expect(applicationBarrel.Handler).toBe(Handler);
        expect(applicationBarrel.Service).toBe(Service);
        expect(applicationBarrel.Job).toBe(Job);
        expect(applicationBarrel.ApplicationEvent).toBe(ApplicationEvent);
        expect(applicationBarrel.Listener).toBe(Listener);
        expect(applicationBarrel.Subscriber).toBe(Subscriber);
        expect(applicationBarrel.Publisher).toBe(Publisher);
    });

    test("the transaction options and the aggregate repository contract are nameable from the barrel, and stay type-only", () => {
        // Compile-time half (held by `bun run typecheck`): both resolve
        // from the barrel, the Database module's own declarations that
        // the barrel re-exports.
        const options: TransactionalOptions<number> = { retries: 1, afterCommit: (published: number) => void published };
        const readsByKey = (contract: AggregateRepositoryContract<AggregateRoot<number>>): unknown => contract.find(1);

        expect([options.retries, typeof readsByKey]).toEqual([1, "function"]);

        // Runtime half: a type export carries no runtime key.
        for (const typeName of ["TransactionalOptions", "AggregateRepositoryContract"])
        {
            expect(typeName in applicationBarrel).toBe(false);
        }
    });

    test("nothing of another layer's leaks — the unit of work, the repository bases, the other bases and the app bootstrapper stay off this barrel", () => {
        // The unit of work and the repository bases are the Database
        // module's; Controller, Middleware and Command are the interface
        // layer's bases; Application, though it shares the layer's name,
        // is the System module's bootstrapper.
        for (const foreignName of [
            "UnitOfWorkGateway",
            "UnitOfWorkEngine",
            "AggregateRepository",
            "TableRepository",
            "Controller",
            "Middleware",
            "Command",
            "Application",
        ])
        {
            expect(foreignName in applicationBarrel).toBe(false);
        }
    });

    test("package.json maps './application' to the module barrel, so userland 'voltis/application' imports resolve", () => {
        // Drift guard over the real package definition: the barrel alone
        // is unreachable from userland unless the export entry exists.
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./application"]).toBe("./src/modules/Application/main.ts");
    });
});
