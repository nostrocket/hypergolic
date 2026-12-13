import {sha256} from '@noble/hashes/sha2.js';
import {hex} from '@scure/base';
import {cvmObject, type CvmObject} from './cvm-contract.ts';
import type {JsonValue} from '../routing/routing-contract.ts';

type JsonMap = {readonly [name: string]: JsonValue};
const object = (value: unknown): value is JsonMap => !!value && typeof value === 'object' && !Array.isArray(value);
const annotations = new Set(['title','description','examples','default','deprecated','readOnly','writeOnly']);
const maps = new Set(['properties','patternProperties','$defs','definitions','dependentSchemas']);
const arrays = new Set(['oneOf','allOf','anyOf','prefixItems']);
const singles = new Set(['not','contains','additionalProperties','propertyNames','unevaluatedProperties','unevaluatedItems','items','additionalItems','if','then','else','contentSchema']);
function normalize(schema: JsonValue, refs: string[], anchors: Set<string>): JsonValue {
  if (!object(schema)) {
    if (typeof schema === 'boolean') return schema;
    throw new Error('Invalid schema');
  }
  return Object.fromEntries(Object.entries(schema).flatMap<[string, JsonValue]>(([name, value]) => {
    if (annotations.has(name) || name.startsWith('x-')) return [];
    if (name === '$anchor' || name === '$dynamicAnchor') {
      if (typeof value !== 'string' || !/^[A-Za-z_][-A-Za-z0-9._]*$/.test(value) || anchors.has(value)) throw new Error('Invalid schema anchor');
      anchors.add(value);
    }
    if (name === '$ref' || name === '$dynamicRef') {
      if (typeof value !== 'string' || !value.startsWith('#')) throw new Error('External reference');
      refs.push(decodeURIComponent(value.slice(1)));
    }
    if (maps.has(name) || name === 'dependencies') {
      if (!object(value)) throw new Error('Invalid schema map');
      return [[name, Object.fromEntries(Object.entries(value).map(([property, child]) =>
        [property, name === 'dependencies' && Array.isArray(child) ? child : normalize(child, refs, anchors)]))]];
    }
    if (arrays.has(name) || (name === 'items' && Array.isArray(value))) {
      if (!Array.isArray(value)) throw new Error('Invalid schema list');
      return [[name, value.map(child => normalize(child, refs, anchors))]];
    }
    return [[name, singles.has(name) ? normalize(value, refs, anchors) : value]];
  }));
}
function normalized(schema: CvmObject): JsonValue {
  const refs: string[] = [];
  const anchors = new Set<string>();
  const root = normalize(schema, refs, anchors);
  for (const ref of refs) {
    if (ref === '') continue;
    if (!ref.startsWith('/')) {
      if (!anchors.has(ref)) throw new Error('Unresolved schema anchor');
      continue;
    }
    let target: JsonValue = root;
    for (const segment of ref.slice(1).split('/')) {
      if (/~(?![01])/.test(segment)) throw new Error('Invalid JSON pointer');
      const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
      if ((!object(target) && !Array.isArray(target)) || !Object.hasOwn(target, key)) throw new Error('Unresolved schema reference');
      target = (target as JsonMap)[key];
    }
    if (!object(target) && typeof target !== 'boolean') throw new Error('Invalid schema reference');
  }
  return root;
}
// Serialize sorted keys directly: JSON.stringify reorders integer-shaped property names on an object.
function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => canonical(key) + ':' + canonical(value[key])).join(',') + '}';
  if (typeof value === 'string' && /[\uD800-\uDFFF]/u.test(value)) throw new Error('Invalid Unicode');
  return JSON.stringify(value);
}
export function commonToolHash(name: string, inputSchema: CvmObject, outputSchema?: CvmObject): string {
  const payload = {name, inputSchema: normalized(inputSchema), ...(outputSchema ? {outputSchema: normalized(outputSchema)} : {})};
  return hex.encode(sha256(new TextEncoder().encode(canonical(payload))));
}
export function commonTool(input: unknown) {
  if (!object(input) || typeof input.name !== 'string' || !input.name.length || input.name.length > 128) return;
  const meta = input._meta;
  const claim = object(meta) && meta['io.contextvm/common-schema'];
  if (!object(claim) || typeof claim.schemaHash !== 'string') return;
  try {
    const inputSchema = cvmObject(input.inputSchema);
    const outputSchema = input.outputSchema === undefined ? undefined : cvmObject(input.outputSchema);
    const schemaHash = commonToolHash(input.name, inputSchema, outputSchema);
    if (schemaHash !== claim.schemaHash) return;
    return {name: input.name, inputSchema, ...(outputSchema ? {outputSchema} : {}), schemaHash,
      ...(typeof input.description === 'string' ? {description: input.description.slice(0,1024)} : {})};
  } catch { return; }
}
