/**
 * JSON that enters tree-web (a record it saved, a child's stdout, an HTTP body) is read as a type
 * only once its shape is checked: a Joi schema next to the type, or narrow.ts's `isObject` for a
 * plain object (`field(body, 'version')`: unknown, undefined off an object). No `JSON.parse(x) as T`.
 *
 *   const run = shaped(JSON.parse(text), RUN_SCHEMA);          // Run | undefined
 *   const session = mustShape('session.json', raw, SESSION_SCHEMA);   // Session, or a throw
 */
import Joi from './vendor/joi';

/** Unknown keys stay (another version's fields), nothing is converted, the first mismatch is told. */
const READ: Joi.ValidationOptions = { allowUnknown: true, convert: false };

/** A string field of a read record; unlike Joi's default, `''` is a string too. */
export const TEXT = Joi.string().allow('');

/** A JSON object of strings (TREE_WEB_DEPLOY_URLS, `--uploads`). */
export const STRING_MAP_SCHEMA = Joi.object<Record<string, string>>().pattern(Joi.string(), TEXT);

/** `value` when it has `schema`'s shape, else undefined. */
export function shaped<T>(value: unknown, schema: Joi.AnySchema<T>): T | undefined {
  const r = schema.validate(value, READ);
  return r.error ? undefined : r.value;
}

/** `value` when it has `schema`'s shape, else a throw: `<what>: <the first mismatch>`. */
export function mustShape<T>(what: string, value: unknown, schema: Joi.AnySchema<T>): T {
  const r = schema.validate(value, READ);
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.value;
}
