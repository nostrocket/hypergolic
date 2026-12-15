export type IconPriority = 'review' | 'visible' | 'local';
type Consumer = {cancel(): void; finish(uri?: string): void; priority: IconPriority};
type Job = {
  key: string; content: string; consumers: Set<Consumer>; controller: AbortController;
  run(signal: AbortSignal): Promise<string>;
};
const failure = () => new Error('Icon unavailable');

function attach(job: Job, signal: AbortSignal, priority: IconPriority, abandon: () => void) {
  return new Promise<string>((resolve, reject) => {
    const consumer: Consumer = {
      priority,
      cancel() {
        consumer.finish();
        if (!job.consumers.size) abandon();
      },
      finish(uri) {
        signal.removeEventListener('abort', consumer.cancel);
        job.consumers.delete(consumer);
        if (uri && !signal.aborted) resolve(uri);
        else reject(failure());
      },
    };
    job.consumers.add(consumer);
    signal.addEventListener('abort', consumer.cancel, {once: true});
    if (signal.aborted) consumer.cancel();
  });
}

/** Share identical authorised sources, but never promote a local-only prefetch to an external read. */
export function createLaunchIconQueue() {
  const jobs = new Map<string, Job>();
  const waiting = new Set<Job>();
  let running = 0;

  function forget(job: Job) {
    waiting.delete(job);
    if (jobs.get(job.key) === job) jobs.delete(job.key);
  }

  async function execute(job: Job) {
    waiting.delete(job);
    running++;
    let uri: string | undefined;
    try { uri = await job.run(job.controller.signal); }
    catch { /* Reject every remaining consumer without exposing transport details. */ }
    finally {
      forget(job);
      for (const consumer of job.consumers) consumer.finish(uri);
      running--;
      pump();
    }
  }

  function pump() {
    const find = (priority: IconPriority) => [...waiting].find(job =>
      [...job.consumers].some(consumer => consumer.priority === priority));
    while (running < 3 && waiting.size) {
      const next = find('review') ?? (running < 2 ? find('visible') ?? find('local') : undefined);
      if (!next) break;
      void execute(next);
    }
  }

  function read(source: string, content: string, priority: IconPriority, signal: AbortSignal, run: Job['run']) {
    const key = priority === 'local' ? 'local:' + content : source;
    let job = jobs.get(key);
    if (!job) {
      if (jobs.size >= 72) return Promise.reject(failure());
      job = {key, content, run, consumers: new Set(), controller: new AbortController()};
      jobs.set(key, job);
      waiting.add(job);
    }
    const selected = job;
    const result = attach(job, signal, priority, () => {
      forget(selected);
      selected.controller.abort();
    });
    pump();
    return result;
  }

  function cancel(content?: string) {
    for (const job of jobs.values()) {
      if (content && job.content !== content) continue;
      for (const consumer of job.consumers) {
        if (!content || consumer.priority !== 'review') consumer.cancel();
      }
    }
  }
  return {read, cancel};
}
