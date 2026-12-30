// Runs once, in mongosh, when the mongodb_data volume is empty.
// `db` is already set to MONGO_INITDB_DATABASE by the image's entrypoint.
// The server connects as this read-only user instead of root.

db.createUser({
  user: process.env.QLENS_APP_USER,
  pwd: process.env.QLENS_APP_PASSWORD,
  roles: [{ role: 'read', db: db.getName() }],
});
