/**
 * Checks that narrow an unknown value (parsed JSON, a stored value) to a type, without Joi: the Bun
 * code (shape.ts's users) and page.ts share them, and page.ts is bundled for the browser, where Joi
 * would add ~150 KB. Bun code checks a whole record with a Joi schema (shape.ts); the page checks
 * what the server sends with a guard built from one check per field (`isShape`):
 *
 *   const isRepo = isShape<Repo>({ name: isString, sha: isString, on_remote: isBoolean });
 *   const isRun = isShape<Run>({ id: isString, steps: arrayOf(isStep), pane: opt(isString) });
 *
 * Nothing here may import Bun, node or a package.
 */

/** Whether `value` is an object (a parsed JSON object or array), so its fields can be read. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Whether `value` is one of `list` (a fixed set's values), and so of that set's type. */
export const isOneOf = <T>(list: readonly T[], value: unknown): value is T =>
  list.some((x) => x === value);

/** `value[key]`, or undefined when `value` is not an object. */
export const field = (value: unknown, key: string | number): unknown =>
  isObject(value) ? value[key] : undefined;

/** A check that `value` is a T. */
export type Guard<T> = (value: unknown) => value is T;
/** An optional field's check (`opt(guard)`): the field may be missing or undefined. */
interface Opt<T> {
  readonly opt: Guard<T>;
}
/**
 * One check per field of T, none left out: an optional field (undefined allowed) takes `opt(…)`,
 * a required one a guard, so a spec can't take a field the type allows to be missing as required.
 * An index signature (`[field: string]: unknown`) is not checked.
 */
export type Spec<T> = {
  readonly [
    K in keyof T as string extends K ? never : number extends K ? never : K
  ]-?: undefined extends T[K] ? Opt<Exclude<T[K], undefined>> : Guard<T[K]>;
};

export const isString = (value: unknown): value is string => typeof value === 'string';
export const isNumber = (value: unknown): value is number => typeof value === 'number';
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
export const opt = <T>(guard: Guard<T>): Opt<T> => ({ opt: guard });

/** Exactly `literal` (a `kind`, an `ok: true`). */
export const isLiteral =
  <const T extends string | boolean>(literal: T): Guard<T> =>
  (value): value is T =>
    value === literal;
/** One of a union's strings, each a key of `members` (`Record<Union, true>`, so none is left out). */
export const isKeyOf =
  <T extends string>(members: Readonly<Record<T, true>>): Guard<T> =>
  (value): value is T =>
    typeof value === 'string' && Object.hasOwn(members, value);
export const orNull =
  <T>(guard: Guard<T>): Guard<T | null> =>
  (value): value is T | null =>
    value === null || guard(value);
export const either =
  <A, B>(a: Guard<A>, b: Guard<B>): Guard<A | B> =>
  (value): value is A | B =>
    a(value) || b(value);
export const both =
  <A, B>(a: Guard<A>, b: Guard<B>): Guard<A & B> =>
  (value): value is A & B =>
    a(value) && b(value);
export const arrayOf =
  <T>(guard: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every((x) => guard(x));
/** A JSON object whose every value is a T (a map by key). */
export const recordOf =
  <T>(guard: Guard<T>): Guard<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isObject(value) && !Array.isArray(value) && Object.values(value).every((x) => guard(x));

function fieldsOf<T>(spec: Spec<T>): [string, Guard<unknown> | Opt<unknown>][] {
  return Object.entries<Guard<unknown> | Opt<unknown>>(spec);
}
const fieldOk = (check: Guard<unknown> | Opt<unknown>, value: unknown) =>
  typeof check === 'function' ? check(value) : value === undefined || check.opt(value);

/** An object with each field of `spec` as its check says; fields it doesn't name may be there too. */
export function isShape<T>(spec: Spec<T>): Guard<T> {
  const fields = fieldsOf(spec);
  return (value): value is T =>
    isObject(value) && fields.every(([key, check]) => fieldOk(check, value[key]));
}
/** As isShape, but each field may be missing (`Partial<T>`). */
export function isPartial<T>(spec: Spec<T>): Guard<Partial<T>> {
  const fields = fieldsOf(spec);
  return (value): value is Partial<T> =>
    isObject(value) &&
    fields.every(([key, check]) => value[key] === undefined || fieldOk(check, value[key]));
}
