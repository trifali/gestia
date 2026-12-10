import { HttpError } from 'wasp/server';
import * as z from 'zod';

export function ensureArgsSchemaOrThrowHttpError<Schema extends z.ZodType>(
  schema: Schema,
  rawArgs: unknown
): z.infer<Schema> {
  const parseResult = schema.safeParse(rawArgs);
  if (!parseResult.success) {
    console.error(parseResult.error);
    throw new HttpError(400, 'Operation arguments validation failed', { errors: parseResult.error.issues });
  } else {
    return parseResult.data;
  }
}

/**
 * Keeps only the named plain-value fields of an object received from the client.
 *
 * An operation must never hand its arguments to Prisma's `data` as they came.
 * `data` also accepts nested writes (`company: { update: { users: … } }`), so a
 * forged call to an operation meant to edit one row can reach any related
 * table: other users, their admin flag, their sessions. TypeScript argument
 * types are not checked at runtime; this list is.
 *
 * A field that was not sent (`undefined`) is left out. An object where a plain
 * value is expected is refused instead of being passed on.
 */
export function pickFields<T extends object, K extends keyof T>(
  source: T,
  fields: readonly K[]
): Pick<T, K> {
  const picked = {} as Pick<T, K>;
  for (const field of fields) {
    const value = (source as any)?.[field];
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      throw new HttpError(400, `Valeur invalide pour « ${String(field)} ».`);
    }
    picked[field] = value;
  }
  return picked;
}
