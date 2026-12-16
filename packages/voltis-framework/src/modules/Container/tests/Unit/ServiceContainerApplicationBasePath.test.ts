import { describe, expect, test } from "bun:test";

import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * A framework module whose services read files kept under the
 * application's root, as the View module reads the front-end build,
 * finds the root through the container it registers on. The root is
 * the one the container was built with, as given.
 */

describe("ServiceContainer.applicationBasePath", () =>
{
    test("is the root the container was built with", () =>
    {
        const container = new ServiceContainer({
            basePath: "/srv/shop",
            dependencyMap: new Map(),
            classNameIndex: new Map(),
        });

        expect(container.applicationBasePath).toBe("/srv/shop");
    });
});
