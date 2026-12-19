import type postgres from 'postgres';
import { cutName, PRESET_NAME_MAX_LENGTH } from '../../libs/preset-schema/src';

// Who a name is unique among: a public one among the public presets and those of its owner, a private one among the
// presets of its owner alone (the indexes of 012_private.sql); case-insensitively, a hidden preset keeps its name too
// (shown again, it has it; a private one of the site its account left holds none: utils/auth.ts). `exceptId`: the
// preset whose name it is
export interface NameScope {
  ownerId?: string | null;
  isPrivate?: boolean;
  exceptId?: string;
}

export const isNameTaken = async (
  sql: postgres.ISql,
  name: string,
  { ownerId = null, isPrivate = false, exceptId }: NameScope = {}
) => {
  const rows = await sql`
    SELECT 1 FROM presets WHERE lower(name) = lower(${name}) ${exceptId ? sql`AND id <> ${exceptId}` : sql``}
      AND (${isPrivate ? sql`false` : sql`NOT private`} ${ownerId ? sql`OR owner_id = ${ownerId}` : sql``})
    LIMIT 1`;
  return rows.length > 0;
};

// the first name of the scope free after `name`: "Pad (2)", "Pad (3)"…
export const freeName = async (sql: postgres.ISql, name: string, scope: NameScope) => {
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${cutName(name, PRESET_NAME_MAX_LENGTH - suffix.length).trim()}${suffix}`;
    if (!(await isNameTaken(sql, candidate, scope))) return candidate;
  }
};
