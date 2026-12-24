/** Native boundary for review screen tests. React, the screens and their services stay real. */
import {forwardRef, createElement} from 'react';

const appListeners = new Set();
let nodes = new WeakMap();
export const device = {
  window: {width: 390, height: 844, scale: 3, fontScale: 1},
  focused: null,
  accessibilityFocus: null,
  children: [],
  modules: {},
  setAppState(next) {
    AppState.currentState = next;
    for (const listener of [...appListeners]) listener(next);
  },
  reset() {
    AppState.currentState = 'active';
    appListeners.clear();
    nodes = new WeakMap();
    Object.assign(device, {window: {width: 390, height: 844, scale: 3, fontScale: 1}, focused: null, accessibilityFocus: null, children: [], modules: {}});
  },
};

// The public react-native surface used by the screens.
export const View = 'View', Text = 'RCTText', ScrollView = 'ScrollView', StatusBar = 'StatusBar';
export const ActivityIndicator = 'ActivityIndicator', TextInput = 'AndroidTextInput', Switch = 'Switch';
export const Image = 'Image', FlatList = 'FlatList', KeyboardAvoidingView = 'KeyboardAvoidingView';
/** Like React Native, a hidden dialog renders nothing. */
export const Modal = props => props.visible === false ? null : createElement('Modal', props);
export const Pressable = forwardRef(function Pressable({children, style, ...props}, ref) {
  const state = {pressed: false};
  return createElement('Pressable', {...props, ref, style: typeof style === 'function' ? style(state) : style},
    typeof children === 'function' ? children(state) : children);
});
export const Platform = {OS: 'android', Version: 36, select: options => options[Platform.OS] ?? options.default};
device.platform = Platform;
export const StyleSheet = {create: styles => styles, flatten: style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean)), hairlineWidth: 1, absoluteFill: {}};
export const useWindowDimensions = () => device.window;
export const useColorScheme = () => 'light';
export const AppState = {
  currentState: 'active',
  addEventListener(_event, listener) {
    appListeners.add(listener);
    return {remove: () => appListeners.delete(listener)};
  },
};
export const AccessibilityInfo = {
  announceForAccessibility() {},
  sendAccessibilityEvent(target) { device.accessibilityFocus = target; },
  isReduceMotionEnabled: async () => true,
  addEventListener: () => ({remove() {}}),
};
export const Alert = {alert() { throw Error('TEST: alert shown'); }};
export const Keyboard = {dismiss() {}, addListener: () => ({remove() {}})};
export const BackHandler = {addEventListener: () => ({remove() {}})};
export const PermissionsAndroid = {requestMultiple: async () => { throw Error('TEST: permission requested'); }};
export const Linking = {openURL: async () => { throw Error('TEST: link opened'); }};

// react-native/react-private-interface: keep every prop, and let tests read the committed tree.
const node = (type, props, fiber, children = []) => ({type, props, fiber, children});
export const fabricUIManager = {
  createNode: (_tag, type, _root, props, fiber) => node(type, props, fiber),
  cloneNodeWithNewChildren: (old, children = []) => node(old.type, old.props, old.fiber, children),
  cloneNodeWithNewProps: (old, props) => node(old.type, props, old.fiber, old.children),
  cloneNodeWithNewChildrenAndProps: (old, childrenOrProps, props) => props === undefined
    ? node(old.type, childrenOrProps, old.fiber) : node(old.type, props, old.fiber, childrenOrProps),
  appendChild(parent, child) { parent.children.push(child); return parent; },
  createChildSet: () => [],
  appendChildToSet(set, child) { set.push(child); },
  completeRoot(_root, set) { device.children = set; },
  registerEventHandler() {},
};
export const ReactNativeViewConfigRegistry = {get: name => ({uiViewClassName: name, validAttributes: {}})};
export const ReactNativeFeatureFlags = new Proxy({}, {get: () => () => false});
export const ReactFiberErrorDialog = {showErrorDialog: () => false};
export const RawEventEmitter = {emit() {}};
export const createAttributePayload = props => props;
export const diffAttributePayloads = (_previous, next) => next;
export const deepFreezeAndThrowOnMutationInDev = value => value;
export const dispatchNativeEvent = () => {};
export const createPublicRootInstance = () => ({});
export const createPublicTextInstance = () => ({});
export function createPublicInstance(_tag, _config, handle) {
  const instance = {focus() { device.focused = instance; }};
  nodes.set(instance, handle);
  return instance;
}
export const getInternalInstanceHandleFromPublicInstance = instance => nodes.get(instance);
export const getNodeFromPublicInstance = () => null;
export const getNativeTagFromPublicInstance = () => null;
/** Clones of one host view share this value, so a ref can be matched to the committed tree. */
export const viewOf = target => (nodes.get(target) ?? target?.fiber)?.stateNode?.canonical ?? null;

// Small native modules.
export const useSafeAreaInsets = () => ({top: 0, right: 0, bottom: 0, left: 0});
export const SafeAreaView = 'SafeAreaView', SafeAreaProvider = 'SafeAreaProvider';
export default {View: 'View', Text: 'RCTText'};
const identity = value => value;
export const Easing = {out: identity, cubic: identity};
export const useSharedValue = value => ({get: () => value, set: next => { value = next; }});
export const useAnimatedStyle = style => style();
export const withTiming = identity;
export const requireOptionalNativeModule = () => null;
export const requireNativeModule = name => {
  if (!device.modules[name]) throw Error('TEST: native module ' + name);
  return device.modules[name];
};
export const requireNativeView = identity;
