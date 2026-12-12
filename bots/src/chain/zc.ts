/**
 * IDL-driven decoder for the program's zero-copy (bytemuck, repr(C)) accounts.
 * Offsets come from the vendored IDL (src/chain/idl/program.json), so a layout change in
 * the program is picked up by re-running scripts/sync-idl.sh; nothing is hand-maintained.
 * 64-bit integers decode to bigint, pubkeys to PublicKey, arrays to arrays.
 */
import { PublicKey } from "@solana/web3.js";
import { idlJson } from "./idl/select.ts";

type IdlType = string | { array: [IdlType, number] } | { defined: { name: string } };
interface IdlField {
  name: string;
  type: IdlType;
}
interface IdlTypeDef {
  name: string;
  type: { kind: string; fields?: IdlField[] };
}
interface Idl {
  accounts: Array<{ name: string; discriminator: number[] }>;
  types: IdlTypeDef[];
}

const idl = idlJson as unknown as Idl;
const typeDefs = new Map(idl.types.map((t) => [t.name, t]));

const PRIM: Record<string, number> = {
  u8: 1,
  i8: 1,
  bool: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  u64: 8,
  i64: 8,
  u128: 16,
  i128: 16,
  pubkey: 32,
};

interface Layout {
  size: number;
  align: number;
}
const layoutCache = new Map<string, Layout>();

function layoutOf(t: IdlType): Layout {
  if (typeof t === "string") {
    const size = PRIM[t];
    if (size === undefined) throw new Error(`unsupported IDL type ${t}`);
    return { size, align: t === "pubkey" ? 1 : Math.min(size, 8) };
  }
  if ("array" in t) {
    const inner = layoutOf(t.array[0]);
    return { size: inner.size * t.array[1], align: inner.align };
  }
  return structLayout(t.defined.name);
}

function align(n: number, a: number): number {
  return Math.ceil(n / a) * a;
}

/** Field offsets of a struct (repr(C)): each field aligned, total padded to max alignment. */
export function structOffsets(name: string): {
  fields: Array<{ name: string; type: IdlType; offset: number; size: number }>;
  size: number;
} {
  const def = typeDefs.get(name);
  if (!def || def.type.kind !== "struct" || !def.type.fields) throw new Error(`no struct ${name} in IDL`);
  let off = 0;
  let maxAlign = 1;
  const fields = def.type.fields.map((f) => {
    const l = layoutOf(f.type);
    off = align(off, l.align);
    const r = { name: f.name, type: f.type, offset: off, size: l.size };
    off += l.size;
    maxAlign = Math.max(maxAlign, l.align);
    return r;
  });
  return { fields, size: align(off, maxAlign) };
}

function structLayout(name: string): Layout {
  const c = layoutCache.get(name);
  if (c) return c;
  const s = structOffsets(name);
  const maxAlign = Math.max(1, ...s.fields.map((f) => layoutOf(f.type).align));
  const l = { size: s.size, align: maxAlign };
  layoutCache.set(name, l);
  return l;
}

export function sizeOfType(name: string): number {
  return structLayout(name).size;
}

/** Account size on-chain: 8-byte discriminator + struct. */
export function accountSize(name: string): number {
  return 8 + sizeOfType(name);
}

export function discriminator(account: string): Buffer {
  const a = idl.accounts.find((x) => x.name === account);
  if (!a) throw new Error(`no account ${account} in IDL`);
  return Buffer.from(a.discriminator);
}

export type Decoded = bigint | number | boolean | PublicKey | Decoded[] | { [k: string]: Decoded };

function decodeType(t: IdlType, buf: Buffer, off: number): Decoded {
  if (typeof t === "string") {
    switch (t) {
      case "u8":
        return buf.readUInt8(off);
      case "i8":
        return buf.readInt8(off);
      case "bool":
        return buf.readUInt8(off) !== 0;
      case "u16":
        return buf.readUInt16LE(off);
      case "i16":
        return buf.readInt16LE(off);
      case "u32":
        return buf.readUInt32LE(off);
      case "i32":
        return buf.readInt32LE(off);
      case "u64":
        return buf.readBigUInt64LE(off);
      case "i64":
        return buf.readBigInt64LE(off);
      case "u128":
        return buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n);
      case "i128":
        return BigInt.asIntN(128, buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n));
      case "pubkey":
        return new PublicKey(buf.subarray(off, off + 32));
      default:
        throw new Error(`unsupported IDL type ${t}`);
    }
  }
  if ("array" in t) {
    const [inner, n] = t.array;
    const l = layoutOf(inner);
    // Byte arrays (padding, hashes) stay as raw bytes.
    if (inner === "u8") return Array.from(buf.subarray(off, off + n));
    return Array.from({ length: n }, (_, i) => decodeType(inner, buf, off + i * l.size));
  }
  return decodeStruct(t.defined.name, buf, off);
}

export function decodeStruct(name: string, buf: Buffer, off = 0): { [k: string]: Decoded } {
  const out: { [k: string]: Decoded } = {};
  for (const f of structOffsets(name).fields) {
    if (f.name.startsWith("_")) continue;
    out[f.name] = decodeType(f.type, buf, off + f.offset);
  }
  return out;
}

/** Decode an account's data (checks discriminator and size). */
export function decodeAccount<T = { [k: string]: Decoded }>(account: string, data: Buffer): T {
  const disc = discriminator(account);
  if (!data.subarray(0, 8).equals(disc)) throw new Error(`not a ${account} account (discriminator mismatch)`);
  if (data.length < accountSize(account))
    throw new Error(`${account} too short: ${data.length} < ${accountSize(account)}`);
  return decodeStruct(account, data, 8) as T;
}

/** Offset of a top-level field in the account data (including the discriminator). */
export function fieldOffset(account: string, field: string): number {
  const f = structOffsets(account).fields.find((x) => x.name === field);
  if (!f) throw new Error(`${account}.${field} not in IDL`);
  return 8 + f.offset;
}

/** Decode only the top-level fields that fit in `data` (for dataSlice'd reads such as Market headers). */
export function decodeAccountPartial<T = { [k: string]: Decoded }>(account: string, data: Buffer): T {
  if (!data.subarray(0, 8).equals(discriminator(account)))
    throw new Error(`not a ${account} account (discriminator mismatch)`);
  const out: { [k: string]: Decoded } = {};
  for (const f of structOffsets(account).fields) {
    if (f.name.startsWith("_") || 8 + f.offset + f.size > data.length) continue;
    out[f.name] = decodeType(f.type, data, 8 + f.offset);
  }
  return out as T;
}
