import type Database from 'better-sqlite3';

/** Reconstruct the v10 shape before testing earlier incremental migrations. */
export function removeScopeDesignSchema(db: Database.Database) {
  db.exec('ALTER TABLE questions DROP COLUMN scope_revision_id');
  for (const field of ['workflow_version', 'current_scope_revision_id', 'current_design_revision_id', 'design_return_count', 'selected_option_id']) db.exec(`ALTER TABLE tasks DROP COLUMN ${field}`);
  db.exec('DROP TABLE design_revisions; DROP TABLE scope_revisions; ALTER TABLE agent_runs DROP COLUMN token_usage_json; DELETE FROM schema_migrations WHERE version>=11');
}
