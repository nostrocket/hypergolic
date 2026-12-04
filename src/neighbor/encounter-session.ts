import type {NeighborOwner} from './catalog-types.ts';
import type {EncounterInvite} from './encounter-invite.ts';

type ClaimOutcome = 'received' | 'rejected' | 'unconfirmed';
type EncounterPhase = 'showing' | 'waiting' | 'requested' | 'consumed' | 'expired' | 'mismatch' | ClaimOutcome;
export interface EncounterStatus {role: 'sender' | 'receiver'; phase: EncounterPhase; peerKey?: string; ticketToken?: string}
type Offer = {role:'sender'; channelKey:string};
type Claim = {role:'receiver'; request:string; session?:string; ticketToken?:string};
type Active = {owner:NeighborOwner; invite:EncounterInvite} & (Offer | Claim);

export class EncounterSession {
  #active?: Active;
  #timer?: ReturnType<typeof setTimeout>;
  #status?: {user:string; value:EncounterStatus};
  #listeners = new Set<()=>void>();
  #clock: ()=>number;

  constructor(clock:()=>number = Date.now) { this.#clock = clock; }
  subscribe = (listener:()=>void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  status = (user:string) => this.#status?.user === user ? this.#status.value : null;

  #set(active:Active, phase:EncounterPhase, peerKey?:string) {
    const ticketToken = active.role === 'receiver' && phase === 'received' ? active.ticketToken : undefined;
    this.#status = {user:active.owner.user, value:{role:active.role, phase, ...(peerKey ? {peerKey} : {}), ...(ticketToken ? {ticketToken} : {})}};
    for (const listener of this.#listeners) listener();
  }
  #clear() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#active = undefined;
  }
  #finish(active:Active, phase:EncounterPhase, peerKey?:string) {
    if (active !== this.#active) return;
    this.#clear();
    this.#set(active, phase, peerKey);
  }
  #live(user:string) {
    const active = this.#active;
    if (!active || active.owner.user !== user) return;
    try { active.owner.assertActive(); } catch {
      this.#finish(active, 'rejected');
      return;
    }
    if (this.#clock() >= active.invite.expiresAt) {
      this.#finish(active, 'expired');
      return;
    }
    return active;
  }
  start(owner:NeighborOwner, invite:EncounterInvite, mode:Offer|Claim) {
    owner.assertActive();
    this.#clear();
    const active = {owner, invite, ...mode};
    this.#active = active;
    this.#timer = setTimeout(() => this.#finish(active, 'expired'), Math.max(0,invite.expiresAt - this.#clock()));
    this.#set(active, mode.role === 'sender' ? 'showing' : 'waiting');
  }
  cancel(user:string) {
    if (this.#status?.user !== user) return;
    this.#clear();
    this.#status = undefined;
    for (const listener of this.#listeners) listener();
  }

  // Check the native identity before this new Bluetooth session is admitted to the catalog.
  matchesPeer(user:string, peerKey:string):boolean {
    const active = this.#live(user);
    if (!active) {
      const last = this.status(user);
      return last?.role !== 'receiver' || last.phase === 'received';
    }
    if (active.role !== 'receiver' || active.invite.issuer === peerKey) return true;
    this.#finish(active, 'mismatch');
    return false;
  }
  claim(user:string, peerKey:string, session:string) {
    if (!this.matchesPeer(user, peerKey)) return;
    const active = this.#live(user);
    if (active?.role !== 'receiver' || active.session) return;
    active.session = session;
    this.#set(active, 'requested');
    return {type:'encounterClaim', request:active.request, invite:active.invite.uri};
  }
  finishClaim(user:string, peerKey:string, session:string, request:unknown, outcome:ClaimOutcome) {
    const active = this.#live(user);
    if (active?.role === 'receiver' && active.invite.issuer === peerKey &&
        active.session === session && active.request === request) this.#finish(active, outcome);
  }
  disconnected(user:string, session:string) {
    const active = this.#live(user);
    if (active?.role === 'receiver' && active.session === session) this.#finish(active, 'unconfirmed');
  }

  #busy?: Active;
  // The redeeming phone is recorded on the final status so the sender can follow its decision.
  async redeem(peer:NeighborOwner, uri:unknown, issue:(owner:NeighborOwner,channelKey:string)=>Promise<void>, redeemer?:string) {
    const active = this.#live(peer.user);
    if (active?.role !== 'sender' || this.#busy === active || active.invite.uri !== uri) return false;
    // Reserve synchronously. A second reader cannot enter while the SQLite transaction is pending.
    this.#busy = active;
    const owner = {user:peer.user, assertActive:() => {
      peer.assertActive();
      if (this.#live(peer.user) !== active) throw Error('Invitation no longer active');
    }};
    try {
      owner.assertActive();
      await issue(owner, active.channelKey);
      this.#finish(active, 'consumed', redeemer);
      return true;
    } catch {
      this.#finish(active, 'rejected');
      return false;
    } finally {
      if (this.#busy === active) this.#busy = undefined;
    }
  }
}
