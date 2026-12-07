import { createHash } from "node:crypto";

export const REVIEWED_LESSON_SHA256 = "d83c3c5dfd6cc50e4164fecb6b2c983ecf615e1e32de3dc115aaecc7eb666953";
export const LESSON_BRIDGE_PROTOCOL = "studyc.openmaic.lesson.v1";

/** Adapt the audited OpenMAIC document, preserving its renderer, layout and SVGs.
 * This runs on the server/build machine. It never edits the frozen course asset.
 */
export function buildStudyCLessonHtml(html, { sessionId, nonce }) {
  if (typeof html !== "string" || createHash("sha256").update(html).digest("hex") !== REVIEWED_LESSON_SHA256)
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
  const choiceIds = { "整块地": "whole", "蔬菜地": "base", "没有种菜的部分": "outside" };
  const choices = { whole: "整块地", base: "蔬菜地", outside: "没有种菜的部分" };
  const formulas = { add: "3/5+2/3", multiply: "3/5×2/3", divide: "3/5÷2/3" };
  let session = null, pending = null, dirty = false, error = "", saveTimer = null, hostBlocked = false;
  let selectedHelpId = null, closeAfterAck = false, nextAfterAck = false, adultHelp = "unknown";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const post = data => window.parent.postMessage({ protocol: config.protocol, sessionId: config.sessionId, nonce: config.nonce, ...data }, "*");
  function answer() {
    const t = currentTask(), d = t.draft;
    if (!session?.currentStep?.task) return null;
    if (t.id === "check") return { kind: "reference_choice", choiceId: choiceIds[d.choice] ?? null };
    if (t.id === "practice") return { kind: "area_fraction", figureId: d.figure, numerator: d.numerator, denominator: d.denominator };
    return { kind: "formula_fraction", operation: Object.keys(formulas).find(k => formulas[k] === d.formula) ?? null, numerator: d.numerator, denominator: d.denominator };
  }
  function localDraft(a, task) {
    if (!a) return emptyDraft(task.kind);
    if (a.kind === "reference_choice") return { choice: choices[a.choiceId] ?? null };
    if (a.kind === "area_fraction") return { figure: a.figureId, numerator: a.numerator, denominator: a.denominator };
    return { formula: formulas[a.operation] ?? null, numerator: a.numerator, denominator: a.denominator };
  }
  function equivalent(a, b) {
    if (a === null || b === null) return a === b;
    if (!a || !b || a.kind !== b.kind) return false;
    return a.kind === "reference_choice" ? a.choiceId === b.choiceId : a.numerator === b.numerator && a.denominator === b.denominator &&
      (a.kind === "area_fraction" ? a.figureId === b.figureId : a.operation === b.operation);
  }
  function emit(action, extra = {}) {
    if (!session || pending || hostBlocked || !session.currentStep && action !== "leave") return;
    if (session.status !== "active" && !["resume", "finish", "leave"].includes(action)) return;
    clearTimeout(saveTimer);
    error = "";
    pending = { type: "studyc:lesson:action", requestId: crypto.randomUUID(), action,
      expectedVersion: session.version, stepId: session.currentStep?.id ?? null,
      draftRevision: session.draft.revision, answer: answer(), edited: dirty,
      ...(action === "submit" ? { adultHelp } : {}), ...extra };
    updateControls();
    post(pending);
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (dirty && !pending && session?.status === "active") emit("save_draft"); }, 700);
  }
  function edited() {
    dirty = true;
    currentTask().draftRevision = session.draft.revision + 1;
    currentTask().validationMessage = null;
    error = "";
    post({ type: "studyc:lesson:draft", expectedVersion: session.version, stepId: session.currentStep.id,
      draftRevision: session.draft.revision, answer: answer(), edited: true });
    scheduleSave();
  }
  canAdvanceTask = () => !!session?.capabilities.canNext && !dirty && !pending;
  renderTask = function () {
    const result = nativeRenderTask();
    // Native renderer keeps its exact picture/options/fields. Feedback is
    // sourced from the last authenticated receipt, never gradeTask().
    const choices = { unknown: "不清楚，先如实保留", none: "没有帮助，自己完成", access_only: "只帮忙读题或按原话输入", math_hint: "给过数学提示", answer: "讲过做法或答案" };
    const helpInput = `<details class="small" style="margin-top:16px"><summary>这次有人帮忙吗？</summary>
      <label style="display:block;margin-top:10px">本次成人帮助
        <select data-adult-help aria-label="本次成人帮助" style="display:block;max-width:100%;min-height:44px;margin:8px 0;font:inherit;padding:8px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text)">
          ${Object.entries(choices).map(([value, label]) => `<option value="${value}" ${adultHelp === value ? "selected" : ""}>${label}</option>`).join("")}
        </select></label><p class="small">得到帮助的进步也会保留，与独立完成分开记录。</p></details>`;
    return result.replace('<div class="btn-row">', helpInput + '<div class="btn-row">');
  };
  feedbackExtra = feedbackHint = () => {
    const last = session?.attempts.at(-1);
    return escape(last?.grade.feedback ?? "");
  };
  renderReport = function () {
    const p = session.progress;
    return `<div class="card"><div class="kicker">本次课堂记录</div><h1>本次课堂小结</h1>
      <p>这次尝试了 ${p.attemptedTasks} / ${p.totalTasks} 道题，保存了 ${p.submissionCount} 次作答。</p>
      <p>确认看过 ${p.acknowledgedHints} 次提示或讲解。</p>
      <p class="muted">完成课堂不等于完全掌握。没有作答的部分，暂不判断会不会。</p>
      <p class="small">原始答案、订正和帮助记录已保存在 StudyC，回来可以继续查看。</p>
      <div class="btn-row">${session.status === "completed" ? '<button class="btn btn-primary" data-action="leave">回到我的课程</button>' : '<button class="btn btn-primary" data-action="end-report">结束并保存记录</button>'}</div></div>`;
  };
  function currentDelivery() { return session?.deliveries.find(d => d.id === selectedHelpId) ?? null; }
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
    root.querySelectorAll("button[data-action],input[data-field],select[data-adult-help]").forEach(el => {
      const action = el.getAttribute("data-action");
      el.disabled = disabled;
      if (!pending && !hostBlocked && session && (action === "resume" && session.capabilities.canResume || action === "leave" && session.status === "completed")) el.disabled = false;
      if (!disabled && action === "submit") el.disabled = !dirty && !session.capabilities.canSubmit;
      if (!disabled && (action === "next-task" || action === "end-report")) el.disabled = dirty || !session.capabilities.canNext;
      if (!disabled && action === "help") el.disabled = !session.capabilities.canRequestHelp && !session.deliveries.some(d => d.status === "acknowledged");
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
      state: { phase: state.phase, currentTask: { taskId: session?.currentStep?.task?.id ?? null, phase: state.phase,
        draftAnswer: session ? answer() : null, draftRevision: session?.draft.revision ?? 0,
        draftStatus: dirty ? "local_unsubmitted" : "server_saved_not_new_evidence", canAdvance: canAdvanceTask() },
        submissions: (session?.attempts ?? []).map(a => ({ taskId: session.currentStep?.task?.id, attemptNumber: a.number,
          answer: a.answer, correct: a.grade.status === "correct", helpLevel: a.helpLevel, submittedAt: a.createdAt })),
        helpPanel: { isOpen: state.helpPanel.isOpen, displayedLevel: state.helpPanel.displayedLevel },
        deliveredHelp: (session?.deliveries ?? []).filter(d => d.status === "acknowledged").map(d => ({ id: d.id, text: d.text, level: d.level })),
        progress: session?.progress ?? null } };
  };
  function receive(event) {
    const message = event.data;
    if (event.source !== window.parent || !message || message.type !== "studyc:lesson:state" || message.protocol !== config.protocol || message.sessionId !== config.sessionId || message.nonce !== config.nonce) return;
    const next = message.session;
    if (!next || next.id !== config.sessionId || next.runtime !== "mkt-002.classroom.v1" || !Number.isInteger(next.version) || session && next.version < session.version) return;
    if (pending && message.requestId !== pending.requestId) return;
    const previousStep = session?.currentStep?.id;
    const local = session ? answer() : null;
    const restored = message.localDraft;
    const restoreLocal = restored?.edited === true && restored.stepId === next.currentStep?.id && restored.version === next.version &&
      restored.revision === next.draft.revision && validDraftForStep(restored.answer, next.currentStep?.name);
    const savedLocal = dirty && session && next.draft.revision > session.draft.revision && equivalent(local, next.draft.answer);
    // An AI delivery/state refresh may arrive before the debounce saves local
    // input. Only this document's successful command receipt can replace it.
    const preserve = !savedLocal && dirty && previousStep === next.currentStep?.id && (!!message.error || !message.requestId);
    pending = null;
    hostBlocked = message.blocked === true;
    session = next;
    error = typeof message.error === "string" ? message.error.slice(0, 1000) : "";
    dirty = restoreLocal || preserve;
    const name = next.currentStep?.name;
    state.phase = next.status === "completed" || name === "report" ? "report" : name === "teaching" ? "teach" : name === "opening" ? "opening" : "task";
    state.taskIndex = Math.max(0, TASK_DEFS.findIndex(t => t.id === name));
    state.needSupplement = next.adaptation.path === "supplement";
    if (previousStep !== next.currentStep?.id) { state.teachStep = 0; selectedHelpId = null; adultHelp = "unknown"; }
    const task = currentTask();
    task.draft = localDraft(restoreLocal ? restored.answer : preserve ? local : next.draft.answer, task);
    task.draftRevision = next.draft.revision + (dirty ? 1 : 0);
    task.submissions = next.attempts.map(a => ({ taskId: task.id, answer: localDraft(a.answer, task), correct: a.grade.status === "correct",
      // Only the current submitted answer may activate native feedback. The
      // host's canNext remains authoritative even when a field is edited back.
      draftRevision: !dirty && equivalent(a.answer, next.draft.answer) && !next.capabilities.canSubmit ? task.draftRevision : -1,
      hintsSeenBeforeSubmit: [], helpLevel: a.helpLevel, submittedAt: Date.parse(a.createdAt) }));
    const issued = next.deliveries.find(d => d.status === "issued");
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
    if (["choice", "figure", "formula", "clear"].includes(action)) {
      if (!session.currentStep?.task) return;
      if (action === "clear") task.draft = emptyDraft(task.kind);
      else {
        const value = el.getAttribute("data-value");
        if (task.draft[action] === value) return;
        task.draft[action] = value;
      }
      edited(); render(); return;
    }
    if (action === "next-teach") { state.teachStep++; render(); return; }
    if (["start", "start-task", "next-task", "end-report"].includes(action)) { emit("next"); return; }
    if (action === "finish") { emit(el.getAttribute("data-testid") === "next" ? "next" : "finish"); return; }
    if (action === "pause") { emit("pause"); return; }
    if (action === "submit") { emit("submit"); return; }
    if (action === "save") { emit("save_draft"); return; }
    if (action === "help") {
      const last = session.deliveries.filter(d => d.source === "reviewed_course").at(-1);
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
    if (!el.matches("input[data-field]") || !session || pending || hostBlocked || session.status !== "active" || !session.currentStep?.task) return;
    const field = el.getAttribute("data-field");
    if (field !== "numerator" && field !== "denominator") return;
    currentTask().draft[field] = el.value.slice(0, 16);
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
