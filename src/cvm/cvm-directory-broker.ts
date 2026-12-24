import {captureCvmDirectoryRead, CVM_DIRECTORY_READ} from './cvm-directory-bridge.ts';
import {authorityEvents} from '../runtime/authority-events.ts';
import {CvmError} from './cvm-contract.ts';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import type {CapabilityReadAdmission} from '../runtime/capability-read-admission.ts';
import type {RequestHistory} from '../runtime/request-history.ts';

export async function cvmDirectoryReply(payload: unknown, queries: RelayQueryService, seen: RequestHistory,
  pending: CapabilityReadAdmission, active: () => void): Promise<string | null> {
  const {id, operation, timeoutMs} = captureCvmDirectoryRead(payload);
  if (seen.claim(id, CVM_DIRECTORY_READ)) return null;
  const base = {type: CVM_DIRECTORY_READ + '.result', id};
  const deadline = performance.now() + timeoutMs;
  const assertBeforeDeadline = () => {
    active();
    if (performance.now() >= deadline) throw new CvmError('relay timeout');
  };
  // Reaching the deadline ends this read's authority, and no native event reports it.
  const expiry = setTimeout(authorityEvents.changed, timeoutMs + 1);
  try {
    const response = await pending.schedule(assertBeforeDeadline, async signal => {
      const {readCvmDirectory} = await import('./cvm-directory-read.ts');
      assertBeforeDeadline();
      return readCvmDirectory(queries, operation, signal, assertBeforeDeadline);
    });
    assertBeforeDeadline();
    return JSON.stringify({...base, response});
  } catch (error) {
    active();
    return JSON.stringify({...base, error: performance.now() >= deadline ? 'relay timeout' :
      error instanceof CvmError ? error.code : 'policy denied'});
  } finally { clearTimeout(expiry); }
}
