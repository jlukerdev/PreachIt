'use strict';

// Tool inputs checked against their JSON schemas before a handler runs. The
// SDK's betaTool() sends the schema but doesn't check what comes back, and
// strict mode (grammar-constrained sampling) is only on some tools: this
// covers the subset the chat's schemas use: object (properties, required,
// additionalProperties: false), array (items), string, integer, number,
// boolean, enum. Enum strings match case-insensitively (strict mode doesn't
// promise their case) and come back as the schema spells them.

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'string' ? 'text' : `a ${typeof value}`;
}

const TYPE_NAMES = { object: 'an object', array: 'a list', string: 'text', integer: 'a whole number', number: 'a number', boolean: 'true or false' };

/**
 * @param {object} schema
 * @param {unknown} value
 * @param {string} [where] the path, for the message
 * @returns {{ok: true, value: unknown} | {ok: false, error: string}}
 */
function validate(schema, value, where = 'input') {
  const fail = (error) => ({ ok: false, error });
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`${where} must be an object, not ${describe(value)}`);
      const properties = schema.properties || {};
      const out = {};
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) {
          if (schema.additionalProperties === false) return fail(`${where} has an unknown field "${key}"`);
          out[key] = value[key];
        }
      }
      for (const key of schema.required || []) {
        if (value[key] === undefined) return fail(`${where === 'input' ? '' : `${where}.`}${key} is required`);
      }
      const required = schema.required || [];
      for (const [key, sub] of Object.entries(properties)) {
        // An optional field sent as null (common without strict mode) is left out
        if (value[key] === undefined || (value[key] === null && !required.includes(key))) continue;
        const checked = validate(sub, value[key], where === 'input' ? key : `${where}.${key}`);
        if (!checked.ok) return checked;
        out[key] = checked.value;
      }
      return { ok: true, value: out };
    }
    case 'array': {
      if (!Array.isArray(value)) return fail(`${where} must be a list, not ${describe(value)}`);
      const out = [];
      for (let i = 0; i < value.length; i++) {
        const checked = schema.items ? validate(schema.items, value[i], `${where}[${i}]`) : { ok: true, value: value[i] };
        if (!checked.ok) return checked;
        out.push(checked.value);
      }
      return { ok: true, value: out };
    }
    case 'string': {
      if (typeof value !== 'string') return fail(`${where} must be text, not ${describe(value)}`);
      if (schema.enum) {
        const found = schema.enum.find((e) => typeof e === 'string' && e.toLowerCase() === value.toLowerCase());
        if (found === undefined) return fail(`${where} must be one of ${schema.enum.map((e) => `"${e}"`).join(', ')}`);
        return { ok: true, value: found };
      }
      return { ok: true, value };
    }
    case 'integer':
      if (!Number.isInteger(value)) return fail(`${where} must be ${TYPE_NAMES.integer}, not ${describe(value)}`);
      return schema.enum && !schema.enum.includes(value) ? fail(`${where} must be one of ${schema.enum.join(', ')}`) : { ok: true, value };
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`${where} must be ${TYPE_NAMES.number}, not ${describe(value)}`);
      return { ok: true, value };
    case 'boolean':
      if (typeof value !== 'boolean') return fail(`${where} must be ${TYPE_NAMES.boolean}, not ${describe(value)}`);
      return { ok: true, value };
    default:
      throw new Error(`Unsupported schema type: ${schema.type}`);
  }
}

module.exports = { validate };
