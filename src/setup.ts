/** Creates a fresh demo programme on Stellar testnet: test money, two agencies, made-up families. */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Asset, BASE_FEE, contract, Keypair, Operation, rpc, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { Chain, NETWORK } from "./chain.ts";
import { newKeyPair } from "./codes.ts";
import { DEMO_DIR, paths, writePrivate, type Programme, type Side } from "./config.ts";
import { toCsv } from "./csv.ts";
import { hex } from "./peer.ts";

const server = new rpc.Server(NETWORK.rpcUrl);
/** Test dollars per agency, enough for hundreds of rounds. */
export const DEPOSIT = 1_000_000n;
export const CODE = "TUSD";

/** Made-up people. IDs start with 000 so they cannot belong to anyone. Three appear in both lists, typed differently. */
const FAMILIES: Record<Side, [id: string, nationalId: string, amount: string][]> = {
  a: [["A-101", "0001112223", "220"], ["A-102", "0001112224", "220"], ["A-103", "0001112225", "180"],
    ["A-104", "0001112226", "260"], ["A-105", "0001112227", "220"], ["A-106", "0001112228", "180"]],
  b: [["B-201", "0002223331", "200"], ["B-202", "000 111 2224", "200"], ["B-203", "0002223332", "240"],
    ["B-204", "0001-112-226", "240"], ["B-205", "", "200"], ["B-206", "0001112228 ", "200"], ["B-207", "0002223333", "160"]],
};

/** Signs, sends and waits. Returns the transaction, so its results can be looked up. */
export async function submit(source: Keypair, operations: xdr.Operation[], signers: Keypair[] = [], contractCall = false) {
  const build = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: String(Number(BASE_FEE) * 100), networkPassphrase: NETWORK.passphrase,
  });
  for (const op of operations) build.addOperation(op);
  let tx = build.setTimeout(60).build();
  if (contractCall) tx = await server.prepareTransaction(tx);
  tx.sign(source, ...signers);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`Testnet did not accept a setup step (${sent.status}). Try again`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`A setup step failed: ${NETWORK.explorer}/tx/${sent.hash}`);
  return tx;
}

/** Opens a testnet account with free test lumens. */
export async function openAccount(address: string) {
  const res = await fetch(`${NETWORK.friendbot}?addr=${address}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error("Stellar's testnet faucet is busy. Wait a minute and try again");
}

/** Opens a wallet for each made-up family and returns the payout file for each side. */
export async function openFamilyWallets(payer: Keypair, asset: Asset, sides: Side[]): Promise<Record<Side, string>> {
  const families = sides.flatMap((side) => FAMILIES[side].map((f) => ({ side, f, wallet: Keypair.random() })));
  await submit(payer, families.flatMap(({ wallet }) => [
    Operation.createAccount({ destination: wallet.publicKey(), startingBalance: "5" }),
    Operation.changeTrust({ asset, source: wallet.publicKey() }),
  ]), families.map((x) => x.wallet));
  const file = (side: Side) => toCsv(["id", "amount", "walletAddress", "nationalId"], families.filter((x) => x.side === side)
    .map(({ f: [id, nationalId, amount], wallet }) => ({ id, amount, walletAddress: wallet.publicKey(), nationalId })));
  return { a: file("a"), b: file("b") };
}

export const readContract = () => readFileSync(join(import.meta.dirname, "..", "contract", "oncepaid.wasm"));
export const contractHash = () => Buffer.from(sha256(readContract()));

/** Puts the contract on testnet for two agencies. */
export async function deploy(issuer: Keypair, asset: Asset, agencies: [a: string, b: string]) {
  await submit(issuer, [Operation.createStellarAssetContract({ asset })], [], true);
  await submit(issuer, [Operation.uploadContractWasm({ wasm: readContract() })], [], true);
  const tx = await contract.Client.deploy(
    { agencies, token: asset.contractId(NETWORK.passphrase) },
    { wasmHash: contractHash(), publicKey: issuer.publicKey(), rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.passphrase,
      ...contract.basicNodeSigner(issuer, NETWORK.passphrase) },
  );
  const sent = await tx.signAndSend();
  return { contractId: (sent.result as contract.Client).options.contractId, deployTx: sent.sendTransactionResponse!.hash };
}

export const deposit = async (contractId: string, key: Keypair) =>
  (await Chain.connect(contractId, key)).fund(key.publicKey(), DEPOSIT * 10_000_000n);

export async function setup(log: (s: string) => void = console.log): Promise<Programme> {
  const issuer = Keypair.random();
  const keys: Record<Side, Keypair> = { a: Keypair.random(), b: Keypair.random() };
  const matching = { a: newKeyPair(), b: newKeyPair() };
  const sides: Side[] = ["a", "b"];

  log("1/4 Creating test accounts");
  await Promise.all([issuer, keys.a, keys.b].map((k) => openAccount(k.publicKey())));

  log("2/4 Issuing test dollars and opening family wallets");
  const asset = new Asset(CODE, issuer.publicKey());
  await submit(issuer, sides.flatMap((s) => [
    Operation.changeTrust({ asset, source: keys[s].publicKey() }),
    Operation.payment({ asset, amount: String(DEPOSIT), destination: keys[s].publicKey() }),
  ]), [keys.a, keys.b]);
  const samples = await openFamilyWallets(issuer, asset, sides);

  log("3/4 Starting the programme");
  const { contractId, deployTx } = await deploy(issuer, asset, [keys.a.publicKey(), keys.b.publicKey()]);

  log("4/4 Depositing 1,000,000 test dollars per agency");
  await Promise.all(sides.map((s) => deposit(contractId, keys[s])));

  const programme: Programme = {
    contractId, tokenId: asset.contractId(NETWORK.passphrase), assetCode: CODE, issuer: issuer.publicKey(), deployTx,
    agencies: {
      a: { name: "Agency A", address: keys.a.publicKey(), matchingKey: hex(matching.a.publicKey), url: "http://127.0.0.1:4001" },
      b: { name: "Agency B", address: keys.b.publicKey(), matchingKey: hex(matching.b.publicKey), url: "http://127.0.0.1:4002" },
    },
  };
  rmSync(DEMO_DIR, { recursive: true, force: true });
  for (const s of sides) {
    writePrivate(paths.secrets(s), { stellar: keys[s].secret(), matching: hex(matching[s].secretKey) });
    writePrivate(paths.sample(s), samples[s]);
  }
  writePrivate(paths.programme, programme); // last, so a half-finished setup is never mistaken for a good one
  log(`Ready: ${NETWORK.explorer}/contract/${contractId}`);
  return programme;
}

if (process.argv[1] === import.meta.filename) await setup();
