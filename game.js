// HandBattle – game.js (script thường, nạp MediaPipe khi bấm Bắt đầu)

// ---------- Cấu hình (theo spec) ----------
const CFG = {
  HP_MAX: 100,
  EN_MAX: 500,
  T_CHAR: 10,        // chọn tướng (spec không quy định – TODO)
  T_MATH: 120,
  T_SKILL: 10,
  T_ATTACK: 10,
  T_DEFEND: 5,
  T_FINISH: 10,
  T_FINISH_SKILL: 10,
  SKILL_COST: 100,   // EN = 100 × N
  SKILL_DMG: 10,     // dmg = 10 × N
  EN_GAIN_MULT: 2,   // nhân điểm EN nhận được khi trả lời đúng (chỉnh để đạt ~10 phút/trận)
  FIST_MS: 120,   // nắm tay đủ lâu để mở khóa (trước 300)
  FINGER_MS: 60,  // giơ số đủ lâu để nhận (trước 150)
  CAL_MS: 1000,      // giữ tư thế hiệu chỉnh bao lâu
  AR_DEFAULT: 640 / 480,
  WASM: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
  MODEL: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
};

// Ngưỡng mặc định (trước khi hiệu chỉnh): [ngón cái, trỏ, giữa, áp út, út]
const DEF_TH = [0.6, 130, 130, 130, 130]; // độ với 4 ngón dài
const HYST_V = [0.06, 8, 8, 8, 8]; // ngưỡng trễ từng ngón: tránh bật qua lại khi tay rung

// Nhân vật cơ bản (chỉ là hình ảnh, chưa có chỉ số – spec chưa định nghĩa)
const CHARS = [
  { name: "Hiệp Sĩ",  c1: "#3b7dd8", c2: "#cfd8e3", acc: "helmet" },
  { name: "Pháp Sư",  c1: "#7b4bd8", c2: "#ffd23d", acc: "hat" },
  { name: "Cung Thủ", c1: "#2fa86b", c2: "#6b4a2b", acc: "hood" },
  { name: "Robot",    c1: "#8a94a6", c2: "#ff5a5a", acc: "robot" },
  { name: "Rồng Con", c1: "#ff8a3d", c2: "#ffd23d", acc: "horns" },
];
function charSVG(ch) {
  const skin = "#ffd9b0";
  const head = ch.acc === "robot"
    ? `<rect x="18" y="12" width="28" height="28" rx="7" fill="${ch.c2}"/><line x1="32" y1="12" x2="32" y2="4" stroke="#222" stroke-width="2"/><circle cx="32" cy="4" r="3" fill="#ff5a5a"/>`
    : `<circle cx="32" cy="26" r="14" fill="${skin}"/>`;
  const top = {
    helmet: `<rect x="17" y="10" width="30" height="12" rx="6" fill="${ch.c2}"/>`,
    hood:   `<path d="M14 30 Q14 8 32 8 Q50 8 50 30 L50 34 L14 34 Z" fill="${ch.c2}"/>`,
    hat:    `<polygon points="32,0 16,16 48,16" fill="${ch.c1}"/><rect x="12" y="15" width="40" height="5" rx="2" fill="${ch.c2}"/>`,
    horns:  `<polygon points="19,18 13,4 25,13" fill="${ch.c2}"/><polygon points="45,18 51,4 39,13" fill="${ch.c2}"/>`,
    robot:  "",
  }[ch.acc];
  const eyes = ch.acc === "robot"
    ? `<circle cx="26" cy="26" r="2.5" fill="#3ddc84"/><circle cx="38" cy="26" r="2.5" fill="#3ddc84"/>`
    : `<circle cx="26" cy="27" r="2" fill="#222"/><circle cx="38" cy="27" r="2" fill="#222"/>`;
  return `<svg viewBox="0 0 64 64"><rect x="16" y="38" width="32" height="22" rx="8" fill="${ch.c1}"/>${head}${top}${eyes}</svg>`;
}

const NAMES = ["ĐỘI XANH", "ĐỘI ĐỎ"];
const PHASE_LABEL = {
  char: "CHỌN TƯỚNG", calib: "HIỆU CHỈNH TAY", math: "GIẢI TOÁN", skill: "CHỌN KỸ NĂNG",
  attack: "MÚA TAY", defend: "PHÒNG THỦ", finish1: "GIƠ 10 NGÓN", finish2: "KỸ NĂNG KẾT THÚC", result: "KẾT THÚC",
};
const TIMED = ["char", "math", "skill", "attack", "defend", "finish1", "finish2"];
const HAND_CONN = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const $ = (s) => document.querySelector(s);
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
let AR = CFG.AR_DEFAULT;
const dist = (a, b) => Math.hypot((a.x - b.x) * AR, a.y - b.y);

// ---------- Âm thanh (tổng hợp bằng Web Audio) ----------
let ac = null;
let muted = false;
function audio() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === "suspended") ac.resume();
  return ac;
}
function tone(freq, dur = 0.15, type = "sine", vol = 0.2, when = 0, slide = 0) {
  if (muted) return;
  try {
    const a = audio();
    const t0 = a.currentTime + when;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(a.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  } catch (e) { /* không có âm thanh */ }
}
function noise(dur = 0.3, vol = 0.2, cutoff = 1200) {
  if (muted) return;
  try {
    const a = audio();
    const len = Math.floor(a.sampleRate * dur);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = a.createBufferSource();
    src.buffer = buf;
    const f = a.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = cutoff;
    const g = a.createGain();
    g.gain.value = vol;
    src.connect(f).connect(g).connect(a.destination);
    src.start();
  } catch (e) { /* bỏ qua */ }
}
const SFX = {
  click:  () => tone(880, 0.06, "square", 0.06),
  ok:     () => { tone(660, 0.12, "sine", 0.2); tone(990, 0.18, "sine", 0.2, 0.09); },
  bad:    () => tone(180, 0.3, "sawtooth", 0.16, 0, 0.6),
  coin:   () => { tone(1200, 0.08, "triangle", 0.2); tone(1600, 0.12, "triangle", 0.2, 0.07); },
  error:  () => { tone(220, 0.15, "square", 0.1); tone(180, 0.2, "square", 0.1, 0.15); },
  whoosh: () => noise(0.45, 0.18, 2200),
  block:  () => { tone(1400, 0.12, "triangle", 0.2); noise(0.12, 0.1, 3000); },
  hit:    () => { tone(120, 0.35, "sine", 0.35, 0, 0.4); noise(0.18, 0.25, 800); },
  heal:   () => [523, 659, 784].forEach((f, i) => tone(f, 0.2, "sine", 0.16, i * 0.08)),
  phase:  () => tone(440, 0.14, "triangle", 0.14, 0, 1.5),
  tick:   () => tone(1000, 0.04, "square", 0.04),
  skill:  () => tone(300, 0.3, "sawtooth", 0.1, 0, 3),
  win:    () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.35, "triangle", 0.22, i * 0.15)),
  pick:   () => { tone(700, 0.08, "triangle", 0.18); tone(1050, 0.1, "triangle", 0.16, 0.06); },
};

// ---------- Trạng thái ----------
const G = {
  phase: "idle", t: 0, round: 1, finisher: false, paused: false, lastSec: null,
  hp: [100, 100], en: [0, 0], combo: [0, 0], char: [null, null],
  calib: [null, null],                 // ngưỡng ngón tay riêng của từng đội (sau hiệu chỉnh)
  q: [null, null], defQ: null, charTurn: 0,   // 0 = đội xanh chọn trước, 1 = đội đỏ
  bought: [null, null], buyT: [0, 0],
  queue: [], cur: null, winner: -1,
};

const lk = [0, 1].map(() => ({ ready: false, pending: null }));
const trk = [0, 1, 2, 3].map(() => ({ v: undefined, since: 0, fired: false }));
const CAL = [null, null];

const msgs = ["", ""], msgUntil = [0, 0], msgShown = ["", ""];
const fx = ["", ""], fxUntil = [0, 0];
let bannerText = "", bannerUntil = 0;

const simCnt = [null, null];

let camOn = false, showSkel = false, camFill = false;
const video = $("#cam");
const cv = $("#skel"), cx = cv.getContext("2d");
const DPR = Math.min(window.devicePixelRatio || 1, 2);
let hl = null, lastT = -1, lastRes = null;
let FilesetResolver = null, HandLandmarker = null;
const hist = [[], []]; // lịch sử số ngón theo đội, để lọc nhấp nháy
const fst = [null, null]; // trạng thái từng ngón của mỗi đội (có ngưỡng trễ)
const lastSeen = [0, 0], lastOut = [null, null]; // chống rớt tín hiệu thoáng qua
function applyHyst(prev, m, th) {
  return m.map((v, i) => {
    if (prev) return prev[i] ? v > th[i] - HYST_V[i] : v > th[i] + HYST_V[i];
    return v > th[i];
  });
}

// ---------- Tiện ích ----------
function restart(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
function flash(p, text, ms = 1800) { msgs[p] = text; msgUntil[p] = performance.now() + ms; }
function fxFlash(p, text, ms = 900) { fx[p] = text; fxUntil[p] = performance.now() + ms; }
function banner(t, ms = 1800) {
  bannerText = t; bannerUntil = performance.now() + ms;
  restart($("#banner"), "show");
}
function showOverlay(title, btn, note = "") {
  $("#ov-title").textContent = title;
  $("#btn").textContent = btn;
  $("#btn").disabled = false;
  $("#note").textContent = note;
  $("#overlay").classList.remove("hidden");
}
function hideOverlay() { $("#overlay").classList.add("hidden"); }

function stable(i, v, now) {
  const t = trk[i];
  if (v !== t.v) { t.v = v; t.since = now; t.fired = false; return undefined; }
  if (t.fired || v === null || v === undefined) return undefined;
  const need = v === 0 ? CFG.FIST_MS : CFG.FINGER_MS;
  if (now - t.since < need) return undefined;
  t.fired = true;
  return v;
}

// Trả lời: nắm tay -> giơ số -> phải nắm tay lại mới trả lời tiếp
function answerInput(p, v) {
  const L = lk[p];
  if (v === undefined) return null;
  if (v === 0) { L.ready = true; return null; }
  if (!L.ready) { flash(p, "Nắm tay trước khi trả lời"); return null; }
  L.ready = false;
  return v;
}

// Chọn kỹ năng: nắm tay -> giơ ngón (đổi tự do) -> nắm tay = xác nhận
function selectInput(p, v) {
  const L = lk[p];
  if (v === undefined) return null;
  if (v === 0) {
    if (L.pending !== null && L.ready) {
      const n = L.pending;
      L.pending = null; L.ready = false;
      return n;
    }
    L.ready = true;
    return null;
  }
  if (!L.ready) { flash(p, "Nắm tay trước khi chọn"); return null; }
  L.pending = v;
  return null;
}

// ---------- Nhận diện ngón tay (dựa trên khung xương) ----------
// Chỉ số cho 5 ngón [cái, trỏ, giữa, áp út, út]:
//  - ngón cái: khoảng cách đầu ngón cái tới gốc ngón trỏ, chia cho chiều dài lòng bàn tay
//  - 4 ngón dài: khoảng cách cổ tay tới đầu ngón, chia cho cổ tay tới khớp giữa
// Góc tại đỉnh b (độ), đã hiệu chỉnh tỉ lệ khung hình
function angleAt(a, b, c) {
  const v1x = (a.x - b.x) * AR, v1y = a.y - b.y;
  const v2x = (c.x - b.x) * AR, v2y = c.y - b.y;
  const d = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1e-6;
  return Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / d))) * 180 / Math.PI;
}

function metricsOf(lm) {
  const width = dist(lm[5], lm[17]) || 1e-6;
  const m = [dist(lm[4], lm[5]) / width];
  for (const [mcp, pip, tip] of [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]]) {
    m.push(angleAt(lm[mcp], lm[pip], lm[tip]));
  }
  return m;
}
function fingersWith(m, th) { return m.map((v, i) => v > th[i]); }
function countWith(m, th) { return m.reduce((s, v, i) => s + (v > th[i] ? 1 : 0), 0); }

// ---------- Hiệu chỉnh tay (sau khi chọn tướng) ----------
function newCal() { return { step: 0, since: 0, buf: [], open: null, done: false }; }

// Bước 0: xòe đủ 5 ngón (ngón cái duỗi). Bước 1: nắm tay.
function calCond(step, m) {
  if (!m) return false;
  if (step === 0) return m[0] > 0.6 && m.slice(1).every((v) => v > 135); // xòe: 4 ngón dài gần thẳng
  return m[0] < 0.42 && m.slice(1).every((v) => v < 105);                 // nắm: 4 ngón dài gập
}

function calUpdate(p, m, now) {
  const C = CAL[p];
  if (C.done) return;
  if (!calCond(C.step, m)) { C.since = 0; C.buf = []; return; }
  if (!C.since) C.since = now;
  C.buf.push(m);
  if (now - C.since < CFG.CAL_MS) return;
  const avg = [0, 1, 2, 3, 4].map((i) => C.buf.reduce((s, x) => s + x[i], 0) / C.buf.length);
  C.since = 0; C.buf = [];
  if (C.step === 0) {
    C.open = avg; C.step = 1; SFX.pick();
  } else {
    // Ngưỡng riêng = trung bình của tư thế xòe và tư thế nắm
    G.calib[p] = avg.map((v, i) => (C.open[i] + v) / 2);
    C.done = true; SFX.ok();
    zoneBurst(p, ["#9fe7c0", "#ffffff"], 40);
  }
}

function startCalib() {
  CAL[0] = newCal(); CAL[1] = newCal();
  G.calib = [null, null];
  if (!camOn) { startMath(); return; } // chế độ phím test không cần hiệu chỉnh
  enter("calib", 0);
}

// ---------- Sinh câu hỏi ----------
function genQ(en) {
  const lvl = en <= 200 ? 0 : en <= 400 ? 1 : 2;
  if (lvl < 2) {
    const max = lvl === 0 ? 9 : 99;
    for (let i = 0; i < 200000; i++) {
      const a = rnd(1, max), b = rnd(1, max), op = rnd(0, 3);
      let r, s;
      if (op === 0) { r = a + b; s = `${a} + ${b}`; }
      else if (op === 1) { r = a - b; s = `${a} − ${b}`; }
      else if (op === 2) { r = a * b; s = `${a} × ${b}`; }
      else { if (a % b) continue; r = a / b; s = `${a} ÷ ${b}`; }
      if (r >= 1 && r <= 5) return { text: `${s} = ?`, ans: r };
    }
    return { text: "1 + 0 = ?", ans: 1 };
  }
  const r = rnd(1, 5);
  let kind = rnd(0, 2);
  if (r < 2 && kind === 2) kind = 1;
  let inner, tail;
  if (kind === 0) { const c = rnd(2, Math.floor(999 / r)); inner = r * c; tail = `÷ ${c}`; }
  else if (kind === 1) { const c = rnd(1, 999 - r); inner = r + c; tail = `− ${c}`; }
  else { const c = rnd(1, r - 1); inner = r - c; tail = `+ ${c}`; }

  let expr;
  if (inner < 998 && Math.random() < 0.5) {
    const b = rnd(1, 999 - inner), a = inner + b;
    expr = `${a} − ${b}`;
  } else if (inner >= 2) {
    const a = rnd(1, inner - 1), b = inner - a;
    expr = `${a} + ${b}`;
  } else {
    const b = rnd(1, 998), a = inner + b;
    expr = `${a} − ${b}`;
  }
  return { text: `(${expr}) ${tail} = ?`, ans: r };
}

function genHuge() {
  const a = rnd(1, 5), x = rnd(10006, 99999);
  return { text: `${x} − ${x - a} = ?`, ans: a };
}

// ---------- Chuyển phase ----------
function enter(phase, secs) {
  G.phase = phase;
  G.t = secs;
  G.tMax = secs;
  lk.forEach((l) => { l.ready = false; l.pending = null; });
  trk.forEach((s) => { s.v = undefined; s.fired = false; });
  banner(PHASE_LABEL[phase] || "");
  restart($("main"), "phaseIn");
  SFX.phase();
}

function begin() {
  hideOverlay();
  document.body.classList.add("playing");
  G.hp = [100, 100]; G.en = [0, 0]; G.combo = [0, 0];
  G.round = 1; G.queue = []; G.cur = null; G.winner = -1;
  G.bought = [null, null]; G.finisher = false; G.char = [null, null];
  document.body.classList.remove("finisher");
  G.charTurn = 0;
  enter("char", CFG.T_CHAR);
}

// Chọn tướng bằng cách chạm: đội xanh trước, rồi đội đỏ; không trùng tướng
function isTaken(n) { return G.char[0] === n || G.char[1] === n; }

function pickChar(p, n) {
  if (G.phase !== "char" || p !== G.charTurn || isTaken(n)) return;
  G.char[p] = n;
  SFX.pick();
  zoneBurst(p, "#ffffff", 30);
  flash(p, `Đã chọn ${CHARS[n - 1].name}`, 1500);
  nextChar();
}

function autoPick(p) {
  for (let n = 1; n <= 5; n++) if (!isTaken(n)) { pickChar(p, n); return; }
}

function nextChar() {
  if (G.charTurn === 0) { G.charTurn = 1; enter("char", CFG.T_CHAR); }
  else startCalib();
}

function startMath() {
  G.q = [genQ(G.en[0]), genQ(G.en[1])];
  enter("math", CFG.T_MATH);
  introFx(`VÒNG ${G.round}`);
}

function correct(p) {
  G.combo[p]++;
  const m = G.combo[p] <= 10 ? 1 : G.combo[p] <= 30 ? 2 : 3;
  const gain = Math.round(G.round * m * CFG.EN_GAIN_MULT);
  G.en[p] = Math.min(CFG.EN_MAX, G.en[p] + gain);
  SFX.ok();
  coinsToBar(p, 8);
  stamp(p, "✔", "good");
  restart(R[p].z, "win");
  restart(R[p].combo, "pop");
  if (G.combo[p] % 10 === 0 && G.hp[p] < CFG.HP_MAX) {
    G.hp[p] = Math.min(CFG.HP_MAX, G.hp[p] + 1);
    SFX.heal();
    fxFlash(p, "+1 HP!", 1200);
    floatText(p, "+1 HP", "green");
    zoneBurst(p, "#3ddc84", 24);
  }
  flash(p, `Đúng! +${gain} EN`);
  if (G.combo[p] % 10 === 0) {
    floatText(p, `COMBO ${G.combo[p]}!`, "gold");
    zoneBurst(p, ["#ffd23d", "#ff5a5a"], 50);
    const c = zoneCenter(p);
    ringAt(c.x, c.y, "#ffd23d");
  }
  zoneBurst(p, ["#3ddc84", "#ffd23d"], 30);
  floatText(p, `+${gain} EN`, "gold");
  G.q[p] = genQ(G.en[p]);
}

function wrong(p) {
  G.en[p] = Math.max(0, G.en[p] - 1);
  G.combo[p] = 0;
  SFX.bad();
  flash(p, "Sai! −1 EN");
  stamp(p, "✘", "bad");
  restart(R[p].z, "shake");
  floatText(p, "−1 EN", "red");
  G.q[p] = genQ(G.en[p]);
}

function startSkill() {
  G.bought = [null, null];
  enter("skill", CFG.T_SKILL);
}

function buy(p, n, now) {
  const cost = n * CFG.SKILL_COST;
  if (G.en[p] < cost) {
    SFX.error();
    flash(p, "INSUFFICIENT ENERGY", 2200);
    floatText(p, "THIẾU EN", "red");
    restart(R[p].en.parentElement, "bad");
    lk[p].ready = false; lk[p].pending = null;
    return;
  }
  G.en[p] -= cost;
  G.bought[p] = n;
  G.buyT[p] = now;
  SFX.coin();
  flash(p, `Đã mua kỹ năng ${n} (−${cost} EN)`, 2500);
  zoneBurst(p, ["#ffd23d", "#ffffff"], 40);
  castAura(p, n);
  floatText(p, `−${cost} EN`, "gold");
}

function buildQueue() {
  const buyers = [0, 1]
    .filter((p) => G.bought[p] !== null)
    .sort((a, b) => (G.buyT[a] === G.buyT[b] ? Math.random() - 0.5 : G.buyT[a] - G.buyT[b]));
  G.queue = buyers.map((a) => ({ atk: a, def: 1 - a, n: G.bought[a] }));
}

function nextAttack() {
  if (G.queue.length) {
    G.cur = G.queue.shift();
    enter("attack", CFG.T_ATTACK);
    SFX.whoosh();
    ringAt(zoneCenter(G.cur.atk).x, zoneCenter(G.cur.atk).y, "#ffd23d");
    FX.line(zoneCenter(G.cur.atk), zoneCenter(1 - G.cur.atk), CHARS[G.char[G.cur.atk] - 1].c1, 14, 18);
  } else {
    G.round++;
    startMath();
  }
}

function startDefend() {
  G.defQ = genHuge();
  enter("defend", CFG.T_DEFEND);
}

function resolveDefend(blocked) {
  const d = G.cur.def;
  if (blocked) {
    SFX.block();
    ringAt(zoneCenter(d).x, zoneCenter(d).y, "#4aa3ff");
    floatText(d, "CHẶN!", "blue");
    flash(d, "Chặn thành công! Không mất HP", 2200);
    restart(R[d].z, "pop");
  } else {
    const dmg = G.cur.n * CFG.SKILL_DMG;
    G.hp[d] = Math.max(0, G.hp[d] - dmg);
    SFX.hit();
    zoneBurst(d, ["#ff5a5a", "#ffd23d"], 45);
    floatText(d, `−${dmg} HP`, "red");
    restart(document.body, "hurt");
    flash(d, `Trúng đòn! −${dmg} HP`, 2200);
    restart(R[d].z, "shake");
  }
  if (G.hp[d] <= 0) return finish(G.cur.atk);
  nextAttack();
}

function finish(w) {
  G.winner = w;
  G.finisher = true;
  document.body.classList.add("finisher");
  setHands(4);
  confettiAll();
  enter("finish1", CFG.T_FINISH);
}

function enterResult() {
  G.phase = "result";
  G.t = 0;
  G.finisher = false;
  document.body.classList.remove("finisher");
  setHands(2);
  SFX.win();
  confettiAll();
  showOverlay(`${NAMES[G.winner]} CHIẾN THẮNG!`, "Chơi lại");
}

function setHands(n) {
  try { Promise.resolve(hl && hl.setOptions({ numHands: n })).catch(() => {}); } catch (e) { /* bỏ qua */ }
}

// ---------- Xử lý theo phase ----------
function handle(now, inp) {
  const c = inp.cnt;
  switch (G.phase) {
    case "calib": {
      for (let p = 0; p < 2; p++) calUpdate(p, inp.met[p], now);
      if (CAL[0].done && CAL[1].done) startMath();
      break;
    }
    case "math": {
      // Giơ ngón để chọn (đổi tự do), nắm tay để chốt đáp án
      for (let p = 0; p < 2; p++) {
        const a = selectInput(p, stable(p, c[p], now));
        if (a === null) continue;
        if (a === G.q[p].ans) correct(p); else wrong(p);
      }
      break;
    }
    case "skill": {
      for (let p = 0; p < 2; p++) {
        if (G.bought[p] !== null) continue;
        const n = selectInput(p, stable(p, c[p], now));
        if (n !== null) buy(p, n, now);
      }
      break;
    }
    case "attack": {
      const a = G.cur.atk;
      const v = stable(a, c[a], now);
      if (v !== undefined && v > 0) {
        SFX.click(); fxFlash(a, `Đòn ${v}!`); zoneBurst(a, "#ffffff", 12);
        handFx(a, v, zoneCenter(a), zoneCenter(1 - a));
      }
      break;
    }
    case "defend": {
      const d = G.cur.def;
      const a = selectInput(d, stable(d, c[d], now));
      if (a !== null) resolveDefend(a === G.defQ.ans);
      break;
    }
    case "finish1": {
      if (stable(2, inp.total, now) === 10) enter("finish2", CFG.T_FINISH_SKILL);
      break;
    }
    case "finish2": {
      const w = G.winner;
      const a = selectInput(w, stable(3, inp.max, now));
      if (a !== null) {
        SFX.skill(); fxFlash(w, `Kỹ năng ${a}!`, 1200);
        handFx(w, a, zoneCenter(w), { x: innerWidth / 2, y: innerHeight / 2 });
      }
      break;
    }
  }
}

function onTimeout() {
  switch (G.phase) {
    case "char": autoPick(G.charTurn); break;
    case "math": startSkill(); break;
    case "skill": buildQueue(); nextAttack(); break;
    case "attack": startDefend(); break;
    case "defend": resolveDefend(false); break;
    default: enterResult(); // finish1, finish2
  }
}

function step(now, dt, inp) {
  if (TIMED.includes(G.phase)) {
    G.t -= dt;
    const sec = Math.ceil(G.t);
    if (sec !== G.lastSec) {
      G.lastSec = sec;
      if (sec > 0 && sec <= 5) SFX.tick();
    }
  }
  handle(now, inp);
  if (TIMED.includes(G.phase) && G.t <= 0) onTimeout();
}

// ---------- Đọc đầu vào ----------
function modeOf(arr) {
  const c = {};
  for (const v of arr) c[v] = (c[v] || 0) + 1;
  let best = arr[arr.length - 1], bc = 0;
  for (const k in c) if (c[k] > bc) { bc = c[k]; best = Number(k); }
  return best;
}

function readInput(now) {
  const o = { cnt: [null, null], met: [null, null], tip: [null, null], warn: ["", ""], total: null, max: null, outside: false };

  if (!camOn) {
    o.cnt = [simCnt[0], simCnt[1]];
    const vals = o.cnt.filter((x) => x !== null);
    if (vals.length) { o.total = vals.reduce((s, x) => s + x, 0); o.max = Math.max(...vals); }
    return o;
  }

  if (video.readyState >= 2 && now > lastT) {
    lastT = now;
    try { lastRes = hl.detectForVideo(video, now); } catch (e) { lastRes = null; }
  }

  const hands = (lastRes && lastRes.landmarks ? lastRes.landmarks : []).map((lm) => {
    const m = metricsOf(lm);
    lm.thumbRatio = m[0];
    lm.fingers = fingersWith(m, DEF_TH);
    return { lm, m, cx: 1 - lm[9].x, palm: dist(lm[0], lm[9]) };
  });

  if (hands.length) {
    o.total = hands.reduce((s, h) => s + countWith(h.m, DEF_TH), 0);
    o.max = Math.max(...hands.map((h) => countWith(h.m, DEF_TH)));
  }
  if (G.finisher) return o;

  const zones = [[], []];
  for (const h of hands) {
    if (Math.abs(h.cx - 0.5) < 0.03) { o.outside = true; continue; }
    zones[h.cx < 0.5 ? 0 : 1].push(h);
  }
  for (let p = 0; p < 2; p++) {
    const z = zones[p];
    if (!z.length) {
      if (now - lastSeen[p] < 200 && lastOut[p]) {
        o.cnt[p] = lastOut[p].cnt; o.met[p] = lastOut[p].met; o.tip[p] = lastOut[p].tip;
        continue;
      }
      hist[p].length = 0; fst[p] = null; continue;
    }
    const h = z.reduce((a, b) => (b.palm > a.palm ? b : a));
    const th = G.calib[p] || DEF_TH;          // ngưỡng riêng của đội (sau hiệu chỉnh)
    fst[p] = applyHyst(fst[p], h.m, th);
    h.lm.fingers = fst[p];
    o.met[p] = h.m;
    o.tip[p] = camMap(h.lm[9]);
    o.cnt[p] = fst[p].filter(Boolean).length; // số ngón hiện tại (đã có ngưỡng trễ chống nhấp nháy)
    if (z.length > 1) o.warn[p] = "Hai tay cùng khu vực – đang dùng tay lớn hơn";
    lastSeen[p] = now;
    lastOut[p] = { cnt: o.cnt[p], met: o.met[p], tip: o.tip[p] };
  }
  return o;
}

// ---------- Vẽ khung xương ----------
function resizeCanvas() {
  cv.width = Math.floor(innerWidth * DPR);
  cv.height = Math.floor(innerHeight * DPR);
}
resizeCanvas();
addEventListener("resize", resizeCanvas);

// ---------- Hiệu ứng hạt, vòng sóng, chữ bay ----------
const ecv = $("#fxc"), ectx = ecv.getContext("2d");
let parts = [], rings = [];
function resizeFx() {
  ecv.width = Math.floor(innerWidth * DPR);
  ecv.height = Math.floor(innerHeight * DPR);
  ectx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
resizeFx();
addEventListener("resize", resizeFx);

function burst(x, y, color, n = 28) {
  const cols = Array.isArray(color) ? color : [color];
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 6;
    parts.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2, g: 0.18,
      life: 40 + Math.random() * 30, max: 70, s: 2 + Math.random() * 3,
      c: cols[i % cols.length],
    });
  }
}
function ringAt(x, y, color) { rings.push({ x, y, r: 10, life: 30, max: 30, c: color }); }
function zoneCenter(p) {
  const r = R[p].z.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function zoneBurst(p, color, n) { const c = zoneCenter(p); burst(c.x, c.y, color, n); }
function floatText(p, text, kind) {
  const d = document.createElement("div");
  d.className = `float ${kind}`;
  d.textContent = text;
  d.style.left = `${25 + Math.random() * 50}%`;
  R[p].z.appendChild(d);
  d.addEventListener("animationend", () => d.remove());
}
function confettiAll() {
  const cols = ["#ffd23d", "#4aa3ff", "#ff5a5a", "#3ddc84", "#ffffff"];
  for (let i = 0; i < 6; i++) burst(innerWidth * (0.1 + 0.15 * i), innerHeight * 0.3, cols, 40);
}
// ---------- Hiệu ứng theo nhân vật & cử chỉ tay ----------
const FX_STYLE = ["slash", "orb", "arrow", "laser", "fire"]; // kiểu tấn công của 5 nhân vật
let hfx = [];
function addFx(life, draw, done = null, delay = 0) { hfx.push({ age: 0, life, delay, draw, done, dead: false }); }

// Ánh xạ tọa độ camera (lật gương, đủ khung/lấp đầy) sang màn hình, dùng cho vệt sáng theo tay
function camMap(pt) {
  const vw = video.videoWidth, vh = video.videoHeight, W = innerWidth, H = innerHeight;
  if (!vw || !vh) return null;
  const s = camFill ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
  return { x: (1 - pt.x) * vw * s + (W - vw * s) / 2, y: pt.y * vh * s + (H - vh * s) / 2 };
}

// Xu bay về thanh năng lượng của đội khi trả lời đúng
function coinsToBar(p, n) {
  const from = zoneCenter(p);
  const r = R[p].en.parentElement.getBoundingClientRect();
  const tx = r.left + r.width * (G.en[p] / CFG.EN_MAX), ty = r.top + r.height / 2;
  for (let i = 0; i < n; i++) {
    parts.push({
      x: from.x + (Math.random() - 0.5) * 60, y: from.y + (Math.random() - 0.5) * 30,
      vx: (Math.random() - 0.5) * 6, vy: -3 - Math.random() * 3, g: 0.1,
      life: 90, max: 90, s: 4 + Math.random() * 2, c: "#ffd23d", tx, ty,
    });
  }
}

// Chữ lớn chạy ngang màn hình (đầu mỗi vòng)
function introFx(text) {
  const d = document.createElement("div");
  d.className = "intro";
  d.textContent = text;
  document.body.appendChild(d);
  d.addEventListener("animationend", () => d.remove());
}

// Dấu lớn hiện lên giữa khung đội
function stamp(p, text, kind) {
  const d = document.createElement("div");
  d.className = `stamp ${kind}`;
  d.textContent = text;
  R[p].z.appendChild(d);
  d.addEventListener("animationend", () => d.remove());
}

// Hiệu ứng tấn công: n = số ngón (cường độ), from -> to
// Thư viện nguyên thủy hiệu ứng (đều chạy qua hàng đợi hfx)
let fxOffset = 0; // thời gian bay tới đối thủ, phần nổ/vòng sóng bắt đầu sau khoảng này
const imp = (d) => d + fxOffset;

const FX = {
  line(a, b, col, w, life, delay = 0, o = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
    const nx = (-dy / L) * o, ny = (dx / L) * o;
    const ax = a.x + nx, ay = a.y + ny, bx = b.x + nx, by = b.y + ny;
    addFx(life, (c, t) => {
      const q = Math.min(1, t * 1.5);
      c.globalAlpha = 1 - t * 0.5; c.strokeStyle = col; c.lineWidth = w; c.lineCap = "round";
      c.beginPath(); c.moveTo(ax, ay); c.lineTo(ax + (bx - ax) * q, ay + (by - ay) * q); c.stroke();
    }, null, delay);
  },
  arrow(a, b, c1, c2, life, delay = 0, o = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, ang = Math.atan2(dy, dx);
    const nx = (-dy / L) * o, ny = (dx / L) * o;
    const sx = a.x + nx, sy = a.y + ny, ex = b.x + nx, ey = b.y + ny;
    addFx(life, (c, t) => {
      const hx = sx + (ex - sx) * t, hy = sy + (ey - sy) * t;
      c.globalAlpha = 1;
      c.strokeStyle = c2; c.lineWidth = 4; c.lineCap = "round";
      c.beginPath(); c.moveTo(hx - Math.cos(ang) * 60, hy - Math.sin(ang) * 60); c.lineTo(hx, hy); c.stroke();
      c.fillStyle = c1; c.beginPath();
      c.moveTo(hx + Math.cos(ang) * 12, hy + Math.sin(ang) * 12);
      c.lineTo(hx + Math.cos(ang + 2.5) * 9, hy + Math.sin(ang + 2.5) * 9);
      c.lineTo(hx + Math.cos(ang - 2.5) * 9, hy + Math.sin(ang - 2.5) * 9);
      c.closePath(); c.fill();
    }, null, delay);
  },
  ball(a, b, col, r, life, delay = 0, wob = 0, lift = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
    addFx(life, (c, t) => {
      const w = Math.sin(t * 10) * wob * (1 - t), up = -Math.sin(Math.PI * t) * lift;
      const x = a.x + dx * t + nx * w, y = a.y + dy * t + ny * w + up;
      const g = c.createRadialGradient(x, y, 0, x, y, r * 2.2);
      g.addColorStop(0, "#ffffff"); g.addColorStop(0.4, col); g.addColorStop(1, "rgba(0,0,0,0)");
      c.globalAlpha = 1; c.fillStyle = g;
      c.beginPath(); c.arc(x, y, r * 2.2, 0, Math.PI * 2); c.fill();
    }, null, delay);
  },
  zig(a, b, col, w, life, delay = 0, o = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
    addFx(life, (c, t) => {
      c.globalAlpha = 0.5 + 0.5 * Math.random();
      c.strokeStyle = col; c.lineWidth = w; c.lineCap = "round";
      c.beginPath();
      const nseg = Math.max(1, Math.round(10 * Math.min(1, t * 1.6)));
      for (let j = 0; j <= nseg; j++) {
        const f = j / 10, jit = j === 0 || j === 10 ? 0 : (Math.random() - 0.5) * 26;
        const x = a.x + dx * f + nx * (o + jit), y = a.y + dy * f + ny * (o + jit);
        j ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    }, null, delay);
  },
  arc(p, col, r, life, delay = 0) {
    addFx(life, (c, t) => {
      c.globalAlpha = 1 - t; c.strokeStyle = col; c.lineWidth = 6; c.lineCap = "round";
      c.beginPath(); c.arc(p.x, p.y, r, t * Math.PI * 2, t * Math.PI * 2 + 2.2); c.stroke();
    }, null, imp(delay));
  },
  ring(p, col, maxR, life, delay = 0, w = 4) {
    addFx(life, (c, t) => {
      c.globalAlpha = 1 - t; c.strokeStyle = col; c.lineWidth = w;
      c.beginPath(); c.arc(p.x, p.y, maxR * t, 0, Math.PI * 2); c.stroke();
    }, null, imp(delay));
  },
  circle(p, col, r, life, delay = 0) {
    addFx(life, (c, t) => {
      c.globalAlpha = 1 - t * 0.5; c.strokeStyle = col; c.lineWidth = 4;
      c.setLineDash([12, 10]); c.lineDashOffset = -t * 200;
      c.beginPath(); c.arc(p.x, p.y, r * (0.6 + 0.4 * t), 0, Math.PI * 2); c.stroke();
      c.setLineDash([]);
    }, null, imp(delay));
  },
  reticle(p, col, size, life, delay = 0) {
    addFx(life, (c, t) => {
      c.save(); c.translate(p.x, p.y); c.rotate(t * 5);
      c.globalAlpha = 0.4 + 0.6 * t; c.strokeStyle = col; c.lineWidth = 3;
      c.strokeRect(-size / 2, -size / 2, size, size); c.restore();
    }, null, imp(delay));
  },
  column(p, col, h, life, delay = 0) {
    addFx(life, (c, t) => {
      const hh = h * Math.min(1, t * 2), wd = 60 * (1 - t * 0.5);
      const g = c.createLinearGradient(p.x, p.y, p.x, p.y - hh);
      g.addColorStop(0, col); g.addColorStop(1, "rgba(255,255,255,0)");
      c.globalAlpha = 1 - t * 0.5; c.fillStyle = g;
      c.fillRect(p.x - wd / 2, p.y - hh, wd, hh);
    }, null, imp(delay));
  },
  scan(col, life, delay = 0) {
    addFx(life, (c, t) => {
      c.globalAlpha = 0.7; c.fillStyle = col;
      c.fillRect(0, t * innerHeight, innerWidth, 4);
    }, null, imp(delay));
  },
  vortex(p, c1, c2, life, delay = 0) {
    addFx(life, (c, t) => {
      for (let i = 0; i < 24; i++) {
        const an = (i / 24) * Math.PI * 2 + t * 10, r = 160 * (1 - t);
        c.globalAlpha = 1 - t * 0.5; c.fillStyle = i % 2 ? c1 : c2;
        c.beginPath(); c.arc(p.x + Math.cos(an) * r, p.y + Math.sin(an) * r, 4, 0, Math.PI * 2); c.fill();
      }
    }, null, imp(delay));
  },
  spray(a, b, cols, spread, life, delay = 0, per = 6) {
    addFx(life, (c, t) => {
      if (t > 0.85) return;
      for (let i = 0; i < per; i++) {
        parts.push({
          x: a.x, y: a.y, vx: 0, vy: 0, g: 0,
          life: 70, max: 70, s: 4 + Math.random() * 4,
          c: cols[Math.floor(Math.random() * cols.length)],
          tx: b.x + (Math.random() - 0.5) * spread * 260,
          ty: b.y + (Math.random() - 0.5) * spread * 260,
        });
      }
    }, null, delay);
  },
  seek(a, b, cols, life) {
    addFx(life, (c, t) => {
      if (t > 0.85) return;
      for (let i = 0; i < 2; i++) {
        parts.push({
          x: a.x, y: a.y, vx: (Math.random() - 0.5) * 3, vy: (Math.random() - 0.5) * 3, g: 0,
          life: 70, max: 70, s: 2.5 + Math.random() * 2,
          c: cols[Math.floor(Math.random() * cols.length)],
          tx: b.x + (Math.random() - 0.5) * 30, ty: b.y + (Math.random() - 0.5) * 30,
        });
      }
    }, null, 0);
  },
  boom(p, cols, n, delay = 0) {
    addFx(1, () => {}, () => { burst(p.x, p.y, cols, n); ringAt(p.x, p.y, cols[0]); }, imp(delay));
  },
};

// Mỗi nhân vật có 5 kiểu hiệu ứng, ứng với số ngón 1–5, đúng vai trò của nhân vật
const SKILL_FX = [
  // Hiệp Sĩ – cận chiến: chém, xoay, xung kích
  [
    (a, b, c1, c2) => { FX.line(a, b, c1, 8, 20); FX.boom(b, [c1, c2], 14, 14); },
    (a, b, c1, c2) => { FX.line(a, b, c1, 7, 20, 0, -20); FX.line(a, b, c2, 7, 20, 0, 20); FX.boom(b, [c1, c2], 22, 16); },
    (a, b, c1, c2) => { FX.arc(b, c1, 90, 24); FX.arc(b, c2, 70, 24, 4); FX.boom(b, [c1, c2], 24, 20); },
    (a, b, c1, c2) => { FX.ring(b, c1, 170, 30); FX.ring(b, c2, 110, 30, 4); FX.boom(b, [c1, "#ffffff"], 40); },
    (a, b, c1, c2) => {
      for (let i = 0; i < 5; i++) {
        const o = (i - 2) * 60;
        FX.line({ x: a.x + o, y: a.y }, { x: b.x + o, y: b.y }, i % 2 ? c2 : c1, 6, 16, i * 3);
      }
      FX.boom(b, [c1, c2], 50, 18);
    },
  ],
  // Pháp Sư – phép thuật: cầu, vòng phép, thiên thạch, xoáy
  [
    (a, b, c1) => { FX.ball(a, b, c1, 14, 36); FX.boom(b, [c1, "#ffffff"], 18, 36); },
    (a, b, c1, c2) => { FX.ball(a, b, c1, 11, 36, 0, 26); FX.ball(a, b, c2, 11, 36, 0, -26); FX.boom(b, [c1, c2], 26, 36); },
    (a, b, c1, c2) => { FX.circle(b, c1, 100, 40); FX.reticle(b, c2, 150, 40); FX.boom(b, [c1, c2], 30, 40); },
    (a, b, c1) => {
      const s = { x: b.x + 260, y: b.y - 360 };
      FX.ball(s, b, c1, 22, 40); FX.spray(s, b, ["#ff9a3d", c1], 0.5, 40);
      FX.boom(b, ["#ff9a3d", c1, "#ffffff"], 60, 40);
    },
    (a, b, c1, c2) => { FX.vortex(b, c1, c2, 44); FX.boom(b, [c1, c2], 50, 44); },
  ],
  // Cung Thủ – tầm xa: tên đơn, tên đôi, quạt, mưa tên, tên xuyên
  [
    (a, b, c1, c2) => { FX.arrow(a, b, c1, c2, 26); FX.boom(b, [c1, c2], 10, 26); },
    (a, b, c1, c2) => { FX.arrow(a, b, c1, c2, 26, 0, -14); FX.arrow(a, b, c1, c2, 26, 0, 14); FX.boom(b, [c1, c2], 18, 26); },
    (a, b, c1, c2) => {
      for (let i = -1; i <= 1; i++) FX.arrow(a, { x: b.x + i * 120, y: b.y }, c1, c2, 26);
      FX.boom(b, [c1, c2], 24, 26);
    },
    (a, b, c1, c2) => {
      for (let i = 0; i < 8; i++) {
        const st = { x: a.x + (Math.random() - 0.5) * 160, y: a.y + (Math.random() - 0.5) * 160 };
        const en = { x: b.x + (Math.random() - 0.5) * 120, y: b.y + (Math.random() - 0.5) * 80 };
        FX.arrow(st, en, c1, c2, 22, i * 2);
      }
      FX.boom(b, [c1, c2], 30, 30);
    },
    (a, b, c1, c2) => { FX.zig(a, b, c1, 14, 30); FX.line(a, b, c2, 12, 26); FX.boom(b, [c1, "#ffffff"], 60, 26); },
  ],
  // Robot – kỹ thuật: laser, khóa mục tiêu, quét, tia chéo
  [
    (a, b, c1) => { FX.zig(a, b, c1, 4, 14); FX.boom(b, [c1], 12, 14); },
    (a, b, c1, c2) => { FX.zig(a, b, c1, 4, 14, 0, -16); FX.zig(a, b, c2, 4, 14, 0, 16); FX.boom(b, [c1, c2], 20, 14); },
    (a, b, c1, c2) => { FX.reticle(b, c2, 130, 28); FX.zig(a, b, c1, 6, 14, 28); FX.boom(b, [c1, "#ffffff"], 24, 42); },
    (a, b, c1, c2) => {
      for (let i = 0; i < 3; i++) FX.zig(a, b, i % 2 ? c1 : c2, 4, 16, i * 4, (i - 1) * 40);
      FX.boom(b, [c1, c2], 30, 40);
    },
    (a, b, c1, c2) => {
      const corners = [
        { x: 0, y: 0 }, { x: innerWidth, y: 0 }, { x: 0, y: innerHeight }, { x: innerWidth, y: innerHeight },
      ];
      corners.forEach((cn, i) => FX.zig(cn, b, i % 2 ? c1 : c2, 4, 16, i * 3));
      FX.boom(b, [c1, c2, "#ffffff"], 50, 14);
    },
  ],
  // Rồng Con – lửa: phun nhỏ, phun tia, hơi thở nón, cầu lửa, cột lửa
  [
    (a, b, c1, c2) => { FX.spray(a, b, [c1, c2], 0.4, 16, 0, 4); FX.boom(b, [c1], 8, 14); },
    (a, b, c1, c2) => { FX.spray(a, b, ["#ff9a3d", c1], 0.2, 24, 0, 8); FX.boom(b, [c1, c2], 14, 24); },
    (a, b, c1, c2) => { FX.spray(a, b, ["#ff9a3d", c1, c2], 0.9, 36, 0, 14); FX.boom(b, [c1, c2], 26, 36); },
    (a, b, c1, c2) => { FX.ball(a, b, c1, 26, 36, 0, 0, 220); FX.boom(b, ["#ff9a3d", c1, "#ffffff"], 60, 36); },
    (a, b, c1, c2) => { FX.column(b, c1, 420, 40); FX.ring(b, c2, 160, 30); FX.boom(b, [c1, c2, "#ffffff"], 70, 30); },
  ],
];

function handFx(p, n, from, to) {
  if (!from || !to) return;
  const ci = G.char[p] ? G.char[p] - 1 : 0;
  const ch = CHARS[ci], k = Math.max(1, Math.min(5, n));
  FX.seek(from, to, [ch.c1, ch.c2], 22);
  fxOffset = 22;
  SKILL_FX[ci][k - 1](from, to, ch.c1, ch.c2);
  fxOffset = 0;
}

// Tụ năng lượng quanh ô đội khi mua kỹ năng
function castAura(p, n) {
  const ci = G.char[p] ? G.char[p] - 1 : 0, c1 = CHARS[ci].c1;
  const c = zoneCenter(p), k = n;
  addFx(24, (ctx, t) => {
    ctx.globalAlpha = 1 - t; ctx.strokeStyle = c1; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(c.x, c.y, 20 + t * (60 + k * 24), 0, Math.PI * 2); ctx.stroke();
  });
}

// Vệt sáng theo đầu tay đang múa
function trailFx(inp) {
  let p = -1;
  if (G.phase === "attack" && G.cur) p = G.cur.atk;
  if (p < 0 || !inp.tip[p] || Math.random() > 0.6) return;
  const ci = G.char[p] ? G.char[p] - 1 : 0;
  parts.push({
    x: inp.tip[p].x, y: inp.tip[p].y, vx: (Math.random() - 0.5) * 1.2, vy: (Math.random() - 0.5) * 1.2,
    g: 0, life: 18, max: 18, s: 3 + Math.random() * 2,
    c: Math.random() < 0.5 ? CHARS[ci].c1 : CHARS[ci].c2,
  });
}

let motes = [];
function drawFx() {
  ectx.clearRect(0, 0, innerWidth, innerHeight);
  ectx.globalCompositeOperation = "lighter"; // ánh sáng cộng màu cho hiệu ứng rực hơn
  if (!motes.length) {
    for (let i = 0; i < 40; i++) {
      motes.push({
        x: Math.random() * innerWidth, y: Math.random() * innerHeight,
        vx: (Math.random() - 0.5) * 0.2, vy: -(0.05 + Math.random() * 0.15),
        r: 1 + Math.random() * 1.5, a: 0.15 + Math.random() * 0.25,
      });
    }
  }
  for (const m of motes) {
    m.x += m.vx; m.y += m.vy;
    if (m.y < -5) { m.y = innerHeight + 5; m.x = Math.random() * innerWidth; }
    if (m.x < 0) m.x = innerWidth;
    if (m.x > innerWidth) m.x = 0;
    ectx.globalAlpha = m.a;
    ectx.fillStyle = "#cfe8ff";
    ectx.beginPath(); ectx.arc(m.x, m.y, m.r, 0, Math.PI * 2); ectx.fill();
  }
  for (const p of parts) {
    if (p.tx !== undefined) {
      const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy) || 1;
      p.vx = (p.vx + (dx / d) * 0.9) * 0.9;
      p.vy = (p.vy + (dy / d) * 0.9) * 0.9;
      if (d < 14) p.life = 0;
    } else {
      p.vy += p.g;
      p.vx *= 0.98;
    }
    p.x += p.vx; p.y += p.vy; p.life--;
    const a = Math.max(0, p.life / p.max);
    ectx.fillStyle = p.c;
    ectx.globalAlpha = a * 0.3;
    ectx.beginPath(); ectx.arc(p.x, p.y, p.s * 2.2, 0, Math.PI * 2); ectx.fill();
    ectx.globalAlpha = a;
    ectx.beginPath(); ectx.arc(p.x, p.y, p.s, 0, Math.PI * 2); ectx.fill();
  }
  parts = parts.filter((p) => p.life > 0);
  for (const r of rings) {
    r.r += 4; r.life--;
    ectx.globalAlpha = Math.max(0, r.life / r.max);
    ectx.strokeStyle = r.c;
    ectx.lineWidth = 4;
    ectx.beginPath();
    ectx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
    ectx.stroke();
  }
  rings = rings.filter((r) => r.life > 0);
  for (const e of hfx) {
    e.age++;
    const a = e.age - e.delay;
    if (a < 0) continue;
    ectx.globalAlpha = 1;
    e.draw(ectx, Math.min(1, a / e.life));
    if (a >= e.life) { if (e.done) e.done(); e.dead = true; }
  }
  hfx = hfx.filter((e) => !e.dead);
  ectx.globalAlpha = 1;
  ectx.globalCompositeOperation = "source-over";
}

function drawSkel() {
  cx.clearRect(0, 0, cv.width, cv.height);
  if (!showSkel || !camOn || !lastRes || !lastRes.landmarks) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  const W = innerWidth, H = innerHeight;
  // Ánh xạ tọa độ video (lật gương, đủ khung hoặc lấp đầy) sang màn hình
  const s = camFill ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
  const ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  const map = (p) => ({ x: (1 - p.x) * vw * s + ox, y: p.y * vh * s + oy });

  for (const lm of lastRes.landmarks) {
    const mx = 1 - lm[9].x;
    const col = Math.abs(mx - 0.5) < 0.03 ? "#ffd23d" : mx < 0.5 ? "#4aa3ff" : "#ff5a5a";
    const P = lm.map(map);
    cx.strokeStyle = col;
    cx.lineWidth = 4 * DPR;
    cx.lineCap = "round";
    cx.beginPath();
    for (const [a, b] of HAND_CONN) {
      cx.moveTo(P[a].x * DPR, P[a].y * DPR);
      cx.lineTo(P[b].x * DPR, P[b].y * DPR);
    }
    cx.stroke();
    cx.fillStyle = "#fff";
    for (const q of P) {
      cx.beginPath();
      cx.arc(q.x * DPR, q.y * DPR, 4.5 * DPR, 0, Math.PI * 2);
      cx.fill();
    }
    // Đầu ngón: xanh lá = đang được tính là duỗi, đỏ = gập
    const st = lm.fingers || [];
    [4, 8, 12, 16, 20].forEach((ti, k) => {
      cx.fillStyle = st[k] ? "#3ddc84" : "#ff5a5a";
      cx.beginPath();
      cx.arc(P[ti].x * DPR, P[ti].y * DPR, 8 * DPR, 0, Math.PI * 2);
      cx.fill();
      if (k === 0 && lm.thumbRatio !== undefined) {
        cx.fillStyle = "#fff";
        cx.font = `${14 * DPR}px sans-serif`;
        cx.fillText(`cái ${lm.thumbRatio.toFixed(2)}`, P[ti].x * DPR + 12 * DPR, P[ti].y * DPR);
      }
    });
  }
}

// ---------- Hiển thị ----------
const R = [0, 1].map((p) => {
  const z = $(p ? "#z1" : "#z0");
  z.classList.add(p ? "red" : "blue");
  z.innerHTML = `
    <div class="top"><span class="name">${NAMES[p]}</span><span class="top-r"><span class="portrait"></span><span class="char"></span></span></div>
    <div class="bar hp"><div class="fill"></div><span class="lbl"></span></div>
    <div class="bar en"><div class="fill"></div><span class="lbl"></span></div>
    <div class="row"><span class="combo"></span><span class="cnt"></span></div>
    <div class="lock"></div>
    <div class="grid"></div>
    <div class="q"></div>
    <div class="msg"></div>
    <div class="warn"></div>`;
  const grid = z.querySelector(".grid");
  const tiles = [];
  for (let n = 1; n <= 5; n++) {
    const t = document.createElement("button");
    t.className = "tile";
    t.style.background = `linear-gradient(135deg, hsl(${n * 62}, 75%, 55%), hsl(${n * 62 + 30}, 70%, 32%))`;
    t.innerHTML = `${charSVG(CHARS[n - 1])}<span>${CHARS[n - 1].name}</span>`;
    t.addEventListener("click", () => pickChar(p, n));
    grid.appendChild(t);
    tiles.push(t);
  }
  return {
    z, grid, tiles,
    char: z.querySelector(".char"),
    hp: z.querySelector(".hp .fill"), hpl: z.querySelector(".hp .lbl"),
    en: z.querySelector(".en .fill"), enl: z.querySelector(".en .lbl"),
    combo: z.querySelector(".combo"), cnt: z.querySelector(".cnt"), lock: z.querySelector(".lock"),
    portrait: z.querySelector(".portrait"),
    q: z.querySelector(".q"), msg: z.querySelector(".msg"), warn: z.querySelector(".warn"),
  };
});

const prevHP = [100, 100], prevEN = [0, 0];
const lastPort = [-1, -1];

function zoneText(p, inp) {
  const ph = G.phase;
  if (ph === "char") {
    if (G.charTurn === p) return "Đến lượt bạn – chạm vào một tướng";
    if (G.char[p] === null) return "Chờ đội xanh chọn…";
    return "";
  }
  if (ph === "calib") {
    if (CAL[p] && CAL[p].done) return "✓ Đã hiệu chỉnh xong";
    if (!inp.met[p]) return "Đưa cả bàn tay vào khung hình của bạn";
    return CAL[p].step === 0
      ? "Xòe 5 ngón thật rộng, ngón cái duỗi ra · giữ 1 giây"
      : "Nắm tay lại · giữ 1 giây";
  }
  if (ph === "math") return G.q[p] ? G.q[p].text : "";
  if (ph === "skill") {
    return G.bought[p] !== null
      ? `Đã mua kỹ năng ${G.bought[p]}`
      : `Kỹ năng 1–5 (100×N EN) · đang chọn: ${lk[p].pending ?? "–"} · nắm tay để xác nhận`;
  }
  if (ph === "attack") return G.cur.atk === p ? `Múa tay! Kỹ năng ${G.cur.n}` : "Đối thủ đang múa tay…";
  if (ph === "defend") return G.cur.def === p ? `${G.defQ.text}   (nắm tay rồi giơ đáp án 1–5)` : "Đối thủ đang phòng thủ…";
  if (ph === "finish1") return G.winner === p ? "Giơ đủ 10 ngón (cả hai tay)" : "";
  if (ph === "finish2") return G.winner === p ? "Kỹ năng 1–5 (nắm tay trước, không tốn EN)" : "";
  if (ph === "result") return G.winner === p ? "CHIẾN THẮNG" : "";
  return "";
}

function lockText(p) {
  const ph = G.phase, L = lk[p];
  if (ph === "math") {
    return L.ready
      ? `✋ Chọn: ${L.pending ?? "–"} · đổi tự do, nắm tay để chốt`
      : "✊ Nắm tay để bắt đầu chọn";
  }
  if (ph === "defend") {
    if (G.cur.def !== p) return "";
    return L.ready ? "✋ Giơ đáp án (1–5)" : "✊ Nắm tay để mở khóa";
  }
  if (ph === "finish2") {
    if (G.winner !== p) return "";
    return L.ready ? "✋ Giơ số kỹ năng (1–5)" : "✊ Nắm tay để mở khóa";
  }
  if (ph === "skill") {
    if (G.bought[p] !== null) return "";
    return L.ready ? "✋ Giơ ngón để chọn · nắm tay để xác nhận" : "✊ Nắm tay để bắt đầu chọn";
  }
  return "";
}

function render(inp, now) {
  $("#phase").textContent = PHASE_LABEL[G.phase] || "";
  const timed = TIMED.includes(G.phase);
  const timerEl = $("#timer");
  timerEl.textContent = timed ? Math.ceil(Math.max(0, G.t)) : "";
  timerEl.classList.toggle("urgent", timed && G.t <= 5 && G.t > 0);
  timerEl.style.setProperty("--p", timed && G.tMax ? Math.max(0, G.t) / G.tMax : 0);
  $("#round").textContent = `Vòng ${G.round}`;
  $("#banner").textContent = G.paused ? "TẠM DỪNG" : now < bannerUntil ? bannerText : "";

  // Số ngón đang giơ hiện to ở giữa màn hình (chỉ trong các phase cần trả lời/chọn)
  const showNums = G.phase === "math" || G.phase === "defend" || G.phase === "skill";
  const cc = $("#center");
  cc.classList.toggle("on", showNums);
  if (showNums) {
    cc.querySelector(".blue .big").textContent = inp.cnt[0] ?? "–";
    cc.querySelector(".red .big").textContent = inp.cnt[1] ?? "–";
  }

  for (let p = 0; p < 2; p++) {
    const r = R[p];
    const picking = G.phase === "char";
    r.grid.classList.toggle("hidden", !picking);
    r.q.classList.toggle("hidden", picking);

    r.tiles.forEach((t, i) => {
      const n = i + 1;
      const off = !picking || G.charTurn !== p || isTaken(n);
      t.classList.toggle("off", off);
      t.classList.toggle("mine", G.char[p] === n);
    });

    r.char.textContent = G.char[p] ? CHARS[G.char[p] - 1].name : "–";
    if (lastPort[p] !== G.char[p]) {
      lastPort[p] = G.char[p];
      r.portrait.innerHTML = G.char[p] ? charSVG(CHARS[G.char[p] - 1]) : "";
    }

    if (G.hp[p] !== prevHP[p]) {
      if (G.hp[p] > prevHP[p]) restart(r.hp, "dmg");
      prevHP[p] = G.hp[p];
    }
    if (G.en[p] > prevEN[p]) restart(r.en, "gain");
    prevEN[p] = G.en[p];

    r.hp.style.width = `${(G.hp[p] / CFG.HP_MAX) * 100}%`;
    r.hpl.textContent = `HP ${G.hp[p]}/${CFG.HP_MAX}`;
    r.en.style.width = `${(G.en[p] / CFG.EN_MAX) * 100}%`;
    r.enl.textContent = `EN ${G.en[p]}/${CFG.EN_MAX}`;
    r.combo.textContent = `Combo ${G.combo[p]}`;
    r.cnt.textContent = inp.cnt[p] === null ? "Không thấy tay" : `Ngón: ${inp.cnt[p]}`;
    r.lock.textContent = lockText(p);
    r.z.classList.toggle("guarding", !!(G.phase === "defend" && G.cur && G.cur.def === p));
    r.z.classList.toggle("attacking", !!(G.phase === "attack" && G.cur && G.cur.atk === p));
    r.z.classList.toggle("lowhp", G.hp[p] > 0 && G.hp[p] <= 30);
    r.z.classList.toggle("winner", G.phase === "result" && G.winner === p);
    r.z.classList.toggle("loser", G.phase === "result" && G.winner !== p);
    r.q.textContent = zoneText(p, inp);

    const t = now < fxUntil[p] ? fx[p] : now < msgUntil[p] ? msgs[p] : "";
    r.msg.textContent = t;
    if (t && t !== msgShown[p]) restart(r.msg, "pop");
    msgShown[p] = t;

    r.warn.textContent = inp.warn[p] || (inp.outside ? "Tay ngoài khu vực (bỏ qua)" : "");
  }
}

// ---------- Camera & model ----------
async function initCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("trình duyệt không hỗ trợ camera hoặc cần HTTPS/localhost");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
  });
  video.srcObject = stream;
  await video.play();
  AR = video.videoWidth / video.videoHeight || CFG.AR_DEFAULT;

  stream.getVideoTracks()[0].addEventListener("ended", () => {
    camOn = false;
    video.classList.remove("on", "skel");
    $("#btn-skel").disabled = true;
    banner("Mất camera – chuyển sang phím test", 3000);
  });

  let mp;
  try {
    mp = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm");
  } catch (e) {
    throw new Error("không tải được thư viện MediaPipe (jsdelivr.net)");
  }
  FilesetResolver = mp.FilesetResolver;
  HandLandmarker = mp.HandLandmarker;

  let fs;
  try {
    fs = await FilesetResolver.forVisionTasks(CFG.WASM);
  } catch (e) {
    throw new Error("không tải được file WASM tại " + CFG.WASM);
  }

  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: CFG.MODEL, delegate },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    hl = await HandLandmarker.createFromOptions(fs, opts("GPU"));
  } catch (e) {
    try {
      hl = await HandLandmarker.createFromOptions(fs, opts("CPU"));
    } catch (e2) {
      throw new Error("không tải được model nhận diện tay tại " + CFG.MODEL);
    }
  }
  camOn = true;
  video.classList.add("on");
  $("#btn-skel").disabled = false;
}

// Bật toàn màn hình và khóa xoay ngang (Android Chrome). iPhone Safari không hỗ trợ.
function goFullscreen() {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) return false;
  try {
    Promise.resolve(req.call(el))
      .then(() => {
        if (screen.orientation && screen.orientation.lock) {
          return screen.orientation.lock("landscape").catch(() => {});
        }
      })
      .catch(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

// ---------- Nút điều khiển & khởi động ----------
$("#btn-cam").addEventListener("click", () => {
  camFill = !camFill;
  video.classList.toggle("cover", camFill);
  $("#btn-cam").textContent = camFill ? "Camera: lấp đầy" : "Camera: đủ khung";
});

$("#btn-skel").addEventListener("click", () => {
  showSkel = !showSkel;
  $("#btn-skel").textContent = showSkel ? "Tắt khung xương" : "Xem khung xương";
  video.classList.toggle("skel", showSkel);
});

$("#btn-mute").addEventListener("click", () => {
  muted = !muted;
  $("#btn-mute").textContent = muted ? "🔇" : "🔊";
  setBgmVol();
});

// ---------- Nhạc nền (tổng hợp, lặp vô hạn, nhịp đổi theo phase) ----------
const BGM = { timer: null, next: 0, step: 0, bus: null };
const BGM_CHORDS = [
  { bass: 130.81, tones: [261.63, 329.63, 392, 523.25] }, // C
  { bass: 110,    tones: [220, 261.63, 329.63, 440] },    // Am
  { bass: 87.31,  tones: [174.61, 220, 261.63, 349.23] }, // F
  { bass: 98,     tones: [196, 246.94, 293.66, 392] },    // G
];
function bgmBpm() {
  const ph = G.phase;
  if (ph === "finish1" || ph === "finish2") return 140;
  if (ph === "attack" || ph === "defend") return 130;
  if (ph === "skill") return 120;
  if (ph === "math") return 110;
  return 92;
}
function pluck(freq, t, dur, type, vol) {
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(BGM.bus);
  o.start(t);
  o.stop(t + dur + 0.05);
}
// Lên lịch trước vài trăm ms bằng đồng hồ âm thanh (chỉ phục vụ âm thanh, không ảnh hưởng đồng hồ trận)
function bgmTick() {
  if (!ac || !BGM.bus) return;
  const stepDur = 60 / bgmBpm() / 2; // nhịp 1/8
  while (BGM.next < ac.currentTime + 0.15) {
    const s = BGM.step, bar = Math.floor(s / 8) % 4, pos = s % 8, ch = BGM_CHORDS[bar];
    const t = BGM.next;
    if (pos % 4 === 0) pluck(ch.bass, t, stepDur * 3.5, "sine", 0.22);
    const oct = s % 16 < 8 ? 1 : 2;
    pluck(ch.tones[(s * 3) % 4] * oct, t, stepDur * 1.8, "triangle", 0.07);
    BGM.next += stepDur;
    BGM.step++;
  }
}
function startBgm() {
  if (BGM.timer) return;
  audio();
  BGM.bus = ac.createGain();
  BGM.bus.gain.value = muted ? 0 : 0.6;
  BGM.bus.connect(ac.destination);
  BGM.next = ac.currentTime + 0.1;
  BGM.step = 0;
  BGM.timer = setInterval(bgmTick, 40);
}
function setBgmVol() { if (BGM.bus) BGM.bus.gain.value = muted ? 0 : 0.6; }

let started = false;
$("#btn").addEventListener("click", async () => {
  audio(); // mở khóa âm thanh sau thao tác chạm đầu tiên
  startBgm();
  if (started) { begin(); return; }
  started = true;
  if ($("#fs-toggle").checked) goFullscreen(); // phải gọi ngay trong thao tác chạm
  const btn = $("#btn");
  btn.disabled = true;
  btn.textContent = "Đang mở camera…";
  try {
    await initCamera();
    $("#note").textContent = "Chạm vào tướng để chọn. Sau đó cả hai người hiệu chỉnh tay trước khi chơi.";
  } catch (e) {
    $("#note").textContent =
      `Không dùng được camera: ${e.message || e.name}. Chế độ test: phím 0–5 = đội xanh, ` +
      `Numpad 0–5 = đội đỏ, Backspace = bỏ tay. Vẫn có thể chạm để chọn tướng.`;
  }
  begin();
});

addEventListener("keydown", (e) => {
  const m = /^(Digit|Numpad)([0-5])$/.exec(e.code);
  if (m) simCnt[m[1] === "Digit" ? 0 : 1] = Number(m[2]);
  else if (e.code === "Backspace") { simCnt[0] = null; simCnt[1] = null; }
});

document.addEventListener("visibilitychange", () => { G.paused = document.hidden; });

// ---------- Vòng lặp chính (một bộ đếm duy nhất, cập nhật từ rAF) ----------
let prev = performance.now();
function frame(now) {
  const dt = Math.min((now - prev) / 1000, 0.1);
  prev = now;
  G.paused = document.hidden ||
    (document.body.classList.contains("playing") && matchMedia("(orientation: portrait)").matches);
  const inp = readInput(now);
  trailFx(inp);
  if (!G.paused && G.phase !== "idle" && G.phase !== "result") step(now, dt, inp);
  drawSkel();
  drawFx();
  render(inp, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
