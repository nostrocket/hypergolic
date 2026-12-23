/** Leaving the app holds back only the requests that were waiting. A pause the user chose lasts until Resume. */
export class ReviewPause {
  private paused = false;
  private chosen = false;
  get active(): boolean { return this.paused; }
  leave(): void { this.paused = true; }
  choose(): void { this.paused = true; this.chosen = true; }
  resume(): void { this.paused = false; this.chosen = false; }
  /** Call with an empty queue in the foreground. Returns true when that ended the pause. */
  settle(): boolean {
    if (!this.paused || this.chosen) return false;
    this.paused = false;
    return true;
  }
}
