/**
 * The program IDL the bots speak: the client's (program/client/src/idl), vendored as program.json and kept equal to it
 * by test/idl.test.ts (scripts/sync-idl.sh copies it).
 */
import prog from "./program.json" with { type: "json" };

export const idlJson = prog as typeof prog;
