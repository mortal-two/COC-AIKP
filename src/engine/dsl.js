import { rollExpr, rollCocCheck } from './dice.js';
import { drawCards, moveCard, spawnCard } from './deck.js';

export const ALLOWED_EFFECT_OPS = new Set([
  'modify_stat',
  'roll_check',
  'draw_card',
  'move_card',
  'spawn_card',
  'add_status',
  'reveal_fog',
  'reveal_overlay',
  'play_sfx',
  'log'
]);

export const DEFAULT_BUDGET = {
  maxSingleDamage: 6,
  maxSingleHeal: 6,
  maxSingleSanLoss: 8,
  maxCardsPerAction: 3,
  maxEffectsPerCard: 5
};

/**
 * Guard validator & clamper: ensures AI-generated or user-crafted EffectOp[]
 * strictly stay within the whitelist and rulepack numeric budget.
 */
export function validateAndClampEffects(effects, budget = DEFAULT_BUDGET) {
  const b = { ...DEFAULT_BUDGET, ...(budget || {}) };
  const warnings = [];
  const clean = [];
  const raw = Array.isArray(effects) ? effects : [];

  if (raw.length > b.maxEffectsPerCard) {
    warnings.push(`单卡效果数 ${raw.length} 超出上限 ${b.maxEffectsPerCard}，已截断`);
  }

  for (const op of raw.slice(0, b.maxEffectsPerCard)) {
    if (!op || typeof op !== 'object' || !ALLOWED_EFFECT_OPS.has(op.op)) {
      warnings.push(`已拦截未授权效果指令: ${op && op.op}`);
      continue;
    }
    if (op.op === 'modify_stat') {
      const stat = String(op.stat || 'hp').slice(0, 24);
      let delta = op.delta;
      if (typeof delta === 'number' && Number.isFinite(delta)) {
        const negCap = stat === 'san' ? -b.maxSingleSanLoss : -b.maxSingleDamage;
        const posCap = b.maxSingleHeal;
        if (delta < negCap) {
          warnings.push(`数值变化 ${stat} ${delta} 超出单次下限 ${negCap}，已自动钳位`);
          delta = negCap;
        } else if (delta > posCap) {
          warnings.push(`数值变化 ${stat} +${delta} 超出单次上限 +${posCap}，已自动钳位`);
          delta = posCap;
        }
      } else {
        delta = String(delta ?? '-1').slice(0, 20);
      }
      clean.push({ op: 'modify_stat', target: String(op.target || 'self'), stat, delta });
    } else if (op.op === 'draw_card') {
      const cnt = Math.max(1, Math.min(b.maxCardsPerAction, Math.round(Number(op.count) || 1)));
      if (cnt !== Number(op.count || 1)) warnings.push(`抽牌数已钳位至 ${cnt}`);
      clean.push({
        op: 'draw_card',
        deckZoneId: String(op.deckZoneId || 'deck_main'),
        toZoneId: String(op.toZoneId || 'self_hand'),
        count: cnt
      });
    } else if (op.op === 'roll_check') {
      const sSub = op.onSuccess ? validateAndClampEffects(op.onSuccess, b) : { clean: [], warnings: [] };
      const fSub = op.onFail ? validateAndClampEffects(op.onFail, b) : { clean: [], warnings: [] };
      warnings.push(...sSub.warnings, ...fSub.warnings);
      clean.push({
        op: 'roll_check',
        target: String(op.target || 'self'),
        skill: String(op.skill || '侦查').slice(0, 32),
        difficulty: /^(regular|hard|extreme)$/.test(op.difficulty) ? op.difficulty : 'regular',
        onSuccess: sSub.clean,
        onFail: fSub.clean
      });
    } else if (op.op === 'add_status') {
      clean.push({
        op: 'add_status',
        target: String(op.target || 'self'),
        status: String(op.status || '').slice(0, 32),
        durationRounds: op.durationRounds != null ? Math.max(1, Math.min(20, Math.round(Number(op.durationRounds)))) : null
      });
    } else if (op.op === 'reveal_fog') {
      clean.push({
        op: 'reveal_fog',
        shape: op.shape === 'rect' ? 'rect' : 'circle',
        x: Math.max(0, Math.min(1, Number(op.x) || 0.5)),
        y: Math.max(0, Math.min(1, Number(op.y) || 0.5)),
        r: Math.max(0.03, Math.min(0.4, Number(op.r) || 0.12)),
        w: Math.max(0.03, Math.min(1, Number(op.w) || 0.2)),
        h: Math.max(0.03, Math.min(1, Number(op.h) || 0.2))
      });
    } else if (op.op === 'reveal_overlay') {
      clean.push({ op: 'reveal_overlay', overlayId: String(op.overlayId || '') });
    } else if (op.op === 'play_sfx') {
      clean.push({ op: 'play_sfx', soundId: String(op.soundId || 'bell').slice(0, 32) });
    } else if (op.op === 'log') {
      clean.push({
        op: 'log',
        text: String(op.text || '').slice(0, 300),
        visibility: op.visibility === 'hostOnly' ? 'hostOnly' : 'public'
      });
    } else if (op.op === 'move_card') {
      clean.push({ op: 'move_card', cardId: String(op.cardId || ''), toZoneId: String(op.toZoneId || 'table'), faceUp: op.faceUp });
    } else if (op.op === 'spawn_card' && op.template) {
      clean.push({ op: 'spawn_card', template: op.template, toZoneId: String(op.toZoneId || 'table') });
    }
  }

  return { ok: true, clean, warnings };
}

function resolveActorTargets(state, targetSpec, ctx) {
  if (targetSpec === 'all_players') {
    return Object.values(state.actors).filter(a => a.kind === 'PC' || a.kind === 'AI_ALLY');
  }
  if (targetSpec === 'self') {
    const actor = Object.values(state.actors).find(a => a.seatId === ctx.actorSeatId)
      || (ctx.actorId ? state.actors[ctx.actorId] : null);
    return actor ? [actor] : [];
  }
  if (targetSpec === 'selected' && ctx.selectedActorId && state.actors[ctx.selectedActorId]) {
    return [state.actors[ctx.selectedActorId]];
  }
  if (state.actors[targetSpec]) return [state.actors[targetSpec]];
  const bySeat = Object.values(state.actors).find(a => a.seatId === targetSpec);
  return bySeat ? [bySeat] : [];
}

/**
 * Deterministic EffectOp[] executor. Mutates state cleanly and returns summary entries.
 */
export function runEffects(state, effects, ctx = {}, budget = DEFAULT_BUDGET) {
  const { clean } = validateAndClampEffects(effects, budget);
  const logs = [];
  const sfx = [];

  for (const op of clean) {
    if (op.op === 'modify_stat') {
      const targets = resolveActorTargets(state, op.target, ctx);
      for (const actor of targets) {
        if (!actor.stats[op.stat]) {
          actor.stats[op.stat] = { label: op.stat.toUpperCase(), cur: 0, max: 99, visible: 'public' };
        }
        const st = actor.stats[op.stat];
        const deltaVal = typeof op.delta === 'number' ? op.delta : rollExpr(op.delta).total;
        const b = { ...DEFAULT_BUDGET, ...(budget || {}) };
        const clamped = Math.max(op.stat === 'san' ? -b.maxSingleSanLoss : -b.maxSingleDamage, Math.min(b.maxSingleHeal, deltaVal));
        const before = st.cur;
        const maxVal = st.max != null ? st.max : 999;
        st.cur = Math.max(0, Math.min(maxVal, before + clamped));
        logs.push({
          visibility: st.visible === 'host' ? 'hostOnly' : 'public',
          text: `${actor.name} 的 ${st.label || op.stat} ${clamped >= 0 ? '+' : ''}${clamped}（${before} → ${st.cur}）`
        });
      }
    } else if (op.op === 'roll_check') {
      const targets = resolveActorTargets(state, op.target, ctx);
      for (const actor of targets) {
        const skillVal = (actor.skills && actor.skills[op.skill]) || (actor.stats[op.skill] && actor.stats[op.skill].cur) || 50;
        const res = rollCocCheck(skillVal, { difficulty: op.difficulty, ruleMode: state.ruleMode });
        logs.push({
          visibility: 'public',
          text: `🎲 ${actor.name} 检定「${op.skill}」掷出 ${res.roll}/${res.effectiveTarget} → ${res.label}`
        });
        const branch = res.ok ? op.onSuccess : op.onFail;
        if (branch && branch.length) {
          const sub = runEffects(state, branch, { ...ctx, actorId: actor.id, actorSeatId: actor.seatId }, budget);
          logs.push(...sub.logs);
          sfx.push(...sub.sfx);
        }
      }
    } else if (op.op === 'draw_card') {
      const destId = op.toZoneId === 'self_hand' ? `hand_${ctx.actorSeatId}` : op.toZoneId;
      if (state.zones[op.deckZoneId] && state.zones[destId]) {
        const drawn = drawCards(state, op.deckZoneId, destId, op.count);
        logs.push({ visibility: 'public', text: `🃏 从「${state.zones[op.deckZoneId].name}」抽取了 ${drawn.length} 张牌` });
      }
    } else if (op.op === 'move_card') {
      if (state.cards[op.cardId] && state.zones[op.toZoneId]) {
        const c = moveCard(state, op.cardId, op.toZoneId, { faceUp: op.faceUp });
        logs.push({ visibility: 'public', text: `🃏 移动卡牌「${c.title}」至 ${state.zones[op.toZoneId].name}` });
      }
    } else if (op.op === 'spawn_card') {
      if (state.zones[op.toZoneId]) {
        const c = spawnCard(state, op.template, op.toZoneId);
        logs.push({ visibility: 'public', text: `✨ 桌面出现新卡牌「${c.title}」` });
      }
    } else if (op.op === 'add_status') {
      const targets = resolveActorTargets(state, op.target, ctx);
      for (const actor of targets) {
        actor.statuses = actor.statuses || [];
        if (op.status && !actor.statuses.includes(op.status)) actor.statuses.push(op.status);
        logs.push({ visibility: 'public', text: `🌀 ${actor.name} 获得状态「${op.status}」` });
      }
    } else if (op.op === 'reveal_fog') {
      state.board.fog.enabled = true;
      state.board.fog.ops.push({ mode: 'reveal', shape: op.shape, x: op.x, y: op.y, r: op.r, w: op.w, h: op.h });
      logs.push({ visibility: 'public', text: '🌫 桌面迷雾散开了一片新区域' });
    } else if (op.op === 'reveal_overlay') {
      const ov = (state.board.overlays || []).find(o => o.id === op.overlayId);
      if (ov && !ov.revealed) {
        ov.revealed = true;
        logs.push({ visibility: 'public', text: `🚪 隐藏区域「${ov.name}」被揭示了！` });
      }
    } else if (op.op === 'play_sfx') {
      sfx.push(op.soundId);
    } else if (op.op === 'log' && op.text) {
      logs.push({ visibility: op.visibility || 'public', text: op.text });
    }
  }

  return { logs, sfx };
}
