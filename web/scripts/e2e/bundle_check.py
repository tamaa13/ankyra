# The built client bundle carries none of these:
#   - the RPC key (Ankyra's RPC URL is read from ~/.config/ankyra/rpc-url and compared here; never printed),
#   - the relay's keypair (its 64 bytes, as the JSON array, as base58 and as base64; read from its file; never printed),
#   - a CoinGecko key (COINGECKO_API_KEY when set, and the "CG-" key shape anywhere),
#   - a word given as --word=WORD, in any case (a name the bundle must not carry; reported by its number).
# Scans every file a browser can load: <dist>/static/** (and the prerendered HTML under <dist>/server/app).
#   python3 web/scripts/e2e/bundle_check.py [dist dir, default web/.next-devnet] [--word=WORD ...]
import base64, json, os, re, sys

ARGS = [a for a in sys.argv[1:] if not a.startswith("--word=")]
WORDS = [a[len("--word="):] for a in sys.argv[1:] if a.startswith("--word=") and a[len("--word="):]]
WEB = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DIST = os.path.abspath(ARGS[0]) if ARGS else os.path.join(WEB, ".next-devnet")
HOME = os.path.expanduser("~")

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    s = ""
    while n:
        n, r = divmod(n, 58)
        s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


needles = {}  # label -> list of strings that must not appear
rpc_file = os.path.join(HOME, ".config/ankyra/rpc-url")
if os.path.exists(rpc_file):
    url = open(rpc_file).read().strip()
    key = re.search(r"api-key=([A-Za-z0-9-]+)", url)
    needles["the RPC URL"] = [url]
    if key:
        needles["the RPC key"] = [key.group(1)]
relay_file = os.path.join(HOME, ".config/ankyra/relay.json")
if os.path.exists(relay_file):
    secret = bytes(json.load(open(relay_file)))
    needles["the relay's secret key"] = [b58(secret), base64.b64encode(secret).decode(), json.dumps(list(secret)), ",".join(str(x) for x in secret[:16])]
cg_file = os.path.join(HOME, ".config/ankyra/coingecko-api-key")
cg = [k for k in (os.environ.get("COINGECKO_API_KEY"), open(cg_file).read().strip() if os.path.exists(cg_file) else None) if k]
if cg:
    needles["the CoinGecko key"] = cg
patterns = {"a CoinGecko-shaped key (CG-...)": re.compile(r"CG-[A-Za-z0-9]{20,}")}
for i, w in enumerate(WORDS, 1):
    patterns[f"--word #{i}"] = re.compile(re.escape(w), re.I)

roots = [os.path.join(DIST, "static"), os.path.join(DIST, "server", "app")]
files = [os.path.join(d, f) for r in roots if os.path.isdir(r) for d, _, fs in os.walk(r) for f in fs if f.endswith((".js", ".css", ".html", ".json", ".txt", ".rsc", ".body", ".map"))]
found = []
for p in files:
    try:
        s = open(p, encoding="utf-8", errors="ignore").read()
    except OSError:
        continue
    for label, strs in needles.items():
        if any(x and x in s for x in strs):
            found.append((label, os.path.relpath(p, DIST)))
    for label, rx in patterns.items():
        if rx.search(s):
            found.append((label, os.path.relpath(p, DIST)))
print(json.dumps({"dist": os.path.relpath(DIST, WEB), "files": len(files), "checked": sorted(needles) + sorted(patterns), "found": found}, indent=1))
sys.exit(1 if found else 0)
