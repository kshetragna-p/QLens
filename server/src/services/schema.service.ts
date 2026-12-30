import type { MongoDbAdapter } from '../adapters/mongodb/mongodb-adapter.js';
import type { PostgresAdapter } from '../adapters/postgres/postgres-adapter.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { DatabaseSchema } from '../types/schema.js';

interface SchemaAdapters {
  postgres: Pick<PostgresAdapter, 'listTables'>;
  mongodb: Pick<MongoDbAdapter, 'listCollections'>;
}

export class SchemaService {
  constructor(private readonly adapters: SchemaAdapters) {}

  async getSchema(engine: DatabaseEngine, countExactly: boolean): Promise<DatabaseSchema> {
    if (engine === 'postgres') {
      return { engine, tables: await this.adapters.postgres.listTables(countExactly) };
    }
    return { engine, collections: await this.adapters.mongodb.listCollections(countExactly) };
  }
}
