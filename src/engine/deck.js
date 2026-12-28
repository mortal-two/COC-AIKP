import crypto from 'node:crypto';

export function uid(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

export function shuffleArray(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function ensureZone(state, zoneId, spec = {}) {
  if (!state.zones[zoneId]) {
    state.zones[zoneId] = {
      id: zoneId,
      name: spec.name || zoneId,
      type: spec.type || 'TABLE', // DECK | HAND | TABLE | DISCARD
      ownerSeatId: spec.ownerSeatId || null,
      cardIds: []
    };
  }
  return state.zones[zoneId];
}

export function findCardZone(state, cardId) {
  for (const z of Object.values(state.zones)) {
    if (z.cardIds.includes(cardId)) return z;
  }
  return null;
}

export function shuffleDeck(state, zoneId) {
  const z = state.zones[zoneId];
  if (!z) throw new Error('牌堆不存在: ' + zoneId);
  z.cardIds = shuffleArray(z.cardIds);
  return z.cardIds.length;
}

export function moveCard(state, cardId, toZoneId, opts = {}) {
  const card = state.cards[cardId];
  if (!card) throw new Error('卡牌不存在: ' + cardId);
  const dest = state.zones[toZoneId];
  if (!dest) throw new Error('目标区域不存在: ' + toZoneId);

  const src = findCardZone(state, cardId);
  if (src) src.cardIds = src.cardIds.filter(id => id !== cardId);
  if (!dest.cardIds.includes(cardId)) dest.cardIds.push(cardId);

  if (typeof opts.faceUp === 'boolean') card.faceUp = opts.faceUp;
  else if (dest.type === 'DECK') card.faceUp = false;
  else if (dest.type === 'HAND' || dest.type === 'DISCARD') card.faceUp = true;

  if (opts.x != null) card.x = Math.max(0.03, Math.min(0.97, Number(opts.x)));
  if (opts.y != null) card.y = Math.max(0.05, Math.min(0.95, Number(opts.y)));
  return card;
}

export function drawCards(state, deckZoneId, toZoneId, count = 1, opts = {}) {
  const deck = state.zones[deckZoneId];
  const dest = state.zones[toZoneId];
  if (!deck) throw new Error('牌库不存在: ' + deckZoneId);
  if (!dest) throw new Error('目标区域不存在: ' + toZoneId);
  const n = Math.max(1, Math.min(12, Math.round(Number(count) || 1)));
  const drawn = [];
  for (let i = 0; i < n; i++) {
    if (!deck.cardIds.length) break;
    const cid = deck.cardIds.pop();
    const card = state.cards[cid];
    if (!card) continue;
    dest.cardIds.push(cid);
    card.faceUp = typeof opts.faceUp === 'boolean' ? opts.faceUp : dest.type !== 'DECK';
    if (dest.type === 'TABLE') {
      const idx = dest.cardIds.length - 1;
      card.x = Number((0.18 + (idx % 5) * 0.16).toFixed(3));
      card.y = Number((0.26 + Math.floor(idx / 5) * 0.24).toFixed(3));
    }
    drawn.push(card);
  }
  return drawn;
}

export function spawnCard(state, draft, toZoneId, opts = {}) {
  const dest = state.zones[toZoneId];
  if (!dest) throw new Error('目标区域不存在: ' + toZoneId);
  const id = draft.id || uid('card');
  const idx = dest.cardIds.length;
  const card = {
    id,
    kind: /^(PLAYING|EVENT|ITEM|CLUE|STATUS)$/.test(draft.kind) ? draft.kind : 'EVENT',
    title: String(draft.title || '未命名卡牌').slice(0, 48),
    description: String(draft.description || '').slice(0, 320),
    icon: String(draft.icon || (draft.kind === 'ITEM' ? '🗝️' : draft.kind === 'CLUE' ? '🔎' : draft.kind === 'STATUS' ? '🌀' : '🃏')).slice(0, 8),
    rarity: draft.rarity || 'common',
    charges: draft.charges != null ? Math.max(0, Math.round(Number(draft.charges))) : null,
    faceUp: typeof opts.faceUp === 'boolean' ? opts.faceUp : (typeof draft.faceUp === 'boolean' ? draft.faceUp : dest.type !== 'DECK'),
    x: opts.x != null ? Number(opts.x) : Number((0.2 + (idx % 5) * 0.15).toFixed(3)),
    y: opts.y != null ? Number(opts.y) : Number((0.25 + Math.floor(idx / 5) * 0.22).toFixed(3)),
    effects: Array.isArray(draft.effects) ? draft.effects : [],
    aiGenerated: !!draft.aiGenerated,
    createdAt: Date.now()
  };
  state.cards[id] = card;
  dest.cardIds.push(id);
  return card;
}
