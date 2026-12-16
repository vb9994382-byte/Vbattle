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
  FIST_MS: 300,
  FINGER_MS: 150,
  CAL_MS: 1000,      // giữ tư thế hiệu chỉnh bao lâu
  AR_DEFAULT: 640 / 480,
  WASM: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
  MODEL: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
};

// Ngưỡng mặc định (trước khi hiệu chỉnh): [ngón cái, trỏ, giữa, áp út, út]
const DEF_TH = [0.55, 1.1, 1.1, 1.1, 1.1];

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
function metricsOf(lm) {
  const palm = dist(lm[0], lm[9]) || 1e-6;
  const m = [dist(lm[4], lm[5]) / palm];
  for (const [pip, tip] of [[6, 8], [10, 12], [14, 16], [18, 20]]) {
    m.push(dist(lm[0], lm[tip]) / (dist(lm[0], lm[pip]) || 1e-6));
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
  if (step === 0) return m[0] > 0.45 && m.slice(1).every((v) => v > 1.1);
  return m[0] < 0.5 && m.slice(1).every((v) => v < 1.05);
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
  lk.forEach((l) => { l.ready = false; l.pending = null; });
  trk.forEach((s) => { s.v = undefined; s.fired = false; });
  banner(PHASE_LABEL[phase] || "");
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
  flash(p, `Đã chọn Tướng ${n}`, 1500);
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
}

function correct(p) {
  G.combo[p]++;
  const m = G.combo[p] <= 10 ? 1 : G.combo[p] <= 30 ? 2 : 3;
  const gain = G.round * m;
  G.en[p] = Math.min(CFG.EN_MAX, G.en[p] + gain);
  SFX.ok();
  if (G.combo[p] % 10 === 0 && G.hp[p] < CFG.HP_MAX) {
    G.hp[p] = Math.min(CFG.HP_MAX, G.hp[p] + 1);
    SFX.heal();
    fxFlash(p, "+1 HP!", 1200);
  }
  flash(p, `Đúng! +${gain} EN`);
  G.q[p] = genQ(G.en[p]);
}

function wrong(p) {
  G.en[p] = Math.max(0, G.en[p] - 1);
  G.combo[p] = 0;
  SFX.bad();
  flash(p, "Sai! −1 EN");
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
    lk[p].ready = false; lk[p].pending = null;
    return;
  }
  G.en[p] -= cost;
  G.bought[p] = n;
  G.buyT[p] = now;
  SFX.coin();
  flash(p, `Đã mua kỹ năng ${n} (−${cost} EN)`, 2500);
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
    flash(d, "Chặn thành công! Không mất HP", 2200);
    restart(R[d].z, "pop");
  } else {
    const dmg = G.cur.n * CFG.SKILL_DMG;
    G.hp[d] = Math.max(0, G.hp[d] - dmg);
    SFX.hit();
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
  enter("finish1", CFG.T_FINISH);
}

function enterResult() {
  G.phase = "result";
  G.t = 0;
  G.finisher = false;
  document.body.classList.remove("finisher");
  setHands(2);
  SFX.win();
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
      for (let p = 0; p < 2; p++) {
        const a = answerInput(p, stable(p, c[p], now));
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
      if (v !== undefined && v > 0) { SFX.click(); fxFlash(a, `Đòn ${v}!`); }
      break;
    }
    case "defend": {
      const d = G.cur.def;
      const a = answerInput(d, stable(d, c[d], now));
      if (a !== null) resolveDefend(a === G.defQ.ans);
      break;
    }
    case "finish1": {
      if (stable(2, inp.total, now) === 10) enter("finish2", CFG.T_FINISH_SKILL);
      break;
    }
    case "finish2": {
      const w = G.winner;
      const a = answerInput(w, stable(3, inp.max, now));
      if (a !== null) { SFX.skill(); fxFlash(w, `Kỹ năng ${a}!`, 1200); }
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
  const o = { cnt: [null, null], met: [null, null], warn: ["", ""], total: null, max: null, outside: false };

  if (!camOn) {
    o.cnt = [simCnt[0], simCnt[1]];
    const vals = o.cnt.filter((x) => x !== null);
    if (vals.length) { o.total = vals.reduce((s, x) => s + x, 0); o.max = Math.max(...vals); }
    return o;
  }

  if (video.readyState >= 2 && now - lastT > 25) {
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
    if (!z.length) { hist[p].length = 0; continue; }
    const h = z.reduce((a, b) => (b.palm > a.palm ? b : a));
    const th = G.calib[p] || DEF_TH;          // ngưỡng riêng của đội (sau hiệu chỉnh)
    h.lm.fingers = fingersWith(h.m, th);
    o.met[p] = h.m;
    hist[p].push(countWith(h.m, th));
    if (hist[p].length > 5) hist[p].shift();  // lọc nhấp nháy
    o.cnt[p] = modeOf(hist[p]);
    if (z.length > 1) o.warn[p] = "Hai tay cùng khu vực – đang dùng tay lớn hơn";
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
    <div class="top"><span class="name">${NAMES[p]}</span><span class="char"></span></div>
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
    t.textContent = `Tướng ${n}`;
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
    q: z.querySelector(".q"), msg: z.querySelector(".msg"), warn: z.querySelector(".warn"),
  };
});

const prevHP = [100, 100], prevEN = [0, 0];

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
  if (ph === "math") return L.ready ? "✋ Giơ đáp án (1–5) · số 5: xòe các ngón thật xa nhau" : "✊ Nắm tay để mở khóa";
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
  $("#round").textContent = `Vòng ${G.round}`;
  $("#banner").textContent = G.paused ? "TẠM DỪNG" : now < bannerUntil ? bannerText : "";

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

    r.char.textContent = `Tướng ${G.char[p] ?? "–"}`;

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
});

let started = false;
$("#btn").addEventListener("click", async () => {
  audio(); // mở khóa âm thanh sau thao tác chạm đầu tiên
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
  if (!G.paused && G.phase !== "idle" && G.phase !== "result") step(now, dt, inp);
  drawSkel();
  render(inp, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
