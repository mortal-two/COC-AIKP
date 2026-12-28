/**
 * Per-Agent Isolated 3-Tier Memory Store:
 * - Each agent ("director" and every "persona:<id>") keeps its own isolated memory.
 * - L1 workingWindow    : last N witnessed events (presence-filtered for personas!)
 * - L2 structuredFacts  : compact facts, clues, relationships, open threads / personal goals
 * - L3 episodicSummaries: compressed summaries of older turns
 * - Synchronized rollback with RoomState.rev so undo never leaves stale AI memories!
 */
const MAX_WORKING_WINDOW = 12;
const MAX_CHECKPOINTS = 25;

export function createEmptyMemory(agentId, init = {}) {
  return {
    agentId,
    rev: init.rev || 1,
    workingWindow: [],
    structuredFacts: {
      knownLocations: { ...(init.knownLocations || {}) },
      knownClues: { ...(init.knownClues || {}) },
      relationships: { ...(init.relationships || {}) },
      openThreads: Array.isArray(init.openThreads) ? init.openThreads.slice() : [],
      personalGoals: Array.isArray(init.personalGoals) ? init.personalGoals.slice() : []
    },
    episodicSummaries: []
  };
}

export class MemoryStore {
  constructor(initial = null) {
    this.memories = {};    // agentId -> AgentMemory
    this.checkpoints = []; // [{ rev, snapshot }]
    if (initial && initial.memories) {
      this.memories = structuredClone(initial.memories);
    } else {
      this.ensure('director');
    }
  }

  ensure(agentId, init = {}) {
    if (!this.memories[agentId]) {
      this.memories[agentId] = createEmptyMemory(agentId, init);
    }
    return this.memories[agentId];
  }

  get(agentId) {
    return this.ensure(agentId);
  }

  listAgentIds() {
    return Object.keys(this.memories);
  }

  /**
   * Presence-filtered event ingestion:
   * - "director" witnesses everything.
   * - Persona agents ONLY witness events where their agentId is listed in witnessAgentIds
   *   (e.g., same scene & public, or addressed directly to them).
   */
  recordEvent(rev, event, witnessAgentIds = []) {
    const entry = {
      rev,
      ts: event.ts || Date.now(),
      by: event.byName || '系统',
      text: String(event.text || '').slice(0, 320),
      scene: event.scene || ''
    };
    const targets = new Set(['director', ...witnessAgentIds]);
    for (const aid of targets) {
      const mem = this.ensure(aid);
      mem.rev = rev;
      mem.workingWindow.push(entry);
      if (mem.workingWindow.length > MAX_WORKING_WINDOW) {
        const overflow = mem.workingWindow.splice(0, mem.workingWindow.length - MAX_WORKING_WINDOW);
        this.compactOverflowDeterministic(mem, overflow);
      }
    }
  }

  compactOverflowDeterministic(mem, overflow) {
    if (!overflow.length) return;
    const fromRev = overflow[0].rev;
    const toRev = overflow[overflow.length - 1].rev;
    const snippet = overflow.map(e => `${e.by}: ${e.text.slice(0, 60)}`).join('；');
    mem.episodicSummaries.push({ fromRev, toRev, summary: snippet.slice(0, 260) });
    if (mem.episodicSummaries.length > 20) {
      mem.episodicSummaries = mem.episodicSummaries.slice(-20);
    }
  }

  applyStructuredUpdate(agentId, rev, patch = {}) {
    const mem = this.ensure(agentId);
    mem.rev = Math.max(mem.rev, rev);
    if (patch.knownLocations && typeof patch.knownLocations === 'object') {
      Object.assign(mem.structuredFacts.knownLocations, patch.knownLocations);
    }
    if (patch.knownClues && typeof patch.knownClues === 'object') {
      Object.assign(mem.structuredFacts.knownClues, patch.knownClues);
    }
    if (patch.relationships && typeof patch.relationships === 'object') {
      for (const [k, v] of Object.entries(patch.relationships)) {
        mem.structuredFacts.relationships[k] = {
          ...(mem.structuredFacts.relationships[k] || { attitude: '中立', trust: 0, notes: '' }),
          ...v
        };
      }
    }
    if (Array.isArray(patch.openThreads)) {
      mem.structuredFacts.openThreads = patch.openThreads.map(String).slice(0, 20);
    }
    if (Array.isArray(patch.personalGoals)) {
      mem.structuredFacts.personalGoals = patch.personalGoals.map(String).slice(0, 12);
    }
    if (typeof patch.summary === 'string' && patch.summary.trim()) {
      mem.episodicSummaries.push({
        fromRev: patch.fromRev || rev,
        toRev: rev,
        summary: patch.summary.trim().slice(0, 300)
      });
    }
    return mem;
  }

  checkpoint(rev) {
    this.checkpoints.push({ rev, snapshot: structuredClone(this.memories) });
    if (this.checkpoints.length > MAX_CHECKPOINTS) this.checkpoints.shift();
  }

  rollbackTo(targetRev) {
    const revNum = Number(targetRev);
    for (let i = this.checkpoints.length - 1; i >= 0; i--) {
      if (this.checkpoints[i].rev <= revNum) {
        this.memories = structuredClone(this.checkpoints[i].snapshot);
        this.checkpoints = this.checkpoints.slice(0, i + 1);
        return true;
      }
    }
    // Fallback: prune workingWindow & episodicSummaries newer than targetRev
    for (const mem of Object.values(this.memories)) {
      mem.workingWindow = mem.workingWindow.filter(e => e.rev <= revNum);
      mem.episodicSummaries = mem.episodicSummaries.filter(s => s.toRev <= revNum);
      mem.rev = Math.min(mem.rev, revNum);
    }
    return true;
  }

  formatForPrompt(agentId) {
    const mem = this.ensure(agentId);
    const lines = [];
    const f = mem.structuredFacts;
    const locs = Object.entries(f.knownLocations);
    if (locs.length) lines.push('【已知地点】' + locs.map(([k, v]) => `${k}: ${v}`).join('；'));
    const clues = Object.entries(f.knownClues);
    if (clues.length) lines.push('【已知线索】' + clues.map(([k, v]) => `${k}: ${v}`).join('；'));
    const rels = Object.entries(f.relationships);
    if (rels.length) {
      lines.push('【人物关系】' + rels.map(([k, v]) => `${k}(${v.attitude}, 信任${v.trust}${v.notes ? ': ' + v.notes : ''})`).join('；'));
    }
    if (f.openThreads && f.openThreads.length) lines.push('【未收束伏笔】' + f.openThreads.join('；'));
    if (f.personalGoals && f.personalGoals.length) lines.push('【个人目标】' + f.personalGoals.join('；'));
    if (mem.episodicSummaries.length) {
      lines.push('【过往纪要】\n' + mem.episodicSummaries.slice(-4).map(s => `- ${s.summary}`).join('\n'));
    }
    if (mem.workingWindow.length) {
      lines.push('【近期亲历事件】\n' + mem.workingWindow.slice(-8).map(e => `- [${e.by}] ${e.text}`).join('\n'));
    }
    return lines.join('\n') || '（暂无历史记忆）';
  }

  serialize() {
    return { memories: structuredClone(this.memories) };
  }
}
