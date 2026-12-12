// The program's events in a transaction's logs (INTERFACE 5), parsed with Anchor's EventParser. Every decoded event or
// instruction is read by camelCase field name: a coder built from the IDL as published keeps snake_case names, one
// built by Program has camelCase.

import { BorshCoder, EventParser, type Idl } from "@anchor-lang/core";
import { IDL, PROGRAM_ID } from "./program";

/** an event or an instruction as decoded: its name in lower case without underscores, and its fields */
export type Decoded = { name: string; get(field: string): unknown };

/** what the page keeps about the latest skipped renewal of a leg (RollSkipped: over the cap 1, not fillable 2, not
 *  enough free cash 3) */
export type Skipped = { reason: 1 | 2 | 3; est: number; cap: number; at: number };

const snake = (camel: string) => camel.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

export function decoded(name: string, data: unknown): Decoded {
  const raw = data as Record<string, unknown>;
  return { name: name.replace(/_/g, "").toLowerCase(), get: (field) => raw[field] ?? raw[snake(field)] };
}

let coder: BorshCoder | null = null;
let parser: EventParser | null = null;
export const programCoder = () => (coder ??= new BorshCoder(IDL as Idl));

/** the program's events in a transaction's logs, in order; none when there are none or the parser refuses the logs */
export function programEvents(logs: readonly string[] | null | undefined): Decoded[] {
  if (!logs?.length) return [];
  parser ??= new EventParser(PROGRAM_ID, programCoder());
  try {
    return [...parser.parseLogs([...logs])].map((e) => decoded(e.name, e.data));
  } catch {
    return [];
  }
}
