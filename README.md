# OncePaid

Aid agencies working in the same area can pay the same family twice. Checking for this usually means sharing lists of vulnerable people, and the legal agreements for that are slow. OncePaid lets two agencies catch a second payment **before** it is sent, without sharing their lists.

Built on Stellar for Stellar Hacks: Full Orbit.

## See it in 60 seconds

**[Try the live demo](https://oncepaid-eight.vercel.app)**, no wallet needed. Other visitors share it, so press **Start a new round** for a clean start. Or [watch the video](docs/demo.mp4) (59 seconds, captions, no sound; waiting time is cut).

To run it yourself, you need [Node.js](https://nodejs.org) 22.18 or newer. No wallet and no Rust.

```bash
npm install && npm start
```

The first start takes about a minute: it creates a fresh programme on Stellar testnet. Then open <http://localhost:4000> and press **Try the demo**.

1. Under **Agency A**, press **Check and pay**. All six families are paid.
2. Under **Agency B**, press **Check and pay**. Three families are held, because A already helped them, even though B typed their IDs differently. One has no ID and is left for a person.
3. Open **What Agency A received**. It is random-looking data, not IDs.
4. Allow a held payment from both sides, or refuse one from either side.
5. Press **Start a new round**. Everyone can be paid again.

Every status links to its transaction.

## The problem, in the sector's own sources

- **Agencies want this check, and sharing data is what blocks it.** A [2024 briefing note](https://interoperability.ifrc.org/wp-content/uploads/2024/10/Deduplication_briefing-note.pdf) for a group of Red Cross and aid organisations, based on 20 interviews, names data-sharing agreements as one of the main bottlenecks. It also says possible matches usually go to people to decide.
- **Sharing lists, or simple hashes of them, exposes people.** The [xDup paper](https://arxiv.org/html/2604.08019v1) explains why, and sets out the same goal: find duplicates without revealing anyone else.
- **Checking across agencies saves money.** The World Food Programme says [Building Blocks](https://innovation.wfp.org/project/building-blocks) has avoided $324 million in unintended aid since 2022, with more than 160 organisations.

What is less certain:

- **How common it is.** Estimates range from about 5% on average (briefing note) to as high as 15% (xDup paper). The briefing note says there is little public evidence.
- **Whether technology is enough.** Most people interviewed for the briefing note saw law and ownership as bigger obstacles than technology. Not sharing lists may make agreements easier, but no agency has confirmed that to us.

OncePaid is not the first cross-agency check. Building Blocks already does this at scale. OncePaid's difference is that the check and the payment are one step on Stellar, and no shared list exists.

## How it works

```
Agency A server ── scrambled points ──► Agency B server
      │         ◄── same points, B's key applied + proof ──
      ▼
  code for this family, this round ──► Stellar contract: first time? pay. Seen before? hold.
```

- **The match.** A family's code needs both agencies' secret keys. One agency alone cannot work out a code, so it cannot test a guessed ID against the ledger. This uses a standard method, VOPRF ([RFC 9497](https://www.rfc-editor.org/rfc/rfc9497)), from the `@noble/curves` library. The proof stops an agency from quietly using a wrong key.
- **The payment.** The contract checks the code and moves the money in one step, so two agencies paying at the same moment cannot both get through.
- **The decision.** A second payment is held, never refused automatically. A match can be a mistake, or a family may really need more. Paying needs both agencies. Either can say no, and the money goes back to the agency that sent it.
- **A closed wallet.** If a family's wallet has not accepted the token, that row is skipped and reported. The rest of the batch is still paid, and nothing is recorded against that family.
- **The deposit.** Each agency's money stays its own. It can take back anything not yet spent or on hold.
- **The next round.** Codes change every round, so rounds cannot be linked by code.

Why Stellar: the lock and the payment are the same transaction, neither agency has to host or trust the other's database, donors can check the totals, and aid is already paid in digital dollars on Stellar.

## Already use the Stellar Disbursement Platform?

Check its payout file first, then upload the cleaned file there. With the demo running:

```bash
npm run check-file -- a 1 payouts.csv verification
```

The `1` is the round number.

This writes `payouts.clean.csv` (safe to pay, same columns) and `payouts.review.csv` (with a reason per row). Use `verification` only when that column holds national IDs. Use `phone` to match by phone number instead; numbers need a country code, and both agencies must match by the same thing. Families can share a phone, so expect more false matches. The file format follows the platform's published source code. It has **not** been tried against a running copy of the platform.

## On testnet

Contract: [CCAO2URDHUXC2DXKS7OSQUJNWG54FBO5UTK4MHMO35VZMF5XAXCM5VVY](https://stellar.expert/explorer/testnet/contract/CCAO2URDHUXC2DXKS7OSQUJNWG54FBO5UTK4MHMO35VZMF5XAXCM5VVY)

| Step | Transaction |
|---|---|
| Agency A pays six families | [debe9f3a…](https://stellar.expert/explorer/testnet/tx/debe9f3a5f075ec65a0630f497c64815027abb0397e5408e7aa2121e45e29969) |
| Agency B pays three, and three are held | [d5893007…](https://stellar.expert/explorer/testnet/tx/d58930079d6fa55d87089304599c18285eb8cb68da1718de0b43162570229cfa) |
| Both agencies allow a held payment | [74018089…](https://stellar.expert/explorer/testnet/tx/7401808992007f55d0b3c22e68604ff1c0d1f694b674f6ae23cfdeb7a8481e21) |
| A second payment is refused | [ad56b101…](https://stellar.expert/explorer/testnet/tx/ad56b1019b062b96f9f0d8af4d63563bf26c2565c6d3520fe0126baea4556959) |

These come from `npm run test:testnet`, which runs the whole story with real transactions and checks the balances. It also tries a wallet that cannot receive money, takes a deposit back and returns it, and has both agencies pay the same family at the same moment: one payment goes through and the other is held. Run it yourself while the demo is running.

Your own copy creates its own contract, so its address will differ. Stellar resets testnet from time to time, which breaks old links.

## What is real and what is not

| Real | Simulated |
|---|---|
| The contract, on Stellar testnet | The families, IDs and wallets are made up |
| Every payment, hold and decision | The money is a test token we issue, not USDC |
| Two separate agency servers with separate keys, sharing only scrambled data | In the demo both run in one place, and one page shows both sides |

## Limits

- It needs a reliable ID, such as a tax or national ID, or a phone number. It does not match names or misspelled IDs. Rows without an ID go to a person.
- It stops honest duplication. An agency that enters false IDs can get around it.
- Codes hide people, but payments are public. A wallet used in two rounds can be linked.
- A partner that answers requests could test guessed IDs. Each agency caps this at 5,000 households a day (`ONCEPAID_DAILY_CHECKS`).
- One programme has a fixed set of agencies. The contract accepts more than two, but the matching service handles exactly two.
- There is no staff login. The staff page only accepts connections from the same computer. Add a login before any real use.
- The contract has not been audited. No aid agency has tried this yet.

## Use it as two real agencies

Each agency runs its own copy on its own computer and keeps its own keys. Only two files are exchanged, and neither holds a secret. This is still testnet and test money.

| Step | Who | Command |
|---|---|---|
| 1. Make your card and send `card.json` to the other agency | Both | `npm run agency -- new "Red Shelter" https://oncepaid.red.example` |
| 2. Start the programme and send back `programme.json` | First agency | `npm run agency -- create their-card.json` |
| 3. Check the contract and join | Second agency | `npm run agency -- join programme.json` |
| 4. Compare the safety number by phone | Both | Printed by steps 2 and 3 |
| 5. Open the staff page | Both | `npm run agency -- start` |

The address in step 1 is where the other agency can reach this computer. It must lead to port 4100 (`PEER_PORT`), which answers only signed matching requests. The staff page stays on this computer, on port 4000.

Both agencies must use the same round number, because codes change every round. The page shows which round the partner is on, and asks before paying in a different one. The contract refuses to skip ahead.

This was tested with two separate copies on one computer, sharing only those files. It has not been tried across two physical machines.

## Put the demo online

- **Vercel.** `npm run build:vercel` turns the demo into static pages and one function. Save the output of `npm run -s hosted-secret` as the `ONCEPAID_DEMO` environment variable, then run `vercel deploy --prebuilt --prod`. Here both agencies run inside one function, and one file or withdrawal is limited to 5,000 test dollars.
- **Any host that keeps Node.js running.** Set `HOST=0.0.0.0`, let the host set `PORT`, and run `npm start`.

Anyone with the link can act as both agencies, so use test money only.

## Code

| Path | What it does |
|---|---|
| `contract/src/lib.rs` | Pay, hold, review, totals |
| `src/codes.ts` | Private matching |
| `src/agency.ts` | One agency's server |
| `src/peer.ts` | Signed messages between agencies |
| `src/two.ts` | Setup for two agencies on two computers |
| `src/hosted.ts` | The demo as one web function |
| `src/sdp.ts` | Disbursement Platform files |
| `web/` | The landing page and the demo page, no build step |

```bash
npm test && npm run typecheck
```

```bash
npm run test:contract
```

The last one needs Rust. To rebuild `contract/oncepaid.wasm`, install the Stellar command-line tool 30 or newer and run `npm run build:contract`. To start over with a new programme, run `npm run setup`.

## Credit

- [Building Blocks](https://innovation.wfp.org/project/building-blocks), by the World Food Programme, showed that agencies can avoid double payments together.
- [xDup](https://arxiv.org/html/2604.08019v1), a research paper on private duplicate checks between aid agencies, shaped the matching design.
- [Aid Without a List](https://github.com/mijanurR04/aid-without-a-list) explores the same privacy problem for paper aid cards.

MIT licence.
