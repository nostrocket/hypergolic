// Writes the TypeScript, Java and Swift tables from config/capabilities.json.
// Run it after changing that file: node scripts/generate-capabilities.mjs
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = new URL('../', import.meta.url);
const NOTICE = 'Generated from config/capabilities.json by scripts/generate-capabilities.mjs. Do not edit.';
const text = value => JSON.stringify(value);
const constant = name => name.replace(/[A-Z]/g, letter => '_' + letter).toUpperCase();

/** Breaks a list over lines of at most 110 columns. */
function wrap(items, indent) {
  const lines = [''];
  for (const item of items) {
    const line = lines.at(-1);
    if (line && indent.length + line.length + item.length > 108) lines.push(item);
    else lines[lines.length - 1] = line ? `${line}, ${item}` : item;
  }
  return lines.map(line => indent + line).join(',\n');
}

function rules({domains}, name) {
  return Object.entries(domains).filter(([, rule]) => rule[name] !== undefined).map(([domain, rule]) => [domain, rule[name]]);
}

function typescript({domains, profiles, fixtures, limits}) {
  const list = values => `[${values.map(value => `'${value}'`).join(', ')}]`;
  const map = (rows, indent = '  ') => rows.map(([name, value]) => `${indent}${/^\w+$/.test(name) ? name : `'${name}'`}: ${value},`).join('\n');
  const profile = ({values, allOf = [], anyOf = [], fixtures: allowed}) =>
    `{\n    values: ${list(values)},\n    allOf: ${list(allOf)}, anyOf: ${list(anyOf)}, fixtures: ${list(allowed)},\n  }`;
  return `// ${NOTICE}
export const CAPABILITY_DOMAINS = [
${wrap(Object.keys(domains).map(name => `'${name}'`), '  ')},
] as const;
export const REQUIRED_DOMAINS: Readonly<Record<string, readonly string[]>> = {
${map(rules({domains}, 'requiresDomains').map(([name, values]) => [name, list(values)]))}
};
export const REQUIRED_PROFILES: Readonly<Record<string, string>> = {
${map(rules({domains}, 'requiresProfile').map(([name, value]) => [name, `'${value}'`]))}
};
export const PUBLISHED_ONLY_DOMAINS: readonly string[] = ${list(rules({domains}, 'publishedOnly').map(([name]) => name))};
export const CAPABILITY_PROFILES = {
${map(Object.entries(profiles).map(([name, value]) => [name, profile(value)]))}
} as const;
export const FIXTURE_DOMAINS = {
${map(Object.entries(fixtures).map(([name, values]) => [name, list(values)]))}
} as const;
export const CAPABILITY_LIMITS = {
${map(Object.entries(limits))}
} as const;
`;
}

function java({domains, profiles, fixtures, limits}) {
  const set = values => `Set.of(${values.map(text).join(', ')})`;
  const entries = rows => rows.map(([name, value]) => `      Map.entry(${text(name)}, ${value})`).join(',\n');
  const profile = ({values, allOf = [], anyOf = [], fixtures: allowed}) =>
    `new Profile(\n          ${set(values)},\n          ${set(allOf)}, ${set(anyOf)}, ${set(allowed)})`;
  return `package org.nostrocket.hypergolic.host;

import java.util.Map;
import java.util.Set;

/** ${NOTICE} */
final class CapabilityDefinition {
  record Profile(Set<String> values, Set<String> allOf, Set<String> anyOf, Set<String> fixtures) { }

  static final Set<String> DOMAINS = Set.of(
${wrap(Object.keys(domains).map(text), '      ')});
  static final Map<String, Set<String>> REQUIRED_DOMAINS = Map.ofEntries(
${entries(rules({domains}, 'requiresDomains').map(([name, values]) => [name, set(values)]))});
  static final Map<String, String> REQUIRED_PROFILES = Map.ofEntries(
${entries(rules({domains}, 'requiresProfile').map(([name, value]) => [name, text(value)]))});
  static final Map<String, Profile> PROFILES = Map.ofEntries(
${entries(Object.entries(profiles).map(([name, value]) => [name, profile(value)]))});
  static final Map<String, Set<String>> FIXTURES = Map.ofEntries(
${entries(Object.entries(fixtures).map(([name, values]) => [name, set(values)]))});

${Object.entries(limits).map(([name, value]) => `  static final int ${constant(name)} = ${value};`).join('\n')}

  private CapabilityDefinition() { }
}
`;
}

function swift({domains, profiles, fixtures, limits}) {
  const list = values => `[${values.map(text).join(', ')}]`;
  const entries = rows => rows.map(([name, value]) => `    ${text(name)}: ${value},`).join('\n');
  const profile = ({values, allOf = [], anyOf = [], fixtures: allowed}) =>
    `Profile(\n      values: ${list(values)},\n      allOf: ${list(allOf)}, anyOf: ${list(anyOf)}, fixtures: ${list(allowed)})`;
  return `/// ${NOTICE}
enum CapabilityDefinition {
  struct Profile: Sendable {
    let values: Set<String>
    let allOf: Set<String>
    let anyOf: Set<String>
    let fixtures: Set<String>
  }

  static let domains: Set<String> = [
${wrap(Object.keys(domains).map(text), '    ')},
  ]
  static let requiredDomains: [String: Set<String>] = [
${entries(rules({domains}, 'requiresDomains').map(([name, values]) => [name, list(values)]))}
  ]
  static let requiredProfiles: [String: String] = [
${entries(rules({domains}, 'requiresProfile').map(([name, value]) => [name, text(value)]))}
  ]
  static let profiles: [String: Profile] = [
${entries(Object.entries(profiles).map(([name, value]) => [name, profile(value)]))}
  ]
  static let fixtures: [String: Set<String>] = [
${entries(Object.entries(fixtures).map(([name, values]) => [name, list(values)]))}
  ]

${Object.entries(limits).map(([name, value]) => `  static let ${name} = ${value}`).join('\n')}
}
`;
}

const outputs = {
  'src/runtime/capability-definition.ts': typescript,
  'modules/napplet-host/android/src/main/java/org/nostrocket/hypergolic/host/CapabilityDefinition.java': java,
  'modules/napplet-host/ios/CapabilityDefinition.swift': swift,
};

export function generate(definition) {
  return Object.fromEntries(Object.entries(outputs).map(([path, render]) => [path, render(definition)]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const definition = JSON.parse(readFileSync(new URL('config/capabilities.json', root), 'utf8'));
  for (const [path, content] of Object.entries(generate(definition))) {
    writeFileSync(new URL(path, root), content);
    console.log(`Wrote ${path}`);
  }
}
