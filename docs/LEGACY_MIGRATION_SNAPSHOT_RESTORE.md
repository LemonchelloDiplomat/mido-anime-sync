# Isolated migration snapshot and restore

## Purpose

The snapshot tool provides a rollback artifact and a repeatable restore test for the isolated migration schema v1. It does not connect the new schema to the application runtime.

Tool URL during local development:

`http://127.0.0.1:5173/__dev/legacy-migration-snapshot.html`

## Export

- Accepts only an existing database named `midahoshi-anime-sync-test-migration-<UUIDv4>`.
- Checks the exact seven-store schema.
- Reads all stores in one readonly IndexedDB transaction.
- Runs the existing compatibility inspector before producing a snapshot.
- Exports all records, counts, the mapping-plan digest, per-store SHA-256 digests, and an overall data digest to a JSON file.
- Does not write to or delete the source database.

## Restore

- Validates the snapshot format, schema version, source namespace, exact store set, counts, and SHA-256 digests before creating a database.
- Generates a new UUID database name in the reserved test namespace.
- Refuses to reuse an existing database.
- Writes the seven stores in one readwrite transaction.
- Reads all stores back and compares the overall and per-store digests.
- Runs the compatibility inspector against the restored database.
- Deletes only the newly-created restore target if this operation fails.

## Safety boundary

Neither export nor restore opens the primary `midahoshi-anime-sync` database. Restore never writes into the source test database. The application does not use the restored test schema. No live migration, schema switch, or destructive cleanup is part of this stage.

## Verification

Run:

```powershell
npm test
npm run build
```

The automated tests cover successful export/restore, byte-content fingerprint equivalence, preservation of legacy sidecar records, tampered snapshot rejection before database creation, and refusal to snapshot the primary database.
