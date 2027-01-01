import fs from 'fs';
import path from 'path';
import { withSystemClient, closePool } from './pool';

function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(process.cwd(), '../db/migrations'),
    path.resolve(process.cwd(), 'db/migrations'),
    path.resolve(__dirname, '../../../db/migrations'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate db/migrations directory. Checked: ${candidates.join(', ')}`);
}

export async function runMigrations(): Promise<string[]> {
  const migrationsDir = resolveMigrationsDir();
  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const applied: string[] = [];

  await withSystemClient(async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existing = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations'
    );
    const appliedSet = new Set(existing.rows.map((r) => r.filename));

    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
          [file]
        );
        await client.query('COMMIT');
        applied.push(file);
        console.log(`[migrate] Applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  });

  return applied;
}

if (require.main === module) {
  runMigrations()
    .then(async (applied) => {
      console.log(
        applied.length > 0
          ? `[migrate] Completed ${applied.length} migration(s).`
          : '[migrate] Database is already up to date.'
      );
      await closePool();
    })
    .catch(async (err) => {
      console.error('[migrate] Failed:', err);
      await closePool();
      process.exit(1);
    });
}
