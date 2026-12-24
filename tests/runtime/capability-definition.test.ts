import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {BUNDLED_FIXTURES} from '../../src/runtime/bundled-catalog.ts';
import {CAPABILITY_LIMITS, decodeNativeRegistration, SUPPORTED_CAPABILITY_DOMAINS} from '../../src/runtime/capability-protocol.ts';
import {REVIEWED_DATA_ACCESS, REVIEWED_DATA_DOMAINS} from '../../src/runtime/reviewed-data-access.ts';

type Domain = Readonly<{requiresDomains?: readonly string[]; requiresProfile?: string; publishedOnly?: boolean}>;
type Profile = Readonly<{values: readonly string[]; allOf?: readonly string[]; anyOf?: readonly string[]; fixtures: readonly string[]}>;
type Definition = Readonly<{
  domains: Readonly<Record<string, Domain>>; profiles: Readonly<Record<string, Profile>>;
  fixtures: Readonly<Record<string, readonly string[]>>; limits: Readonly<Record<string, number>>;
}>;

const read = (path: string) => readFileSync(path, 'utf8');
const android = (name: string) => read('modules/napplet-host/android/src/main/java/org/nostrocket/hypergolic/host/' + name);
const ios = (name: string) => read('modules/napplet-host/ios/' + name);
const definition = JSON.parse(read('config/capabilities.json')) as Definition;
const domains = Object.keys(definition.domains);
const limits = definition.limits;

const sorted = (values: Iterable<string>) => [...values].sort();
/** Every string literal between two markers, so a moved or renamed table fails here instead of passing unread. */
function literals(source: string, start: string, end: string): string[] {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `Missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `Missing ${end} after ${start}`);
  return [...source.slice(from + start.length, to).matchAll(/"([^"]*)"/g)].map(match => match[1]!);
}

function fixtureTable(source: string, start: string, end: string, row: RegExp) {
  const table = new Map<string, string[]>();
  const from = source.indexOf(start);
  assert.notEqual(from, -1);
  for (const match of source.slice(from, source.indexOf(end, from)).matchAll(row)) {
    const names = [...match[1]!.matchAll(/"([^"]*)"/g)].map(name => name[1]!);
    const granted = [...match[2]!.matchAll(/"([^"]*)"/g)].map(name => name[1]!);
    for (const name of names) table.set(name, sorted(granted));
  }
  return Object.fromEntries(sorted(table.keys()).map(name => [name, table.get(name)]));
}
const fixtures = Object.fromEntries(sorted(Object.keys(definition.fixtures)).map(name => [name, sorted(definition.fixtures[name]!)]));

function registration(granted: readonly string[], extra: object = {}, fixture = 'published') {
  return {sessionId: 'session', generation: 'generation', epoch: 1, user: '1'.repeat(64), publisher: '2'.repeat(64),
    appId: 'definition-test', version: '3'.repeat(64), instanceId: 'instance', fixture, domains: granted, ...extra};
}

test('the definition only refers to capabilities and profiles that it defines', () => {
  const profiles = Object.keys(definition.profiles);
  for (const domain of Object.values(definition.domains)) {
    for (const required of domain.requiresDomains ?? []) assert(domains.includes(required));
    if (domain.requiresProfile) assert(profiles.includes(domain.requiresProfile));
  }
  for (const profile of Object.values(definition.profiles)) {
    assert(profile.values.length > 0 && profile.fixtures.length > 0);
    for (const domain of [...profile.allOf ?? [], ...profile.anyOf ?? []]) assert(domains.includes(domain));
    for (const fixture of profile.fixtures) assert(fixture === 'published' || fixture in definition.fixtures);
  }
  for (const [name, granted] of Object.entries(definition.fixtures)) {
    assert.equal(new Set(granted).size, granted.length);
    for (const domain of granted) {
      assert(domains.includes(domain), `${name} grants an unknown capability`);
      assert(!definition.domains[domain]!.publishedOnly, `${name} grants ${domain}, which only published napplets may have`);
      assert((definition.domains[domain]!.requiresDomains ?? []).every(required => granted.includes(required)));
    }
  }
  for (const limit of Object.values(limits)) assert(Number.isSafeInteger(limit) && limit > 0);
});

test('TypeScript agrees with the definition', () => {
  assert.deepEqual(SUPPORTED_CAPABILITY_DOMAINS, domains);
  assert.deepEqual(CAPABILITY_LIMITS, {messageBytes: limits.messageBytes, sessionRequests: limits.sessionRequests});
  assert.deepEqual(definition.profiles.dataAccessProfile!.values, [REVIEWED_DATA_ACCESS]);
  assert.deepEqual(sorted(REVIEWED_DATA_DOMAINS), sorted(definition.profiles.dataAccessProfile!.anyOf!));
  assert.deepEqual(Object.fromEntries(sorted(Object.keys(BUNDLED_FIXTURES))
    .map(name => [name, sorted(BUNDLED_FIXTURES[name as keyof typeof BUNDLED_FIXTURES].domains)])), fixtures);
});

test('the TypeScript registration check enforces every dependency in the definition', () => {
  const refused = (value: object) => assert.throws(() => decodeNativeRegistration(value), JSON.stringify(value));
  for (const [name, domain] of Object.entries(definition.domains)) {
    const granted = [name, ...domain.requiresDomains ?? []];
    const profile = domain.requiresProfile ? {[domain.requiresProfile]: definition.profiles[domain.requiresProfile]!.values[0]} : {};
    assert.deepEqual(decodeNativeRegistration(registration(granted, profile)).domains, sorted(granted));
    if (domain.requiresDomains) refused(registration([name], profile));
    if (domain.requiresProfile) refused(registration(granted));
    if (domain.publishedOnly) refused(registration(granted, profile, 'ux-lab'));
  }
  for (const [name, profile] of Object.entries(definition.profiles)) {
    const all = profile.allOf ?? [], any = profile.anyOf ?? [];
    // Lists only make sense with Relay, so give every combination a valid base.
    const base = (values: readonly string[]) => [...new Set(values.flatMap(value => [value, ...definition.domains[value]!.requiresDomains ?? []]))];
    for (const value of profile.values) for (const choice of any.length ? any : [null]) {
      const accepted = decodeNativeRegistration(registration(base([...all, ...choice ? [choice] : []]), {[name]: value}));
      assert.equal((accepted as unknown as Record<string, unknown>)[name], value);
    }
    const granted = base([...all, ...any]), [value] = profile.values;
    refused(registration(granted, {[name]: value + '-other'}));
    refused(registration(granted, {[name]: value}, 'ux-lab'));
    if (any.length) refused(registration(all.length ? all : ['theme'], {[name]: value}));
    for (const missing of all) refused(registration(granted.filter(domain => domain !== missing), {[name]: value}));
  }
});

test('Android agrees with the definition', () => {
  const binding = android('PublishedCapabilityBinding.java'), configuration = android('CapabilityConfiguration.kt');
  assert.deepEqual(literals(binding, 'Arrays.asList(', ')'), domains);
  for (const [name, domain] of Object.entries(definition.domains)) for (const required of domain.requiresDomains ?? []) {
    assert(binding.includes(`(!domains.contains("${name}") || domains.contains("${required}"))`));
  }
  assert.deepEqual(fixtureTable(configuration, 'val expected = when (fixture) {', '"published" ->',
    /^ *((?:"[^"]+",? ?)+) *-> setOf\(([^)]*)\)$/gm), fixtures);
  const statements: Readonly<Record<string, string>> = {
    dataAccessProfile: 'if (reviewedData) require(', fsProfile: 'if (tree) require(', resourceProfile: 'if (hashtree) require(',
    mediaProfile: 'mediaProfile = if(media)', commonProfile: 'commonProfile = if(common)', cvmProfile: 'cvmProfile = if(cvm)',
  };
  assert.deepEqual(sorted(Object.keys(statements)), sorted(Object.keys(definition.profiles)));
  for (const [name, profile] of Object.entries(definition.profiles)) {
    const end = name === 'dataAccessProfile' ? '\n    if (tree)' : '\n';
    assert.deepEqual(sorted(new Set(literals(configuration, statements[name]!, end))),
      sorted(new Set([name, ...profile.values, ...profile.allOf ?? [], ...profile.anyOf ?? [], ...profile.fixtures])), name);
  }
  assert(configuration.includes('require(("cvm" in granted) == (cvmProfile != null))'));
  assert(configuration.includes(`.size <= ${limits.configurationBytes})`));
});

test('iOS agrees with the definition', () => {
  const source = ios('CapabilityTransport.swift');
  assert.deepEqual(literals(source, 'let supported: Set<String> = [', ']'), domains);
  for (const [name, domain] of Object.entries(definition.domains)) for (const required of domain.requiresDomains ?? []) {
    assert(source.includes(`!expected.contains("${name}") || expected.contains("${required}")`));
  }
  assert.deepEqual(fixtureTable(source, 'switch fixture {', 'case "published":',
    /^ *case ((?:"[^"]+",? ?)+): expected = \[([^\]]*)\]$/gm), fixtures);
  for (const [name, profile] of Object.entries(definition.profiles)) {
    const start = name === 'dataAccessProfile' ? 'if let reviewedData {' : new RegExp(`if let \\w+ ?= ?value\\["${name}"\\] ?\\{`).exec(source)?.[0];
    assert(start, `Missing the ${name} check`);
    assert.deepEqual(sorted(new Set(literals(source, start, 'throw Invalid.configuration'))),
      sorted(new Set([...profile.values, ...profile.allOf ?? [], ...profile.anyOf ?? [], ...profile.fixtures])), name);
  }
  assert(source.includes('guard !expected.contains("cvm") else { throw Invalid.configuration }'));
  assert(source.includes(`raw.utf8.count <= ${limits.configurationBytes}`));
});

test('both native request registries use the limits in the definition', () => {
  const java = android('CapabilityLeaseRegistry.java').replaceAll('_', ''), swift = ios('CapabilityLeaseRegistry.swift');
  const mebibytes = `${limits.messageBytes! / 1024 / 1024} * 1024 * 1024`;
  for (const expected of [
    `int MAXBYTES = ${mebibytes};`, `int MAXSESSIONS = ${limits.openSessions};`, `int MAXPENDING = ${limits.activeRequests};`,
    `int MAXPERSESSION = ${limits.activeRequestsPerSession};`, `int MAXWAITING = ${limits.waitingRequests};`,
    `int MAXWAITINGPERSESSION = ${limits.waitingRequestsPerSession};`, `int FOCUSEDPENDING = ${limits.activeRequestsForFocused};`,
    `int FOCUSEDWAITING = ${limits.waitingRequestsForFocused};`, `long LIFETIMEMS = ${limits.requestSeconds! * 1000}L;`,
    `snapshot, ${limits.userSelectionSeconds! * 1000}L)`, `request.admitted + ${limits.neighborResourceSeconds! * 1000}L;`,
  ]) assert(java.includes(expected), `Android: ${expected}`);
  for (const expected of [
    `maxBytes = ${mebibytes}`, `sessions.count < ${limits.openSessions} `, `maxPending = ${limits.activeRequests}\n`,
    `maxPerSession = ${limits.activeRequestsPerSession}\n`, `focusedPending = ${limits.activeRequestsForFocused}\n`,
    `focusedWaiting = ${limits.waitingRequestsForFocused}\n`, `maxWaiting = ${limits.waitingRequests}\n`,
    `maxWaitingPerSession = ${limits.waitingRequestsPerSession}\n`, `.seconds(${limits.requestSeconds})`,
    `.seconds(userSelection ? ${limits.userSelectionSeconds} : ${limits.requestSeconds})`, `.seconds(${limits.neighborResourceSeconds})`,
  ]) assert(swift.includes(expected), `iOS: ${expected}`);
});
