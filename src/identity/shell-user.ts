import type {IdentityVaultPort} from '../security/native-identity-vault.ts';
import type {VaultSnapshot} from '../security/identity-vault-model.ts';

export interface NativeShellUserPort {
  synchronizeShellUser(user:string, epoch:number, connected:boolean): Promise<void>;
}

/** The selected account owns storage even when the owner has disconnected its signer. */
export function createShellUserIdentity(vault:Pick<IdentityVaultPort,'getSigningMethods'>,native:NativeShellUserPort) {
  let current: {user:string;epoch:number;pubkey:string;local:boolean} | undefined;
  return {
    async synchronize(snapshot:VaultSnapshot,epoch:number) {
      const user = snapshot.selectedPubkey;
      const methods = await vault.getSigningMethods(user);
      if (methods.pubkey !== user || methods.vaultId !== snapshot.vaultId || methods.revision !== snapshot.revision)
        throw Error('Identity changed while reading the selected signer');
      const connected = methods.selectedMethod !== null;
      await native.synchronizeShellUser(user,epoch,connected);
      current = {user,epoch,pubkey:connected ? user : '',local:methods.selectedMethod === 'local'};
    },
    signsLocally: (user:string,epoch:number) => current?.user === user && current.epoch === epoch && current.local,
    publicKey(user:string,epoch:number):string {
      if (!current || current.user !== user || current.epoch !== epoch) throw Error('Identity generation is closed');
      return current.pubkey;
    },
  };
}
