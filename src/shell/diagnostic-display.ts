/** Use decimal MB throughout so successive samples are easy to compare. */
export function memoryReading(bytes: number | null) {
  return bytes === null ? 'Unavailable' : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function responseReading(milliseconds: number | null) {
  return milliseconds === null ? 'No sample' : `${Math.round(milliseconds)} ms`;
}

export const rendererEvents = {
  crashed: 'Renderer crashed',
  terminated: 'Renderer stopped',
  recovered: 'Reopened automatically',
  manual: 'Manual retry needed',
  retried: 'Reopened after retry',
};
