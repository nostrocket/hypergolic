// Parse off-document before installing the guest guards.
export function createMarkupCheck() {
  const apply = Reflect.apply;
  const candidate = /<(?:[\w.-]+:)?(?:iframe|frame|frameset|object|embed|portal|fencedframe|link)(?=[\t\n\f\r />])/i;
  const exec = RegExp.prototype.exec;
  const set = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!.set!;
  const make = document.implementation.createHTMLDocument.bind(document.implementation);
  const root = Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement')!.get!;
  const query = Element.prototype.querySelector;
  const all = Element.prototype.querySelectorAll;
  const fragment = DocumentFragment.prototype;
  const inFragment = fragment.querySelector, nested = fragment.querySelectorAll;
  const content = Object.getOwnPropertyDescriptor(HTMLTemplateElement.prototype, 'content')!.get!;
  const selector = 'iframe, frame, frameset, object, embed, portal, fencedframe, ' +
    'link[rel~="preconnect" i], link[rel~="prerender" i], link[rel~="dns-prefetch" i]';
  function inspect(node: Element | DocumentFragment, inTemplate: boolean) {
    if (apply(inTemplate ? inFragment : query, node, [selector])) throw new Error('Unsupported guest markup');
    const templates = apply(inTemplate ? nested : all, node, ['template']);
    for (let i = 0; i < templates.length; i++) inspect(apply(content, templates[i], []), true);
  }
  return (html: string) => {
    if (!apply(exec, candidate, [html])) return;
    const inert = make();
    const element = apply(root, inert, []);
    apply(set, element, [html]);
    inspect(element, false);
  };
}

type Guard = (target: unknown, args: unknown[]) => void;

// Capture DOM intrinsics before loading any publisher code.
function restrictDom(check: (html: string) => void) {
  const apply = Reflect.apply;
  const string = String;
  const denied = () => { throw new DOMException('Unsupported guest operation', 'SecurityError'); };
  const exec = RegExp.prototype.exec;
  const child = /(?:^|:)(?:iframe|frame|frameset|object|embed|portal|fencedframe)$/i;
  function lock(proto: object, key: string, guard: Guard, required = true) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d && !required) return;
    const original = d?.set ?? d?.value;
    if (typeof original !== 'function') throw new Error('Missing DOM operation');
    function checked(this: unknown, ...args: unknown[]) {
      guard(this, args);
      return apply(original, this, args);
    }
    const change = d?.set ? {set: checked} : {value: checked, writable: false};
    Object.defineProperty(proto, key, {...change, configurable: false});
    const installed = Object.getOwnPropertyDescriptor(proto, key);
    if ((installed?.set ?? installed?.value) !== checked || installed?.configurable || installed?.writable) denied();
  }
  const tag = (index: number): Guard => (_, args) => {
    const name = string(args[index]);
    if (apply(exec, child, [name])) denied();
    args[index] = name;
  };
  // Some WebKit versions silently ignore cookie writes and return an empty string.
  Object.defineProperty(Document.prototype, 'cookie', {get: denied, set: denied, configurable: false});
  lock(Document.prototype, 'createElement', tag(0));
  lock(Document.prototype, 'createElementNS', tag(1));
  // Parser streams may split a single token across writes.
  lock(Document.prototype, 'write', denied);
  lock(Document.prototype, 'writeln', denied);
  const markup = (index: number): Guard => (_, args) => {
    if (args[index] == null) return;
    const html = string(args[index]);
    check(html);
    args[index] = html;
  };
  for (const proto of [Element.prototype, ShadowRoot.prototype]) {
    lock(proto, 'innerHTML', markup(0));
    lock(proto, 'setHTMLUnsafe', markup(0), false);
    lock(proto, 'setHTML', markup(0), false);
  }
  lock(Element.prototype, 'outerHTML', markup(0));
  lock(Element.prototype, 'insertAdjacentHTML', markup(1));
  lock(Range.prototype, 'createContextualFragment', markup(0));
  lock(DOMParser.prototype, 'parseFromString', markup(0));
  lock(Document, 'parseHTMLUnsafe', markup(0), false);
  lock(Document, 'parseHTML', markup(0), false);

  return lock;
}

function restrictRelations(lock: ReturnType<typeof restrictDom>) {
  const apply = Reflect.apply;
  const string = String;
  const exec = RegExp.prototype.exec;
  const hint = /(?:^|[\t\n\f\r ])(?:dns-prefetch|preconnect|prerender)(?:$|[\t\n\f\r ])/i;
  const relation = (value: unknown) => {
    const raw = string(value);
    if (apply(exec, hint, [raw])) throw new DOMException('Unsupported link hint', 'SecurityError');
    return raw;
  };
  const rel = /^rel$/i;
  const attr = (index: number): Guard => (_, args) => {
    const name = string(args[index]);
    args[index] = name;
    if (apply(exec, rel, [name])) args[index + 1] = relation(args[index + 1]);
  };
  lock(Element.prototype, 'setAttribute', attr(0));
  lock(Element.prototype, 'setAttributeNS', attr(1));
  const assign: Guard = (_, args) => { args[0] = relation(args[0]); };
  lock(HTMLLinkElement.prototype, 'rel', assign);
  const type = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType')!.get!;
  const local = Object.getOwnPropertyDescriptor(Attr.prototype, 'localName')!.get!;
  const value = Object.getOwnPropertyDescriptor(Attr.prototype, 'value')!.get!;
  const isRel = (node: unknown) => apply(type, node, []) === 2 && apply(exec, rel, [apply(local, node, [])]);
  const attributeValue: Guard = (node, args) => {
    if (isRel(node) && args[0] != null) assign(node, args);
  };
  lock(Attr.prototype, 'value', attributeValue);
  lock(Node.prototype, 'nodeValue', attributeValue);
  lock(Node.prototype, 'textContent', attributeValue);
  const attach: Guard = (_, [node]) => { if (isRel(node)) relation(apply(value, node, [])); };
  lock(Element.prototype, 'setAttributeNode', attach);
  lock(Element.prototype, 'setAttributeNodeNS', attach);
  lock(NamedNodeMap.prototype, 'setNamedItem', attach);
  lock(NamedNodeMap.prototype, 'setNamedItemNS', attach);
  const lists = new WeakSet<DOMTokenList>();
  const track = lists.add.bind(lists);
  const tracked = lists.has.bind(lists);
  const link = HTMLLinkElement.prototype;
  const list = Object.getOwnPropertyDescriptor(link, 'relList')!;
  if (list.set) {
    // relList forwards assignments to its token list's value.
    const set = list.set;
    list.set = function(value) { apply(set, this, [relation(value)]); };
  }
  const get = list.get!;
  Object.defineProperty(link, 'relList', {...list, configurable: false,
    get() { const tokens = apply(get, this, []); track(tokens); return tokens; }});
  lock(DOMTokenList.prototype, 'value', (target, args) => { if (tracked(target as DOMTokenList)) assign(target, args); });
  for (const key of ['add', 'toggle', 'replace']) {
    lock(DOMTokenList.prototype, key, (target, args) => {
      if (!tracked(target as DOMTokenList)) return;
      const end = key === 'add' ? args.length : key === 'replace' ? 2 : 1;
      for (let i = 0; i < end; i++) args[i] = relation(args[i]);
    });
  }
}

// Runs as the first parser-blocking script in every guest, before any port transfer.
function restrictGuest(install: typeof restrictDom, markup: typeof createMarkupCheck, links: typeof restrictRelations) {
  try {
    const names = Object.getOwnPropertyNames(window).filter(name => name.startsWith('RTC'));
    names.push('webkitRTCPeerConnection', 'mozRTCPeerConnection', 'webkitRTCSessionDescription',
      'mozRTCSessionDescription', 'webkitRTCIceCandidate', 'mozRTCIceCandidate');
    for (const name of names) {
      Object.defineProperty(window, name, {value: undefined, writable: false, configurable: false});
      const descriptor = Object.getOwnPropertyDescriptor(window, name);
      if (!descriptor || !('value' in descriptor) || descriptor.configurable || descriptor.writable ||
          descriptor.value !== undefined) throw new Error('WebRTC restriction failed');
    }
    links(install(markup()));
  } catch {
    // Removing existing nodes would still let the parser run later publisher scripts.
    window.stop();
    parent.postMessage({type: 'hypergolic.bootstrap-failed'}, '*');
  }
}

export function protectGuestRealm(html: string): string {
  const policy = /^<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!policy.test(html)) throw new Error('Missing leading guest policy');
  return html.replace(policy, match => match + '<script>(' + restrictGuest.toString() + ')(' +
    restrictDom.toString() + ',' + createMarkupCheck.toString() + ',' + restrictRelations.toString() + ')</script>');
}
