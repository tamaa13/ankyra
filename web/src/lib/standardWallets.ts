// The wallets that have announced themselves to this page: browser extensions such as Phantom and Solflare, and the
// same wallets inside their own apps' browsers. They do it by the Wallet Standard's handshake, which is two window
// events (this is what @wallet-standard/app's getWallets() does; it is small enough not to need the package):
//   "wallet-standard:register-wallet"   a wallet that loads after the page says so; its detail is a callback that
//                                       wants an object with register()
//   "wallet-standard:app-ready"         the page says it is listening; a wallet that loaded first answers by calling
//                                       register() on the event's detail
// So the list is known the moment it is asked for, with nothing to wait on. The sign-in service has its own list of
// the same wallets, but that one only comes once its embedded-wallet frame has loaded, which can take many seconds,
// and the sign-in dialog's wallet panel was left saying "Looking for wallets" for all of that time.
// Several listeners can run side by side (the sign-in service's is one): every wallet registers with each.

export type AnnouncedWallet = {
  name: string;
  /** (a wallet may hand out a new object every time this is read: read a feature off it when it is needed) */
  features: Record<string, unknown>;
  chains?: readonly string[];
  /** the accounts it has shared with this page: none until it is connected */
  accounts: readonly { address: string; chains?: readonly string[]; features?: readonly string[] }[];
};
type Api = { register(...wallets: AnnouncedWallet[]): () => void };

const NONE: readonly AnnouncedWallet[] = Object.freeze([]);
let list: readonly AnnouncedWallet[] = NONE;
let started = false;
const heard = new Set<() => void>();
const tell = () => heard.forEach((f) => f());

/** take part in the handshake, on a given window (the page's own, or a stand-in in a test). Returns its API. */
export function listenForWallets(
  win: Pick<Window, "addEventListener" | "dispatchEvent">,
  makeEvent: (type: string, detail: Api) => Event,
): Api {
  const api: Api = Object.freeze({
    register(...wallets: AnnouncedWallet[]) {
      const fresh = wallets.filter((w) => w && typeof w.name === "string" && w.features && !list.includes(w));
      if (fresh.length) {
        list = [...list, ...fresh];
        tell();
      }
      return () => {
        const kept = list.filter((w) => !fresh.includes(w));
        if (kept.length !== list.length) {
          list = kept;
          tell();
        }
      };
    },
  });
  try {
    win.addEventListener("wallet-standard:register-wallet", (e) => {
      const callback = (e as CustomEvent<unknown>).detail;
      if (typeof callback === "function") callback(api);
    });
  } catch {}
  try {
    win.dispatchEvent(makeEvent("wallet-standard:app-ready", api));
  } catch {}
  return api;
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  listenForWallets(window, (type, detail) => new CustomEvent(type, { detail }));
}
// (as soon as this is loaded in a browser: by the time anyone opens the dialog the list is already there)
start();

/** for useSyncExternalStore */
export function subscribeWallets(f: () => void): () => void {
  start();
  heard.add(f);
  return () => heard.delete(f);
}
export const announcedWallets = (): readonly AnnouncedWallet[] => list;
export const noWallets = (): readonly AnnouncedWallet[] => NONE;

/** tests only: forget everything */
export function resetWalletsForTest() {
  list = NONE;
  heard.clear();
}
