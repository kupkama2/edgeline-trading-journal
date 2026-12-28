/**
 * Signing a Hyperliquid action.
 *
 * The venue's "L1 action" signature: the action is packed (msgpack, key order as written), the nonce and the
 * vault flag are appended, the lot is hashed, and that hash is signed as an EIP-712 "Agent" on a fixed domain.
 * The key that signs here is an API (agent) wallet's: it can trade for the account that approved it and cannot
 * withdraw, which needs the main wallet's own signature on a different kind of action this file does not write.
 */
import { encode } from "@msgpack/msgpack";
import { Signature, Wallet, getBytes, keccak256 } from "ethers";

export interface HlSignature {
  r: string;
  s: string;
  v: number;
}

/** `expiresAfter` (ms): past it the venue refuses the action. It is hashed only when it is sent. */
export function hlActionHash(action: unknown, nonce: number, vault: string | null = null, expiresAfter: number | null = null): string {
  const packed = encode(action);
  const end = 8 + 1 + (vault ? 20 : 0);
  const tail = new Uint8Array(end + (expiresAfter == null ? 0 : 9));
  new DataView(tail.buffer).setBigUint64(0, BigInt(nonce));
  if (vault) {
    tail[8] = 1;
    tail.set(getBytes(vault), 9);
  }
  if (expiresAfter != null) new DataView(tail.buffer).setBigUint64(end + 1, BigInt(expiresAfter));
  const data = new Uint8Array(packed.length + tail.length);
  data.set(packed, 0);
  data.set(tail, packed.length);
  return keccak256(data);
}

const DOMAIN = { name: "Exchange", version: "1", chainId: 1337, verifyingContract: "0x0000000000000000000000000000000000000000" };
const TYPES = { Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }] };

export async function signHlAction(privateKey: string, action: unknown, nonce: number, mainnet: boolean, vault: string | null = null, expiresAfter: number | null = null): Promise<HlSignature> {
  const wallet = new Wallet(privateKey);
  const sig = Signature.from(await wallet.signTypedData(DOMAIN, TYPES, { source: mainnet ? "a" : "b", connectionId: hlActionHash(action, nonce, vault, expiresAfter) }));
  return { r: sig.r, s: sig.s, v: sig.v };
}

/** The address a private key signs as: what the main wallet must have approved as its API wallet. */
export const hlAddressOf = (privateKey: string): string => new Wallet(privateKey).address;
