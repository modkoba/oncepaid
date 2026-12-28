const root = document.documentElement, motion = root.classList.contains("motion");
const $ = (q, el = document) => el.querySelector(q), $$ = (q, el = document) => [...el.querySelectorAll(q)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const out = (t) => 1 - (1 - clamp(t)) ** 3, both = (t) => (t = clamp(t)) * t * (3 - 2 * t);
const MARK = "#ffb43a", NIGHT = "#0d0f14";

function fit(canvas, w, h) {
  const scale = Math.min(devicePixelRatio || 1, 2), ctx = canvas.getContext("2d");
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  canvas.style.width = w + "px"; canvas.style.height = h + "px";
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return ctx;
}

/** Bars sweep across a word: thin at the front, solid in the middle, thinning again over the text they uncover. */
function wipe(el, delay = 0, ms = 1050) {
  const text = el.firstElementChild, canvas = document.createElement("canvas");
  const w = text.offsetWidth, h = text.offsetHeight, step = 5, lead = 70, solid = Math.min(150, w * 0.45), tail = 80;
  const ctx = fit(canvas, w + 24, h), fill = ctx.createLinearGradient(0, 0, w, 0);
  fill.addColorStop(0, "#ff8f1f"); fill.addColorStop(0.55, MARK); fill.addColorStop(1, "#ffe9bf");
  el.append(canvas);
  text.style.clipPath = "inset(0 100% 0 0)";
  let start;
  return new Promise((done) => requestAnimationFrame(function tick(now) {
    start ??= now + delay;
    const t = clamp((now - start) / ms), head = both(t) * (w + lead + solid + tail);
    ctx.clearRect(0, 0, w + 24, h); ctx.fillStyle = fill;
    for (let x = 0; x < w + 8; x += step) {
      const d = head - x;
      if (d <= 0) continue;
      const width = d < lead ? d / lead : d < lead + solid ? 1 : 1 - (d - lead - solid) / tail;
      if (width > 0.04) ctx.fillRect(x, h * 0.06, step * width + (width > 0.97 ? 0.5 : 0), h * 0.9);
    }
    const shown = clamp((head - lead - solid * 0.8) / w, 0, 1.1);
    text.style.clipPath = `inset(-10% ${100 - shown * 100}% -10% -5%)`;
    if (t < 1) return requestAnimationFrame(tick);
    text.style.clipPath = "none"; canvas.remove(); done();
  }));
}

/* ---------- Scenes ---------- */

function count(el) {
  const to = Number(el.dataset.count), pre = el.dataset.pre ?? "", post = el.dataset.post ?? "";
  let start;
  requestAnimationFrame(function tick(now) {
    const t = (now - (start ??= now)) / 1300;
    el.textContent = pre + Math.round(out(t) * to) + post;
    if (t < 1) requestAnimationFrame(tick);
  });
}
/** Characters tumble, then settle on the real code from left to right. */
function settle(el, delay) {
  const real = el.textContent;
  let start;
  requestAnimationFrame(function tick(now) {
    const fixed = Math.floor((now - (start ??= now) - delay) / 55);
    el.textContent = [...real].map((c, i) => (i <= fixed || c === "…" ? c : "0123456789abcdef"[Math.floor(Math.random() * 16)])).join("");
    if (fixed < real.length) requestAnimationFrame(tick);
  });
}
if (motion) {
  const watch = (els, play, at) => {
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); play(e.target); }
    }, { threshold: at });
    els.forEach((el) => seen.observe(el));
  };
  watch($$("[data-scene]"), (s) => {
    s.classList.add("in");
    $$("[data-code]", s).forEach((c, i) => settle(c, i < 2 ? 900 : 1700));
  }, 0.4);
  watch($$("[data-count]"), count, 0.6);
  watch($$("[data-lines]"), async (h) => {
    await Promise.all($$("[data-wipe]", h).map((l, i) => wipe(l, i * 220)));
    h.classList.add("in");
  }, 0.5);
}

/* ---------- Scroll: the fan of slips, the paragraph, the ledger ---------- */

const fan = $(".fan"), slips = $$(".slip"), ruler = $(".ruler"), verdict = $(".verdict"), ledger = $(".ledger"), rows = $$("li", ledger);
if (motion) {
  const TICKS = 27;
  for (let i = 0; i < TICKS; i++) ruler.append(document.createElement("i"));
  const say = $(".why p");
  say.innerHTML = say.textContent.split(" ").map((w) => `<span class="w">${w}</span>`).join(" ");
  const words = $$(".w", say);
  let queued = false;
  const paint = () => {
    queued = false;
    const vh = innerHeight, box = fan.getBoundingClientRect();
    if (box.top < vh && box.bottom > 0) {
      // Starts opening as it rises into view, then holds still while the two matching slips meet.
      const p = clamp((vh * 0.55 - box.top) / (box.height - vh * 0.45));
      const small = innerWidth < 620, R = small ? 560 : 1150, gap = small ? 9.5 : 10.5, room = $(".deck").clientHeight;
      const open = both(p / 0.42), meet = both((p - 0.5) / 0.3), size = Math.min(1, room / (small ? 200 : 290));
      slips.forEach((s, i) => {
        const slot = i - 3.5, deg = slot * gap * open + slot * 1.6 * (1 - open), a = (deg * Math.PI) / 180;
        let x = R * Math.sin(a) * open + slot * 5 * (1 - open), y = R * (1 - Math.cos(a)) * open - 30 * open, r = deg, k = size;
        if (s.classList.contains("hit")) {
          const side = s.classList.contains("a") ? -1 : 1, half = (small ? 84 : 124) * size;
          x += (side * half - x) * meet; y += (-6 - y) * meet; r += (side * 2.5 - r) * meet; k *= 1 + (small ? -0.07 : 0.06) * meet;
        } else y += 150 * meet;
        s.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${r.toFixed(2)}deg) scale(${k.toFixed(3)})`;
        s.style.opacity = s.classList.contains("hit") ? 1 : 1 - meet;
        s.style.zIndex = s.classList.contains("hit") ? 9 : 4 - Math.floor(Math.abs(slot));
      });
      verdict.classList.toggle("on", meet > 0.95);
      const now = Math.round(p * (TICKS - 1));
      [...ruler.children].forEach((t, i) => { t.classList.toggle("now", i === now); t.classList.toggle("near", Math.abs(i - now) === 1); });
    }
    const sb = say.getBoundingClientRect(), read = clamp((vh * 0.85 - sb.top) / (sb.height + vh * 0.3)) * words.length;
    words.forEach((w, i) => w.classList.toggle("on", i < read));
    const lb = ledger.getBoundingClientRect(), q = clamp((vh * 0.72 - lb.top) / lb.height);
    ledger.style.setProperty("--p", q);
    rows.forEach((l, i) => l.classList.toggle("on", q * rows.length > i + 0.25));
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
  addEventListener("scroll", ask, { passive: true }); addEventListener("resize", ask); paint();
}

/* ---------- Hero ---------- */
// Two lists as two turning discs of families. Where they overlap, a family is on both.
// The page opens white, with families paid twice. Bars turn it dark and the second payments are held.

const hero = $(".hero"), canvas = $("#field"), stage = $(".stage"), tags = $$(".tag"), word = $(".word"), pause = $(".pause");
const WORDS = ["it is sent", "money moves", "others miss out"];
const opening = root.classList.contains("opening");
const FLIP = 2900, SWEEP = 1100, CALM = FLIP + SWEEP + 300;
let ctx, w = 0, h = 0, R = 0, cy = 0, apart = 0, dots = [], spots = [], clock = opening ? 0 : CALM, spin = 0, before = 0, running = false, paused = false;

const chance = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
function layout() {
  w = hero.clientWidth; h = hero.clientHeight; ctx = fit(canvas, w, h);
  const top = stage.offsetTop, room = stage.clientHeight, small = w < 620;
  R = small ? w * 0.37 : Math.min(w * 0.31, room * 1.02, 470); cy = top + R + (small ? 24 : 6); apart = R * 0.56;
  dots = [];
  const gap = small ? 11 : 15;
  for (const side of [0, 1]) for (let r = gap, k = 0; r <= R; r += gap) {
    const n = Math.floor((Math.PI * 2 * r) / gap);
    for (let i = 0; i < n; i++, k++) if (chance(k + side * 9999) > 0.3) dots.push({ side, r, a: (i / n) * Math.PI * 2, s: 0.35 + 0.65 * chance(k * 3 + side) });
  }
  // Each note is tied to a point inside the overlap.
  const tw = tags[0].offsetWidth, th = tags[0].offsetHeight, edge = small ? 12 : 24;
  const y = (f) => top + room * f;
  spots = small
    ? [{ x: -0.14, y: y(0.42), cx: edge, cy: y(0.04) }, { x: 0.16, y: y(0.56), cx: w - edge - tw, cy: y(0.8) }]
    : [{ x: -0.1, y: y(0.42), cx: w / 2 - R * 1.2 - tw / 2, cy: y(0.2) }, { x: 0.22, y: y(0.56), cx: w / 2 + R * 1.05 - tw / 2, cy: y(0.36) }, { x: -0.18, y: y(0.74), cx: w / 2 - R * 0.86 - tw / 2, cy: y(0.66) }];
  spots.forEach((s, i) => (s.up = tags[i].classList.contains("up")));
  spots.forEach((s, i) => {
    const t = tags[i]; s.right = s.cx + tw / 2 < w / 2; s.cx = clamp(s.cx, edge, w - tw - edge); s.cy = clamp(s.cy, top, top + room - th);
    t.classList.toggle("right", s.right);
    t.style.setProperty("--x", s.cx + "px"); t.style.setProperty("--y", s.cy - top + "px");
    s.ex = s.right ? s.cx + tw : s.cx; s.ey = s.cy + th / 2; s.px = w / 2 + s.x * R; s.py = s.y;
  });
}

function draw() {
  const flip = both((clock - FLIP) / SWEEP), join = out(clock / 1900), show = both(clock / 900);
  ctx.clearRect(0, 0, w, h);
  if (flip > 0 && flip < 1) { // stepped bars: widest at the left, thinning to the right
    ctx.fillStyle = NIGHT;
    const step = Math.max(16, w / 64), head = flip * w * 1.75;
    for (let x = 0; x < w; x += step) {
      const fill = Math.ceil(clamp((head - x) / (w * 0.72)) * 6) / 6;
      if (fill) ctx.fillRect(x, 0, step * fill + (fill === 1 ? 0.6 : 0), h);
    }
  }
  const gapNow = apart + (1 - join) * R * 0.75, lit = flip;
  const groups = new Map();
  for (const d of dots) {
    const dir = d.side ? -1 : 1, a = d.a + spin * dir, mx = w / 2 + (d.side ? gapNow : -gapNow);
    const x = mx + Math.cos(a) * d.r, y = cy + Math.sin(a) * d.r;
    if (y > h + 4 || x < -8 || x > w + 8) continue;
    const shared = Math.hypot(x - (w - mx), y - cy) < R;
    const level = Math.ceil(d.s * (shared ? 1 : 0.8) * (0.55 + 0.45 * (d.r / R)) * clamp((h - 44 - y) / 90) * 5), key = (shared ? 2 : d.side) * 10 + level;
    if (!level) continue;
    let g = groups.get(key);
    if (!g) groups.set(key, g = []);
    g.push(x, y, -Math.sin(a), Math.cos(a));
  }
  // [on white, on night] for list A, list B and families on both
  const inks = [["#6b77a8", "#8fa3ff"], ["#a08a68", "#f0d9b0"], ["#a3361b", MARK]];
  ctx.lineCap = "round";
  for (const [key, g] of groups) {
    const kind = Math.floor(key / 10), level = key % 10, len = kind === 2 ? 3.6 : 2.6;
    ctx.lineWidth = kind === 2 ? 2.2 : 1.7;
    ctx.strokeStyle = inks[kind][lit > 0.5 ? 1 : 0];
    ctx.globalAlpha = show * (level / 5) * (0.35 + 0.65 * Math.abs(lit - 0.5) * 2);
    ctx.beginPath();
    for (let i = 0; i < g.length; i += 4) { ctx.moveTo(g[i] - g[i + 2] * len, g[i + 1] - g[i + 3] * len); ctx.lineTo(g[i] + g[i + 2] * len, g[i + 1] + g[i + 3] * len); }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  spots.forEach((s) => {
    const goal = s.up ? 1 : 0; s.reach = motion ? (s.reach ?? 0) + (goal - (s.reach ?? 0)) * 0.16 : 1;
    if (s.reach < 0.02) return;
    ctx.strokeStyle = ctx.fillStyle = lit > 0.5 ? MARK : "#a3361b"; ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.arc(s.px, s.py, 4 * s.reach, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(s.px, s.py, 10 * s.reach, 0, 7); ctx.stroke();
    const len = Math.hypot(s.ex - s.px, s.ey - s.py) || 1, sx = s.px + ((s.ex - s.px) / len) * 10, sy = s.py + ((s.ey - s.py) / len) * 10;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + (s.ex - sx) * s.reach, sy + (s.ey - sy) * s.reach); ctx.stroke();
  });
}

const open = (i, bad) => {
  if (!spots[i]) return;
  tags[i].classList.toggle("bad", bad); tags[i].classList.add("up"); spots[i].up = true;
};
const shut = (i) => { if (!spots[i]) return; tags[i].classList.remove("up"); spots[i].up = false; };
let turn = 0;
async function nextWord() {
  const text = word.firstElementChild, from = text.offsetWidth;
  text.textContent = WORDS[++turn % WORDS.length];
  const to = text.offsetWidth;
  text.style.clipPath = "inset(0 100% 0 0)";
  word.animate([{ width: from + "px" }, { width: to + "px" }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" });
  await wipe(word, 240);
}
// Everything the opening does, in order, by the hero's own clock.
const cues = [];
const at = (ms, run) => cues.push({ ms, run });
if (opening) {
  [0, 1, 2].forEach((i) => at(900 + i * 260, () => open(i, true)));
  at(1500, () => { root.classList.remove("opening"); wipe(word); });
  at(FLIP + 260, () => root.classList.remove("ink"));
  [0, 1, 2].forEach((i) => at(FLIP + 200 + i * 130, () => shut(i)));
  [0, 1, 2].forEach((i) => at(FLIP + SWEEP + i * 260, () => open(i, false)));
  at(FLIP + SWEEP, () => root.classList.remove("day"));
} else [0, 1, 2].forEach((i) => at(CALM, () => open(i, false)));
let beat = CALM + 3000, step = 0;

function frame(now) {
  if (!running) return;
  const dt = Math.min(100, now - before); before = now; clock += dt; spin += dt * 0.000045;
  while (cues.length && cues[0].ms <= clock) cues.shift().run();
  if (clock > beat) {
    beat += 4200; nextWord();
    const i = step++ % spots.length; shut(i); at(clock + 700, () => open(i, false));
  }
  draw(); requestAnimationFrame(frame);
}
let visible = true;
function update() {
  const go = motion && visible && !paused && !document.hidden;
  if (go && !running) { running = true; before = performance.now(); requestAnimationFrame(frame); }
  if (!go) running = false;
}
cues.sort((a, b) => a.ms - b.ms);
layout();
if (motion) {
  pause.hidden = false;
  pause.onclick = () => { paused = !paused; pause.textContent = paused ? "Play motion" : "Pause motion"; update(); };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; update(); }).observe(hero);
  document.addEventListener("visibilitychange", update);
}
new ResizeObserver(() => { layout(); draw(); }).observe(hero);
document.fonts.ready.then(() => { layout(); draw(); });
draw(); update();
