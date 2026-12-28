import { uid, ensureZone, shuffleDeck, drawCards, moveCard, spawnCard, findCardZone } from './deck.js';
import { rollExpr, rollCocCheck } from './dice.js';
import { DEFAULT_BUDGET, validateAndClampEffects, runEffects } from './dsl.js';

const MAX_HISTORY = 30;
const MAX_LOGS = 500;

export function createRoomState(opts = {}) {
  const controlMode = opts.controlMode === 'AI_AUTONOMOUS' ? 'AI_AUTONOMOUS' : 'HUMAN_HOST';
  const preset = opts.preset || {};
  const state = {
    roomId: opts.roomId || uid('room'),
    name: String(opts.name || preset.name || '未命名桌面').slice(0, 60),
    password: opts.password ? String(opts.password) : null,
    rev: 1,
    controlMode,
    copilotEnabled: false, // Pull-only, defaults to OFF in HUMAN_HOST
    rulePackId: preset.id || 'custom',
    ruleMode: preset.ruleMode === '7e' ? '7e' : 'house',
    budgetLimits: { ...DEFAULT_BUDGET, ...(preset.budgetLimits || {}) },
    turn: {
      round: 1,
      activeSeatId: null,
      phase: 'FREE',
      pendingCheck: null
    },
    seats: {},
    board: structuredClone(preset.board || {
      name: '主桌面',
      imgData: '',
      w: 1600,
      h: 1000,
      grid: { enabled: true, size: 64 },
      fog: { enabled: false, ops: [] },
      tokens: [],
      overlays: []
    }),
    zones: {},
    cards: {},
    actors: {},
    log: [],
    proposals: [],
    aiConfig: {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      fastModel: '',
      apiKey: '',
      demoMode: true // Works out of the box for offline testing until KP enters a real key
    },
    secret: {
      worldTruth: preset.worldTruth || '',
      prepPool: structuredClone(preset.prepPool || []),
      personas: structuredClone(preset.personas || {}), // agentId -> PersonaConfig
      directorNotes: []
    }
  };

  ensureZone(state, 'table', { name: '公共桌面', type: 'TABLE' });
  ensureZone(state, 'deck_main', { name: preset.mainDeckName || '事件牌库', type: 'DECK' });
  ensureZone(state, 'discard', { name: '弃牌堆', type: 'DISCARD' });

  for (const z of (preset.zones || [])) {
    ensureZone(state, z.id, z);
  }
  for (const c of (preset.cards || [])) {
    spawnCard(state, c, c.zoneId || 'deck_main', { faceUp: c.faceUp });
  }
  if (state.zones.deck_main && state.zones.deck_main.cardIds.length > 1) {
    shuffleDeck(state, 'deck_main');
  }
  for (const a of (preset.actors || [])) {
    const id = a.id || uid('act');
    state.actors[id] = structuredClone({ ...a, id });
  }

  appendLog(state, {
    kind: 'sys',
    visibility: 'public',
    text: controlMode === 'AI_AUTONOMOUS'
      ? `🤖 已创建全自动 AI DM 局「${state.name}」：全员均为玩家视角，防剧透模式已开启。`
      : `🎭 已创建真人主持桌「${state.name}」：AI 副驾默认关闭，需要时可在顶栏开启并按需点名。`
  });

  return state;
}

export function appendLog(state, entry) {
  const item = {
    id: uid('log'),
    ts: Date.now(),
    rev: state.rev,
    kind: entry.kind || 'sys', // sys | talk | dice | card | ai | persona
    visibility: entry.visibility === 'hostOnly' ? 'hostOnly' : 'public',
    to: Array.isArray(entry.to) ? entry.to : null,
    bySeatId: entry.bySeatId || null,
    byName: entry.byName || '',
    agentId: entry.agentId || null,
    scene: entry.scene || state.board.name || '主桌面',
    text: String(entry.text || '')
  };
  state.log.unshift(item);
  if (state.log.length > MAX_LOGS) state.log.length = MAX_LOGS;
  return item;
}

export class RoomHistory {
  constructor() {
    this.snapshots = []; // [{ rev, stateJson }]
  }
  record(state) {
    const clean = structuredClone(state);
    // Never store raw apiKey inside undo snapshots
    if (clean.aiConfig) clean.aiConfig = { ...clean.aiConfig, apiKey: '' };
    this.snapshots.push({ rev: state.rev, data: clean });
    if (this.snapshots.length > MAX_HISTORY) this.snapshots.shift();
  }
  rollbackTo(state, targetRev) {
    const revNum = Number(targetRev);
    let pick = null;
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (this.snapshots[i].rev <= revNum) {
        pick = this.snapshots[i];
        this.snapshots = this.snapshots.slice(0, i + 1);
        break;
      }
    }
    if (!pick) return null;
    const restored = structuredClone(pick.data);
    // Preserve live session connections & apiKey
    restored.aiConfig = { ...restored.aiConfig, apiKey: state.aiConfig?.apiKey || '' };
    for (const [sid, s] of Object.entries(state.seats)) {
      if (restored.seats[sid]) restored.seats[sid].online = s.online;
    }
    return restored;
  }
}

export function joinSeat(state, { seatId, name, role, isAdmin = false, isAi = false, agentId = null }) {
  const id = seatId || uid('seat');
  const existing = state.seats[id];
  const finalRole = existing
    ? existing.role
    : (role || (state.controlMode === 'HUMAN_HOST' && isAdmin ? 'HOST_DM' : 'PLAYER'));

  state.seats[id] = {
    id,
    name: String(name || (finalRole === 'HOST_DM' ? '守密人' : '玩家')).slice(0, 32),
    role: finalRole,
    isAdmin: existing ? existing.isAdmin : !!isAdmin,
    isAi: existing ? existing.isAi : !!isAi,
    online: true,
    agentId: agentId || (existing ? existing.agentId : null)
  };

  if (finalRole === 'PLAYER' || finalRole === 'AI_ALLY') {
    ensureZone(state, `hand_${id}`, { name: `${state.seats[id].name} 的手牌`, type: 'HAND', ownerSeatId: id });
    const hasActor = Object.values(state.actors).some(a => a.seatId === id);
    if (!hasActor) {
      const aid = uid('pc');
      state.actors[aid] = {
        id: aid,
        name: state.seats[id].name,
        kind: isAi ? 'AI_ALLY' : 'PC',
        seatId: id,
        avatar: isAi ? '🤖' : '🕵️',
        hidden: false,
        statuses: [],
        stats: {
          hp: { label: '体力', cur: 11, max: 11, visible: 'public' },
          san: { label: '理智', cur: 60, max: 99, visible: 'public' },
          luck: { label: '幸运', cur: 55, max: 99, visible: 'owner' }
        },
        skills: { 侦查: 60, 聆听: 50, 图书馆使用: 55, 心理学: 45, 潜行: 45, 格斗: 50, 闪避: 40, 急救: 45 }
      };
      if (!state.board.tokens.some(t => t.actorId === aid)) {
        const idx = state.board.tokens.length;
        state.board.tokens.push({
          id: uid('tok'),
          kind: isAi ? 'ai_ally' : 'pc',
          actorId: aid,
          label: state.seats[id].name,
          icon: isAi ? '🤖' : '🕵️',
          x: Number((0.22 + (idx % 5) * 0.14).toFixed(3)),
          y: Number((0.55 + Math.floor(idx / 5) * 0.12).toFixed(3)),
          hidden: false,
          kpNote: ''
        });
      }
    }
  }
  return state.seats[id];
}

/**
 * Bidirectional Hot Handoff: HUMAN_HOST <-> AI_AUTONOMOUS
 * Preserves exact board/cards/actors/logs while immediately flipping admin seat permissions & view isolation.
 */
export function handoffControlMode(state, adminSeatId, targetMode) {
  const seat = state.seats[adminSeatId];
  if (!seat || (!seat.isAdmin && seat.role !== 'HOST_DM')) {
    throw new Error('只有房主可执行主持模式热交接');
  }
  if (targetMode !== 'HUMAN_HOST' && targetMode !== 'AI_AUTONOMOUS') {
    throw new Error('无效的目标模式: ' + targetMode);
  }
  if (state.controlMode === targetMode) return { changed: false, mode: targetMode };

  state.rev += 1;
  state.controlMode = targetMode;

  if (targetMode === 'AI_AUTONOMOUS') {
    // Cancel pending copilot proposals, demote HOST_DM to PLAYER + ROOM_ADMIN so they get zero spoilers!
    state.proposals = state.proposals.map(p => (p.status === 'PENDING' ? { ...p, status: 'EXPIRED' } : p));
    seat.role = 'PLAYER';
    seat.isAdmin = true;
    joinSeat(state, { seatId: seat.id, name: seat.name, role: 'PLAYER', isAdmin: true });
    appendLog(state, {
      kind: 'sys',
      visibility: 'public',
      text: `🔄 房主「${seat.name}」已将主持权热交接给全自动 AI DM，并切换为纯玩家视角入局！`
    });
  } else {
    // Human admin takes over as HOST_DM
    seat.role = 'HOST_DM';
    seat.isAdmin = true;
    state.turn.phase = 'FREE';
    appendLog(state, {
      kind: 'sys',
      visibility: 'public',
      text: `🔄 房主「${seat.name}」已接管为真人主持桌（AI 退回点名副驾模式）。`
    });
  }
  return { changed: true, mode: targetMode, rev: state.rev };
}

/**
 * Execute a deterministic desktop action with permission enforcement.
 */
export function applyEngineAction(state, seatId, action, opts = {}) {
  const bypassPerm = !!opts.bypassPerm; // Used for approved AI DM / Copilot actions
  const seat = seatId ? state.seats[seatId] : null;
  const isHost = bypassPerm || !!(seat && seat.role === 'HOST_DM' && state.controlMode === 'HUMAN_HOST');
  const canAct = bypassPerm || !!(seat && seat.role !== 'SPECTATOR');

  if (!canAct) throw new Error('观察者只读，无法执行桌面操作');
  if (!action || !action.op) throw new Error('缺少操作类型 op');

  const sfx = [];
  const emittedLogs = [];
  const log = entry => {
    const e = appendLog(state, entry);
    emittedLogs.push(e);
    return e;
  };

  state.rev += 1;

  switch (action.op) {
    case 'talk': {
      const text = String(action.text || '').trim().slice(0, 1000);
      if (!text) break;
      const to = Array.isArray(action.to) && action.to.length ? action.to : null;
      log({
        kind: action.kind || 'talk',
        visibility: action.visibility || 'public',
        to,
        bySeatId: seat ? seat.id : null,
        byName: action.byName || (seat ? seat.name : 'AI DM'),
        agentId: action.agentId || null,
        text
      });
      break;
    }

    case 'roll_dice': {
      const res = rollExpr(action.expr || '1d100');
      const who = action.byName || (seat ? seat.name : '系统');
      const reason = action.reason ? `（${String(action.reason).slice(0, 40)}）` : '';
      log({
        kind: 'dice',
        visibility: action.secret && isHost ? 'hostOnly' : 'public',
        bySeatId: seat ? seat.id : null,
        byName: who,
        text: `🎲 ${who} 掷骰 ${res.expr}${reason} = ${res.total}`
      });
      sfx.push('dice');
      return { rev: state.rev, result: res, logs: emittedLogs, sfx };
    }

    case 'roll_check': {
      const actor = action.actorId
        ? state.actors[action.actorId]
        : Object.values(state.actors).find(a => a.seatId === seatId);
      const skill = String(action.skill || '侦查').slice(0, 32);
      const targetVal = action.target != null
        ? Number(action.target)
        : ((actor && actor.skills && actor.skills[skill]) || (actor && actor.stats && actor.stats[skill]?.cur) || 50);
      const res = rollCocCheck(targetVal, {
        bp: action.bp || 'normal',
        difficulty: action.difficulty || 'regular',
        ruleMode: state.ruleMode
      });
      const who = actor ? actor.name : (seat ? seat.name : '角色');
      log({
        kind: 'dice',
        visibility: 'public',
        bySeatId: seat ? seat.id : null,
        byName: who,
        text: `🎲 ${who} 检定「${skill}」出目 ${res.roll}/${res.effectiveTarget} → ${res.label}`
      });
      if (state.turn.pendingCheck && (!state.turn.pendingCheck.seatId || state.turn.pendingCheck.seatId === seatId)) {
        state.turn.pendingCheck = null;
        state.turn.phase = 'FREE';
      }
      sfx.push('dice');
      return { rev: state.rev, result: res, logs: emittedLogs, sfx };
    }

    case 'request_check': {
      if (!isHost) throw new Error('仅主持方或 AI DM 可发起检定弹窗');
      state.turn.pendingCheck = {
        id: uid('chk'),
        seatId: action.seatId || null,
        skill: String(action.skill || '侦查').slice(0, 32),
        difficulty: action.difficulty || 'regular',
        reason: String(action.reason || '').slice(0, 120)
      };
      state.turn.phase = 'WAITING_CHECK';
      const targetSeat = action.seatId && state.seats[action.seatId] ? state.seats[action.seatId].name : '全员';
      log({
        kind: 'sys',
        visibility: 'public',
        text: `📢 发起检定：请「${targetSeat}」进行【${state.turn.pendingCheck.skill}】检定${state.turn.pendingCheck.reason ? `（${state.turn.pendingCheck.reason}）` : ''}`
      });
      sfx.push('bell');
      break;
    }

    case 'shuffle_deck': {
      const zid = action.zoneId || 'deck_main';
      if (!isHost && state.zones[zid]?.ownerSeatId !== seatId) throw new Error('无权洗此牌堆');
      const count = shuffleDeck(state, zid);
      log({ kind: 'card', visibility: 'public', text: `🔀 洗混了「${state.zones[zid].name}」（共 ${count} 张）` });
      break;
    }

    case 'draw_card': {
      const deckId = action.deckZoneId || 'deck_main';
      const toZoneId = action.toZoneId === 'self_hand'
        ? `hand_${seatId}`
        : (action.toZoneId || (isHost ? 'table' : `hand_${seatId}`));
      if (!isHost && state.zones[toZoneId]?.type === 'HAND' && state.zones[toZoneId]?.ownerSeatId !== seatId) {
        throw new Error('不能把牌抽进他人手牌');
      }
      const drawn = drawCards(state, deckId, toZoneId, action.count || 1, { faceUp: action.faceUp });
      const who = seat ? seat.name : 'AI DM';
      log({
        kind: 'card',
        visibility: 'public',
        bySeatId: seat ? seat.id : null,
        text: `🃏 ${who} 从「${state.zones[deckId].name}」抽取了 ${drawn.length} 张牌到「${state.zones[toZoneId].name}」`
      });
      sfx.push('card');
      return { rev: state.rev, drawn: drawn.map(c => c.id), logs: emittedLogs, sfx };
    }

    case 'move_card': {
      const src = findCardZone(state, action.cardId);
      if (!isHost && src && src.type === 'HAND' && src.ownerSeatId !== seatId) {
        throw new Error('不能移动他人私有手牌');
      }
      const toZoneId = action.toZoneId || (src ? src.id : 'table');
      const card = moveCard(state, action.cardId, toZoneId, {
        faceUp: action.faceUp,
        x: action.x,
        y: action.y
      });
      if (src && src.id !== toZoneId) {
        log({
          kind: 'card',
          visibility: 'public',
          bySeatId: seat ? seat.id : null,
          text: `🃏 ${seat ? seat.name : 'AI DM'} 将卡牌「${card.faceUp ? card.title : '暗置卡牌'}」放到「${state.zones[toZoneId].name}」`
        });
      }
      break;
    }

    case 'flip_card': {
      const card = state.cards[action.cardId];
      if (!card) throw new Error('卡牌不存在');
      const src = findCardZone(state, card.id);
      if (!isHost && src && src.type === 'HAND' && src.ownerSeatId !== seatId) throw new Error('无权翻看他人手牌');
      card.faceUp = typeof action.faceUp === 'boolean' ? action.faceUp : !card.faceUp;
      log({
        kind: 'card',
        visibility: 'public',
        text: card.faceUp ? `🃏 翻开了卡牌「${card.title}」` : '🃏 将一张卡牌翻面暗置'
      });
      break;
    }

    case 'play_card': {
      const card = state.cards[action.cardId];
      if (!card) throw new Error('卡牌不存在');
      const src = findCardZone(state, card.id);
      if (!isHost && src && src.type === 'HAND' && src.ownerSeatId !== seatId) throw new Error('不能打出他人手牌');
      if (card.charges != null && card.charges <= 0) throw new Error('该道具使用次数已耗尽');
      if (card.charges != null) card.charges -= 1;
      if (action.moveToTable !== false && src && src.type === 'HAND') {
        moveCard(state, card.id, 'table', { faceUp: true });
      }
      const who = seat ? seat.name : 'AI DM';
      log({
        kind: 'card',
        visibility: 'public',
        bySeatId: seat ? seat.id : null,
        byName: who,
        text: `✨ ${who} 使用/打出了「${card.icon || '🃏'} ${card.title}」${card.description ? `：${card.description}` : ''}`
      });
      if (card.effects && card.effects.length) {
        const res = runEffects(state, card.effects, {
          actorSeatId: seatId,
          selectedActorId: action.selectedActorId || null
        }, state.budgetLimits);
        for (const l of res.logs) log({ kind: 'sys', visibility: l.visibility, text: l.text });
        sfx.push(...res.sfx);
      }
      sfx.push('card');
      break;
    }

    case 'spawn_card': {
      if (!isHost) throw new Error('仅主持方或 AI DM 可生成新卡牌');
      const v = validateAndClampEffects(action.template?.effects || [], state.budgetLimits);
      const toZoneId = action.toZoneId || 'table';
      ensureZone(state, toZoneId, { name: toZoneId, type: 'TABLE' });
      const card = spawnCard(state, { ...action.template, effects: v.clean }, toZoneId, {
        faceUp: action.faceUp,
        x: action.x,
        y: action.y
      });
      log({
        kind: 'card',
        visibility: card.faceUp ? 'public' : 'hostOnly',
        text: `🃏 桌面生成新${card.kind === 'ITEM' ? '道具' : card.kind === 'CLUE' ? '线索' : '事件'}卡「${card.icon} ${card.title}」`
      });
      sfx.push('card');
      return { rev: state.rev, card, warnings: v.warnings, logs: emittedLogs, sfx };
    }

    case 'move_token': {
      const tok = state.board.tokens.find(t => t.id === action.tokenId);
      if (!tok) throw new Error('棋子不存在');
      const ownedActor = tok.actorId ? state.actors[tok.actorId] : null;
      if (!isHost && (!ownedActor || ownedActor.seatId !== seatId)) {
        throw new Error('玩家只能移动自己的棋子');
      }
      tok.x = Math.max(0.02, Math.min(0.98, Number(action.x)));
      tok.y = Math.max(0.02, Math.min(0.98, Number(action.y)));
      break;
    }

    case 'add_token': {
      if (!isHost) throw new Error('仅主持方或 AI DM 可放置棋子');
      const tok = {
        id: uid('tok'),
        kind: action.kind || 'prop',
        actorId: action.actorId || null,
        label: String(action.label || '标记').slice(0, 32),
        icon: String(action.icon || '📌').slice(0, 8),
        x: Math.max(0.05, Math.min(0.95, Number(action.x ?? 0.5))),
        y: Math.max(0.05, Math.min(0.95, Number(action.y ?? 0.5))),
        hidden: !!action.hidden,
        kpNote: String(action.kpNote || '').slice(0, 200)
      };
      state.board.tokens.push(tok);
      if (!tok.hidden) log({ kind: 'sys', visibility: 'public', text: `📍 桌面放置了标记「${tok.icon} ${tok.label}」` });
      break;
    }

    case 'toggle_token_hidden': {
      if (!isHost) throw new Error('仅主持方可切换棋子显隐');
      const tok = state.board.tokens.find(t => t.id === action.tokenId);
      if (tok) tok.hidden = !tok.hidden;
      break;
    }

    case 'update_board': {
      if (!isHost) throw new Error('仅主持方可修改底图/网格/迷雾');
      if (typeof action.name === 'string') state.board.name = action.name.slice(0, 60);
      if (typeof action.imgData === 'string') state.board.imgData = action.imgData;
      if (action.grid && typeof action.grid === 'object') {
        state.board.grid = { ...state.board.grid, ...action.grid };
      }
      if (action.fogOp) {
        state.board.fog.enabled = true;
        state.board.fog.ops.push(action.fogOp);
      }
      if (typeof action.fogEnabled === 'boolean') state.board.fog.enabled = action.fogEnabled;
      if (action.fogReset) state.board.fog = { enabled: true, ops: [] };
      if (action.fogRevealAll) state.board.fog = { enabled: true, ops: [{ mode: 'reveal', shape: 'rect', x: 0, y: 0, w: 1, h: 1 }] };
      break;
    }

    case 'modify_stat': {
      if (!isHost) throw new Error('仅主持方或 AI DM 可直接改数值');
      const res = runEffects(state, [{
        op: 'modify_stat',
        target: action.target || action.actorId || 'self',
        stat: action.stat || 'hp',
        delta: action.delta
      }], { actorSeatId: seatId }, state.budgetLimits);
      for (const l of res.logs) log({ kind: 'sys', visibility: l.visibility, text: l.text });
      break;
    }

    case 'next_round': {
      if (!isHost) throw new Error('仅主持方或 AI DM 可推进轮次');
      state.turn.round += 1;
      log({ kind: 'sys', visibility: 'public', text: `⏱ 进入第 ${state.turn.round} 轮` });
      break;
    }

    case 'import_coc_card': {
      const imported = importLanCocCard(state, seatId, action.cardJson);
      log({ kind: 'sys', visibility: 'public', text: `📥 已从跑团助手导入调查员卡「${imported.name}」` });
      return { rev: state.rev, actor: imported, logs: emittedLogs, sfx };
    }

    default:
      throw new Error('未知操作类型: ' + action.op);
  }

  return { rev: state.rev, logs: emittedLogs, sfx };
}

/**
 * Bridge helper: import a LAN-coc-tool character card (__type: "coc-card") directly into COC-AIKP Actor.
 */
export function importLanCocCard(state, seatId, raw) {
  const card = (raw && raw.__type === 'coc-card' && raw.card) ? raw.card : raw;
  if (!card || !card.attributes) throw new Error('未识别到有效的跑团助手角色卡 JSON');
  const a = card.attributes || {};
  const hpMax = Math.max(1, Math.floor(((+a.con || 50) + (+a.siz || 50)) / 10));
  const mpMax = Math.max(1, Math.floor((+a.pow || 50) / 5));
  const existing = Object.values(state.actors).find(x => x.seatId === seatId);
  const id = existing ? existing.id : uid('pc');
  const actor = {
    id,
    name: String(card.name || '调查员').slice(0, 40),
    kind: 'PC',
    seatId: seatId || null,
    avatar: '🕵️',
    hidden: false,
    statuses: [],
    stats: {
      hp: { label: '体力', cur: card.hp?.cur ?? hpMax, max: hpMax, visible: 'public' },
      mp: { label: '魔法', cur: card.mp?.cur ?? mpMax, max: mpMax, visible: 'public' },
      san: { label: '理智', cur: card.san?.cur ?? (+a.pow || 50), max: 99, visible: 'public' },
      luck: { label: '幸运', cur: card.luck?.cur ?? (+a.luck || 50), max: 99, visible: 'owner' }
    },
    skills: { ...(card.skills || {}) }
  };
  state.actors[id] = actor;
  const tok = state.board.tokens.find(t => t.actorId === id);
  if (tok) tok.label = actor.name;
  return actor;
}
