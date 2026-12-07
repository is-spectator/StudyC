import { createHash } from "node:crypto";

export const REVIEWED_LESSON_SHA256 = "d83c3c5dfd6cc50e4164fecb6b2c983ecf615e1e32de3dc115aaecc7eb666953";
export const LESSON_BRIDGE_PROTOCOL = "studyc.openmaic.lesson.v1";

/** Adapt the audited OpenMAIC document, preserving its renderer, layout and SVGs.
 * This runs on the server/build machine. It never edits the frozen course asset.
 */
export function buildStudyCLessonHtml(html, { sessionId, nonce, reviewedSha256 = REVIEWED_LESSON_SHA256 }) {
  // reviewedSha256 comes from the server-verified release manifest, never from
  // the browser. Keep the original default for existing course adapters.
  if (!/^[a-f0-9]{64}$/.test(reviewedSha256) || typeof html !== "string" || createHash("sha256").update(html).digest("hex") !== reviewedSha256)
    throw new Error("The native lesson adapter requires the pinned reviewed document.");
  if (!/^[a-f0-9-]{36}$/i.test(sessionId) || !/^[a-zA-Z0-9_-]{16,128}$/.test(nonce))
    throw new Error("Invalid native lesson bridge identity.");
  function replaceSection(start, end, value) {
    const a = html.indexOf(start), b = html.indexOf(end, a + start.length);
    if (a < 0 || b < 0) throw new Error("Reviewed lesson structure changed.");
    html = html.slice(0, a) + value + html.slice(b);
  }
  // Grading, hidden hints, mutation handlers and the old local report must not
  // remain alternate paths around the authenticated StudyC controller.
  replaceSection("function gradeTask(t){", "function formatAnswer(t, sub){", "");
  replaceSection("function summarizeTask(t){", "/* ============ RENDER ============ */", "");
  replaceSection("function feedbackExtra(t){", "function renderCheck(t){", "function feedbackExtra(){}\nfunction feedbackHint(){}\n");
  replaceSection("function renderReport(){", "/* ============ HELP OVERLAY ============ */", "function renderReport(){}\n");
  replaceSection("const HINTS = {", "/* ============ SVG DIAGRAMS ============ */", "");
  replaceSection("/* ============ EVENTS (single delegation) ============ */", "/* ============ OBSERVATION ============ */", "");
  replaceSection("document.getElementById('experiment').addEventListener('keydown',function(ev){", "/* ============ INIT ============ */", "");
  const marker = "/* ============ INIT ============ */\nrender();";
  if (!html.includes(marker)) throw new Error("Missing reviewed lesson initialization.");
  const config = JSON.stringify({ sessionId, nonce, protocol: LESSON_BRIDGE_PROTOCOL }).replaceAll("<", "\\u003c");
  return html.replace(marker, `/* StudyC native runtime adapter; original document remains separately archived. */\n(${installBridge.toString()})(${config});`);
}

// Serialized INSIDE the original document's IIFE. References such as state,
// renderTask and the SVG helpers are the native, reviewed lesson functions.
function installBridge(config) {
  const root = document.getElementById("experiment");
  const nativeRender = render, nativeRenderTask = renderTask;
  let session = null, pending = null, dirty = false, error = "", saveTimer = null, hostBlocked = false;
  let selectedHelpId = null, closeAfterAck = false, nextAfterAck = false, adultHelp = "unknown", practiceAnswer = null, guideStep = 0;
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const post = data => window.parent.postMessage({ protocol: config.protocol, sessionId: config.sessionId, nonce: config.nonce, ...data }, "*");
  const active = () => session?.practice ?? session;
  const practiceId = () => session?.practice?.id ?? null;
  const choices = () => Object.fromEntries((session?.currentStep?.task?.options ?? []).map(option => [option.id, option.label]));
  const formulas = () => {
    const t = session?.currentStep?.task;
    if (!t) return {};
    const left = `${t.wholePortion.numerator}/${t.wholePortion.denominator}`, right = `${t.partPortion.numerator}/${t.partPortion.denominator}`;
    return { add: `${left}+${right}`, multiply: `${left}×${right}`, divide: `${left}÷${right}` };
  };
  const emptyPractice = () => ({ kind: "nested_fraction", referenceId: null, operation: null, numerator: "", denominator: session?.practice?.task.mathOperation === "divide" ? "1" : "" });
  function answer() {
    if (session?.practice) return { ...(practiceAnswer ?? emptyPractice()) };
    const t = currentTask(), d = t.draft;
    if (!session?.currentStep?.task) return null;
    if (t.id === "check") return { kind: "reference_choice", choiceId: Object.keys(choices()).find(k => choices()[k] === d.choice) ?? null };
    if (t.id === "practice") return { kind: "area_fraction", figureId: d.figure, numerator: d.numerator, denominator: d.denominator };
    return { kind: "formula_fraction", operation: Object.keys(formulas()).find(k => formulas()[k] === d.formula) ?? null, numerator: d.numerator, denominator: d.denominator };
  }
  function localDraft(a, task) {
    if (!a) {
      const draft = emptyDraft(task.kind);
      if (session?.currentStep?.task?.mathOperation === "divide" && task.id !== "check") draft.denominator = "1";
      return draft;
    }
    if (a.kind === "reference_choice") return { choice: choices()[a.choiceId] ?? null };
    if (a.kind === "area_fraction") return { figure: a.figureId, numerator: a.numerator, denominator: a.denominator };
    return { formula: formulas()[a.operation] ?? null, numerator: a.numerator, denominator: a.denominator };
  }
  function invalidDivisionDraft() {
    if ((session?.practice?.task ?? session?.currentStep?.task)?.mathOperation !== "divide") return null;
    const draft = answer();
    return draft && draft.kind !== "reference_choice" && draft.denominator !== "1" ? draft : null;
  }
  function equivalent(a, b) {
    if (a === null || b === null) return a === b;
    if (!a || !b || a.kind !== b.kind) return false;
    return a.kind === "reference_choice" ? a.choiceId === b.choiceId : a.numerator === b.numerator && a.denominator === b.denominator &&
      (a.kind === "area_fraction" ? a.figureId === b.figureId : a.kind === "nested_fraction" ? a.referenceId === b.referenceId && a.operation === b.operation : a.operation === b.operation);
  }
  function emit(action, extra = {}) {
    if (!session || pending || hostBlocked || !session.currentStep && action !== "leave") return;
    if (session.status !== "active" && !["resume", "finish", "leave"].includes(action)) return;
    if (session.practice && ["save_draft", "submit", "request_help", "ack_help"].includes(action)) action = "practice_" + action;
    if (session.practice && action === "next") return;
    clearTimeout(saveTimer);
    error = "";
    pending = { type: "studyc:lesson:action", requestId: crypto.randomUUID(), action,
      expectedVersion: session.version, stepId: session.currentStep?.id ?? null,
      draftRevision: active().draft.revision, practiceId: practiceId(), answer: answer(), edited: dirty,
      ...(["submit", "practice_submit"].includes(action) ? { adultHelp } : {}), ...extra };
    updateControls();
    post(pending);
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (dirty && !pending && session?.status === "active") emit("save_draft"); }, 700);
  }
  function edited() {
    dirty = true;
    if (!session.practice) currentTask().draftRevision = session.draft.revision + 1;
    currentTask().validationMessage = null;
    error = "";
    post({ type: "studyc:lesson:draft", expectedVersion: session.version, stepId: session.currentStep.id,
      draftRevision: active().draft.revision, practiceId: practiceId(), answer: answer(), edited: true });
    scheduleSave();
  }
  canAdvanceTask = () => !session?.practice && !!session?.capabilities.canNext && !dirty && !pending && !invalidDivisionDraft();
  renderTask = function () {
    const result = session?.practice ? renderPracticeVariant() : nativeRenderTask();
    // Native renderer keeps its exact picture/options/fields. Feedback is
    // sourced from the last authenticated receipt, never gradeTask().
    const choices = { unknown: "不清楚，先如实保留", none: "没有帮助，自己完成", access_only: "只帮忙读题或按原话输入", math_hint: "给过数学提示", answer: "讲过做法或答案" };
    const helpInput = `<details class="small" style="margin-top:16px"><summary>这次有人帮忙吗？</summary>
      <label style="display:block;margin-top:10px">本次成人帮助
        <select data-adult-help aria-label="本次成人帮助" style="display:block;max-width:100%;min-height:44px;margin:8px 0;font:inherit;padding:8px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text)">
          ${Object.entries(choices).map(([value, label]) => `<option value="${value}" ${adultHelp === value ? "selected" : ""}>${label}</option>`).join("")}
        </select></label><p class="small">得到帮助的进步也会保留，与独立完成分开记录。</p></details>`;
    const invalid = invalidDivisionDraft();
    const draftNotice = invalid ? `<div class="feedback info" role="alert" data-division-draft-warning>已保存的草稿是 ${escape(invalid.numerator || "（空）")}/${escape(invalid.denominator || "（空）")}。本课填写整数份数，不能把分子直接当作份数。请点击“清空本题”后重新填写；清空前原草稿会保留。</div>` : "";
    return result.replace('<div class="btn-row">', draftNotice + helpInput + '<div class="btn-row">');
  };
  feedbackExtra = feedbackHint = () => {
    const last = session?.attempts.at(-1);
    return escape(last?.grade.feedback ?? "");
  };
  function practiceDiagram(diagram, wholeLabel) {
    const colors = ["var(--teal)", "var(--focus)", "var(--pink)"], w = 440 / diagram.columns, h = 220 / diagram.rows;
    let cells = "";
    for (let i = 0; i < diagram.rows * diagram.columns; i++) {
      let layer = -1;
      diagram.layers.forEach((l, n) => { if (l.cells.includes(i)) layer = n; });
      const x = 20 + i % diagram.columns * w, y = 38 + Math.floor(i / diagram.columns) * h;
      cells += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${layer < 0 ? "var(--surface)" : colors[layer]}" stroke="var(--border)" stroke-width="1.5"/>`;
      if (layer > 0) cells += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#variant-hatch)"/>`;
    }
    const legend = diagram.layers.map((l, i) => {
      const inside = diagram.layers.map((child, n) => ({ child, n })).filter(({ child, n }) => n > i && child.cells.every(c => l.cells.includes(c)));
      const swatches = [colors[i], ...inside.map(({ n }) => colors[n])];
      const background = swatches.length > 1 ? `linear-gradient(90deg,${swatches.map((c, n) => `${c} ${n * 100 / swatches.length}% ${(n + 1) * 100 / swatches.length}%`).join(",")})` : colors[i];
      const label = inside.length ? `${l.label}（包含${inside.map(({ child }) => child.label).join("、")}）` : l.label;
      return `<span><i class="swatch" style="background:${background}"></i>${escape(label)}</span>`;
    }).join("");
    return `<svg viewBox="0 0 480 290" role="img" aria-label="完整单位1和题目给出的嵌套区域，不标出最后所求部分" style="display:block;width:100%;max-width:560px;margin:16px auto">
      <defs><pattern id="variant-hatch" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M-2 2L2-2M0 8L8 0M6 10L10 6" stroke="var(--surface)" stroke-opacity=".4" stroke-width="2"/></pattern></defs>
      <text x="240" y="22" text-anchor="middle" font-size="17" fill="var(--text)">${escape(wholeLabel)} = 1</text>${cells}
      <rect data-whole-boundary x="20" y="38" width="440" height="220" fill="none" stroke="var(--primary)" stroke-width="3"/>
      </svg><div class="legend">${legend}<span><i class="swatch" style="background:var(--surface)"></i>其余部分</span></div>`;
  }
  function divisionDiagram(t) {
    const d = t.diagram, width = 440 / d.columns;
    const bars = d.layers.map((layer, row) => {
      const top = 54 + row * 112, f = t.factors[row];
      const cells = Array.from({ length: d.columns }, (_, i) => `<rect x="${20 + i * width}" y="${top}" width="${width}" height="48" fill="${layer.cells.includes(i) ? row ? "var(--primary)" : "var(--teal)" : "var(--surface)"}" stroke="var(--border)" stroke-width="1.5"/>`).join("");
      return `<text x="20" y="${top - 12}" font-size="16" fill="var(--text)">${row ? `每${escape(t.groupLabel)}量` : "总量"}：${f.numerator}/${f.denominator} ${escape(t.measurementUnit)}</text>${cells}
        <rect x="20" y="${top}" width="440" height="48" fill="none" stroke="var(--text)" stroke-width="1.5"/>`;
    }).join("");
    return `<svg viewBox="0 0 480 254" data-division-bars role="img" aria-label="同一刻度的总量与每份量两条图，不标出份数" style="display:block;width:100%;max-width:560px;margin:16px auto">
      <text x="240" y="20" text-anchor="middle" font-size="16" fill="var(--muted)">每条完整长条都表示 1 ${escape(t.measurementUnit)}</text>${bars}</svg>
      <p class="small">用每份量去量总量，看看里面能有多少份。图中没有标出答案。</p>`;
  }
  function renderPracticeVariant() {
    const p = session.practice, t = p.task, d = practiceAnswer ?? emptyPractice(), last = p.attempts.at(-1);
    const currentSubmitted = last && !dirty && !p.capabilities.canSubmit && equivalent(last.answer, p.draft.answer);
    const feedback = last ? `<div class="feedback ${currentSubmitted ? last.grade.status === "correct" ? "ok" : "no" : "info"}">${currentSubmitted ? escape(last.grade.feedback) : "答案已修改，请重新提交。"}</div>` : "";
    const symbol = { multiply: "×", add: "+", divide: "÷" };
    const wholeLabel = t.wholeLabel ?? t.referenceOptions.find(o => o.id === "whole")?.label ?? "整体";
    const division = t.mathOperation === "divide";
    const guided = t.presentation?.mode === "guided";
    const focus = { reference: division ? "先分清总量、每份量和要找的份数。" : "先找清每个分数对应的范围。", calculation: "把数量关系表示出来，再仔细计算。", transfer: "换个情境，试试你已经学过的方法。" }[t.presentation?.focus];
    const sections = [
      `<section data-practice-part="reference"><p style="margin-top:18px"><strong>${escape(t.referencePrompt)}</strong></p>
        ${t.referenceOptions.map(o => `<button class="btn choice studyc-practice-option" data-action="reference" data-value="${escape(o.id)}" aria-pressed="${d.referenceId === o.id}">${escape(o.label)}</button>`).join("")}</section>`,
      `<section data-practice-part="operation"><p style="margin-top:18px"><strong>选出合适的算式</strong></p>
        ${t.operations.map(op => `<button class="btn choice studyc-practice-option" data-action="operation" data-value="${op}" aria-pressed="${d.operation === op}">${t.factors.map(f => `${f.numerator}/${f.denominator}`).join(` ${symbol[op]} `)}</button>`).join("")}</section>`,
      division ? `<section data-practice-part="fraction"><label style="display:block;margin-top:20px">${escape(t.answerPrompt)}<span style="display:flex;gap:12px;align-items:center;margin-top:12px">
        <input data-testid="numerator" data-field="numerator" value="${escape(d.numerator)}" inputmode="numeric" autocomplete="off" aria-label="份数" style="width:96px;min-height:48px;border:2px solid var(--border);border-radius:10px;background:var(--surface);color:var(--text);font:inherit;text-align:center">${escape(t.groupLabel)}</span></label></section>` : `<section data-practice-part="fraction"><p>${escape(t.answerPrompt ?? `最后所求部分占${wholeLabel}的：`)}</p><div class="frac-wrap"><div class="frac-input">
        <input data-testid="numerator" data-field="numerator" value="${escape(d.numerator)}" inputmode="numeric" autocomplete="off" aria-label="分子"><div class="frac-bar"></div>
        <input data-testid="denominator" data-field="denominator" value="${escape(d.denominator)}" inputmode="numeric" autocomplete="off" aria-label="分母"></div></div></section>`,
    ];
    const guidedControls = `<div style="display:flex;gap:12px;align-items:center;margin:16px 0"><span class="small">第 ${guideStep + 1} / 3 步 · ${["找范围", "列算式", "写结果"][guideStep]}</span>
      ${guideStep > 0 ? '<button class="btn btn-ghost" data-action="guide-back">上一步</button>' : ""}
      ${guideStep < 2 ? `<button class="btn" data-action="guide-next">${guideStep === 0 ? "继续：列算式" : "继续：写结果"}</button>` : ""}</div>`;
    return `<div class="card" data-practice-id="${escape(p.id)}">
      <style>
        [data-practice-id] .studyc-practice-option{display:block;box-sizing:border-box;width:100%;min-height:48px;margin:0 0 10px;padding:12px 16px;border:2px solid var(--border);border-radius:12px;background:var(--surface);color:var(--text);font:inherit;line-height:1.5;text-align:left;cursor:pointer}
        [data-practice-id] .studyc-practice-option:hover:not(:disabled){background:var(--accent);border-color:var(--focus)}
        [data-practice-id] .studyc-practice-option[aria-pressed="true"]{background:var(--selected);border-color:var(--focus);font-weight:600}
        [data-practice-id] .studyc-practice-option[aria-pressed="true"]::before{content:"✓ ";color:var(--focus)}
        [data-practice-id] .studyc-practice-option:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
        [data-practice-id] .studyc-practice-option:disabled{opacity:.6;cursor:not-allowed}
      </style>
      <div class="kicker">${p.direction === "harder" ? "进阶练习" : p.direction === "easier" ? "小步练习" : "为你准备的练习"}</div><h2>${escape(t.title)}</h2>
      ${focus ? `<p class="small" data-practice-focus>${escape(focus)}</p>` : ""}
      <p>${escape(t.prompt).replace(/\n/g, "<br>")}</p>
      ${division ? divisionDiagram(t) : practiceDiagram(t.diagram, wholeLabel)}
      <ol style="padding-left:26px;font-size:18px">${t.factors.map(f => `<li>${escape(f.label)}：${f.numerator}/${f.denominator}</li>`).join("")}</ol>
      ${guided ? `<div data-guided-step="${guideStep}">${sections[guideStep]}${guidedControls}</div>` : sections.join("")}
      ${feedback}<p class="small">这道练习已提交 ${p.attempts.length} 次。原题的答案与进度已保留。</p>
      <div class="btn-row">${!guided || guideStep === 2 ? '<button class="btn btn-primary" data-action="submit" data-testid="submit">提交这道练习</button>' : ""}
        <button class="btn" data-action="help" data-testid="help">求助</button><button class="btn" data-action="clear" data-testid="clear">清空本题</button>
        <button class="btn btn-ghost" data-action="return-original" data-testid="return-original">回到原题</button></div></div>`;
  }
  renderReport = function () {
    const p = session.progress;
    return `<div class="card"><div class="kicker">本次课堂记录</div><h1>本次课堂小结</h1>
      <p>这次尝试了 ${p.attemptedTasks} / ${p.totalTasks} 道题，保存了 ${p.submissionCount} 次作答。</p>
      <p>确认看过 ${p.acknowledgedHints} 次提示或讲解。</p>
      <p class="muted">完成课堂不等于完全掌握。没有作答的部分，暂不判断会不会。</p>
      <p class="small">原始答案、订正和帮助记录已保存在 StudyC，回来可以继续查看。</p>
      <div class="btn-row">${session.status === "completed" ? '<button class="btn btn-primary" data-action="leave">回到我的课程</button>' : '<button class="btn btn-primary" data-action="end-report">结束并保存记录</button>'}</div></div>`;
  };
  function currentDelivery() { return active()?.deliveries.find(d => d.id === selectedHelpId) ?? null; }
  renderHelp = function () {
    const delivery = currentDelivery();
    if (!delivery) return;
    ensureOverlay();
    state.helpPanel.isOpen = true;
    state.helpPanel.displayedLevel = delivery.ordinal;
    helpOverlay.querySelector("#help-card").innerHTML = `<div class="kicker">${delivery.source === "model" ? "AI 讲解" : "求助"}</div>
      <h2 id="help-heading">${delivery.ordinal ? `提示 ${delivery.ordinal}` : "一起想一想"}</h2>
      <div class="feedback info" style="margin-bottom:8px">${escape(delivery.text)}</div>
      <div class="btn-row">${delivery.source === "reviewed_course" && delivery.ordinal < 3 ? '<button class="btn" data-action="help-next" data-testid="help-next">看下一条提示 →</button>' : ""}
      <button class="btn btn-primary" data-action="help-back" data-testid="help-back">返回题目</button>
      <button class="btn btn-ghost" data-action="finish" data-testid="finish">先结束，看看反馈</button></div>`;
    helpOverlay.removeAttribute("hidden");
    app.setAttribute("inert", "");
    updateControls();
    helpOverlay.querySelector("button:not(:disabled)")?.focus();
  };
  function updateControls() {
    const disabled = !session || !!pending || hostBlocked || session.status !== "active";
    const invalidCount = invalidDivisionDraft();
    root.querySelectorAll("button[data-action],input[data-field],select[data-adult-help]").forEach(el => {
      const action = el.getAttribute("data-action");
      el.disabled = disabled;
      if (!pending && !hostBlocked && session && (action === "resume" && session.capabilities.canResume || action === "leave" && session.status === "completed")) el.disabled = false;
      if (!disabled && action === "submit") el.disabled = !dirty && !active().capabilities.canSubmit;
      if (!disabled && action === "guide-next") el.disabled = guideStep === 0 ? !practiceAnswer?.referenceId : !practiceAnswer?.operation;
      if (!disabled && (action === "next-task" || action === "end-report")) el.disabled = dirty || !session.capabilities.canNext;
      if (!disabled && action === "help") el.disabled = !active().capabilities.canRequestHelp && !active().deliveries.some(d => d.status === "acknowledged");
      // Preserve anomalous historical/API drafts without displaying 8/2 as
      // "8 bottles". Only an explicit clear restores the integer input.
      if (invalidCount && el.hasAttribute("data-field")) { el.value = ""; el.placeholder = "请先清空"; el.disabled = true; }
      if (invalidCount && ["submit", "next-task"].includes(action)) el.disabled = true;
    });
    let controls = root.querySelector("[data-studyc-controls]");
    if (!controls) { controls = document.createElement("div"); controls.dataset.studycControls = ""; root.appendChild(controls); }
    controls.innerHTML = `<div class="small" role="status">${escape(error || (hostBlocked ? "请先核对上一次保存结果。" : pending ? "正在保存这一步…" : dirty ? "输入尚待保存。" : session ? "当前位置和输入已保存。" : "正在读取 StudyC 课堂…"))}</div>
      <div class="btn-row">${session?.status === "paused" ? '<button class="btn btn-primary" data-action="resume">继续课堂</button>' : session?.status === "active" ? '<button class="btn btn-ghost" data-action="pause">休息并保存</button>' : ""}
      ${error && dirty ? '<button class="btn" data-action="save">保存输入</button>' : ""}</div>`;
    controls.querySelectorAll("button").forEach(el => { el.disabled = !!pending || hostBlocked; });
  }
  render = function () {
    nativeRender();
    if (session?.status === "paused") {
      app.insertAdjacentHTML("afterbegin", '<div class="card"><h2>休息一下，回来接着学</h2><p>课堂位置和已保存的输入都在这里。</p></div>');
    }
    updateControls();
    if (selectedHelpId && session?.status === "active") renderHelp();
    else { if (helpOverlay) helpOverlay.setAttribute("hidden", ""); app.removeAttribute("inert"); state.helpPanel.isOpen = false; }
    publishCurrentState();
  };
  // The native AI observation is a view of the authenticated CURRENT step.
  // Do not expose future tasks, hidden hints, local grading or invented reports.
  buildObservation = function () {
    return { summary: session ? `当前步骤：${session.currentStep?.name ?? "本次结束"}。${dirty ? "草稿尚未提交。" : "记录以服务器为准。"}` : "课堂正在读取。",
      state: { phase: state.phase, currentTask: { taskId: session?.practice?.task.id ?? session?.currentStep?.task?.id ?? null, phase: state.phase,
        draftAnswer: session ? answer() : null, draftRevision: active()?.draft.revision ?? 0, practiceId: practiceId(),
        draftStatus: dirty ? "local_unsubmitted" : "server_saved_not_new_evidence", canAdvance: canAdvanceTask() },
        submissions: (active()?.attempts ?? []).map(a => ({ taskId: session.practice?.task.id ?? session.currentStep?.task?.id, attemptNumber: a.number,
          answer: a.answer, correct: a.grade.status === "correct", helpLevel: a.helpLevel, submittedAt: a.createdAt })),
        helpPanel: { isOpen: state.helpPanel.isOpen, displayedLevel: state.helpPanel.displayedLevel },
        deliveredHelp: (active()?.deliveries ?? []).filter(d => d.status === "acknowledged").map(d => ({ id: d.id, text: d.text, level: d.level })),
        progress: session?.progress ?? null } };
  };
  function receive(event) {
    const message = event.data;
    if (event.source !== window.parent || !message || message.type !== "studyc:lesson:state" || message.protocol !== config.protocol || message.sessionId !== config.sessionId || message.nonce !== config.nonce) return;
    const next = message.session;
    if (!next || next.id !== config.sessionId || next.runtime !== "mkt-002.classroom.v1" || !Number.isInteger(next.version) || session && next.version < session.version) return;
    if (pending && message.requestId !== pending.requestId) return;
    const previousStep = session?.currentStep?.id, previousPractice = practiceId();
    const nextPractice = next.practice?.id ?? null, nextActive = next.practice ?? next;
    const sameActivity = previousStep === next.currentStep?.id && previousPractice === nextPractice;
    const local = session ? answer() : null;
    const restored = message.localDraft;
    const restoreLocal = restored?.edited === true && restored.stepId === next.currentStep?.id && restored.version === next.version &&
      restored.revision === nextActive.draft.revision && (restored.practiceId ?? null) === nextPractice && validDraftForStep(restored.answer, nextPractice ? "nested_fraction" : next.currentStep?.name);
    const savedLocal = dirty && sameActivity && session && nextActive.draft.revision > active().draft.revision && equivalent(local, nextActive.draft.answer);
    // An AI delivery/state refresh may arrive before the debounce saves local
    // input. Only this document's successful command receipt can replace it.
    const preserve = !savedLocal && dirty && sameActivity && (!!message.error || !message.requestId);
    pending = null;
    hostBlocked = message.blocked === true;
    session = next;
    error = typeof message.error === "string" ? message.error.slice(0, 1000) : "";
    dirty = restoreLocal || preserve;
    const name = next.currentStep?.name;
    state.phase = next.status === "completed" || name === "report" ? "report" : name === "teaching" ? "teach" : name === "opening" ? "opening" : "task";
    state.taskIndex = Math.max(0, TASK_DEFS.findIndex(t => t.id === name));
    state.needSupplement = next.adaptation.path === "supplement";
    if (!sameActivity) { state.teachStep = 0; selectedHelpId = null; adultHelp = "unknown"; }
    const task = currentTask();
    const nextAnswer = restoreLocal ? restored.answer : preserve ? local : nextActive.draft.answer;
    if (session.practice) {
      practiceAnswer = nextAnswer ? { ...nextAnswer } : emptyPractice();
      if (!sameActivity) guideStep = practiceAnswer.operation ? 2 : practiceAnswer.referenceId ? 1 : 0;
    }
    else {
      practiceAnswer = null;
      task.draft = localDraft(nextAnswer, task);
      task.draftRevision = next.draft.revision + (dirty ? 1 : 0);
      task.submissions = next.attempts.map(a => ({ taskId: task.id, answer: localDraft(a.answer, task), correct: a.grade.status === "correct",
        draftRevision: !dirty && equivalent(a.answer, next.draft.answer) && !next.capabilities.canSubmit ? task.draftRevision : -1,
        hintsSeenBeforeSubmit: [], helpLevel: a.helpLevel, submittedAt: Date.parse(a.createdAt) }));
    }
    const issued = nextActive.deliveries.find(d => d.status === "issued");
    if (issued) selectedHelpId = issued.id;
    const continueHint = nextAfterAck && !message.error;
    if (closeAfterAck && !message.error) selectedHelpId = null;
    closeAfterAck = nextAfterAck = false;
    render();
    if (continueHint) emit("request_help");
    else if (dirty && !error && session.status === "active") scheduleSave();
  }
  function validDraftForStep(value, name) {
    if (!value || typeof value !== "object") return false;
    if (name === "nested_fraction") return value.kind === "nested_fraction" && [null,"whole","vegetable","tomato"].includes(value.referenceId) && [null,"multiply","add","divide"].includes(value.operation) && typeof value.numerator === "string" && value.numerator.length <= 16 && typeof value.denominator === "string" && value.denominator.length <= 16;
    if (name === "check") return value.kind === "reference_choice" && [null, "whole", "base", "outside"].includes(value.choiceId);
    if (typeof value.numerator !== "string" || value.numerator.length > 16 || typeof value.denominator !== "string" || value.denominator.length > 16) return false;
    return name === "practice" ? value.kind === "area_fraction" && [null, "A", "B", "C"].includes(value.figureId) :
      name === "transfer" && value.kind === "formula_fraction" && [null, "add", "multiply", "divide"].includes(value.operation);
  }
  function handleAction(action, el) {
    if (pending || hostBlocked || !session) return;
    if (action === "leave") { emit("leave"); return; }
    if (action === "resume") { emit("resume"); return; }
    if (session.status !== "active") return;
    const task = currentTask();
    if (action === "return-original") { emit("select_practice", { direction: "original" }); return; }
    if (session.practice?.task.presentation?.mode === "guided" && ["guide-back", "guide-next"].includes(action)) {
      if (action === "guide-next" && (guideStep === 0 ? !practiceAnswer.referenceId : !practiceAnswer.operation)) return;
      guideStep = Math.max(0, Math.min(2, guideStep + (action === "guide-next" ? 1 : -1))); render(); return;
    }
    if (session.practice && ["reference", "operation", "clear"].includes(action)) {
      if (action === "clear") { practiceAnswer = emptyPractice(); guideStep = 0; }
      else {
        const key = action === "reference" ? "referenceId" : "operation", value = el.getAttribute("data-value");
        if (practiceAnswer[key] === value) return;
        practiceAnswer[key] = value;
      }
      edited(); render(); return;
    }
    if (["choice", "figure", "formula", "clear"].includes(action)) {
      if (!session.currentStep?.task) return;
      if (action === "clear") task.draft = localDraft(null, task);
      else {
        const value = el.getAttribute("data-value");
        if (task.draft[action] === value) return;
        task.draft[action] = value;
      }
      edited(); render(); return;
    }
    if (action === "next-teach") { state.teachStep++; render(); return; }
    if (action === "prev-teach") { state.teachStep = Math.max(0, state.teachStep - 1); render(); return; }
    if (["start", "start-task", "next-task", "end-report"].includes(action)) { emit("next"); return; }
    if (action === "finish") { emit(el.getAttribute("data-testid") === "next" ? "next" : "finish"); return; }
    if (action === "pause") { emit("pause"); return; }
    if (action === "submit") { if (!invalidDivisionDraft()) emit("submit"); return; }
    if (action === "save") { emit("save_draft"); return; }
    if (action === "help") {
      const last = active().deliveries.filter(d => d.source === "reviewed_course").at(-1);
      if (last) { selectedHelpId = last.id; renderHelp(); publishCurrentState(); }
      else emit("request_help");
      return;
    }
    if (action === "help-back" || action === "help-next") {
      const delivery = currentDelivery();
      if (!delivery) return;
      if (delivery.status === "issued") {
        closeAfterAck = action === "help-back";
        nextAfterAck = action === "help-next";
        emit("ack_help", { deliveryId: delivery.id });
      } else if (action === "help-next") emit("request_help");
      else { selectedHelpId = null; closeHelp(); updateControls(); publishCurrentState(); }
    }
  }
  root.addEventListener("click", event => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled) return;
    handleAction(el.getAttribute("data-action"), el);
  });
  root.addEventListener("input", event => {
    const el = event.target;
    if (!el.matches("input[data-field]") || !session || pending || hostBlocked || session.status !== "active" || !session.currentStep?.task || invalidDivisionDraft()) return;
    const field = el.getAttribute("data-field");
    if (field !== "numerator" && field !== "denominator") return;
    if (session.practice) practiceAnswer[field] = el.value.slice(0, 16);
    else currentTask().draft[field] = el.value.slice(0, 16);
    if (el.value.length > 16) el.value = el.value.slice(0, 16);
    edited();
    const feedback = app.querySelector(".card > .feedback");
    if (feedback) { feedback.className = "feedback info"; feedback.textContent = "答案已修改，请重新提交。"; }
    app.querySelectorAll('[data-testid="next"]').forEach(n => n.remove());
    updateControls(); publishCurrentState();
  });
  root.addEventListener("change", event => {
    const el = event.target;
    if (!el.matches("select[data-adult-help]") || !session || pending || hostBlocked || session.status !== "active") return;
    if (["unknown", "none", "access_only", "math_hint", "answer"].includes(el.value)) adultHelp = el.value;
  });
  root.addEventListener("keydown", event => {
    if (!state.helpPanel.isOpen || !helpOverlay) return;
    if (event.key === "Escape") { event.preventDefault(); handleAction("help-back", null); }
    if (event.key === "Tab") {
      const buttons = [...helpOverlay.querySelectorAll("button:not(:disabled)")], first = buttons[0], last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  window.addEventListener("message", receive);
  app.innerHTML = '<div class="card"><p role="status">正在读取你的课堂…</p></div>';
  updateControls();
  post({ type: "studyc:lesson:ready" });
}
