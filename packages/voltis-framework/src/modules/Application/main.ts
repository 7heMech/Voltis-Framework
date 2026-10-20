// The application layer's bases — application services, and action or
// query handlers — with what their transactional() takes, and the
// contract a module's aggregate repository contract extends. This is the
// application LAYER, between the interface and the domain; the System
// module's Application class, which boots and runs the app, is another
// thing.
export { Service } from "@voltis/modules/Application/Service";
export { Handler } from "@voltis/modules/Application/Handler";
export type { TransactionalOptions } from "@voltis/modules/Application/Types/TransactionalOptions";
export type { AggregateRepositoryContract } from "@voltis/modules/Application/Types/AggregateRepositoryContract";
