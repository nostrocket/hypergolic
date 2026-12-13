import {CvmError, cvmRecord, cvmText, parseCvmOperation, type CvmOperation} from './cvm-contract.ts';

export const CVM_DIRECTORY_READ = 'cvm.directory';
export const CVM_DIRECTORY_READ_LIMIT_MS = 20_000;
export const CVM_DIRECTORY_REQUEST_BYTES = 16 * 1024;
export type CvmDirectoryOperation = Exclude<CvmOperation, {type: 'cvm.request' | 'cvm.close'}>;

export function captureCvmDirectoryRead(value: unknown) {
  const row = cvmRecord(value, ['type', 'id', 'operation', 'timeoutMs']);
  const id = cvmText(row.id);
  const timeoutMs = row.timeoutMs;
  if (row.type !== CVM_DIRECTORY_READ || typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > CVM_DIRECTORY_READ_LIMIT_MS ||
      new TextEncoder().encode(JSON.stringify(row)).length > CVM_DIRECTORY_REQUEST_BYTES) {
    throw new CvmError('invalid request');
  }
  const operation = parseCvmOperation(row.operation);
  if (operation.type === 'cvm.request' || operation.type === 'cvm.close' || operation.type === 'cvm.registry.call' ||
      operation.id !== id) {
    throw new CvmError('invalid request');
  }
  return Object.freeze({type: CVM_DIRECTORY_READ, id, operation, timeoutMs});
}
