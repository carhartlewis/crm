import { createDb, type Db } from "@comp/core/db";
import { Context, Effect, Layer } from "effect";
import { Postgres } from "./postgres.ts";

/** Prisma 8 client over the shared pool (`Postgres`). */
export class Database extends Context.Service<Database, Db>()("@comp/api/platform/Database") {
  static readonly layer = Layer.effect(
    Database,
    Effect.gen(function* () {
      return createDb(yield* Postgres);
    }),
  );
}
