import {CountRequestError, parseCountRequest, projectCountResult, unavailableCount,
  type CountRequest, type CountResult} from '../../src/count/count-contract';
import type {NappletMessage} from '@kehto/runtime';

export function createCountAdapter(native: (message: NappletMessage) => Promise<NappletMessage>, captureRecipient: () => () => boolean) {
  return {
    descriptor: {name: 'count', version: '1.0.0'},
    async handleMessage(_windowId: string, message: NappletMessage, send: (value: NappletMessage) => void) {
      if (message.type !== 'count.query' || !('id' in message) || typeof message.id !== 'string') return;
      const live = captureRecipient();
      let request: CountRequest;
      let result: CountResult;
      try {
        request = parseCountRequest(message);
        try { result = projectCountResult(await native(message), request); }
        catch { result = unavailableCount(request.options); }
      } catch (error) {
        result = {ok:false, error: error instanceof CountRequestError ? error.code : 'invalid-filter'};
      }
      const reply = {type:'count.query.result', id:message.id, ...result};
      if (live()) send(reply);
    },
  };
}
