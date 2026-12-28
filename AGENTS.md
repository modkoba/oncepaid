# Notes for coding agents

- Run `npm run typecheck` and `npm test` after changes in `src/`, and `npm run test:contract` after changes in `contract/`.
- Node runs the TypeScript directly, so use only types that can be erased: no enums and no constructor parameter properties.
- The browser code in `web/` has no build step. Build elements with `el()`; never put data into HTML strings.
- `MAX_BATCH`, `Outcome` and `HoldStatus` in `src/chain.ts` must match the contract. Error messages come from the comments on `Error` in `contract/src/types.rs`.
- After changing the contract, run `npm run build:contract` and `npm run setup`.
- Government IDs must never be logged, sent to the other agency, written to `.demo/*/cases.json` or stored on-chain.
- `.demo/` and `.agency/` hold throwaway testnet keys. Never commit them.
- The live demo uses the keys in Vercel's `ONCEPAID_DEMO`. After `npm run setup`, only redeploy with a new `npm run -s hosted-secret` value if the contract changed.
