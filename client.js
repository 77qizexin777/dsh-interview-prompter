// SPDX-License-Identifier: MIT
window.__ModuleLoader__.load({
  id: "dsh-interview-prompter",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;
    const API = "/api/dsh-interview-prompter";
    const HDR = "x-dsh-interview-prompter-token";
    let tok = null;
    async function getTok() { if (tok) return tok; const r = await fetch(API + "/token"); const j = await r.json(); tok = j.token; return tok; }
    async function api(path, method, body) {
      const t = await getTok();
      const r = await fetch(API + path, { method: method || "GET", headers: Object.assign({}, { [HDR]: t }, body ? { "content-type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
      return await r.json();
    }
    function St(props) { return h("div", { style: props.style }, props.children); }
    function Btn(props) { return h("button", { onClick: props.onClick, disabled: props.disabled, style: { padding: "6px 12px", marginRight: 8, marginTop: 6, borderRadius: 6, border: "1px solid #888", background: props.primary ? "#2563eb" : "#333", color: "#fff", cursor: "pointer" } }, props.children); }
    function Card(props) { return h("div", { style: { border: "1px solid #444", borderRadius: 8, padding: 12, marginTop: 12 } }, h("div", { style: { fontWeight: "bold", marginBottom: 8 } }, props.title), props.children); }

    function Settings() {
      const [s, setS] = useState(null);
      const [busy, setBusy] = useState(false);
      const [msg, setMsg] = useState("");
      const [newName, setNewName] = useState("");
      const [newUrl, setNewUrl] = useState("");
      const [ocsText, setOcsText] = useState("");
      const [hkDraft, setHkDraft] = useState(null);
      const [corrDraft, setCorrDraft] = useState(null);
      const load = useCallback(async () => { try { const j = await api("/state"); setS(j); } catch (e) { setMsg(String(e.message || e)); } }, []);
      useEffect(() => { load(); const t = setInterval(load, 1500); return () => clearInterval(t); }, [load]);
      if (!s) return h("div", null, "加载中…");
      const save = async () => { setBusy(true); const r = await api("/input", "POST", { resume: s.resume, jd: s.jd }); setBusy(false); setMsg(r.ok ? "已保存" : (r.error || "保存失败")); await load(); };
      const gen = async () => { setBusy(true); setMsg("生成知识库中…（可能要几十秒）"); const r = await api("/kb", "POST", {}); setBusy(false); setMsg(r.ok ? ("知识库生成完成：报告 " + r.report + " 条，问题 " + r.qa + " 个") : ("失败：" + (r.error || ""))); await load(); };
      const toggleSrc = async (i) => { const arr = (s.sources || []).map((x, j) => j === i ? Object.assign({}, x, { enabled: !(x.enabled !== false) }) : x); await api("/sources", "POST", { sources: arr }); await load(); };
      const delSrc = async (i) => { const arr = (s.sources || []).filter((_, j) => j !== i); await api("/sources", "POST", { sources: arr }); await load(); };
      const addSrc = async () => { const u = newUrl.trim(); if (!u) return; const arr = (s.sources || []).concat([{ name: newName.trim() || u, url: u, enabled: true }]); await api("/sources", "POST", { sources: arr }); setNewName(""); setNewUrl(""); await load(); };
      const applyStyle = (patch) => {
        const st = Object.assign({}, s.style, patch);
        setS(Object.assign({}, s, { style: st }));
        api("/style", "POST", st);
      };
      const importOcs = async () => {
        try {
          const arr = JSON.parse(ocsText);
          const list = Array.isArray(arr) ? arr : [arr];
          const srcs = list.filter((it) => it && it.url).map((it) => ({ name: String(it.name || "API题库").slice(0, 40), type: "api", url: String(it.url), method: String(it.method || "GET").toUpperCase(), token: String((it.data && (it.data.token || it.data.apiKey)) || ""), enabled: true }));
          if (!srcs.length) { setMsg("配置里没有可用的 url"); return; }
          const merged = (s.sources || []).concat(srcs);
          await api("/sources", "POST", { sources: merged });
          setOcsText(""); setMsg("已导入 " + srcs.length + " 个 API 题库"); await load();
        } catch (e) { setMsg("配置解析失败：" + String(e.message || e)); }
      };
      const refreshCloud = async () => { setBusy(true); setMsg("拉取云端题库中…"); const r = await api("/sources/refresh", "POST", {}); setBusy(false); setMsg(r.ok ? ("云端题库：" + r.count + " 题（" + (r.stats || []).map((x) => x.name + " " + x.n).join("，") + "）") : ("失败：" + (r.error || ""))); await load(); };
      const startS = async () => { setBusy(true); const r = await api("/start", "POST", {}); setBusy(false); setMsg(r.ok ? "会话已开始 — 按 Alt+R 开始听考官说话" : ("失败：" + (r.error || ""))); await load(); };
      const stopS = async () => { setBusy(true); const r = await api("/stop", "POST", {}); setBusy(false); setMsg(r.ok ? "会话已结束" : ("失败：" + (r.error || ""))); await load(); };
      const togg = async () => { const r = await api("/listen", "POST", {}); setMsg(r.ok ? ("监听：" + (r.listening ? "开" : "关")) : "失败"); await load(); };
      const ask = async (q) => { await api("/question", "POST", { q }); };

      return h("div", { style: { padding: "8px 4px" } },
        h("h2", null, "面试提词器"),
        h(Card, { title: "⭐ 喜欢这个插件？" },
          h("div", { style: { fontSize: 13, marginBottom: 6 } }, "如果觉得喜欢，请给我星标，我会持续更新。"),
          h("a", { href: "https://github.com/77qizexin777/dsh-interview-prompter", target: "_blank", rel: "noopener noreferrer", style: { display: "inline-block", padding: "6px 14px", borderRadius: 6, background: "#eab308", color: "#111", textDecoration: "none", fontWeight: "bold" } }, "⭐ 去 GitHub 点个星")
        ),
        h(Card, { title: "1. 面试前：简历 + 目标岗位" },
          h("div", null, "简历（粘贴文字）"),
          h("textarea", { value: s.resume || "", onChange: (e) => setS(Object.assign({}, s, { resume: e.target.value })), style: { width: "100%", minHeight: 120, marginTop: 4, background: "#111", color: "#eee", border: "1px solid #444" } }),
          h("div", { style: { marginTop: 8 } }, "目标岗位（职位描述）"),
          h("textarea", { value: s.jd || "", onChange: (e) => setS(Object.assign({}, s, { jd: e.target.value })), style: { width: "100%", minHeight: 70, marginTop: 4, background: "#111", color: "#eee", border: "1px solid #444" } }),
          h("div", null, h(Btn, { onClick: save, disabled: busy }, "保存"), h(Btn, { onClick: gen, disabled: busy, primary: true }, "生成知识库（能力报告 + 题库）"))
        ),
        s.report && s.report.length ? h(Card, { title: "2. 能力报告（" + s.report.length + " 项）" },
          h("div", { style: { maxHeight: 220, overflow: "auto" } }, s.report.map((it, i) => h("div", { key: i, style: { padding: "3px 0" } }, it.skill + (it.note ? " — " + it.note : ""))))
        ) : null,
        s.qa && s.qa.length ? h(Card, { title: "3. 题库（" + s.qa.length + " 条）" },
          h("div", { style: { maxHeight: 240, overflow: "auto" } }, s.qa.slice(0, 40).map((it, i) => h("div", { key: i, style: { padding: "4px 0", borderBottom: "1px solid #333" } },
            h("div", { style: { cursor: "pointer" }, onClick: () => ask(it.q) }, "Q" + (i + 1) + ": " + it.q),
            it.answers && it.answers[0] ? h("div", { style: { opacity: 0.7, fontSize: 12, marginLeft: 12 } }, it.answers[0].slice(0, 80) + "…") : null
          )))
        ) : null,
        h(Card, { title: "4. 云端题库（在线绑定）" },
          h("div", { style: { fontSize: 12, opacity: 0.85 } }, "已绑定 " + ((s.sources || []).length) + " 个源 · 已拉取 " + (s.cloudCount || 0) + " 题"),
          (s.sources || []).map((x, i) => h("div", { key: i, style: { display: "flex", alignItems: "center", gap: 6, padding: "2px 0" } },
            h("input", { type: "checkbox", checked: x.enabled !== false, onChange: () => toggleSrc(i) }),
            h("span", { style: { flex: 1, fontSize: 12, wordBreak: "break-all" } }, (x.type === "api" ? "[API] " : "[网页] ") + x.name + "  " + x.url),
            h(Btn, { onClick: () => delSrc(i) }, "删")
          )),
          h("div", { style: { display: "flex", gap: 6, marginTop: 6 } },
            h("input", { placeholder: "名称", value: newName, onChange: (e) => setNewName(e.target.value), style: { width: 120, background: "#111", color: "#eee", border: "1px solid #444" } }),
            h("input", { placeholder: "题库 URL（https://...）", value: newUrl, onChange: (e) => setNewUrl(e.target.value), style: { flex: 1, background: "#111", color: "#eee", border: "1px solid #444" } }),
            h(Btn, { onClick: addSrc }, "添加")
          ),
          h("div", null, h(Btn, { onClick: refreshCloud, disabled: busy, primary: true }, "拉取网页云端题库（在线）")),
          h("div", { style: { marginTop: 8, fontSize: 12, opacity: 0.8 } }, "或者粘贴 OCS 题库配置 JSON（一个对象或数组）："),
          h("textarea", { value: ocsText, onChange: (e) => setOcsText(e.target.value), placeholder: '{"name":"言溪题库","url":"https://tk.enncy.cn/query","method":"get","data":{"token":"...","title":"${title}"}}', style: { width: "100%", minHeight: 80, background: "#111", color: "#eee", border: "1px solid #444", marginTop: 4 } }),
          h("div", null, h(Btn, { onClick: importOcs }, "导入 OCS 题库配置"))
        ),
        h(Card, { title: "5. 显示样式" },
          h("div", { style: { display: "flex", alignItems: "center", gap: 10 } },
            h("span", null, "字号"),
            h("input", { type: "number", min: 8, max: 48, value: (s.style && s.style.fontSize) || 13, onChange: (e) => applyStyle({ fontSize: Number(e.target.value) }), style: { width: 60, background: "#111", color: "#eee", border: "1px solid #444" } }),
            h("span", null, "颜色"),
            h("input", { type: "color", value: (s.style && s.style.color) || "#f0f0f5", onChange: (e) => applyStyle({ color: e.target.value }) }),
            h("span", null, "速度"),
            h("input", { type: "number", min: 1, max: 10, value: (s.style && s.style.speed) || 2, onChange: (e) => applyStyle({ speed: Number(e.target.value) }), style: { width: 50, background: "#111", color: "#eee", border: "1px solid #444" } }),
            h("span", { style: { fontSize: 12, opacity: 0.7 } }, "改完即时生效，不用保存")
          )
        ),
        h(Card, { title: "6. 快捷键（格式如 Alt+Q、Ctrl+Shift+F1）" },
          ["toggle:显隐", "next:换答案", "manual:手动输入", "listen:开始/停止听", "hide:隐藏", "qprev:上一题", "qnext:下一题"].map(function (pair) {
            var k = pair.split(":")[0], label = pair.split(":")[1];
            return h("div", { key: k, style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 4 } },
              h("span", { style: { width: 90, fontSize: 12 } }, label),
              h("input", { value: (hkDraft || s.hotkeys || {})[k] || "", onChange: (e) => setHkDraft(Object.assign({}, (hkDraft || s.hotkeys || {}), { [k]: e.target.value })), style: { width: 150, background: "#111", color: "#eee", border: "1px solid #444" } }),
              (function () { var hid = { toggle: 1, next: 2, manual: 3, listen: 4, hide: 5, qprev: 6, qnext: 7 }[k]; var stt = (s.hotkeyStatus || {})[String(hid)]; return h("span", { style: { fontSize: 11, color: stt === false ? "#f87171" : "#34d399" } }, stt === false ? "已占用/无效" : (stt === true ? "正常" : "")); })()
            );
          }),
          h(Btn, { onClick: async () => { const r = await api("/hotkeys", "POST", hkDraft || s.hotkeys || {}); setHkDraft(null); setMsg(r.ok ? "快捷键已保存" : ("失败：" + r.error)); await load(); } }, "保存快捷键")
        ),
        h(Card, { title: "7. 纠错词表（每行一个：错词=对词）" },
          h("textarea", { value: corrDraft !== null ? corrDraft : (s.corrections || []).map(function (c) { return c.from + "=" + (c.to || ""); }).join("\n"), onChange: (e) => setCorrDraft(e.target.value), style: { width: "100%", minHeight: 60, background: "#111", color: "#eee", border: "1px solid #444" } }),
          h("div", null, h(Btn, { onClick: async () => {
            const raw = corrDraft !== null ? corrDraft : (s.corrections || []).map(function (c) { return c.from + "=" + (c.to || ""); }).join("\n");
            const corr = raw.split("\n").map(function (x) { return x.trim(); }).filter(Boolean).map(function (l) { var i2 = l.indexOf("="); return i2 > 0 ? { from: l.slice(0, i2).trim(), to: l.slice(i2 + 1).trim() } : null; }).filter(Boolean);
            const r = await api("/corrections", "POST", { corrections: corr });
            setCorrDraft(null); setMsg(r.ok ? ("纠错词已保存 " + corr.length + " 条") : ("失败：" + r.error)); await load();
          } }, "保存纠错词"))
        ),
        h(Card, { title: "8. 历史记录（" + ((s.history || []).length) + " 条）" },
          (s.history || []).length ? h("div", { style: { maxHeight: 240, overflow: "auto" } }, (s.history || []).map(function (it, i) {
            return h("div", { key: i, style: { padding: "3px 0", borderBottom: "1px solid #333", cursor: "pointer", opacity: i === s.hidx ? 1 : 0.75 }, onClick: async () => { await api("/goto", "POST", { index: i }); await load(); } },
              h("div", { style: { fontSize: 12 } }, (i + 1) + ". " + it.q),
              h("div", { style: { fontSize: 11, opacity: 0.7 } }, String(it.a || "").slice(0, 100))
            );
          })) : h("div", { style: { fontSize: 12, opacity: 0.6 } }, "还没有历史记录（开始会话后会产生）")
        ),
        h(Card, { title: "9. 会话" },
          h("div", null, h(Btn, { onClick: startS, disabled: busy, primary: true }, "开始会话"), h(Btn, { onClick: stopS, disabled: busy }, "结束"), h(Btn, { onClick: togg }, s.listening ? "监听中（点此关）" : "开启监听")),
          h("div", { style: { marginTop: 8, opacity: 0.8 } }, "状态：" + (s.running ? "运行中" : "未开始") + " · 监听：" + (s.listening ? "开" : "关")),
          h("div", { style: { marginTop: 6, fontSize: 12, opacity: 0.75 } }, "快捷键：Alt+Q 呼出/隐藏 · Alt+W 换答案 · Alt+E 手动输入 · Alt+R 开始/停止听 · Alt+S 隐藏"),
          msg ? h("div", { style: { marginTop: 6, color: "#fbbf24" } }, msg) : null,
          s.current ? h("div", { style: { marginTop: 8 } }, "当前问题：" + s.current.question, h("br"), "当前答案：" + String((s.current.answers || [""])[s.current.index % (s.current.answers || [""]).length] || "").slice(0, 200)) : null,
          s.log && s.log.length ? h("div", { style: { marginTop: 8, fontSize: 11, opacity: 0.6, maxHeight: 120, overflow: "auto" } }, s.log.slice(-12).map((l, i) => h("div", { key: i }, l))) : null
        )
      );
    }

    function apply(ctx) {
      try {
        ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "dsh-interview-prompter-settings",
          order: 54,
          label: () => "面试提词器",
        }, function () { return h(Settings); }));
      } catch (e) { console.warn("[interview-prompter] settings slot failed", e); }
    }
    return { name: "interview-prompter", inject: ["slots"], apply };
  },
});