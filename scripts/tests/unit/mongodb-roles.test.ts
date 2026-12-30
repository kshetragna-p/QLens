import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { defineRole, type Privilege } from '../../dataset/mongodb/mongodb-dataset.js';

/** A stand-in for the admin database that keeps one role's privileges. */
function fakeAdmin(initial: Privilege[] | null) {
  let privileges = initial;
  const commands: Record<string, unknown>[] = [];
  const admin = {
    command: (command: Record<string, unknown>) => {
      commands.push(command);
      if ('rolesInfo' in command) return Promise.resolve({ roles: privileges ? [{ privileges }] : [] });
      privileges = command.privileges as Privilege[];
      return Promise.resolve({ ok: 1 });
    },
  } as unknown as Db;
  return { admin, commands, privileges: () => privileges };
}

const forDatabase = (database: string): Privilege[] => [
  { resource: { db: database, collection: '' }, actions: ['createIndex', 'dropIndex'] },
  { resource: { db: `${database}_meta`, collection: 'index_changes' }, actions: ['find', 'insert'] },
];

describe('seeding a MongoDB role', () => {
  it('creates the role when it does not exist', async () => {
    const fake = fakeAdmin(null);
    await defineRole(fake.admin, 'r', 'qlens', forDatabase('qlens'));
    expect(fake.commands.at(-1)).toMatchObject({ createRole: 'r' });
    expect(fake.privileges()).toEqual(forDatabase('qlens'));
  });

  it('keeps the working database\u2019s rights when a test database is seeded', async () => {
    const fake = fakeAdmin(forDatabase('qlens'));
    await defineRole(fake.admin, 'r', 'qlens_dataset_test', forDatabase('qlens_dataset_test'));
    const databases = fake.privileges()?.map(({ resource }) => resource.db);
    expect(databases).toEqual(['qlens', 'qlens_meta', 'qlens_dataset_test', 'qlens_dataset_test_meta']);
  });

  it('replaces, not duplicates, the privileges of the database being seeded again', async () => {
    const fake = fakeAdmin([...forDatabase('qlens'), { resource: { db: 'qlens', collection: 'old' }, actions: ['find'] }]);
    await defineRole(fake.admin, 'r', 'qlens', forDatabase('qlens'));
    expect(fake.privileges()).toEqual(forDatabase('qlens'));
  });

  it('keeps one cluster privilege', async () => {
    const cluster: Privilege = { resource: { cluster: true }, actions: ['serverStatus'] };
    const fake = fakeAdmin([cluster, ...forDatabase('qlens')]);
    await defineRole(fake.admin, 'r', 'other', [cluster, ...forDatabase('other')]);
    expect(fake.privileges()?.filter(({ resource }) => resource.cluster)).toHaveLength(1);
  });
});
