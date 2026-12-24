import type {Store} from './store.ts';

// Track relevant local writes in SQLite so rolled-back edits also roll back the revision.
export function tableRevision(name: string, tables: string[]) {
  // The read statement is kept per database: the job list asks for the revision hundreds of times a request.
  const reads = new WeakMap<object, {get: () => unknown}>();
  return (db: Store['db']) => {
    if (!reads.has(db)) {
      db.exec(`CREATE TEMP TABLE ${name} (n INTEGER NOT NULL); INSERT INTO ${name} VALUES (0)`);
      // "table:col,col" counts only updates of those columns (a collect run touches timestamps constantly).
      for (const entry of tables) for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
        const [table, cols] = entry.split(':');
        const on = event === 'UPDATE' && cols ? `UPDATE OF ${cols}` : event;
        db.exec(`CREATE TEMP TRIGGER ${name}_${table}_${event} AFTER ${on} ON main.${table}
          BEGIN UPDATE ${name} SET n=n+1; END`);
      }
      const n = db.prepare(`SELECT n FROM ${name}`).pluck(), version = db.prepare('PRAGMA data_version').pluck();
      reads.set(db, {get: () => `${n.get()}:${version.get()}`});
    }
    return reads.get(db)!.get() as string;
  };
}
