// The fixtures next to this file are real devnet transactions, recorded from the same engine's earlier deployment
// (program VfmiYz…, before the engine took its CoinGecko oracle and this program id). The readers keep to this
// program's id: they skip every other program's logs. So the tests read the recordings as this program's: the recorded
// id is replaced by this one when a test loads them, and nothing else changes (the files themselves stay as recorded).
// Addresses derived from the program id (a market's, a margin account's) were derived from the old id: a test that
// derives one compares it under RECORDED_PROGRAM.
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID } from "../program";

export const RECORDED_PROGRAM = new PublicKey("VfmiYzf4agsZeQeSLtCNpjyubV7Qbe6fxaiiMkdLxRK");

export function asThisProgram<T>(recorded: T): T {
  return JSON.parse(JSON.stringify(recorded).replaceAll(RECORDED_PROGRAM.toBase58(), PROGRAM_ID.toBase58())) as T;
}
