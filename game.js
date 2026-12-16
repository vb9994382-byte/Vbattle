import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

// ---------- Cấu hình (theo spec) ----------
const CFG = {
  HP_MAX: 100,
  EN_MAX: 500,
  T_CHAR: 10,        // chọn tướng (spec không quy định, tạm 10s – TODO)
  T_MATH: 120,
  T_SKILL: 10,
  T_ATTACK: 10,
  T_DEFEND: 5,
  T_FINISH: 10,
  T_FINISH_SKILL: 10,
  SKILL_COST: 100,   // EN = 100 × N
  SKILL_DMG: 10,     // dmg = 10 × N
  FIST_MS: 300,      // nắm tay ổn định
  FINGER_MS: 150,    // giơ ngón ổn định
  AR_DEFAULT: 640 / 480,
  WASM: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
  MODEL: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
};

const NAMES = ["ĐỘI XANH", "ĐỘI ĐỎ"];
const PHASE_LABEL = {
  char: "CHỌN TƯỚNG", math: "GIẢI TOÁN", skill: "CHỌN KỸ NĂNG", attack: "MÚA TAY",
  defend: "PHÒNG THỦ", finish1: "GIƠ 10 NGÓN", finish2: "KỸ NĂNG KẾT THÚC", result: "KẾT THÚC",
};
const TIMED = ["char", "math", "skill", "attack", "defend", "finish1", "finish2"];

const $ = (s) => document.querySelector(s);
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
let AR = CFG.AR_DEFAULT; // tỉ lệ khung hình để khoảng cách không bị méo
const dist = (a, b) => Math.hypot((a.x - b.x) * AR, a.y - b.y);

// ---------- Trạng thái ----------
const G = {
  phase: "idle", t: 0, round: 1, finisher: false, paused: false,
  hp: [100, 100], en: [0, 0], combo: [0, 0], char: [1, 1],
  q: [null, null], defQ: null, charTurn: 1,
  bought: [null, null], buyT: [0, 0],
  queue: [], cur: null, winner: -1,
};

// Khóa cử chỉ: ready = đã nắm tay (chờ giơ ngón); pending = ngón đang chọn (chọn kỹ năng/tướng)
const lk = [0, 1].map(() => ({ ready: false, pending: null }));
// Bộ ổn định tín hiệu: [đội xanh, đội đỏ, tổng ngón (finisher), ngón lớn nhất (finisher)]
const trk = [0, 1, 2, 3].map(() => ({ v: undefined, since: 0, fired: false }));

const msgs = ["", ""], msgUntil = [0, 0];
const fx = ["", ""], fxUntil = [0, 0];
let bannerText = "", bannerUntil = 0;

// Phím test khi không có camera: 0–5 = đội xanh, Numpad 0–5 = đội đỏ, Backspace = bỏ tay
const simCnt = [null, null];

let camOn = false;
const video = $("#cam");
let hl = null, lastT = -1, lastRes = null;

// ---------- Tiện ích ----------
function flash(p, text, ms = 1800) { msgs[p] = text; msgUntil[p] = performance.now() + ms; }
function fxFlash(p, text, ms = 900) { fx[p] = text; fxUntil[p] = performance.now() + ms; }
function banner(t, ms = 1800) { bannerText = t; bannerUntil = performance.now() + ms; }

function showOverlay(title, btn, note = "") {
  $("#ov-title").textContent = title;
  $("#btn").textContent = btn;
  $("#btn").disabled = false;
  $("#note").textContent = note;
  $("#overlay").classList.remove("hidden");
}
function hideOverlay() { $("#overlay").classList.add("hidden"); }

// Ổn định tín hiệu: trả về giá trị đúng 1 lần khi giữ đủ thời gian
function stable(i, v, now) {
  const t = trk[i];
  if (v !== t.v) { t.v = v; t.since = now; t.fired = false; return undefined; }
  if (t.fired || v === null || v === undefined) return undefined;
  const need = v === 0 ? CFG.FIST_MS : CFG.FINGER_MS;
  if (now - t.since < need) return undefined;
  t.fired = true;
  return v;
}

// Khóa cử chỉ cho đáp án / kỹ năng: nắm tay -> giơ 1 số -> phải nắm tay lại mới được đáp tiếp
function answerInput(p, v) {
  const L = lk[p];
  if (v === undefined) return null;
  if (v === 0) { L.ready = true; return null; }
  if (!L.ready) { flash(p, "Nắm tay trước khi trả lời"); return null; }
  L.ready = false;
  return v;
}

// Khóa cử chỉ cho chọn tướng / chọn kỹ năng: nắm tay -> giơ ngón (đổi tự do) -> nắm tay = xác nhận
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

// Đếm ngón tay từ 21 điểm landmark (ngón tay + ngón cái)
function countFingers(lm) {
  let n = 0;
  for (const [pip, tip] of [[6, 8], [10, 12], [14, 16], [18, 20]]) {
    if (dist(lm[0], lm[tip]) > 1.12 * dist(lm[0], lm[pip])) n++;
  }
  const palm = dist(lm[0], lm[9]);
  if (dist(lm[4], lm[5]) > 0.7 * palm && dist(lm[4], lm[17]) > 1.1 * dist(lm[3], lm[17])) n++;
  return n;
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
  // Khó: (a op b) op c, số < 1000, kết quả 1–5, chia hết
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

// Câu hỏi phòng thủ: số lớn (> 10000), đáp án 1–5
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
}

function begin() {
  hideOverlay();
  G.hp = [100, 100]; G.en = [0, 0]; G.combo = [0, 0];
  G.round = 1; G.queue = []; G.cur = null; G.winner = -1;
  G.bought = [null, null]; G.finisher = false;
  document.body.classList.remove("finisher");
  G.charTurn = 1;
  enter("char", CFG.T_CHAR);
}

function nextChar() {
  if (G.charTurn === 1) { G.charTurn = 0; enter("char", CFG.T_CHAR); }
  else startMath();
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
  if (G.combo[p] % 10 === 0 && G.hp[p] < CFG.HP_MAX) G.hp[p] = Math.min(CFG.HP_MAX, G.hp[p] + 1);
  flash(p, `Đúng! +${gain} EN`);
  G.q[p] = genQ(G.en[p]);
}

function wrong(p) {
  G.en[p] = Math.max(0, G.en[p] - 1);
  G.combo[p] = 0;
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
    flash(p, "INSUFFICIENT ENERGY", 2200);
    lk[p].ready = false; lk[p].pending = null; // có thể chọn lại khi còn thời gian
    return;
  }
  G.en[p] -= cost;
  G.bought[p] = n;
  G.buyT[p] = now;
  flash(p, `Đã mua kỹ năng ${n} (−${cost} EN)`, 2500);
}

// Thứ tự tấn công theo thời điểm xác nhận; cùng thời điểm thì ngẫu nhiên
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
    flash(d, "Chặn thành công! Không mất HP", 2200);
  } else {
    const dmg = G.cur.n * CFG.SKILL_DMG;
    G.hp[d] = Math.max(0, G.hp[d] - dmg);
    flash(d, `Trúng đòn! −${dmg} HP`, 2200);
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
  showOverlay(`${NAMES[G.winner]} CHIẾN THẮNG!`, "Chơi lại");
}

function setHands(n) {
  try { Promise.resolve(hl && hl.setOptions({ numHands: n })).catch(() => {}); } catch (e) { /* bỏ qua */ }
}

// ---------- Xử lý theo phase ----------
function handle(now, inp) {
  const c = inp.cnt;
  switch (G.phase) {
    case "char": {
      const p = G.charTurn;
      const n = selectInput(p, stable(p, c[p], now));
      if (n !== null) { G.char[p] = n; nextChar(); }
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
      if (v !== undefined && v > 0) fxFlash(a, `Đòn ${v}!`);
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
      if (a !== null) fxFlash(w, `Kỹ năng ${a}!`, 1200);
      break;
    }
  }
}

function onTimeout() {
  switch (G.phase) {
    case "char": nextChar(); break;
    case "math": startSkill(); break;
    case "skill": buildQueue(); nextAttack(); break;
    case "attack": startDefend(); break;
    case "defend": resolveDefend(false); break;
    default: enterResult(); // finish1, finish2
  }
}

function step(now, dt, inp) {
  if (TIMED.includes(G.phase)) G.t -= dt;
  handle(now, inp);
  if (TIMED.includes(G.phase) && G.t <= 0) onTimeout();
}

// ---------- Đọc đầu vào ----------
function readInput(now) {
  const o = { cnt: [null, null], warn: ["", ""], total: null, max: null, outside: false };

  if (!camOn) {
    o.cnt = [simCnt[0], simCnt[1]];
    const vals = o.cnt.filter((x) => x !== null);
    if (vals.length) { o.total = vals.reduce((s, x) => s + x, 0); o.max = Math.max(...vals); }
    return o;
  }

  if (video.currentTime !== lastT) {
    lastT = video.currentTime;
    try { lastRes = hl.detectForVideo(video, now); } catch (e) { lastRes = null; }
  }

  const hands = (lastRes && lastRes.landmarks ? lastRes.landmarks : []).map((lm) => ({
    cx: 1 - lm[9].x, // tọa độ trên màn hình (đã lật gương)
    palm: dist(lm[0], lm[9]),
    n: countFingers(lm),
  }));

  if (hands.length) {
    o.total = hands.reduce((s, h) => s + h.n, 0);
    o.max = Math.max(...hands.map((h) => h.n));
  }
  if (G.finisher) return o; // finisher: không chia vùng, divider ẩn

  const zones = [[], []];
  for (const h of hands) {
    if (Math.abs(h.cx - 0.5) < 0.03) { o.outside = true; continue; } // tay đè lên vạch chia
    zones[h.cx < 0.5 ? 0 : 1].push(h);
  }
  for (let p = 0; p < 2; p++) {
    const z = zones[p];
    if (!z.length) continue;
    const h = z.reduce((a, b) => (b.palm > a.palm ? b : a)); // hai tay cùng vùng: dùng tay lớn hơn
    o.cnt[p] = h.n;
    if (z.length > 1) o.warn[p] = "Hai tay cùng khu vực – đang dùng tay lớn hơn";
  }
  return o;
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
    <div class="q"></div>
    <div class="msg"></div>
    <div class="warn"></div>`;
  return {
    char: z.querySelector(".char"),
    hp: z.querySelector(".hp .fill"), hpl: z.querySelector(".hp .lbl"),
    en: z.querySelector(".en .fill"), enl: z.querySelector(".en .lbl"),
    combo: z.querySelector(".combo"), cnt: z.querySelector(".cnt"),
    q: z.querySelector(".q"), msg: z.querySelector(".msg"), warn: z.querySelector(".warn"),
  };
});

function zoneText(p) {
  const ph = G.phase;
  if (ph === "char") {
    return G.charTurn === p
      ? `Giơ 1–5 ngón để chọn tướng · đang chọn: ${lk[p].pending ?? "–"} · nắm tay để xác nhận`
      : "";
  }
  if (ph === "math") return G.q[p] ? `${G.q[p].text}` : "";
  if (ph === "skill") {
    return G.bought[p] !== null
      ? `Đã mua kỹ năng ${G.bought[p]}`
      : `Kỹ năng 1–5 (100×N EN) · đang chọn: ${lk[p].pending ?? "–"} · nắm tay để xác nhận`;
  }
  if (ph === "attack") return G.cur.atk === p ? `Múa tay! Kỹ năng ${G.cur.n}` : "Đối thủ đang múa tay...";
  if (ph === "defend") return G.cur.def === p ? `${G.defQ.text}   (nắm tay rồi giơ đáp án 1–5)` : "Đối thủ đang phòng thủ...";
  if (ph === "finish1") return G.winner === p ? "Giơ đủ 10 ngón (cả hai tay)" : "";
  if (ph === "finish2") return G.winner === p ? "Kỹ năng 1–5 (nắm tay trước, không tốn EN)" : "";
  if (ph === "result") return G.winner === p ? "CHIẾN THẮNG" : "";
  return "";
}

function render(inp, now) {
  $("#phase").textContent = PHASE_LABEL[G.phase] || "";
  $("#timer").textContent = TIMED.includes(G.phase) ? Math.ceil(Math.max(0, G.t)) : "";
  $("#round").textContent = `Vòng ${G.round}`;
  $("#banner").textContent = G.paused ? "TẠM DỪNG" : now < bannerUntil ? bannerText : "";

  for (let p = 0; p < 2; p++) {
    const r = R[p];
    r.char.textContent = `Tướng ${G.char[p]}`;
    r.hp.style.width = `${(G.hp[p] / CFG.HP_MAX) * 100}%`;
    r.hpl.textContent = `HP ${G.hp[p]}/${CFG.HP_MAX}`;
    r.en.style.width = `${(G.en[p] / CFG.EN_MAX) * 100}%`;
    r.enl.textContent = `EN ${G.en[p]}/${CFG.EN_MAX}`;
    r.combo.textContent = `Combo ${G.combo[p]}`;
    r.cnt.textContent = inp.cnt[p] === null ? "Không thấy tay" : `Ngón: ${inp.cnt[p]}`;
    r.q.textContent = zoneText(p);
    const t = now < fxUntil[p] ? fx[p] : now < msgUntil[p] ? msgs[p] : "";
    r.msg.textContent = t;
    r.warn.textContent = inp.warn[p] || (inp.outside ? "Tay ngoài khu vực (bỏ qua)" : "");
  }
}

// ---------- Camera & model ----------
async function initCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: 640, height: 480 }, audio: false,
  });
  video.srcObject = stream;
  await video.play();
  AR = video.videoWidth / video.videoHeight || CFG.AR_DEFAULT;

  stream.getVideoTracks()[0].addEventListener("ended", () => {
    camOn = false;
    video.classList.remove("on");
    banner("Mất camera – chuyển sang phím test", 3000);
  });

  const fs = await FilesetResolver.forVisionTasks(CFG.WASM);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: CFG.MODEL, delegate },
    runningMode: "VIDEO",
    numHands: 2,
  });
  try {
    hl = await HandLandmarker.createFromOptions(fs, opts("GPU"));
  } catch (e) {
    hl = await HandLandmarker.createFromOptions(fs, opts("CPU"));
  }
  camOn = true;
  video.classList.add("on");
}

// ---------- Khởi động ----------
let started = false;
$("#btn").addEventListener("click", async () => {
  if (started) { begin(); return; }
  started = true;
  const btn = $("#btn");
  btn.disabled = true;
  btn.textContent = "Đang mở camera...";
  try {
    await initCamera();
    $("#note").textContent = "";
  } catch (e) {
    $("#note").textContent =
      `Không dùng được camera (${e.name || e.message}). Chế độ test: phím 0–5 = đội xanh, ` +
      `Numpad 0–5 = đội đỏ, Backspace = bỏ tay.`;
  }
  begin();
});

addEventListener("keydown", (e) => {
  const m = /^(Digit|Numpad)([0-5])$/.exec(e.code);
  if (m) simCnt[m[1] === "Digit" ? 0 : 1] = Number(m[2]);
  else if (e.code === "Backspace") { simCnt[0] = null; simCnt[1] = null; }
});

document.addEventListener("visibilitychange", () => { G.paused = document.hidden; });

let prev = performance.now();
function frame(now) {
  const dt = Math.min((now - prev) / 1000, 0.1); // clamp để không nhảy đồng hồ khi đổi tab
  prev = now;
  const inp = readInput(now);
  if (!G.paused && G.phase !== "idle" && G.phase !== "result") step(now, dt, inp);
  render(inp, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
