import { Keypair, StrKey } from "@stellar/stellar-sdk";

/**
 * What `set-up.ts` creates. On Cloudflare these are secrets of the Worker. None of it is in the
 * database.
 */
export interface Config {
  /** Pays the network fees. */
  relayer: Keypair;
  /** Receives the fees that people pay. The server never has its key. */
  treasury: string;
  /** The whisper contract. */
  contractId: string;
  /** Browsers only accept pushes from the key they were given. */
  push: { publicKey: string; privateKey: string };
  /** Push services write to this address if something is wrong. */
  pushContact: string;
  /** Lets the operator take a secret off the wall. */
  adminKey: string;
}

export function readConfig(env: Record<string, unknown>): Config {
  const read = (name: string) => {
    const value = env[name];
    if (typeof value !== "string" || !value) {
      throw new Error(`${name} is missing. Run set-up.ts first.`);
    }
    return value;
  };
  const treasury = read("INK402_TREASURY");
  const contractId = read("INK402_CONTRACT");
  const adminKey = read("INK402_ADMIN_KEY");
  if (!StrKey.isValidEd25519PublicKey(treasury)) throw new Error("INK402_TREASURY isn't a wallet");
  if (!StrKey.isValidContract(contractId)) throw new Error("INK402_CONTRACT isn't a contract");
  if (adminKey.length < 32) throw new Error("INK402_ADMIN_KEY is too short");
  return {
    relayer: Keypair.fromSecret(read("INK402_RELAYER_SECRET")),
    treasury,
    contractId,
    push: { publicKey: read("INK402_PUSH_PUBLIC"), privateKey: read("INK402_PUSH_PRIVATE") },
    pushContact: read("INK402_PUSH_CONTACT"),
    adminKey,
  };
}
