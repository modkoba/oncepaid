const $ = (sel, root = document) => root.querySelector(sel);
const other = { a: "b", b: "a" };
const CHIPS = {
  paid: ["Paid", "good"], released: ["Paid after review", "good"], recorded: ["Safe to pay", "good"], held: ["Held for review", "wait"],
  declined: ["Not paid", "bad"], duplicate: ["Already helped", "bad"], repeat: ["Already sent", "wait"],
  unpayable: ["Wallet cannot receive", "bad"], check: ["Needs checking", "wait"], "not sent": ["Not sent", "bad"],
};

async function call(path, body) {
  const res = await fetch(path, body
    ? { method: "POST", headers: { "content-type": "application/json", "x-oncepaid": "staff" }, body: JSON.stringify(body) }
    : { headers: { "x-oncepaid": "staff" } });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { confirm: data.confirm, partnerRound: data.partnerRound });
  return data;
}
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
/** Display only. The agency's server reads and validates the file itself. */
function preview(csv) {
  const split = (line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1]?.replaceAll('""', '"') ?? m[2]).trim());
  const [head, ...lines] = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const names = split(head ?? "");
  return lines.map((l) => { const cells = split(l); return Object.fromEntries(names.map((n, i) => [n, cells[i] ?? ""])); });
}
const money = (v) => Number(v).toLocaleString("en", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const people = (n) => `${n} ${n === 1 ? "family" : "families"}`;

const programme = await call("/programme");
const txLink = (hash) => `${programme.explorer}/tx/${hash}`;
/** The demo shows both agencies. On an agency's own computer this page shows only that agency. */
const both = programme.sides.length === 2;
let rounds = await call("/rounds").catch(() => ({ a: 0, b: 0, next: 1 }));
let round = Number(sessionStorage.getItem("round")) || (both ? rounds.next : rounds.next - 1);
round = Math.min(Math.max(1, round), rounds.next);
const panels = {};

class Panel {
  constructor(side) {
    this.side = side;
    this.name = programme.agencies[side].name;
    this.partner = programme.agencies[other[side]].name;
    this.root = $("#agency").content.cloneNode(true).firstElementChild;
    $("h2", this.root).textContent = this.name;
    $("#agencies").append(this.root);
    this.rows = []; this.byIndex = null; this.onFile = []; this.reviews = []; this.busy = false;
    $(".pay", this.root).onclick = () => this.pay();
    $(".money form", this.root).onsubmit = (e) => { e.preventDefault(); this.move(e.submitter.value, e.target); };
    $(".pick input", this.root).onchange = async (e) => {
      const file = e.target.files[0];
      if (file) this.load(await file.text(), false);
      e.target.value = "";
    };
  }
  load(csv, isSample) {
    this.csv = csv; this.isSample = isSample; this.rows = preview(csv); this.byIndex = null;
    this.say(""); this.draw();
  }
  async refresh() {
    const at = round;
    const [summary, onFile, reviews] = await Promise.all([
      call(`/${this.side}/summary`), call(`/${this.side}/results?round=${at}`), call(`/${this.side}/reviews?round=${at}`)]);
    if (at !== round) return; // the person moved to another round while this loaded
    $(".balance", this.root).textContent = `${money(summary.balance)} ${programme.assetCode} left`;
    Object.assign(this, { onFile, reviews });
    this.draw();
  }
  say(text, error = false) {
    const m = $(".message", this.root);
    m.textContent = text; m.classList.toggle("error", error);
    $(".ask", this.root).replaceChildren();
  }
  status(index) {
    const id = this.rows[index].id;
    const fresh = this.byIndex?.[index];
    const saved = this.isSample || fresh?.status === "repeat" ? this.onFile.find((r) => r.id === id) : null;
    const result = fresh && fresh.status !== "repeat" ? fresh : saved ?? fresh;
    if (result?.status !== "held") return result;
    const review = this.reviews.find((r) => r.iAmHolder && r.myCase?.id === id);
    return review && review.status !== "pending" ? { ...result, status: review.status } : result;
  }
  draw() {
    $("tbody", this.root).replaceChildren(...this.rows.map((row, i) => {
      const result = this.status(i);
      const [label, tone] = CHIPS[result?.status] ?? ["Not sent yet", "none"];
      const chip = result?.txHash
        ? el("a", { className: `chip ${tone}`, href: txLink(result.txHash), target: "_blank", rel: "noreferrer", textContent: label })
        : el("span", { className: result ? `chip ${tone}` : tone, textContent: label });
      return el("tr", {}, el("td", { textContent: row.id }), el("td", { textContent: row.nationalId || "Missing" }),
        el("td", { className: "num", textContent: money(row.amount) }),
        el("td", {}, chip, result?.note ? el("span", { className: "note", textContent: result.note }) : null));
    }));
    const pay = $(".pay", this.root);
    pay.disabled = this.busy || !this.rows.length;
    pay.textContent = this.busy ? "Checking and paying…" : this.rows.length ? `Check and pay ${people(this.rows.length)}` : "Check and pay";
    for (const b of this.root.querySelectorAll(".money button")) b.disabled = this.busy;
    this.drawDesk();
  }
  drawDesk() {
    const open = this.reviews.filter((r) => r.status === "pending");
    $(".desk ul", this.root).replaceChildren(...(open.length ? open.map((r) => {
      const who = r.myCase?.id ?? "a family";
      const text = r.iAmHolder
        ? `${this.partner} already helped ${who} this round. Your ${money(r.amount)} ${programme.assetCode} is on hold.`
        : `You already helped ${who} this round. ${this.partner} wants to pay them ${money(r.amount)} ${programme.assetCode} more.`;
      const decide = (approve) => () => this.decide(r, approve);
      return el("li", {}, el("p", { textContent: text }),
        r.iApproved ? el("p", { className: "none", textContent: `You approved. Waiting for ${this.partner}.` })
          : r.theyApproved ? el("p", { className: "none", textContent: `${this.partner} approved.` }) : null,
        el("div", { className: "actions" },
          r.iApproved ? null : el("button", { type: "button", className: "plain", textContent: "Allow payment", disabled: this.busy, onclick: decide(true) }),
          el("button", { type: "button", className: "plain", textContent: "Do not pay", disabled: this.busy, onclick: decide(false) })));
    }) : [el("li", { className: "none", textContent: "Nothing to decide this round." })]));
  }
  async work(job) {
    this.busy = true; this.draw();
    for (const p of Object.values(panels)) p.say(""); // an old message on the other side may no longer be true
    try { await job(); } catch (e) { this.say(e.message, true); }
    this.busy = false;
    await refreshAll();
  }
  /** One screen, one round, so agencies in the demo cannot fall out of step. Separate computers can. */
  pay = (confirmRound = both) => this.work(async () => {
    const at = round;
    let result;
    try {
      result = await call(`/${this.side}/pay`, { csv: this.csv, round: at, confirmRound });
    } catch (e) {
      if (!e.confirm || at !== round) throw e;
      this.say(`${e.message} Nothing was sent.`, true);
      const button = (textContent, onclick, className) => el("button", { type: "button", className, textContent, onclick });
      $(".ask", this.root).replaceChildren(button(`Go to round ${e.partnerRound}`, () => setRound(e.partnerRound), "primary"),
        button(`Pay in round ${at} anyway`, () => this.pay(true), "plain"));
      return;
    }
    const { rows, shared } = result;
    if (at === round) this.byIndex = rows;
    const count = (s) => rows.filter((r) => r.status === s).length;
    const parts = [[count("paid"), "paid"], [count("held"), "held for review"], [count("check"), "to check by hand"], [count("unpayable"), "with a wallet that cannot receive"], [count("repeat"), "already sent before"], [count("not sent"), "not sent"]];
    this.say(parts.filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(", ") + ".", count("not sent") > 0);
    const box = $(".shared", this.root);
    box.hidden = shared.count === 0;
    $("summary", box).textContent = `What ${this.partner} received`;
    $("pre", box).textContent = shared.sample.join("\n") + (shared.count > shared.sample.length ? `\n… ${shared.count - shared.sample.length} more like these` : "");
  });
  move = (way, form) => this.work(async () => {
    const amount = form.elements.amount.value;
    await call(`/${this.side}/${way}`, { amount });
    form.reset();
    const sum = `${money(amount)} ${programme.assetCode}`;
    this.say(way === "deposit" ? `Added ${sum}.` : `Took back ${sum}. Money on hold stays until a decision.`);
  });
  decide = (r, approve) => this.work(async () => {
    const { status } = await call(`/${this.side}/review`, { round, tag: r.tag, holder: r.holder, approve });
    this.say({ pending: `Approved. ${this.partner} must approve too.`, released: "Both agreed. The family has been paid.", declined: "Not paid. The money went back." }[status]);
  });
}

async function drawReport() {
  const at = round, s = await call(`/report?round=${at}`);
  if (at !== round) return;
  const waiting = s.held_count - s.released_count - s.declined_count;
  const waitingTotal = Number(s.held_total) - Number(s.released_total) - Number(s.declined_total);
  const item = (label, n, total) => el("div", {}, el("dt", { textContent: label }),
    el("dd", { textContent: n }, el("small", { textContent: `${money(total)} ${programme.assetCode}` })));
  $("#report").replaceChildren(
    item("First payments", s.paid_count + s.recorded_count, Number(s.paid_total) + Number(s.recorded_total)),
    item("Second payments caught", s.held_count + s.blocked_count, Number(s.held_total) + Number(s.blocked_total)),
    item("Waiting for a decision", waiting, waitingTotal),
    item("Allowed after review", s.released_count, s.released_total),
    item("Not paid twice", s.declined_count + s.blocked_count, Number(s.declined_total) + Number(s.blocked_total)));
}
async function refreshAll() {
  const jobs = [drawRounds().catch(() => {}), ...Object.values(panels).map((p) => p.refresh().catch((e) => p.say(e.message, true))), drawReport().catch(() => {})];
  await Promise.all(jobs);
}
async function drawRounds() {
  rounds = await call("/rounds");
  $("#next").disabled = round >= rounds.next;
  if (both) return;
  const [side] = programme.sides, partner = other[side];
  $("#partner").textContent = rounds[partner] ? `${programme.agencies[partner].name} is on round ${rounds[partner]}` : `${programme.agencies[partner].name} has not paid anyone yet`;
}
function setRound(n) {
  round = Math.max(1, n);
  sessionStorage.setItem("round", round);
  $("#round").textContent = `Round ${round}`;
  $("#prev").disabled = round === 1;
  $("#next").disabled = round >= rounds.next;
  for (const p of Object.values(panels)) { Object.assign(p, { byIndex: null, onFile: [], reviews: [] }); $(".shared", p.root).hidden = true; p.say(""); p.draw(); }
  refreshAll();
}

$("#contract").href = `${programme.explorer}/contract/${programme.contractId}`;
if (!both) {
  const [side] = programme.sides;
  document.title = `${programme.agencies[side].name} · OncePaid`;
  $("h1").textContent = "Pay your families";
  $("#lead").textContent = `Families that ${programme.agencies[other[side]].name} already helped this round are held for review.`;
  $("#agencies").classList.add("one");
}
for (const side of programme.sides) {
  panels[side] = new Panel(side);
  call(`/${side}/sample`).then(({ csv }) => panels[side].load(csv, true), (e) => panels[side].say(e.message, true));
}
$("#prev").onclick = () => setRound(round - 1);
$("#next").onclick = () => setRound(round + 1);
$("#fresh").onclick = async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    rounds = await call("/rounds");
    const latest = rounds.next - 1;
    setRound(!both && round < latest ? latest : rounds.next); // catch up with the partner before going further
  } catch (err) { panels[programme.sides[0]].say(err.message, true); }
  button.disabled = false;
};
setRound(round);
