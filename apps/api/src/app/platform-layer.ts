import { Layer } from "effect";
import { Brand } from "../platform/brand.ts";
import { Database } from "../platform/database.ts";
import { Electric } from "../platform/electric.ts";
import { ChatFiles, Images } from "../platform/images.ts";
import { Kv } from "../platform/kv.ts";
import { Postgres } from "../platform/postgres.ts";

/** The raw clients: one pg pool, Prisma 8 on that pool, the Redis kv, and context.dev on the kv. */
const ClientsLayer = Layer.mergeAll(Database.layer, Brand.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(Postgres.layer, Kv.layer)),
);

/**
 * Shared platform services. They need only `AppConfig`; every domain layer above reads them, so
 * they stay exposed.
 */
export const PlatformLayer = Layer.mergeAll(Images.layer, ChatFiles.layer, Electric.layer).pipe(
  Layer.provideMerge(ClientsLayer),
);
