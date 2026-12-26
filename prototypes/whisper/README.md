# Whisper lock experiment

A rough test that the lock in `docs/whisper-lock.md` works on Stellar testnet. The app doesn't use it, and nobody has reviewed it. Don't put real money through it.

`stellar contract build` compiles the contract. `try-on-testnet.mts` creates throwaway testnet wallets and plays an author and two buyers. It has to run from `apps/api`, where the Stellar SDK is installed. It needs `WASM`, the path of the built contract, and `NOBLE`, the path of an installed `@noble/curves` package.
