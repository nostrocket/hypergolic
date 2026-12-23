import {createRequire} from 'node:module';
import {realpathSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const rootRequire = createRequire(join(root, 'package.json'));
const local = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const nativePackage = /^(react-native|react-native\/(setup-env|react-private-interface)|react-native-(reanimated|safe-area-context)|expo|expo-image)$/;

type Props = Readonly<Record<string, unknown>>;
type Node = {type: string; props: Record<string, any>; children: Node[]};
type Device = {
  window: {width: number; height: number; scale: number; fontScale: number};
  platform: {OS: string; Version: string | number};
  focused: object | null; accessibilityFocus: object | null; children: Node[];
  modules: Record<string, object>;
  setAppState(state: 'active' | 'inactive' | 'background'): void; reset(): void;
};
type Screen = 'ApprovalSheet' | 'ApprovalWorkspace' | 'NativeReview' | 'WorkspaceEntry' | 'RoutingReview' | 'PublishedLaunchReview'
  | 'UpdateVersionReview' | 'UpdateAccessReview' | 'UpdatePublishedNapplet' | 'IdentityListReview'
  | 'IdentityBackup' | 'SignerSettings' | 'FirstRun' | 'BackupReminder' | 'IdentityRecovery'
<<<<<<< HEAD
  | 'SavedIdentities' | 'WaitingInviteSheet' | 'IdentityListSettings';
=======
  | 'SavedIdentities' | 'WaitingInviteSheet' | 'IdentityListSettings'
  | 'SavedDataSettings' | 'DeleteIdentity';
>>>>>>> claude/project-thread-w6xpl6-key-journeys
type Bundle = Record<Screen, unknown> & {
  act(work: () => unknown): Promise<void>; device: Device; viewOf(target: object | null): object | null;
  createElement(type: unknown, props: Props): unknown;
  render(element: unknown, root: number, callback: null, concurrent: boolean, options: object): void;
  stopSurface(root: number): void;
};

/** Compiles the shipped screens once. React Native's own renderer runs them; native.mjs is the only stand-in. */
async function compile(): Promise<Bundle> {
  const viteRequire = createRequire(realpathSync(join(root, 'runtime/node_modules/vite/package.json')));
  const directory = await mkdtemp(join(tmpdir(), 'hypergolic-review-screens-'));
  const outfile = join(directory, 'screens.cjs');
  try {
    await viteRequire('esbuild').build({
      entryPoints: [local('entry.mjs')], outfile, bundle: true, format: 'cjs', platform: 'node', target: 'node24',
      jsx: 'automatic', logLevel: 'error', define: {__DEV__: 'true', 'process.env.NODE_ENV': '"development"'},
      loader: {'.png': 'dataurl', '.jpg': 'dataurl', '.ttf': 'dataurl'},
      plugins: [{name: 'test-only-native-boundary', setup(builder: any) {
        // React stays outside the bundle: its act() needs Node's own require, or it leaves a MessageChannel open.
        builder.onResolve({filter: /^react(\/jsx-runtime)?$/}, ({path}: {path: string}) => ({path: rootRequire.resolve(path), external: true}));
        // Screens recognise a failure by its class, so tests must throw the same one.
        builder.onResolve({filter: /\/identity-vault-model(\.ts)?$/}, () => ({path: join(root, 'src/security/identity-vault-model.ts'), external: true}));
        builder.onResolve({filter: nativePackage}, () => ({path: local('native.mjs')}));
        builder.onResolve({filter: /^expo-/}, () => ({path: local('unavailable.cjs')}));
        builder.onResolve({filter: /^\.\/Shell$/}, () => ({path: local('shell.mjs')}));
      }}],
    });
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
    return rootRequire(outfile);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}
const bundle = await compile();
export const device = bundle.device;

const all = (nodes: readonly Node[]): Node[] => nodes.flatMap(node => [node, ...all(node.children)]);
function textOf(node: Node): string {
  if (node.type === 'RCTRawText') return node.props.text;
  return node.children.map(textOf).filter(Boolean).join(node.type === 'RCTText' ? '' : '\n');
}
const nameOf = (node: Node): string => node.props.accessibilityLabel ?? textOf(node);
let surfaces = 1;

type Context = {after(work: () => void | Promise<void>): void};
/** Mounts one screen. Controls are found by the name a person reads or hears. */
export async function open(t: Context, screen: Screen, props: Props) {
  const surface = surfaces += 10;
  let failure: unknown = null;
  const act = async (work: () => unknown) => {
    await bundle.act(async () => { await work(); });
    if (failure) throw failure;
  };
  const replace = (name: Screen, next: Props) => act(() => bundle.render(bundle.createElement(bundle[name], next), surface, null, true,
    {onUncaughtError(error: unknown) { failure = error; }}));
  const update = (next: Props) => replace(screen, next);
  device.reset();
  t.after(async () => { await act(() => bundle.stopSurface(surface)); device.reset(); });
  await update(props);

  const controls = () => all(device.children).filter(node => typeof node.props.onPress === 'function');
  const modal = () => {
    const found = all(device.children).filter(node => node.type === 'Modal');
    if (found.length !== 1) throw Error(`Expected one open dialog, found ${found.length}`);
    return found[0]!;
  };
  function control(name: string) {
    const found = controls().filter(node => nameOf(node) === name);
    if (found.length !== 1) throw Error(`Expected one "${name}" control in: ${controls().map(nameOf).join(' | ')}`);
    return found[0]!;
  }
  const focusName = (target: object | null) => {
    const view = bundle.viewOf(target);
    const node = view && all(device.children).find(candidate => bundle.viewOf(candidate) === view);
    return node ? nameOf(node) : null;
  };
  return {
    act, update,
    /** Mounts another screen in place of this one. */
    replace,
    /** act() for work that also returns something. */
    async run<T>(work: () => T): Promise<T> { let result!: T; await act(() => { result = work(); }); return result; },
    text: () => device.children.map(textOf).join('\n'),
    names: () => controls().map(nameOf),
    disabled: (name: string): boolean => control(name).props.disabled === true,
    state: (name: string) => control(name).props.accessibilityState,
    focused: () => focusName(device.focused),
    announced: () => focusName(device.accessibilityFocus),
    /** Like a real tap, this does nothing on a disabled control. */
    press: (name: string) => act(() => { const {props} = control(name); if (!props.disabled) props.onPress({}); }),
    /** The system reports that the dialog is on screen. */
    show: () => act(() => modal().props.onShow({})),
    /** Android Back, or the iOS dismiss gesture. */
    back: () => act(() => modal().props.onRequestClose({})),
  };
}
export type OpenScreen = Awaited<ReturnType<typeof open>>;

/** The delay that stops a tap meant for the previous screen from approving this one. */
const ARMING_DELAY = 700;
type Clock = Context & {mock: {timers: {enable(options: {apis: ('setTimeout' | 'setInterval')[]}): void; tick(ms: number): void}}};
/** Checks that the approving control stays off until the dialog has been visible long enough, then leaves it on. */
export async function becomesReady(t: Clock, screen: OpenScreen, approve: string, effects: () => number) {
  const off = async (when: string) => {
    if (!screen.disabled(approve)) throw Error(`"${approve}" was enabled ${when}`);
    await screen.press(approve);
    if (effects() !== before) throw Error(`"${approve}" acted ${when}`);
  };
  const before = effects();
  await screen.act(() => t.mock.timers.tick(ARMING_DELAY * 2));
  await off('before the dialog was shown');
  await screen.show();
  await screen.act(() => t.mock.timers.tick(ARMING_DELAY - 1));
  await off('before the delay ended');
  await screen.act(() => t.mock.timers.tick(1));
  if (screen.disabled(approve)) throw Error(`"${approve}" stayed disabled`);
}
export const hex = (byte: number) => byte.toString(16).padStart(2, '0').repeat(32);
