# dsh-interview-prompter — 面试 AI 提词器

![面试提词器浮窗效果](docs/screenshot.png)

> **一句话**：腾讯会议 / 微信视频 / QQ 视频面试时，自动听考官的问题（系统音频回环 + 本机离线语音识别）→ 匹配本地题库 / 云端题库 / API 题库 → 置顶半透明浮窗逐字给出答案；**开启屏幕共享时对方看不到这个浮窗**。

DSH 插件。面试前用简历 + 岗位生成题库和能力分析，面试中采集**系统输出声音**（只听考官）→ 本机语音识别 → 匹配题库 → 置顶浮窗逐字显示答案。

## 安装（本地链接）

```bash
dsh plugin --profile web add "link:./dsh-interview-prompter"
```
重启 DSH 后在「设置 → 面试提词器」使用。需要 DSH ≥ 0.2.0-rc.1，且本机语音识别（speechToText + sensevoice）可用。

## 设置页（9 块）

1. **面试前：简历 + 目标岗位** — 粘贴文字保存；「生成知识库」按 10 个方向出 32 题（每题 3 版答案）+ 15 条能力报告。LLM 关掉思考（reasoningEffort=off）避免输出被截断。
2. **能力报告** — 简历逐项评估。
3. **题库** — 生成的问题与答案预览，点击一条可直接推到浮窗。
4. **云端题库（在线绑定）**
   - 网页源：贴 URL，会话开始时在线抓取并解析题干答案（腾讯云·50 道数通高频题、阿里云·运维网络故障排查 已内置）
   - API 源：粘贴 OCS 题库配置 JSON 导入（name / url / method / data.token），提问时在线查询 `data.answer`（言溪题库已绑定）
   - 不落本地，只在内存
5. **显示样式** — 字号 8–48、颜色、打字机速度 1–10，改完即时生效（写入配置）
6. **快捷键** — 7 个动作可自定义（格式 `Alt+Q` / `Ctrl+Shift+F1` / `F8`）；显示「正常 / 已占用/无效」
7. **纠错词表** — 每行 `错词=对词`，识别后先替换再匹配（如 `OSR7=OSI`）
8. **历史记录** — 本次会话的全部问答，点一条跳过去
9. **会话** — 开始 / 结束 / 监听开关

## 匹配顺序

本地题库（score ≥ 0.5）→ API 题库 → 网页云端题库 vs 本地（按分数高者）→ 本地弱命中（≥ 0.3）→ 超纲现场生成（`llm.stream` 流式，**首字到达才覆盖上一题答案**，不显示「生成中」）。

- 一句话里多个问题（多个问号）会拆成多条
- 识别中途的半句只预览，不写历史、不触发大模型
- 短于 4 字且没有疑问词的句子忽略（如「很好。」）
- 重复问题在全历史里查重，命中就跳回那一页不新增

## 浮窗

- 无边框、置顶、半透明
- `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` 防屏幕共享/录屏捕获（摄像头拍屏幕挡不住）
- 拖拽：标题栏 / 正文任意处、左上 `⠿` 把手
- 缩放：右边缘、下边缘、右下角 `◢`（最小 360×150）
- 左右两侧箭头 `‹` `›`：上一题 / 下一题
- 标题栏显示页码 `面试提词器  3/7`
- **Ctrl + 滚轮**（鼠标在浮窗上）：调字号 ±1
- 窗口位置大小会记住，下次恢复

## 默认快捷键（可改）

| 动作 | 默认 |
|---|---|
| 显隐 | Alt+Q |
| 换答案版本 | Alt+W |
| 手动输入 | Alt+E |
| 开始/停止听 | Alt+R |
| 隐藏 | Alt+S |
| 上一题 | Alt+Z |
| 下一题 | Alt+X |

## 说明

- 只采**系统输出**（WASAPI loopback），不采麦克风 → 自己的想法不进模型；腾讯会议不会回放你自己的麦克风，所以自己说话采不到，考官说话能采到
- 录音不保存，只在内存中
- 语音识别本机跑（SenseVoice ONNX），英文缩写可能识别错（OSI→OSR7），用纠错词表兜底
- 云端题库抓取：阿里云、腾讯云页面可直接抓；牛客是 JS 渲染抓不到

## 目录

- `index.js` — host 插件：HTTP 路由、音频管线、VAD、ASR、匹配、LLM、浮窗协议
- `client.js` — 设置页（React slot `settings.section`）
- `sidecar/Overlay.cs` → `sidecar/bin/Overlay.exe` — 浮窗
- `sidecar/AudioCapture.cs` → `sidecar/bin/AudioCapture.exe` — WASAPI loopback → 16k mono PCM16 stdout
- `ref/` — 参考（dsh-meeting，MIT）
- `README.md` / `THIRD_PARTY_NOTICES.md`

## 第三方声明

浮窗与音频采集改编自 [dsh-meeting](https://github.com/ZjzMisaka/dsh-meeting)（MIT），详见 `THIRD_PARTY_NOTICES.md`。

## 重新编译 sidecar（Windows）

`sidecar/bin/` 里的 exe 没有提交进仓库，改了 .cs 后用 .NET Framework 自带的 csc 编译：

```bat
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:sidecar\bin\Overlay.exe sidecar\Overlay.cs
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:exe /out:sidecar\bin\AudioCapture.exe sidecar\AudioCapture.cs
```

## English

**dsh-interview-prompter** — an AI interview teleprompter plugin for DeepSeek Harness (DSH) on Windows.

It captures **system audio** (WASAPI loopback — the interviewer's voice only, never your microphone), runs **local speech recognition** (SenseVoice, offline), matches the question against your Q&A bank, and shows the answer in a **top-most translucent overlay** that screen sharing cannot capture (`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`).

- Before the interview: paste your resume + job description → LLM generates ~32 likely questions (3 answer styles each) + a capability report
- During the interview: hotkeys for show/hide, next answer, manual input, listen toggle, page prev/next; drag to move, drag edges to resize, Ctrl+wheel to change font size, left/right arrows to flip pages
- Question banks: locally generated + online web sources + OCS-style API banks (e.g. Yanxi) + live LLM fallback (streaming, only replaces the previous answer after the first token arrives)
- Answer history with paging, configurable hotkeys with conflict status, ASR correction dictionary, junk-phrase filter

Requirements: Windows, DSH ≥ 0.2.0-rc.1 with local speech-to-text (`ctx.speechToText` + SenseVoice provider).

```bash
git clone https://github.com/77qizexin777/dsh-interview-prompter
dsh plugin --profile web add "link:./dsh-interview-prompter"
```

License: MIT.
