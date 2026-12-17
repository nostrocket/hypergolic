export type AudioAction = 'play' | 'pause' | 'stop' | 'remove-offline' | 'rewind' | 'forward'
  | 'rate-1' | 'rate-1.25' | 'rate-1.5' | 'rate-2'
  | 'sleep-off' | 'sleep-15' | 'sleep-30' | 'sleep-60' | 'sleep-end' | 'sleep-chapter';
type Track = Readonly<{
  mediaId: string; title: string; artist: string; host: string;
  status: 'playing' | 'paused' | 'buffering' | 'stopped';
  position: number; duration: number; saved?: boolean; download?: number; speed?: number; sleep?: string; chapterAvailable?: boolean; seekable?: boolean;
}>;
export type ShellAudioEvent = Readonly<{
  type: 'shell-audio'; sessionId: string; generation: string;
  audio: Track | {mediaId: string; status: 'retired'} | {mediaId: string; status: 'approval'; kind?: 'audio' | 'video'};
}>;
export type ShellTrack = Track & {sessionId: string; generation: string; progress: number; playing: boolean};
type HeaderAudio = ShellTrack | Readonly<{status: 'approval'; kind?: 'audio' | 'video'; sessionId: string; mediaId: string}>;

export function audioInitials(name: string): string {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
}

/** Scoped to the mounted shell. Native owns playback, including while the guest sleeps. */
export class ShellAudio {
  private current: HeaderAudio | null = null;
  private owner: object | null = null;
  private readonly listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getHeaderSnapshot = () => this.current;
  // Only the native prompt can grant consent. Home must not offer controls before then.
  getSnapshot = () => this.current?.status === 'approval' ? null : this.current;
  private publish(value: HeaderAudio | null, owner: object | null) {
    this.current = value;
    this.owner = owner;
    for (const listener of this.listeners) listener();
  }
  clear(owner: object) {
    if (this.owner === owner) this.publish(null, null);
  }
  receive(owner: {readyGeneration(): string | null}, event: ShellAudioEvent) {
    const {audio, generation, sessionId} = event;
    try { if (generation !== owner.readyGeneration()) return; }
    catch { this.clear(owner); return; }
    if (audio.status === 'retired') {
      if (this.current?.mediaId === audio.mediaId) this.clear(owner);
      return;
    }
    if (audio.status === 'approval') {
      this.publish({...audio, sessionId}, owner);
      return;
    }
    const ratio = audio.position / audio.duration;
    const progress = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
    const playing = audio.status === 'playing' || audio.status === 'buffering';
    this.publish({...audio, sessionId, generation, progress, playing,
      title: audio.title.trim() || audio.host, artist: audio.artist.trim() || audio.host}, owner);
  }
}
