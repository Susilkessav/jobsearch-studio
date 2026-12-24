import Database from 'better-sqlite3';
import {mkdirSync,readFileSync,readdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
export const id=()=>randomUUID();
export const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const LIVE_DB=resolve('data/discovery.sqlite');
export function database(filename=LIVE_DB) {
  if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true});
  const db=new Database(filename);db.pragma('foreign_keys = ON');db.pragma('journal_mode = WAL');db.pragma('synchronous = FULL');db.pragma('busy_timeout = 5000');
  // the default 2 MB cache made nearly every query read the disk (a 1.2 GB file); 256 MB of cache and memory-mapped
  // reads keep the working set in memory. optimize refreshes the planner's statistics.
  db.pragma('cache_size = -262144');db.pragma('mmap_size = 1073741824');db.pragma('temp_store = MEMORY');
  const version=(db.prepare('select sqlite_version() version').get() as {version:string}).version;
  const [major,minor,patch]=version.split('.').map(Number);if(major<3||major===3&&(minor<51||minor===51&&patch<3))throw new Error(`SQLite ${version} is below the required WAL-safe runtime 3.51.3.`);
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT');
  for(const name of readdirSync(resolve('db/migrations')).filter(n=>n.endsWith('.sql')).sort()){
    const sql=readFileSync(resolve('db/migrations',name),'utf8');const checksum=hash(sql);const prior=db.prepare('SELECT checksum FROM schema_migrations WHERE name=?').get(name) as {checksum:string}|undefined;
    if(prior){if(prior.checksum!==checksum)throw new Error(`Migration ${name} checksum mismatch.`);continue;}
    db.transaction(()=>{db.exec(sql.replace(/^PRAGMA .*;$/gm,'').replace(/^BEGIN;|^COMMIT;$/gm,''));db.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(name,checksum,Date.now());})();
  }
  db.pragma("optimize");
  return db;
}
// Deleted rows leave empty pages that SQLite keeps in the file, and every backup copies them (355 MB of 1.8 GB).
// At the app's start only (main.ts), since nothing else can use the database meanwhile (about 5 s): once a quarter of the
// file is empty it is rewritten without them. A rewrite that fails (a full disk, a script holding the file) leaves the
// file as it was and Studio starts anyway. Events are ordered by rowid: retention.test.ts checks a rewrite keeps them.
export function reclaimSpace(db:Database.Database) {
  const n=(name:string)=>db.pragma(name,{simple:true}) as number;
  if(n('freelist_count')*4<n('page_count'))return false;
  try{
    db.pragma('temp_store = FILE'); // the rewrite's working copy is as big as the database: on disk, not in memory
    db.exec('VACUUM');db.pragma('wal_checkpoint(TRUNCATE)');return true;
  }catch(e){console.error(`The database's empty space was not reclaimed: ${(e as Error).message}`);return false;}
  finally{db.pragma('temp_store = MEMORY');}
}
