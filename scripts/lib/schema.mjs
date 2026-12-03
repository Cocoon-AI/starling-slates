// A small JSON Schema evaluator: exactly the keywords schema/catalog.schema.json
// uses, so CI needs no npm install. A keyword it does not know is an error, not
// a silent pass, so a schema edit can't add a rule that quietly goes unenforced.

const KNOWN = new Set([
  "$schema", "$id", "$defs", "$ref", "title", "description",
  "type", "const", "enum", "pattern", "minLength", "maxLength",
  "properties", "required", "additionalProperties", "propertyNames",
  "items", "minItems", "maxItems", "uniqueItems",
]);

const typeOf = (v) =>
  v === null ? "null" : Array.isArray(v) ? "array"
    : Number.isInteger(v) ? "integer" : typeof v;

function typeMatches(want, v) {
  const got = typeOf(v);
  return want === got || (want === "number" && got === "integer");
}

/** Every violation of `schema` by `value`, as "path: message" strings. */
export function validateSchema(root, value) {
  const errors = [];
  const resolve = (ref) => {
    if (!ref.startsWith("#/")) throw new Error(`schema: only local $refs are supported, got ${ref}`);
    return ref.slice(2).split("/").reduce((node, key) => {
      if (node == null || !(key in node)) throw new Error(`schema: unresolved $ref ${ref}`);
      return node[key];
    }, root);
  };
  const walk = (schema, v, path) => {
    for (const k of Object.keys(schema)) {
      if (!KNOWN.has(k)) throw new Error(`schema: keyword "${k}" is not supported by scripts/lib/schema.mjs`);
    }
    if (schema.$ref) return walk(resolve(schema.$ref), v, path);
    const at = path || "(root)";
    if (schema.type && !typeMatches(schema.type, v)) {
      errors.push(`${at}: expected ${schema.type}, got ${typeOf(v)}`);
      return;
    }
    if ("const" in schema && JSON.stringify(v) !== JSON.stringify(schema.const)) {
      errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
    }
    if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
      errors.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
    }
    if (typeof v === "string") {
      if (schema.pattern && !new RegExp(schema.pattern, "u").test(v)) {
        errors.push(`${at}: ${JSON.stringify(v)} does not match ${schema.pattern}`);
      }
      if (schema.minLength != null && v.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
      if (schema.maxLength != null && v.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength}`);
    }
    if (Array.isArray(v)) {
      if (schema.minItems != null && v.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} item(s)`);
      if (schema.maxItems != null && v.length > schema.maxItems) errors.push(`${at}: at most ${schema.maxItems} item(s)`);
      if (schema.uniqueItems) {
        const seen = new Set();
        for (const item of v) {
          const key = JSON.stringify(item);
          if (seen.has(key)) errors.push(`${at}: duplicate item ${key}`);
          seen.add(key);
        }
      }
      if (schema.items) v.forEach((item, i) => walk(schema.items, item, `${path}[${i}]`));
    }
    if (typeOf(v) === "object") {
      for (const req of schema.required ?? []) {
        if (!(req in v)) errors.push(`${at}: missing "${req}"`);
      }
      const props = schema.properties ?? {};
      for (const [k, item] of Object.entries(v)) {
        const p = path ? `${path}.${k}` : k;
        if (schema.propertyNames) walk({ type: "string", ...schema.propertyNames }, k, `${p} (name)`);
        if (k in props) walk(props[k], item, p);
        else if (schema.additionalProperties === false) errors.push(`${at}: unknown field "${k}"`);
        else if (typeof schema.additionalProperties === "object") walk(schema.additionalProperties, item, p);
      }
    }
  };
  walk(root, value, "");
  return errors;
}
