// Where a job came from, as one key per kind of source. Imports say it on their task: the list or service
// as entity_id, and for "manual" the input_key's prefix (a captured post, the extension, a pasted link).
export function originOf(kind: string, entityId: string, inputKey: string, connector?: string | null): string {
  if (kind === 'collect') return connector || 'board';
  if (entityId !== 'manual') return entityId;
  const post = /^post:([a-z]+):/.exec(inputKey)?.[1];
  if (post) return `post-${post}`;
  if (inputKey.startsWith('ext-')) return 'extension';
  if (inputKey.startsWith('ledger:')) return 'ledger';
  if (inputKey.startsWith('tsenta:')) return 'tsenta';
  return 'pasted';
}

// An import you pressed yourself (the extension, or Import a job): not a hiring post's link, Tsenta or the old ledger.
export const isOwnImport = (entityId: string, inputKey: string) => entityId === 'manual' && !/^(post|tsenta|ledger):/.test(inputKey);
// The same rule for a query on tasks; change both together.
export const OWN_IMPORT_SQL = "(kind='import' AND entity_id='manual' AND input_key NOT GLOB 'post:*' AND input_key NOT GLOB 'tsenta:*' AND input_key NOT GLOB 'ledger:*')";
