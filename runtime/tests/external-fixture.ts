import {test} from '@playwright/test';

/** Skip the current test when its pinned publisher page could not be fetched. */
export function skipUnavailable(appId: string, unavailable: Record<string, string>): void {
  const reason = unavailable[appId];
  test.skip(reason !== undefined, `Pinned page ${appId} unavailable (${reason})`);
}
