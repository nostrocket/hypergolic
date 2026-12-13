#!/usr/bin/env python3
"""Exercise native kind 4 publication, relay ACK, readback and decryption on loopback TLS."""
import argparse
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import ssl
import subprocess
import threading

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('relay_proof_transport', HERE / 'tls_run.py')
tls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tls)
ROOT = tls.ROOT
SIGNER = ROOT / 'modules/signer-core'
SWIFT = ['NativeSignerCore.swift', 'ExactSignerEvent.swift', 'NativeVaultKey.swift',
         'NativeVaultRecord.swift', 'NativeNip46Protocol.swift', 'NativeDirectMessage.swift']


def receiver(listener, cert, key, trace, failures):
    stored = None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    try:
        listener.settimeout(10)
        for index in range(4):
            raw, _ = listener.accept()
            raw.settimeout(5)
            with context.wrap_socket(raw, server_side=True) as peer:
                headers = b''
                while b'\r\n\r\n' not in headers:
                    headers += tls.exact(peer, 1)
                    assert len(headers) < 8192
                assert headers.startswith(b'GET /fixture HTTP/1.1\r\nHost: relay.example.org:')
                nonce = next(line.split(b':', 1)[1].strip() for line in headers.split(b'\r\n')
                             if line.lower().startswith(b'sec-websocket-key:'))
                accept = base64.b64encode(hashlib.sha1(nonce+b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest())
                peer.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+b'\r\n\r\n')
                wire = tls.read_frame(peer)
                value = json.loads(wire)
                if index % 2 == 0:
                    assert value[0] == 'EVENT' and len(value) == 2
                    stored = value[1]
                    assert stored['kind'] == 4 and len(stored['tags']) == 1
                    assert len(stored['tags'][0]) == 2 and stored['tags'][0][0] == 'p'
                    assert 'Recipient only' not in wire
                    assert ('?iv=' in stored['content']) == (index == 2)
                    print('Received exact ciphertext EVENT for scheme', 'nip04' if index else 'nip44', flush=True)
                    trace.append({'phase':'EVENT','eventId':stored['id'],'wireSha256':hashlib.sha256(wire.encode()).hexdigest()})
                    peer.sendall(tls.frame(json.dumps(['OK',stored['id'],True,'stored'],separators=(',',':'))))
                else:
                    assert stored and value == ['REQ',f'direct-read-{index//2}',{'kinds':[4],'#p':[stored['tags'][0][1]],'limit':1}]
                    peer.sendall(tls.frame(json.dumps(['EVENT',value[1],stored],separators=(',',':'))) +
                                 tls.frame(json.dumps(['EOSE',value[1]],separators=(',',':'))))
                    trace.append({'phase':'readback','eventId':stored['id'],'subId':value[1]})
    except Exception as error:
        failures.append(str(error))
    finally:
        listener.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    out = parser.parse_args().output.resolve()
    out.mkdir(parents=True,exist_ok=False)
    key, cert, der = out/'local.key', out/'local.pem', out/'local.der'
    status = {'passed':False,'scope':__doc__}
    try:
        tls.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',str(key),
                 '-out',str(cert),'-subj','/CN=relay.example.org','-addext','subjectAltName=DNS:relay.example.org',
                 '-addext','extendedKeyUsage=serverAuth','-addext','keyUsage=digitalSignature,keyEncipherment'],out,'certificate')
        tls.run(['openssl','x509','-in',str(cert),'-outform','DER','-out',str(der)],out,'certificate-der')
        tls.run(['cmake','-S',str(SIGNER/'shared'),'-B',str(out/'c')],out,'c-configure')
        tls.run(['cmake','--build',str(out/'c'),'-j','2'],out,'c-build')
        bridge = out/'SignerBridge.h'
        bridge.write_text('#include "hypergolic_signer.h"\n#include "hypergolic_nip44.h"\n')
        binary = out/'direct-proof'
        tls.run(['xcrun','swiftc','-swift-version','6','-D','HYPERGOLIC_NETWORK_PROOF','-warnings-as-errors',
                 '-parse-as-library','-module-cache-path',str(out/'swift'),
                 '-import-objc-header',str(bridge),'-I',str(SIGNER/'shared/include'),
                 *(str(tls.core.IOS/name) for name in tls.core.I_NAMES),
                 *(str(SIGNER/'ios'/name) for name in SWIFT),
                 str(HERE/'OwnerProofSupport.swift'),str(HERE/'DirectRelayTLSProof.swift'),
                 str(out/'c/libhypergolic_signer.a'),'-o',str(binary)],out,'swift-compile')
        listener = socket.socket()
        listener.bind(('127.0.0.1',0))
        listener.listen(1)
        trace, failures = [], []
        port = listener.getsockname()[1]
        thread = threading.Thread(target=receiver,args=(listener,cert,key,trace,failures),daemon=True)
        thread.start()
        try:
            tls.run([str(binary),str(port),str(der)],out,'native-client')
        finally:
            thread.join(timeout=12)
            status.update({'relayTrace':trace,'relayErrors':failures})
        assert not thread.is_alive() and not failures and len(trace) == 4, failures
        result = json.loads((out/'native-client.log').read_text())
        assert result['status'] == 'passed'
        assert [row['eventId'] for row in result['receipts']] == [trace[0]['eventId'],trace[2]['eventId']]
        assert trace[0]['eventId'] == trace[1]['eventId'] and trace[2]['eventId'] == trace[3]['eventId']
        status.update({'passed':True,'nativeClient':result})
    finally:
        key.unlink(missing_ok=True)
        (out/'receipt.json').write_text(json.dumps(status,indent=2)+'\n')
    print(json.dumps({'passed':status['passed'],'receipt':str(out/'receipt.json')}))


if __name__ == '__main__':
    main()
