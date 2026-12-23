import type {VaultSnapshot} from './identity-vault-model.ts';

type Erase = (user: string) => Promise<void>;
type Catalog = Readonly<{
  markIdentityErasure(vault: string, account: string): Promise<void>;
  reconcileIdentityErasures(vault: string, accounts: readonly string[], nativePending: string | null, eraseKey: Erase, eraseData: Erase): Promise<void>;
}>;
class DataErasurePending extends Error {}

/** Marks an identity before its keys are deleted, then clears its data until every store succeeds.
 * Napplet data opens after the vault, so work left by an interrupted deletion resumes in `start`. */
export function createIdentityErasure(catalog: () => Promise<Catalog>, eraseKey: Erase) {
  let eraseData: Erase | null = null;
  async function reconcile(snapshot: VaultSnapshot): Promise<void> {
    const accounts = snapshot.identities.map(identity => identity.pubkey);
    try {
      await (await catalog()).reconcileIdentityErasures(snapshot.vaultId, accounts, snapshot.pendingDeletion, eraseKey, async user => {
        try { if (eraseData) return await eraseData(user); } catch { /* The marker stays, and the next start tries again. */ }
        throw new DataErasurePending();
      });
    } catch (error) { if (!(error instanceof DataErasurePending)) throw error; }
  }
  return Object.freeze({
    prepare: async (vault: string, account: string) => (await catalog()).markIdentityErasure(vault, account),
    reconcile,
    async start(snapshot: VaultSnapshot, erase: Erase) {
      eraseData = erase;
      await reconcile(snapshot).catch(() => undefined);
    },
  });
}
