/**
 * Physical-level View Redactor:
 * Strictly strips HostSecret, hidden tokens, hidden overlays, other players' private hands,
 * hidden actor stats, and host-only logs/proposals before sending state to any viewer or Persona Agent.
 */
export function redactStateFor(state, viewer = {}) {
  const seatId = viewer.seatId || '';
  const seat = seatId ? state.seats[seatId] : null;
  const effectiveRole = viewer.role || (seat ? seat.role : 'SPECTATOR');
  const isHostDm = effectiveRole === 'HOST_DM' && state.controlMode === 'HUMAN_HOST';

  const out = {
    roomId: state.roomId,
    name: state.name,
    rev: state.rev,
    controlMode: state.controlMode,
    copilotEnabled: !!state.copilotEnabled,
    rulePackId: state.rulePackId,
    ruleMode: state.ruleMode,
    turn: structuredClone(state.turn),
    seats: {},
    board: redactBoard(state.board, isHostDm),
    zones: {},
    cards: {},
    actors: {},
    log: [],
    mySeatId: seatId,
    myRole: effectiveRole,
    isRoomAdmin: !!(seat && seat.isAdmin),
    aiConfigured: !!(state.aiConfig && (state.aiConfig.apiKey || state.aiConfig.provider === 'ollama' || state.aiConfig.demoMode))
  };

  for (const [sid, s] of Object.entries(state.seats)) {
    out.seats[sid] = {
      id: s.id,
      name: s.name,
      role: s.role,
      isAdmin: !!s.isAdmin,
      isAi: !!s.isAi,
      online: !!s.online,
      agentId: s.agentId || null
    };
  }

  for (const [zid, z] of Object.entries(state.zones)) {
    const isOwnHand = z.type === 'HAND' && z.ownerSeatId === seatId;
    const isOtherHand = z.type === 'HAND' && z.ownerSeatId !== seatId;
    const isDeck = z.type === 'DECK';

    if (isHostDm) {
      out.zones[zid] = { ...z, cardIds: z.cardIds.slice(), count: z.cardIds.length };
      for (const cid of z.cardIds) {
        if (state.cards[cid]) out.cards[cid] = structuredClone(state.cards[cid]);
      }
      continue;
    }

    if (isDeck || isOtherHand) {
      // Never leak card IDs or faces of deck or other players' hands!
      out.zones[zid] = {
        id: z.id,
        name: z.name,
        type: z.type,
        ownerSeatId: z.ownerSeatId,
        cardIds: [],
        count: z.cardIds.length
      };
      continue;
    }

    out.zones[zid] = { ...z, cardIds: z.cardIds.slice(), count: z.cardIds.length };
    for (const cid of z.cardIds) {
      const c = state.cards[cid];
      if (!c) continue;
      if (isOwnHand || c.faceUp) {
        out.cards[cid] = structuredClone(c);
      } else {
        // Face-down table card: expose only position & back
        out.cards[cid] = {
          id: c.id,
          kind: c.kind,
          title: '暗置卡牌',
          description: '',
          icon: '🂠',
          faceUp: false,
          x: c.x,
          y: c.y,
          effects: []
        };
      }
    }
  }

  for (const [aid, a] of Object.entries(state.actors)) {
    if (!isHostDm && a.hidden) continue;
    const cleanActor = {
      id: a.id,
      name: a.name,
      kind: a.kind,
      seatId: a.seatId || null,
      avatar: a.avatar || '🕵️',
      statuses: (a.statuses || []).slice(),
      hidden: isHostDm ? !!a.hidden : false,
      stats: {},
      skills: (isHostDm || a.seatId === seatId) ? structuredClone(a.skills || {}) : {}
    };
    for (const [k, st] of Object.entries(a.stats || {})) {
      if (isHostDm || st.visible === 'public' || (st.visible === 'owner' && a.seatId === seatId)) {
        cleanActor.stats[k] = { ...st };
      }
    }
    if (isHostDm && a.secret) cleanActor.secret = a.secret;
    out.actors[aid] = cleanActor;
  }

  out.log = (state.log || []).filter(entry => {
    if (isHostDm) return true;
    if (entry.visibility === 'hostOnly') return false;
    if (Array.isArray(entry.to) && entry.to.length) {
      return entry.to.includes(seatId) || entry.bySeatId === seatId;
    }
    return true;
  });

  if (isHostDm) {
    out.proposals = structuredClone(state.proposals || []);
    out.secret = {
      worldTruth: state.secret.worldTruth,
      prepPool: structuredClone(state.secret.prepPool || []),
      personaIds: Object.keys(state.secret.personas || {})
    };
    out.budgetLimits = { ...state.budgetLimits };
  }

  return out;
}

function redactBoard(board, isHostDm) {
  const b = board || { w: 1600, h: 1000, grid: { enabled: true, size: 64 }, fog: { enabled: false, ops: [] }, tokens: [], overlays: [] };
  return {
    name: b.name || '主桌面',
    imgData: b.imgData || '',
    w: b.w || 1600,
    h: b.h || 1000,
    grid: { ...(b.grid || { enabled: true, size: 64 }) },
    fog: { enabled: !!(b.fog && b.fog.enabled), ops: b.fog && b.fog.enabled ? structuredClone(b.fog.ops || []) : [] },
    tokens: (b.tokens || [])
      .filter(t => isHostDm || !t.hidden)
      .map(t => {
        const copy = { ...t };
        if (!isHostDm) delete copy.kpNote;
        return copy;
      }),
    overlays: (b.overlays || []).filter(o => isHostDm || o.revealed).map(o => ({ ...o }))
  };
}
