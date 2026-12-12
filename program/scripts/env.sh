# Source this before building: pins the toolchain by explicit path so another
# process switching the shared ~/.local/share/solana/install/active_release symlink
# cannot change what we build with.
#   source scripts/env.sh
export AGAVE_VERSION=4.1.2
export PATH="$HOME/.local/share/solana/install/releases/$AGAVE_VERSION/solana-release/bin:$HOME/.cargo/bin:$PATH"
export NO_DNA=1
# devnet wallet (never commit; never print the secret)
export ANKYRA_WALLET="$HOME/.config/ankyra/deployer.json"
