/**
 * The demo dataset's PostgreSQL schema and MongoDB collections: the only places where the
 * index controls may work. database/mongodb/collections.ts defines the collections, and a
 * unit test checks that this list matches it.
 */
export const DEMO_POSTGRES_SCHEMA = 'shop';
export const DEMO_COLLECTIONS = ['customers', 'orders', 'products'] as const;

export const isDemoCollection = (name: string): boolean => (DEMO_COLLECTIONS as readonly string[]).includes(name);
