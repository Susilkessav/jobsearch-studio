// The backup keep rule, on its own so ops/backup.ts stays small (no server imports).
// Which backups stay (owner's choice: backups had reached 23 GB): the newest 3, the newest of each day for 7
// days, the newest of each week for 4 weeks, and any marked `keep`. About 12 copies, ~12 GB.
export function backupsToKeep(names: string[], now: number, marked: (name: string) => boolean = () => false) {
  const DAY = 86400000, seen = new Set<string>(), keep = new Set<string>();
  const at = (n: string) => Date.parse(n.slice(7).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));
  [...names].sort((a, b) => at(b) - at(a)).forEach((n, i) => {
    const t = at(n), age = (now - t) / DAY, day = `d${Math.floor(t / DAY)}`, week = `w${Math.floor(t / DAY / 7)}`;
    if (i < 3 || marked(n) || (age < 7 && !seen.has(day)) || (age < 28 && !seen.has(week))) keep.add(n);
    seen.add(day); seen.add(week);
  });
  return keep;
}
