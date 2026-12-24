// SPDX-License-Identifier: MIT
// dsh-interview-prompter 面试 AI 提词器（DSH 插件）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const name = "interview-prompter";
export const inject = ["webServer"];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_BASE = "/api/dsh-interview-prompter";
const TOKEN_HEADER = "x-dsh-interview-prompter-token";
const API_TOKEN = crypto.randomBytes(32).toString("hex");
const MAX_BODY = 1024 * 1024;

const DATA_DIR = path.join(os.homedir(), ".dsh", "plugins-data", "interview-prompter");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const BIN_AUDIO = path.join(__dirname, "sidecar", "bin", "AudioCapture.exe");
const BIN_OVERLAY = path.join(__dirname, "sidecar", "bin", "Overlay.exe");

const SR = 16000, FRAME = 320;
const SPEECH_RMS = 0.012;
const SILENCE_MS = 500, MIN_SPEECH_MS = 250, MAX_SEG_MS = 15000, PREROLL = 15;
const PARTIAL_EVERY_MS = 700;

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}
function originHost(s) { if (!s) return ""; try { const u = new URL(s); return u.host; } catch { return ""; } }
function requestHost(req) { const h = (req.headers && (req.headers.host || "")) || ""; return String(h).toLowerCase(); }
function tokenOk(req) { const h = req.headers && req.headers[TOKEN_HEADER]; if (Array.isArray(h)) return h.includes(API_TOKEN); return h === API_TOKEN; }
function guard(req, res, methods, needToken) {
  if (!methods.includes(req.method)) { sendJson(res, 405, { ok: false, error: "method not allowed" }); return false; }
  const origin = req.headers && req.headers.origin;
  if (origin === "null") { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; }
  if (origin && originHost(origin) !== requestHost(req)) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; }
  if (!origin) { const referer = req.headers && req.headers.referer; const hh = originHost(referer); if (hh && hh !== requestHost(req)) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; } }
  if (needToken && !tokenOk(req)) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; }
  return true;
}
function readBody(req, res, limit, onDone) {
  let body = "", finished = false, tooBig = false;
  req.on("data", (c) => { if (tooBig) return; body += c; if (body.length > limit) { tooBig = true; sendJson(res, 413, { ok: false, error: "too large" }); try { req.destroy(); } catch {} } });
  req.on("end", () => { if (finished || tooBig) return; finished = true; onDone(body); });
  req.on("error", () => { if (finished) return; finished = true; sendJson(res, 400, { ok: false, error: "bad request" }); });
}
const DEFAULT_SOURCES = () => [
  { id: "tencent-datacomm", name: "腾讯云·50道数通高频题", url: "https://cloud.tencent.com.cn/developer/article/2608366", enabled: true },
  { id: "aliyun-opsnet", name: "阿里云·运维网络故障排查", url: "https://developer.aliyun.com/article/1549270", enabled: true },
];
const DEFAULT_HOTKEYS = () => ({ toggle: "Alt+Q", next: "Alt+W", manual: "Alt+E", listen: "Alt+R", hide: "Alt+S", qprev: "Alt+Z", qnext: "Alt+X" });
const DEFAULT_STATE = () => ({ resume: "", jd: "", report: [], qa: [], sources: DEFAULT_SOURCES(), style: { fontSize: 13, color: "#f0f0f5", speed: 2 }, hotkeys: DEFAULT_HOTKEYS(), corrections: [], win: null });
function loadState() { try { const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); const b = Object.assign(DEFAULT_STATE(), s); if (!Array.isArray(b.sources)) b.sources = DEFAULT_SOURCES(); if (!b.style) b.style = { fontSize: 13, color: "#f0f0f5", speed: 2 }; if (!b.style.speed) b.style.speed = 2; if (!b.hotkeys) b.hotkeys = DEFAULT_HOTKEYS(); if (!Array.isArray(b.corrections)) b.corrections = []; return b; } catch { return DEFAULT_STATE(); } }
function saveState(s) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), "utf8"); }

function makeWav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function bigrams(s) {
  const t = String(s || "").replace(/[\s，。！？、,.!?:：；;"'()（）【】\[\]]/g, "");
  const set = new Set();
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2));
  return set;
}
function sim(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
function scoreQa(text, item) {
  let s = sim(text, item.q);
  if (Array.isArray(item.kws)) for (const k of item.kws) if (k && text.includes(k)) s += 0.25;
  return s;
}
function bestMatch(text, qa) {
  let best = null;
  for (const item of qa || []) { const s = scoreQa(text, item); if (!best || s > best.score) best = { item, score: s }; }
  return best;
}

function htmlToLines(html) {
  return String(html).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|li|h\d|tr|br)\s*>/gi, "\n").replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split("\n").map((s) => s.trim()).filter((s) => s.length > 1);
}
function parseQaFromHtml(html) {
  const lines = htmlToLines(html);
  const qRe = /^\d{1,3}[、.．]\s*(.+)$/;
  const out = [];
  let cur = null;
  for (const ln of lines) {
    const m = ln.match(qRe);
    const cand = m ? m[1].trim() : "";
    const isQ = m && cand.length >= 5 && cand.length <= 90 && /[?？]\s*$/.test(cand);
    if (isQ) { if (cur && cur.a.length) out.push(cur); cur = { q: cand, a: [] }; continue; }
    if (cur) cur.a.push(ln);
  }
  if (cur && cur.a.length) out.push(cur);
  const seen = new Set();
  return out.map((x) => ({ q: x.q.replace(/\s+/g, " "), a: x.a.join("\n").trim().slice(0, 1200) }))
    .filter((x) => { if (!x.a || seen.has(x.q)) return false; seen.add(x.q); return true; });
}

export function apply(ctx) {
  let state = loadState();
  const rt = { running: false, listening: false, audioProc: null, overlayProc: null, overlaySock: null, overlayBuf: "",
    pcmRem: Buffer.alloc(0), seg: Buffer.alloc(0), preroll: [], speaking: false, silenceMs: 0, segMs: 0,
    lastPartialAt: 0, sttBusy: false, current: null, lastText: "", log: [], lastKbRaw: "" };
  rt.cloud = []; rt.cloudStats = [];
  rt.history = []; rt.hidx = -1;
  rt.hotkeyStatus = {};
  const log = (m) => { rt.log.push(new Date().toLocaleTimeString() + " " + m); if (rt.log.length > 200) rt.log.shift(); };

  async function askLLM(system, user, maxTokens, reasoningEffort, onDelta) {
    maxTokens = maxTokens || 1200;
    const effort = reasoningEffort || "off";
    const llm = ctx.get ? ctx.get("llm") : ctx.llm;
    if (!llm) throw new Error("llm 服务不可用");
    let sel = null;
    try { const dm = ctx.get ? ctx.get("agentDefaultModel") : ctx.agentDefaultModel; sel = dm && dm.currentSelection ? dm.currentSelection() : null; } catch {}
    if (!sel || !sel.provider || !sel.model) throw new Error("没有可用的默认模型");
    let out = "";
    for await (const chunk of llm.stream({ provider: sel.provider, model: sel.model, reasoningEffort: effort, system, messages: [{ id: "ip-" + Date.now(), role: "user", content: [{ type: "text", text: user }], source: { kind: "dsh-interview-prompter" } }], maxTokens })) {
      if (chunk.type === "text-delta") { out += chunk.text; if (onDelta) { try { onDelta(out); } catch (e) {} } }
      else if (chunk.type === "finish" && chunk.reason && (chunk.reason.kind === "error" || chunk.reason.kind === "aborted")) throw new Error("模型调用失败：" + JSON.stringify(chunk.reason).slice(0, 200));
    }
    return out;
  }

  function applyStyle() {
    const sz = Number((state.style || {}).fontSize) || 13;
    const col = (state.style || {}).color || "#f0f0f5";
    overlaySend("SIZE " + sz);
    overlaySend("COLOR " + col);
    overlaySend("SPEED " + (Number((state.style || {}).speed) || 2));
  }
  function applyHotkeys() {
    const hk = state.hotkeys || {};
    const ids = { toggle: 1, next: 2, manual: 3, listen: 4, hide: 5, qprev: 6, qnext: 7 };
    for (const k of Object.keys(ids)) { const v = String(hk[k] || "").trim(); overlaySend("KEY " + ids[k] + " " + (v || "none")); }
  }
  function overlaySend(line) { if (!rt.overlaySock) return false; try { rt.overlaySock.write(line + "\n"); return true; } catch { return false; } }
  function showText(t) { overlaySend("SHOW " + Buffer.from(String(t), "utf8").toString("base64")); }
  function showAnswer(cur, prefix) {
    if (!cur || !cur.answers || !cur.answers.length) return;
    const a = cur.answers[cur.index % cur.answers.length];
    showText((prefix || "") + a);
  }

  function startOverlay() {
    if (rt.overlayProc) return;
    if (!fs.existsSync(BIN_OVERLAY)) { log("缺少 Overlay.exe"); return; }
    const p = spawn(BIN_OVERLAY, [], { stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
    rt.overlayProc = p;
    let errbuf = "";
    p.stderr.on("data", (d) => {
      errbuf += d.toString();
      const rehk = /overlay: hotkey (\d+) = (.*?) -> (True|False)/g;
      let hkm;
      while ((hkm = rehk.exec(errbuf)) !== null) { rt.hotkeyStatus[hkm[1]] = hkm[3] === "True"; }
      const m = errbuf.match(/overlay: listening (\d+)/);
      if (m && !rt.overlaySock) {
        const port = Number(m[1]);
        const sock = net.connect(port, "127.0.0.1");
        rt.overlaySock = sock;
        sock.on("data", (dd) => { rt.overlayBuf += dd.toString(); let i; while ((i = rt.overlayBuf.indexOf("\n")) >= 0) { const line = rt.overlayBuf.slice(0, i).trim(); rt.overlayBuf = rt.overlayBuf.slice(i + 1); if (line) onOverlayLine(line); } });
        sock.on("error", (e) => { log("浮窗连接异常: " + String(e.message || e).slice(0, 60)); });
        sock.on("close", () => { rt.overlaySock = null; });
        log("浮窗已连接");
        applyStyle();
        applyHotkeys();
        if (state.win && state.win.w && state.win.h) overlaySend("BOUNDS " + state.win.x + " " + state.win.y + " " + state.win.w + " " + state.win.h);
      }
    });
    p.on("exit", () => { rt.overlayProc = null; rt.overlaySock = null; });
  }
  function stopOverlay() { try { rt.overlaySock && rt.overlaySock.end(); } catch {} try { rt.overlayProc && rt.overlayProc.kill(); } catch {} rt.overlaySock = null; rt.overlayProc = null; }

  function onOverlayLine(line) {
    if (line === "HOTKEY next") { if (rt.current && rt.current.answers.length) { rt.current.index = (rt.current.index + 1) % rt.current.answers.length; showAnswer(rt.current, "【" + (rt.current.index + 1) + "/" + rt.current.answers.length + "】"); } return; }
    if (line === "HOTKEY listen") { toggleListening(); return; }
    if (line === "HOTKEY qprev") { showPage(-1); return; }
    if (line === "HOTKEY qnext") { showPage(1); return; }
    if (line.startsWith("BOUNDS ")) { const a = line.slice(7).trim().split(" ").map(Number); if (a.length >= 4 && a.every((v) => Number.isFinite(v))) { state.win = { x: Math.round(a[0]), y: Math.round(a[1]), w: Math.round(a[2]), h: Math.round(a[3]) }; saveState(state); } return; }
    if (line.startsWith("FONTSIZE ")) { const n2 = Number(line.slice(9)); if (Number.isFinite(n2) && n2 >= 8 && n2 <= 48) { state.style.fontSize = Math.round(n2); saveState(state); log("字号 → " + state.style.fontSize); } return; }
    if (line.startsWith("MANUAL ")) { try { const q = Buffer.from(line.slice(7), "base64").toString("utf8").trim(); if (q) answerFor(q, { final: true, manual: true }); } catch {} return; }
  }

  function toggleListening() { rt.listening = !rt.listening; log("监听：" + (rt.listening ? "开" : "关")); if (!rt.listening) { rt.seg = Buffer.alloc(0); rt.speaking = false; } }

  async function transcribe(pcm) {
    const stt = ctx.get ? ctx.get("speechToText") : ctx.speechToText;
    if (!stt) throw new Error("speechToText 服务不可用");
    const wav = makeWav(pcm);
    const spec = stt.resolve({ audio: wav, language: "zh" });
    const out = await stt.transcribe(spec, AbortSignal.timeout(30000));
    return String((out && out.text) || "").trim();
  }

  const apiCache = new Map();
  async function queryApiSource(src, q) {
    const key = src.id + "|" + q;
    if (apiCache.has(key)) return apiCache.get(key);
    try {
      const params = { title: q };
      if (src.token) params.token = src.token;
      let res;
      if (String(src.method || "GET").toUpperCase() === "POST") {
        res = await fetch(src.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(8000) });
      } else {
        const u = new URL(src.url);
        for (const k of Object.keys(params)) u.searchParams.set(k, params[k]);
        res = await fetch(u.toString(), { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
      }
      const j = await res.json();
      if (!j || j.code === 0) { apiCache.set(key, null); return null; }
      const d = j.data || {};
      const raw = d.answer !== undefined && d.answer !== null ? d.answer : d.ans;
      const out = raw ? String(raw).trim() : "";
      if (!out || /非常抱歉|没有该题|搜不到答案|暂无答案|未找到答案/.test(out)) { apiCache.set(key, null); return null; }
      apiCache.set(key, out);
      if (apiCache.size > 300) apiCache.clear();
      return out;
    } catch (e) { log("API题库出错 " + (src.name || "") + ": " + String(e.message || e).slice(0, 60)); return null; }
  }

  async function refreshCloud() {
    const list = (state.sources || []).filter((s) => s && s.enabled !== false && s.url && s.type !== "api");
    const all = [], stats = [];
    for (const s of list) {
      try {
        const r = await fetch(s.url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(25000) });
        const html = await r.text();
        const items = parseQaFromHtml(html).map((x) => ({ q: x.q, a: x.a, src: s.name }));
        all.push(...items);
        stats.push({ name: s.name, ok: true, n: items.length });
        log("云端题库 " + s.name + " → " + items.length + " 题");
      } catch (e) {
        stats.push({ name: s.name, ok: false, n: 0, error: String(e.message || e).slice(0, 80) });
        log("云端题库失败 " + s.name + ": " + String(e.message || e).slice(0, 80));
      }
    }
    rt.cloud = all; rt.cloudStats = stats;
    return stats;
  }
  function bestCloudMatch(text) {
    let best = null;
    for (const item of rt.cloud || []) { const s = sim(text, item.q); if (s > 0.25 && (!best || s > best.score)) best = { item, score: s }; }
    return best;
  }

  function commitAnswer(q, answers, tag, source) {
    const hist = rt.history;
    let found = -1;
    for (let i = hist.length - 1; i >= 0; i--) { if (sim(q, hist[i].question) >= 0.75) { found = i; break; } }
    let cur;
    if (found >= 0) {
      cur = hist[found];
      cur.question = q; cur.answers = answers; cur.tag = tag; cur.source = source; cur.index = 0;
      rt.hidx = found;
      log("复用历史第 " + (found + 1) + " 页");
    } else {
      cur = { question: q, answers: answers, index: 0, tag: tag, source: source };
      hist.push(cur);
      if (hist.length > 60) hist.shift();
      rt.hidx = hist.length - 1;
    }
    rt.current = cur;
    showAnswer(cur, "");
    overlaySend("PAGE " + (rt.hidx + 1) + "/" + hist.length);
    return cur;
  }
  function previewAnswer(q, answers, tag, source) {
    rt.current = { question: q, answers: answers, index: 0, tag: tag, source: source };
    showAnswer(rt.current, "");
  }
  function showPage(delta) {
    if (!rt.history || !rt.history.length) return;
    rt.hidx = Math.max(0, Math.min(rt.history.length - 1, rt.hidx + delta));
    rt.current = rt.history[rt.hidx];
    showAnswer(rt.current, "");
    overlaySend("PAGE " + (rt.hidx + 1) + "/" + rt.history.length);
    log("翻页 " + (rt.hidx + 1) + "/" + rt.history.length + " " + String(rt.current.question).slice(0, 20));
  }
  function splitQuestions(text) {
    const s = String(text || "").trim();
    if (!s) return [];
    const parts = s.split(/(?<=[?？])/).map((x) => x.trim()).filter((x) => x.replace(/[\s?？,，.。!！]/g, "").length >= 3);
    return parts.length > 1 ? parts : [s];
  }

  function correctText(s) {
    let out = String(s || "");
    for (const c of (state.corrections || [])) { if (c && c.from) out = out.split(c.from).join(c.to || ""); }
    return out;
  }
  function meaningful(q) {
    const s = String(q || "").replace(/[\s，。！？、,.!?：:；;"'()（）【】\[\]]/g, "");
    if (s.length < 4) return false;
    if (/[?？]/.test(q)) return true;
    return /(什么|怎么|为什么|哪|几|吗|呢|如何|介绍|说说|讲讲|谈谈|多少|是否|能不能|可不可以|觉得|看法|区别|作用|原理|流程|步骤|优点|缺点|规划|做过|经历|了解|熟悉|擅长|评价|选择|应聘|怎么办)/.test(q);
  }
  async function answerFor(text, opts) {
    const q = correctText(String(text || "").trim()).trim();
    if (!q) return;
    const isFinal = !opts || opts.final !== false;
    if (isFinal && !(opts && opts.manual) && !meaningful(q)) { log("忽略短句: " + q.slice(0, 24)); return; }
    const put = (answers, tag, source) => { if (isFinal) commitAnswer(q, answers, tag, source); else previewAnswer(q, answers, tag, source); };

    const m = bestMatch(q, state.qa);
    const ls = m ? m.score : 0;
    if (m && ls >= 0.5) {
      put(m.item.answers || [], m.item.tag || "", "kb");
      log("命中题库 " + String(m.item.q || "").slice(0, 20) + " score=" + ls.toFixed(2));
      return;
    }
    const apis = (state.sources || []).filter((s) => s && s.enabled !== false && s.type === "api" && s.url);
    for (const src of apis) {
      const ans = await queryApiSource(src, q);
      if (ans) {
        put([ans.slice(0, 400)], "API题库", "api");
        log("API题库命中 " + (src.name || "") + " | " + q.slice(0, 20));
        return;
      }
    }
    const cm = bestCloudMatch(q);
    const cs = cm ? cm.score : 0;
    if (cm && cs >= 0.3 && cs >= ls) {
      put([String(cm.item.a || "").slice(0, 400)], "云端", "cloud");
      log("云端命中 " + String(cm.item.q).slice(0, 24) + " score=" + cs.toFixed(2));
      return;
    }
    if (m && ls >= 0.3) {
      put(m.item.answers || [], m.item.tag || "", "kb");
      log("命中题库 " + String(m.item.q || "").slice(0, 20) + " score=" + ls.toFixed(2));
      return;
    }
    if (!isFinal) return;
    let liveCur = null;
    const applyLive = (text) => {
      if (!text || !text.trim()) return;
      if (!liveCur) { liveCur = commitAnswer(q, [text], "超纲", "live"); log("超纲首字已到，开始显示"); }
      else if (rt.current === liveCur) { liveCur.answers = [text]; showAnswer(liveCur, ""); }
    };
    try {
      const sys = "你是面试者的实时提词器。根据问题给出一个简洁、口语化的回答，1~3句，像真人说话，不要分点，不要念标题。";
      const ans = await askLLM(sys, q + "\n（简历摘录：" + String(state.resume || "").slice(0, 1500) + "）", 300, "off", applyLive);
      if (ans && ans.trim()) applyLive(ans.trim());
    } catch (e) { log("生成失败:" + e.message); }
  }

  function onFrame(frame, rms) {
    if (!rt.listening) return;
    const isSpeech = rms > SPEECH_RMS;
    if (!isSpeech && !rt.speaking) { rt.preroll.push(frame); if (rt.preroll.length > PREROLL) rt.preroll.shift(); return; }
    if (isSpeech && !rt.speaking) {
      rt.speaking = true; rt.segMs = 0; rt.silenceMs = 0;
      log("检测到说话");
      rt.seg = Buffer.concat(rt.preroll); rt.preroll = [];
      rt.seg = Buffer.concat([rt.seg, frame]); rt.segMs += FRAME / SR * 1000; return;
    }
    if (rt.speaking) {
      rt.seg = Buffer.concat([rt.seg, frame]); rt.segMs += FRAME / SR * 1000;
      if (isSpeech) rt.silenceMs = 0; else rt.silenceMs += FRAME / SR * 1000;
      if (rt.segMs - rt.lastPartialAt > PARTIAL_EVERY_MS && !rt.sttBusy && rt.seg.length > SR * 2 * 0.5) {
        rt.lastPartialAt = rt.segMs; rt.sttBusy = true;
        const snapshot = rt.seg;
        transcribe(snapshot).then((t) => { if (t && t !== rt.lastText) { rt.lastText = t; answerFor(t, { final: false }); } }).catch(() => {}).finally(() => { rt.sttBusy = false; });
      }
      if (rt.silenceMs > SILENCE_MS || rt.segMs > MAX_SEG_MS) {
        const snapshot = rt.seg;
        rt.speaking = false; rt.seg = Buffer.alloc(0); rt.silenceMs = 0; rt.segMs = 0; rt.lastPartialAt = 0;
        if (snapshot.length >= SR * 2 * MIN_SPEECH_MS / 1000) {
          log("说话结束，开始识别 " + Math.round(snapshot.length / 32000) + "s");
          transcribe(snapshot).then((t) => {
            log("识别结果: " + String(t).slice(0, 50));
            if (!t) return;
            rt.lastText = t;
            const parts = splitQuestions(t);
            if (parts.length > 1) { log("拆成 " + parts.length + " 个问题"); (async () => { for (const pp of parts) { await answerFor(pp, { final: true }); } })(); }
            else answerFor(t, { final: true });
          }).catch((e) => log("识别失败:" + e.message));
        }
      }
    }
  }

  function startAudio() {
    if (rt.audioProc) return;
    if (!fs.existsSync(BIN_AUDIO)) { log("缺少 AudioCapture.exe"); throw new Error("缺少 sidecar/bin/AudioCapture.exe"); }
    const p = spawn(BIN_AUDIO, [], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    rt.audioProc = p;
    p.stderr.on("data", (d) => log("audio: " + d.toString().trim().slice(0, 200)));
    p.stdout.on("data", (chunk) => {
      rt.pcmRem = Buffer.concat([rt.pcmRem, chunk]);
      const fb = FRAME * 2;
      while (rt.pcmRem.length >= fb) {
        const frame = rt.pcmRem.subarray(0, fb); rt.pcmRem = rt.pcmRem.subarray(fb);
        let sum = 0; for (let i = 0; i < fb; i += 2) { const s = frame.readInt16LE(i); sum += s * s; }
        onFrame(Buffer.from(frame), Math.sqrt(sum / FRAME) / 32768);
      }
    });
    p.on("exit", () => { rt.audioProc = null; });
    log("音频采集已启动");
  }
  function stopAudio() { try { rt.audioProc && rt.audioProc.kill(); } catch {} rt.audioProc = null; }

  async function generateKb() {
    const resume = state.resume || "", jd = state.jd || "";
    if (!resume.trim()) throw new Error("先填简历");
    const sys = "你是面试辅助知识库生成器。只输出 JSON，不要 markdown 代码围栏，不要解释。";
    const base = ["【简历】", resume.slice(0, 4000), "", "【目标岗位】", jd.slice(0, 1500)].join("\n");
    // 1) 能力报告（单独一次调用，避免和题库一起被截断）
    const rptUser = base + "\n\n任务：逐项列出这份简历能覆盖/不能覆盖的能力点。每项 level 只能取 能答/勉强/超纲，note 一句话（≤30字）。最多 15 项。\n只输出：{\"report\":[{\"skill\":\"..\",\"level\":\"..\",\"note\":\"..\"}]}";
    const rptRaw = await askLLM(sys, rptUser, 2000);
    rt.lastKbRaw = rptRaw;
    let report = [];
    try { const s0 = rptRaw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim(); const a = s0.indexOf("{"), b = s0.lastIndexOf("}"); const j0 = JSON.parse(s0.slice(a, b + 1)); report = Array.isArray(j0.report) ? j0.report : []; } catch (e) { log("report 解析失败: " + rptRaw.slice(0, 120)); }
    // 2) 题库分 8 批，每批 4 题，每批主题不同避免重复
    const themes = [
      "自我介绍与岗位动机：自我介绍、为什么应聘这个岗位、为什么选我们公司、你对这个岗位的理解",
      "Windows 系统常见故障：电脑蓝屏、开机慢/开不了机、系统卡顿、驱动缺失、软件报错怎么排查",
      "Windows 系统维护实操：重装系统步骤与分区、驱动安装、系统更新、远程桌面",
      "外设与硬件：打印机连不上/共享、扫描仪、投影仪/会议室音视频设备、键鼠显示器故障、内存硬盘故障判断",
      "电脑硬件与机房：电脑硬件组成、组装注意事项、机房巡检注意什么",
      "网络基础：TCP/IP、OSI、IP/子网掩码/网关/DNS、TCP 与 UDP 区别、DHCP、VLAN、查看网络配置的常用命令",
      "网络故障排查实战：ping 不通怎么排查、上不了网、IP 冲突、Wi-Fi 连不上、共享访问不了",
      "账号权限与安全：AD 域/加域/组策略、新人入职账号开通、离职账号注销与数据清理、补丁更新、终端安全软件",
      "资产台账与工单：IT 资产登记贴标盘点、硬件报修跟进、工单记录、故障闭环、FAQ 沉淀、ITIL 流程",
      "行为面试与情景题：沟通耐心与服务意识、用户投诉、多个故障同时来怎么排、排班加班、遇到不会的怎么办、反问面试官",
    ];
    let all = [];
    const askBatch = async (idx, n, maxTokens) => {
      const prev = all.length ? ("\n已生成的题目（绝对不要重复）：\n" + all.map((x) => x.q).join("\n")) : "";
      const qUser = base + prev + "\n\n任务：这是第 " + (idx + 1) + " 批 / 共 " + themes.length + " 批，主题：" + themes[idx] + "。生成 " + n + " 个该主题下、面试官最常问的高频通用问题（要真实面试现场常被问起的，不要只针对简历细节）。每个问题：kws 2~4 个关键词；answers 给 3 个版本：[0]详细版(2~3句) [1]简短版(1句) [2]口语版(1~2句自然口语)；tag 取 能答/勉强/超纲。\n只输出：{\"qa\":[{\"q\":\"..\",\"kws\":[\"..\"],\"tag\":\"..\",\"answers\":[\"..\",\"..\",\"..\"]}]}";
      const raw = await askLLM(sys, qUser, maxTokens);
      rt.lastKbRaw = raw;
      const s1 = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
      const a = s1.indexOf("{"), b = s1.lastIndexOf("}");
      if (a < 0 || b < 0) { log("第 " + (idx + 1) + " 批无 JSON"); return []; }
      try { const j1 = JSON.parse(s1.slice(a, b + 1)); return Array.isArray(j1.qa) ? j1.qa : []; } catch (e) { log("第 " + (idx + 1) + " 批 JSON 截断（len=" + raw.length + "）"); return []; }
    };
    for (let batch = 0; batch < themes.length; batch++) {
      let arr = [];
      try { arr = await askBatch(batch, 4, 2200); } catch (e) { log("第 " + (batch + 1) + " 批出错: " + String(e.message || e).slice(0, 80)); }
      if (!arr.length) {
        log("第 " + (batch + 1) + " 批重试（2 题）…");
        try { arr = await askBatch(batch, 2, 1500); } catch (e) { log("第 " + (batch + 1) + " 批重试出错"); }
      }
      if (arr.length) { all = all.concat(arr); log("第 " + (batch + 1) + " 批 OK: " + arr.length + " 题（" + themes[batch].slice(0, 12) + ")"); }
    }
    state.report = report;
    state.qa = all;
    saveState(state);
    return { report: report.length, qa: all.length };
  }
  function startSession() { startOverlay(); startAudio(); rt.running = true; rt.listening = true; log("会话开始（监听已自动打开）"); refreshCloud().catch(() => {}); }
  function stopSession() { stopAudio(); stopOverlay(); rt.running = false; rt.listening = false; rt.seg = Buffer.alloc(0); rt.speaking = false; log("会话结束"); }

  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/token", handler: (req, res) => { if (!guard(req, res, ["GET"], false)) return; sendJson(res, 200, { ok: true, token: API_TOKEN }); } }), "ip: token");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/state", handler: (req, res) => { if (!guard(req, res, ["GET"], true)) return; sendJson(res, 200, { ok: true, resume: state.resume, jd: state.jd, report: state.report, qa: state.qa, style: state.style, hotkeys: state.hotkeys, sources: state.sources, cloudCount: (rt.cloud || []).length, cloudStats: rt.cloudStats, running: rt.running, listening: rt.listening, log: rt.log.slice(-30), current: rt.current, history: (rt.history || []).map((h) => ({ q: h.question, a: ((h.answers || [])[h.index || 0] || "") })), hidx: rt.hidx, hotkeyStatus: rt.hotkeyStatus, corrections: state.corrections }); } }), "ip: state");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/input", handler: (req, res) => { if (!guard(req, res, ["POST"], true)) return; readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); if (typeof b.resume === "string") state.resume = b.resume; if (typeof b.jd === "string") state.jd = b.jd; saveState(state); sendJson(res, 200, { ok: true }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } }); } }), "ip: input");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/kbdebug", handler: (req, res) => { if (!guard(req, res, ["GET"], true)) return; sendJson(res, 200, { ok: true, raw: rt.lastKbRaw.slice(0, 2000), len: rt.lastKbRaw.length }); } }), "ip: kbdebug");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/kb", handler: async (req, res) => { if (!guard(req, res, ["POST"], true)) return; try { const r = await generateKb(); sendJson(res, 200, { ok: true, ...r }); } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); } } }), "ip: kb");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/start", handler: (req, res) => { if (!guard(req, res, ["POST"], true)) return; try { startSession(); sendJson(res, 200, { ok: true }); } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); } } }), "ip: start");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/stop", handler: (req, res) => { if (!guard(req, res, ["POST"], true)) return; stopSession(); sendJson(res, 200, { ok: true }); } }), "ip: stop");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/question", handler: (req, res) => { if (!guard(req, res, ["POST"], true)) return; readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); answerFor(String(b.q || ""), { final: true }); sendJson(res, 200, { ok: true }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } }); } }), "ip: question");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/listen", handler: (req, res) => { if (!guard(req, res, ["POST"], true)) return; toggleListening(); sendJson(res, 200, { ok: true, listening: rt.listening }); } }), "ip: listen");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/hotkeys", handler: (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}");
      const keys = ["toggle", "next", "manual", "listen", "hide", "qprev", "qnext"];
      for (const k of keys) if (typeof b[k] === "string") state.hotkeys[k] = b[k].trim().slice(0, 40);
      saveState(state); applyHotkeys(); sendJson(res, 200, { ok: true, hotkeys: state.hotkeys });
    } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } });
  } }), "ip: hotkeys");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/goto", handler: (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); const i2 = Number(b.index); if (Number.isInteger(i2) && i2 >= 0 && i2 < rt.history.length) { rt.hidx = i2; rt.current = rt.history[i2]; showAnswer(rt.current, ""); overlaySend("PAGE " + (i2 + 1) + "/" + rt.history.length); sendJson(res, 200, { ok: true }); } else sendJson(res, 400, { ok: false, error: "index" }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } });
  } }), "ip: goto");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/corrections", handler: (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); if (Array.isArray(b.corrections)) { state.corrections = b.corrections.filter((c) => c && c.from).map((c) => ({ from: String(c.from).slice(0, 40), to: String(c.to || "").slice(0, 40) })); saveState(state); } sendJson(res, 200, { ok: true, corrections: state.corrections }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } });
  } }), "ip: corrections");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/style", handler: (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); const sz = Number(b.fontSize); const color = String(b.color || "").trim();
      if (Number.isFinite(sz) && sz >= 8 && sz <= 48) state.style.fontSize = sz;
      if (/^#[0-9a-fA-F]{6}$/.test(color)) state.style.color = color;
      const sp = Number(b.speed); if (Number.isFinite(sp) && sp >= 1 && sp <= 10) state.style.speed = sp;
      saveState(state); applyStyle(); sendJson(res, 200, { ok: true, style: state.style }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } });
  } }), "ip: style");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/sources", handler: (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    readBody(req, res, MAX_BODY, (body) => { try { const b = JSON.parse(body || "{}"); if (Array.isArray(b.sources)) { state.sources = b.sources.filter((x) => x && x.url).map((x, i) => Object.assign({ id: String(x.id || ("s" + i)), name: String(x.name || x.url).slice(0, 60), url: String(x.url), enabled: x.enabled !== false }, x.type === "api" ? { type: "api", method: String(x.method || "GET").toUpperCase(), token: String(x.token || "") } : { type: "web" })); saveState(state); } sendJson(res, 200, { ok: true, sources: state.sources }); } catch (e) { sendJson(res, 400, { ok: false, error: String(e.message || e) }); } });
  } }), "ip: sources");
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path: API_BASE + "/sources/refresh", handler: async (req, res) => {
    if (!guard(req, res, ["POST"], true)) return;
    try { const stats = await refreshCloud(); sendJson(res, 200, { ok: true, stats, count: rt.cloud.length }); } catch (e) { sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
  } }), "ip: sources-refresh");
}