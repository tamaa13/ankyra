/** Which client the pages use. "devnet": the program on Solana devnet. Anything else: the browser mock. */
export const CLIENT_MODE: "mock" | "devnet" = process.env.NEXT_PUBLIC_ANKYRA_CLIENT === "devnet" ? "devnet" : "mock";
