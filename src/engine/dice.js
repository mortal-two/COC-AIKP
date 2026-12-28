import crypto from 'node:crypto';

export function randInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

/**
 * Roll standard dice expression like "1d100", "2d6+3", "1d3-1", "3d8", or plain constant "5".
 */
export function rollExpr(expr) {
  const raw = String(expr ?? '1d100').trim().replace(/\s+/g, '');
  if (/^[+-]?\d+$/.test(raw)) {
    const val = parseInt(raw, 10);
    return { expr: raw, total: val, parts: [{ type: 'const', value: val }] };
  }
  const tokens = raw.match(/[+-]?[^+-]+/g);
  if (!tokens || !tokens.length) throw new Error('无效骰子表达式: ' + expr);
  let total = 0;
  const parts = [];
  for (const tok of tokens) {
    const sign = tok.startsWith('-') ? -1 : 1;
    const body = tok.replace(/^[+-]/, '');
    const m = /^(\d*)d(\d+)$/i.exec(body);
    if (m) {
      const count = Math.min(100, Math.max(1, m[1] ? parseInt(m[1], 10) : 1));
      const sides = Math.min(10000, Math.max(2, parseInt(m[2], 10)));
      const rolls = [];
      let sub = 0;
      for (let i = 0; i < count; i++) {
        const r = randInt(1, sides);
        rolls.push(r);
        sub += r;
      }
      total += sign * sub;
      parts.push({ type: 'dice', sign, count, sides, rolls, sum: sign * sub });
    } else if (/^\d+$/.test(body)) {
      const n = parseInt(body, 10);
      total += sign * n;
      parts.push({ type: 'const', value: sign * n });
    } else {
      throw new Error('无效骰子项: ' + tok);
    }
  }
  return { expr: raw, total, parts };
}

/**
 * CoC 7e d100 check with optional 1~2 bonus/penalty dice and house vs 7e rule mode.
 */
export function rollCocCheck(target, opts = {}) {
  const tgt = Math.max(1, Math.min(99, Math.round(Number(target) || 50)));
  const bpRaw = opts.bp || 'normal'; // normal | bonus | bonus2 | penalty | penalty2 (also accepts b1/b2/p1/p2)
  const bpMap = { b1: 'bonus', b2: 'bonus2', p1: 'penalty', p2: 'penalty2' };
  const bp = bpMap[bpRaw] || bpRaw;
  const mode = opts.ruleMode === '7e' ? '7e' : 'house';
  const difficulty = opts.difficulty || 'regular'; // regular | hard | extreme

  const ones = randInt(0, 9);
  const extraCount = (bp === 'bonus2' || bp === 'penalty2') ? 2 : (bp === 'bonus' || bp === 'penalty' ? 1 : 0);
  const tens = [];
  for (let i = 0; i <= extraCount; i++) tens.push(randInt(0, 9));

  const candidates = tens.map(t => (t === 0 && ones === 0 ? 100 : t * 10 + ones));
  let roll = candidates[0];
  if (bp === 'bonus' || bp === 'bonus2') roll = Math.min(...candidates);
  else if (bp === 'penalty' || bp === 'penalty2') roll = Math.max(...candidates);

  const hardT = Math.floor(tgt / 2);
  const extT = Math.floor(tgt / 5);
  const effTarget = difficulty === 'extreme' ? extT : (difficulty === 'hard' ? hardT : tgt);

  let grade = 'fail';
  let label = '失败';
  let ok = false;

  const isCrit = mode === '7e' ? (roll === 1) : (roll <= 5 && roll <= effTarget);
  const isFumble = mode === '7e' ? (tgt < 50 ? roll >= 96 : roll === 100) : (roll >= 95);

  if (isCrit) {
    grade = 'critical'; label = '大成功'; ok = true;
  } else if (isFumble) {
    grade = 'fumble'; label = '大失败'; ok = false;
  } else if (roll <= extT && roll <= effTarget) {
    grade = 'extreme'; label = '极难成功'; ok = true;
  } else if (roll <= hardT && roll <= effTarget) {
    grade = 'hard'; label = '困难成功'; ok = true;
  } else if (roll <= effTarget) {
    grade = 'regular'; label = '常规成功'; ok = true;
  }

  return {
    roll,
    target: tgt,
    effectiveTarget: effTarget,
    difficulty,
    bp,
    candidates,
    grade,
    label,
    ok,
    ruleMode: mode
  };
}
