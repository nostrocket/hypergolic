// Runs as the first parser-blocking script in every guest, before any port transfer.
function restrictWebRtc() {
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
  } catch {
    // Removing existing nodes would still let the parser run later publisher scripts.
    window.stop();
    parent.postMessage({type: 'hypergolic.bootstrap-failed'}, '*');
  }
}

export function protectGuestRealm(html: string): string {
  const policy = /^<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!policy.test(html)) throw new Error('Missing leading guest policy');
  return html.replace(policy, match => match + '<script>(' + restrictWebRtc.toString() + ')()</script>');
}
