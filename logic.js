export function isSubagent(session) {
  const header = session?.header;
  return header?.origin === "subagent" || (header?.delegationDepth ?? 0) > 0;
}

export function sessionTitleOf(events) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.type === "session/title" && typeof event.data?.title === "string" && event.data.title.length > 0) {
      return event.data.title;
    }
  }
  return undefined;
}

export function latestTurnEnd(events) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.type !== "turn/end") continue;
    let startTime = Number.NaN;
    for (let j = i - 1; j >= 0; j -= 1) {
      if (events[j]?.type === "turn/start") {
        startTime = events[j].time;
        break;
      }
    }
    return {
      seq: event.seq,
      time: event.time,
      turn: event.data?.turn,
      reason: event.data?.reason?.kind ?? "completed",
      startTime,
    };
  }
  return undefined;
}

export function workspaceTitleFor(workspaces, sessionId) {
  if (!Array.isArray(workspaces)) return undefined;
  for (const workspace of workspaces) {
    if (workspace?.sessionIds && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) {
      const title = typeof workspace.title === "string" ? workspace.title.trim() : "";
      const looksLikePath = /^(\/|~[\\/]|[A-Za-z]:[\\/]|\\\\)/.test(title);
      if (title.length > 0 && !looksLikePath) return title;
    }
  }
  return undefined;
}

export function questionWaitKind(request) {
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  if (questions.length === 0) return "generic";
  const intents = new Set();
  for (const question of questions) {
    const kind = question?.intent?.kind;
    if (typeof kind === "string" && kind.length > 0) intents.add(kind);
  }
  if (intents.size > 1) return "generic";
  if (intents.size === 1) {
    const [kind] = intents;
    if (kind === "approval") return "question-approval";
    if (kind === "plan-review") return "plan-review";
    return "generic";
  }
  const allChoice = questions.every((question) => Array.isArray(question?.options) && question.options.length > 0);
  return allChoice ? "choice" : "answer";
}

export function rootSessionId(sessionId, headerOf) {
  let id = sessionId;
  let root = sessionId;
  const seen = new Set();
  while (typeof id === "string" && id.length > 0 && !seen.has(id)) {
    seen.add(id);
    const header = headerOf(id);
    if (!header) break;
    root = id;
    const subagent = header.origin === "subagent" || (header.delegationDepth ?? 0) > 0;
    if (!subagent) break;
    const parent = header.parentSession;
    if (typeof parent !== "string" || parent.length === 0) break;
    if (!headerOf(parent)) break;
    id = parent;
  }
  return root;
}

export function staleSessionIds(enabledIds, existingIds) {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds ?? []);
  return enabledIds.filter((id) => !existing.has(id));
}
