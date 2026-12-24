import {checkLane} from './background-status.ts';
import {database, reclaimSpace} from './db.ts';
import {Store} from './store.ts';
import {Worker} from './worker.ts';
import {createApp} from './api.ts';
import {startRunner} from './runner.ts';
import {laneTick} from './lanes.ts';
import {closeCareersBrowser} from './careers-browser.ts';
import {commitOf} from './live-code.ts';
process.env.STUDIO_COMMIT = commitOf() || '';
const db=database(process.env.DISCOVERY_DB);reclaimSpace(db);const store=new Store(db);const worker=new Worker(store,undefined,{autoTriage:true,mail:true,lists:true,followBoards:true,pace:true});const app=await createApp(store);
const port=Number(process.env.PORT||4328);await app.listen({host:'127.0.0.1',port});
worker.start();
const stopRunner = startRunner(store,port);
// A backup every day (health.ts): checked hourly, run when the newest is over 23 hours old; only in the app.
const {dailyBackup} = await import('./health.ts');
const {settleFollowups} = await import('./followups.ts');
settleFollowups(store); // status follow-ups an answer, a closing or a taken-down posting settled (phase 5)
const {readPoolForms, recheckStopped} = await import('./forms.ts');
// Queued applications' forms, read ahead a few an hour, so their questions reach Needs you before the run.
const readAhead = () => void readPoolForms(store, {queued: true, limit: 10}).catch(() => {});
const backupTimer = setInterval(() => { dailyBackup(store); settleFollowups(store); readAhead(); void recheckStopped(store).catch(() => {}); }, 3600000); backupTimer.unref();
// Lane C (lanes.ts): every 10 minutes, pick by your rule and approve by rule what is ready; only in the app, not tests.
let laneCheck: Promise<void> | null = null;
const laneTimer = setInterval(() => {
  laneCheck ??= checkLane(() => laneTick(app, store)).finally(() => { laneCheck = null; });
}, 10 * 60000);
console.log(`Job discovery inbox: http://127.0.0.1:${port} · local only · ${process.env.DISCOVERY_DB||'data/discovery.sqlite'}`);
let closing=false;async function close(){if(closing)return;closing=true;clearInterval(laneTimer);await Promise.all([worker.stop(),stopRunner(),closeCareersBrowser(),laneCheck]);await app.close();db.close();process.exit(0);}
process.on('SIGINT',()=>void close());process.on('SIGTERM',()=>void close());
