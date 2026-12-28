/**
 * Two agencies on two computers. Only two public files travel between them: a card and a programme file.
 *   npm run agency -- new "Red Shelter" https://oncepaid.red.example   makes this agency's keys and card.json
 *   npm run agency -- create partner-card.json                         first agency: starts the programme
 *   npm run agency -- join programme.json                              second agency: checks it and joins
 *   npm run agency -- start                                            both: opens the staff page
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Asset, Claimant, Keypair, Operation, rpc, StrKey } from "@stellar/stellar-sdk";
import { sha256 } from "@noble/hashes/sha2.js";

// Kept apart from the demo's files, which `npm run setup` replaces.
const DIR = process.env.ONCEPAID_DATA ??= join(import.meta.dirname, "..", ".agency");
const { Agency, handler, serve } = await import("./agency.ts");
const { Chain, NETWORK } = await import("./chain.ts");
const { newKeyPair } = await import("./codes.ts");
const { folder, readJson, writePrivate } = await import("./config.ts");
const { hex } = await import("./peer.ts");
const { CODE, contractHash, deploy, deposit, DEPOSIT, openAccount, openFamilyWallets, submit } = await import("./setup.ts");
const { site } = await import("./site.ts");
type Programme = import("./config.ts").Programme;
type Secrets = import("./config.ts").Secrets;
type Card = Programme["agencies"]["a"];

const files = { me: join(DIR, "me"), secrets: join(DIR, "me", "secrets.json"), sample: join(DIR, "me", "payouts.csv"),
  card: join(DIR, "card.json"), programme: join(DIR, "programme.json"), draft: join(DIR, "draft.json") };
const FIELDS = ["name", "address", "matchingKey", "url"] as const;

function checkCard(c: unknown): Card {
  const card = c as Card;
  if (!card || FIELDS.some((f) => typeof card[f] !== "string") || !card.name.trim() || card.name.length > 60
    || !StrKey.isValidEd25519PublicKey(card.address) || !/^[0-9a-f]{64}$/.test(card.matchingKey) || !/^https?:$/.test(new URL(card.url).protocol)) {
    throw new Error("That is not a OncePaid agency card");
  }
  return Object.fromEntries(FIELDS.map((f) => [f, card[f]])) as unknown as Card;
}
const same = (a: Card, b: Card) => FIELDS.every((f) => a[f] === b[f]);
function mine() {
  const card = readJson<Card>(files.card), secrets = readJson<Secrets>(files.secrets);
  if (!card || !secrets) throw new Error('First make your card: npm run agency -- new "Your agency" https://your-address');
  return { card, secrets, key: Keypair.fromSecret(secrets.stellar) };
}
function given<T>(path: string | undefined): T {
  if (!path || !existsSync(path)) throw new Error(`Cannot find the file ${path ?? "you were sent"}`);
  return readJson<T>(path)!;
}

/** Both people read this out on a call. If it differs, someone changed the file on the way. */
function safetyNumber(p: Programme): string {
  const all = [p.contractId, p.tokenId, p.assetCode, p.issuer, ...[p.agencies.a, p.agencies.b].flatMap((c) => FIELDS.map((f) => c[f]))];
  const digest = sha256(new TextEncoder().encode(JSON.stringify(all)));
  return Array.from({ length: 6 }, (_, i) => String(((digest[i * 2]! << 8) | digest[i * 2 + 1]!) % 10_000).padStart(4, "0")).join(" ");
}

async function create(partnerFile?: string) {
  const { card, key } = mine();
  if (existsSync(files.programme)) throw new Error("This agency is already in a programme");
  const partner = checkCard(given(partnerFile));
  if (partner.address === card.address) throw new Error("That is your own card. Ask the other agency for theirs");
  console.log("1/3 Issuing test dollars and opening made-up family wallets");
  const issuer = Keypair.random();
  await openAccount(issuer.publicKey());
  const asset = new Asset(CODE, issuer.publicKey());
  const paid = await submit(issuer, [
    Operation.changeTrust({ asset, source: key.publicKey() }),
    Operation.payment({ asset, amount: String(DEPOSIT), destination: key.publicKey() }),
    Operation.createClaimableBalance({ asset, amount: String(DEPOSIT), claimants: [new Claimant(partner.address)] }),
  ], [key]);
  const samples = await openFamilyWallets(key, asset, ["a"]);
  console.log("2/3 Starting the programme");
  const { contractId, deployTx } = await deploy(issuer, asset, [card.address, partner.address]);
  console.log("3/3 Making your deposit");
  await deposit(contractId, key);
  const programme: Programme = { contractId, tokenId: asset.contractId(NETWORK.passphrase), assetCode: CODE, issuer: issuer.publicKey(), deployTx,
    gift: paid.getClaimableBalanceId(2), agencies: { a: card, b: partner } };
  writePrivate(files.sample, samples.a);
  writePrivate(files.programme, programme);
  console.log(`\nSend this file to ${partner.name}: ${files.programme}\nThen compare this number by phone: ${safetyNumber(programme)}`);
}

async function joinProgramme(file?: string) {
  const { card, key } = mine();
  if (existsSync(files.programme)) throw new Error("This agency is already in a programme");
  const sent = given<Programme>(file);
  const agencies = { a: checkCard(sent.agencies?.a), b: checkCard(sent.agencies?.b) };
  if (!same(agencies.b, card)) throw new Error("This programme was made for a different card. Send your card.json again");
  const asset = new Asset(sent.assetCode, sent.issuer);

  console.log("1/3 Checking the contract");
  const chain = await Chain.connect(sent.contractId);
  const [onLedger, token, wasm] = await Promise.all([chain.agencies(), chain.token(),
    new rpc.Server(NETWORK.rpcUrl).getContractWasmByContractId(sent.contractId)]);
  if (!Buffer.from(sha256(wasm)).equals(contractHash())) throw new Error("The contract is not the OncePaid contract in this folder. Do not join");
  if (onLedger.length !== 2 || onLedger[0] !== agencies.a.address || onLedger[1] !== agencies.b.address) throw new Error("The contract names different agencies. Do not join");
  if (token !== asset.contractId(NETWORK.passphrase) || token !== sent.tokenId) throw new Error("The contract uses different money. Do not join");

  console.log("2/3 Collecting your test dollars and opening made-up family wallets");
  // A step that already worked on an earlier try is skipped, so an interrupted join can be run again.
  const draft = readJson<{ collected?: string; sample?: string }>(files.draft) ?? {};
  if (draft.collected !== sent.contractId) {
    if (!sent.gift) throw new Error("The programme file has no test money for you");
    await submit(key, [Operation.changeTrust({ asset }), Operation.claimClaimableBalance({ balanceId: sent.gift })]);
    writePrivate(files.draft, { collected: sent.contractId });
  }
  const sample = draft.collected === sent.contractId && draft.sample ? draft.sample : (await openFamilyWallets(key, asset, ["b"])).b;
  writePrivate(files.draft, { collected: sent.contractId, sample });

  console.log("3/3 Making your deposit");
  if (await chain.balance(card.address) === 0n) await deposit(sent.contractId, key);
  const { contractId, tokenId, assetCode, issuer, deployTx } = sent;
  const programme: Programme = { contractId, tokenId, assetCode, issuer, deployTx, agencies };
  writePrivate(files.sample, sample);
  writePrivate(files.programme, programme);
  console.log(`\nYou have joined ${agencies.a.name}.\nCompare this number by phone before you pay anyone: ${safetyNumber(programme)}`);
}

async function start() {
  const { card, secrets, key } = mine();
  const programme = readJson<Programme>(files.programme);
  if (!programme) throw new Error("Create or join a programme first");
  const side = programme.agencies.a.address === card.address ? "a" : "b";
  const agency = new Agency(side, programme, secrets, await Chain.connect(programme.contractId, key), { store: folder(files.me) });
  const staff = handler(agency, { staff: true });
  const page = site({ programme, chain: await Chain.connect(programme.contractId), sides: [side],
    forward: (_, path, req, res) => { req.url = path; return staff(req, res); } });

  // Two doors: the partner's computer reaches only the matching service. The staff page stays on this computer.
  const peerPort = Number(process.env.PEER_PORT ?? 4100), pagePort = Number(process.env.PORT ?? 4000);
  await serve(agency, peerPort, process.env.PEER_HOST ?? "0.0.0.0", { peer: true });
  await new Promise<void>((ok, fail) => createServer(page).once("error", fail).listen(pagePort, "127.0.0.1", ok));
  console.log(`${card.name}: open http://localhost:${pagePort}/demo\n${programme.agencies[side === "a" ? "b" : "a"].name} must be able to reach ${card.url} (port ${peerPort} on this computer)\nSafety number: ${safetyNumber(programme)}`);
}

async function make(name?: string, address?: string) {
  if (existsSync(files.card)) throw new Error(`This folder already has an agency card: ${files.card}`);
  if (!name || !address || !URL.canParse(address)) throw new Error('Usage: npm run agency -- new "Your agency" https://your-address');
  const key = Keypair.random(), matching = newKeyPair();
  const card = checkCard({ name, address: key.publicKey(), matchingKey: hex(matching.publicKey), url: new URL(address).origin });
  await openAccount(card.address);
  writePrivate(files.secrets, { stellar: key.secret(), matching: hex(matching.secretKey) });
  writePrivate(files.card, card);
  console.log(`Your card is ready. It holds no secrets. Send it to the other agency: ${files.card}`);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "new") await make(args[0], args[1]);
  else if (command === "create") await create(args[0]);
  else if (command === "join") await joinProgramme(args[0]);
  else if (command === "start") await start();
  else throw new Error("Use one of: new, create, join, start");
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
