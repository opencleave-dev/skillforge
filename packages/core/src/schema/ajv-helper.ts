import AjvModule, { type ErrorObject } from "ajv";
import addFormatsModule from "ajv-formats";

export interface CompiledValidator {
  (data: unknown): boolean;
  errors?: ErrorObject[] | null;
}

interface AjvLike {
  compile(schema: unknown): CompiledValidator;
}

type AjvConstructorLike = new (opts?: { allErrors?: boolean; strict?: boolean }) => AjvLike;

type AddFormatsLike = (ajv: AjvLike) => unknown;

export function createAjvInstance(): AjvLike {
  const maybeDefaultAjv = (AjvModule as unknown as { default?: AjvConstructorLike }).default;
  const AjvCtor = maybeDefaultAjv ?? (AjvModule as unknown as AjvConstructorLike);
  const instance = new AjvCtor({ allErrors: true, strict: false });

  const maybeDefaultFormats = (addFormatsModule as unknown as { default?: AddFormatsLike }).default;
  const addFormatsFn = maybeDefaultFormats ?? (addFormatsModule as unknown as AddFormatsLike);
  addFormatsFn(instance);

  return instance;
}
