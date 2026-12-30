export const DATABASE_ENGINES = ['postgres', 'mongodb'] as const;
export type DatabaseEngine = (typeof DATABASE_ENGINES)[number];
