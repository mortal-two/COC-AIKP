import { uid } from '../engine/deck.js';
import { validateAndClampEffects } from '../engine/dsl.js';
import { redactStateFor } from '../engine/redactor.js';
import { applyEngineAction, appendLog, joinSeat } from '../engine/room-engine.js';
import { chatCompletion, hasLiveProvider } from './llm-client.js';

/**
 * KP Agent (Director) Tool Schemas:
 * Sole top-level orchestrator. Only KP Agent can create, invoke, and retire child Persona Agents.
 */
export const DIRECTOR_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'request_check',
      description: '要求调查员进行一项技能检定弹窗',
      parameters: {
        type: 'object',
        properties: {
          seatId: { type: 'string', description: '目标座位 ID，留空则面向全员' },
          skill: { type: 'string', description: '技能名称，如 侦查 / 聆听 / 图书馆使用 / 心理学' },
          difficulty: { type: 'string', enum: ['regular', 'hard', 'extreme'] },
          reason: { type: 'string', description: '检定原因简述' }
        },
        required: ['skill']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'spawn_card',
      description: '在桌面生成一张新的事件卡、线索卡或道具卡（自动受 Guard 预算限制）',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['EVENT', 'CLUE', 'ITEM', 'HANDOUT'] },
          icon: { type: 'string' },
          description: { type: 'string' },
          toZoneId: { type: 'string' },
          faceUp: { type: 'boolean' },
          effects: { type: 'array', items: { type: 'object' } }
        },
        required: ['title', 'kind', 'description']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'modify_stat',
      description: '调整某角色数值（体力 hp / 理智 san 等，受预算钳位）',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '角色 actorId、座位 seatId 或 all_players' },
          stat: { type: 'string', description: 'hp / san / luck' },
          delta: { type: 'number' }
        },
        required: ['target', 'stat', 'delta']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'reveal_fog',
      description: '驱散桌面战争迷雾的一片区域',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          r: { type: 'number' }
        },
        required: ['x', 'y']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'spawn_persona_agent',
      description: '由 KP Agent 动态创建一个独立的 AI 队友或关键 NPC 子 Agent（附带专属隔离知识库与记忆库）',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          role: { type: 'string', enum: ['AI_ALLY', 'KEY_NPC'] },
          avatar: { type: 'string' },
          personaPrompt: { type: 'string', description: '人设、口癖、性格与行事原则' },
          privateBackstory: { type: 'string', description: '仅该子 Agent 知道的背景与个人线索（禁止含剧透）' },
          goals: { type: 'array', items: { type: 'string' } },
          skills: { type: 'object' }
        },
        required: ['name', 'personaPrompt']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'invoke_persona_agent',
      description: '调度已创建的子 Agent（AI 队友/NPC）在当前隔离上下文中发言或行动',
      parameters: {
        type: 'object',
        properties: {
          agentId: { type: 'string' },
          situation: { type: 'string', description: '给子 Agent 的情景触发提示（严禁泄露团本真相）' }
        },
        required: ['agentId', 'situation']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'retire_persona_agent',
      description: '让指定子 Agent 退场或休眠',
      parameters: {
        type: 'object',
        properties: {
          agentId: { type: 'string' },
          reason: { type: 'string' }
        },
        required: ['agentId']
      }
    }
  }
];

/**
 * Restricted Tool Schemas for Child Persona Agents (AI Allies / Key NPCs).
 * Strictly limited to player-level actions; zero access to worldTruth or director tools.
 */
export const PERSONA_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'request_self_roll',
      description: '以自己角色名义进行一项技能检定',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string' },
          difficulty: { type: 'string', enum: ['regular', 'hard', 'extreme'] }
        },
        required: ['skill']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'play_card',
      description: '打出一张自己手牌中的卡牌',
      parameters: {
        type: 'object',
        properties: {
          cardId: { type: 'string' }
        },
        required: ['cardId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'move_self_token',
      description: '移动自己在桌面上的棋子位置（归一化坐标 0.05~0.95）',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' }
        },
        required: ['x', 'y']
      }
    }
  }
];

/**
 * Compute which active Persona Agents are present to witness a public event.
 */
export function getWitnessPersonaIds(state, event = {}) {
  const personas = state.secret?.personas || {};
  const witnesses = [];
  for (const [aid, p] of Object.entries(personas)) {
    if (p.status !== 'active') continue;
    if (event.visibility === 'hostOnly') continue;
    if (Array.isArray(event.to) && event.to.length) {
      if (event.to.includes(p.seatId) || event.bySeatId === p.seatId) witnesses.push(aid);
      continue;
    }
    // Presence filter: persona only witnesses events in its current scene
    const curScene = event.scene || state.board.name || '主桌面';
    if (!p.scene || p.scene === curScene) witnesses.push(aid);
  }
  return witnesses;
}

export function recordPublicLogsToMemory(room, logs = []) {
  for (const entry of logs) {
    const witnesses = getWitnessPersonaIds(room.state, entry);
    room.memory.recordEvent(room.state.rev, entry, witnesses);
  }
}

/**
 * KP Agent spawns a child Persona Agent (AI Ally / Key NPC) with its own isolated KB & Memory.
 */
export function executeSpawnPersona(room, spec = {}) {
  const state = room.state;
  const agentId = spec.agentId || uid('persona');
  const seatId = `seat_${agentId}`;
  const name = String(spec.name || '同行助手').slice(0, 28);
  const avatar = String(spec.avatar || (spec.role === 'KEY_NPC' ? '🕯️' : '🤖')).slice(0, 8);

  const seat = joinSeat(state, {
    seatId,
    name,
    role: 'AI_ALLY',
    isAdmin: false,
    isAi: true,
    agentId
  });

  const actor = Object.values(state.actors).find(a => a.seatId === seatId);
  if (actor) {
    actor.avatar = avatar;
    actor.kind = 'AI_ALLY';
    if (spec.skills && typeof spec.skills === 'object') {
      actor.skills = { ...actor.skills, ...spec.skills };
    }
  }
  const tok = state.board.tokens.find(t => actor && t.actorId === actor.id);
  if (tok) tok.icon = avatar;

  const personaConfig = {
    agentId,
    seatId: seat.id,
    actorId: actor ? actor.id : null,
    name,
    role: spec.role === 'KEY_NPC' ? 'KEY_NPC' : 'AI_ALLY',
    avatar,
    status: 'active',
    scene: spec.scene || state.board.name || '主桌面',
    personaPrompt: String(spec.personaPrompt || '冷静、谨慎、善于观察细节的同行调查员。').slice(0, 800),
    goals: Array.isArray(spec.goals) ? spec.goals.map(String).slice(0, 8) : ['协助队友调查异常并保证生还'],
    createdBy: 'director',
    createdAt: Date.now()
  };

  state.secret.personas[agentId] = personaConfig;

  // Register private Persona Knowledge Base (isolated from director_module)
  const backstory = String(spec.privateBackstory || `${name} 的人物背景：${personaConfig.personaPrompt}`);
  room.kb.addDocument(`persona:${agentId}`, `${name} 人物档案`, backstory, `kb_${agentId}_profile`);

  // Initialize isolated Persona Memory
  room.memory.ensure(agentId, {
    rev: state.rev,
    personalGoals: personaConfig.goals
  });

  state.rev += 1;
  const entry = appendLog(state, {
    kind: 'sys',
    visibility: 'public',
    text: `${avatar} KP Agent 召唤了 AI ${personaConfig.role === 'KEY_NPC' ? 'NPC' : '队友'}「${name}」加入当前桌面。`
  });
  recordPublicLogsToMemory(room, [entry]);
  return personaConfig;
}

/**
 * KP Agent retires a child Persona Agent.
 */
export function retirePersonaAgent(room, agentId, reason = '') {
  const persona = room.state.secret.personas[agentId];
  if (!persona) throw new Error('未找到指定的子 Agent: ' + agentId);
  persona.status = 'retired';
  if (room.state.seats[persona.seatId]) {
    room.state.seats[persona.seatId].online = false;
  }
  room.state.rev += 1;
  const entry = appendLog(room.state, {
    kind: 'sys',
    visibility: 'public',
    text: `${persona.avatar}「${persona.name}」暂时退场${reason ? `（${reason}）` : ''}。`
  });
  recordPublicLogsToMemory(room, [entry]);
  return persona;
}

/**
 * KP Agent invokes a child Persona Agent in a STRICTLY ISOLATED context:
 * - Allowed KB scopes: ONLY ['shared_rules', `persona:${agentId}`] (NEVER 'director_module')
 * - Redacted room state: player-level view for persona.seatId (NEVER worldTruth / hidden tokens / other hands)
 * - Memory: ONLY memoryStore.formatForPrompt(agentId) (NEVER director memory)
 */
export async function invokePersonaAgent(room, agentId, { situation = '', callerPrompt = '' } = {}) {
  const persona = room.state.secret.personas[agentId];
  if (!persona) throw new Error('未找到子 Agent: ' + agentId);
  if (persona.status !== 'active') throw new Error(`子 Agent「${persona.name}」当前已退场`);

  const allowedKbScopes = ['shared_rules', `persona:${agentId}`];
  const query = `${situation} ${callerPrompt}`.trim() || persona.name;
  const kbHits = room.kb.search(query, allowedKbScopes, 4);
  const isolatedState = redactStateFor(room.state, { seatId: persona.seatId, role: 'AI_ALLY' });
  const ownMemory = room.memory.formatForPrompt(agentId);

  const ownHand = isolatedState.zones[`hand_${persona.seatId}`]?.cardIds
    .map(cid => isolatedState.cards[cid])
    .filter(Boolean) || [];

  const systemPrompt = [
    `你是跑团桌上的角色「${persona.name}」（由 KP Agent 调度）。`,
    `【人设与原则】${persona.personaPrompt}`,
    `【硬性边界】你只知道自己亲眼见过的事情和个人档案，绝不能编造未揭示的真相，发言保持在 1~3 句自然中文内。`,
    kbHits.length ? `【你的专属档案与公共规则】\n${kbHits.map(h => `- [${h.title}/${h.heading}] ${h.text}`).join('\n')}` : '',
    `【你的亲历记忆】\n${ownMemory}`,
    `【当前你可见的桌面】场景「${isolatedState.board.name}」，在场角色：${Object.values(isolatedState.actors).map(a => a.name).join('、')}`,
    ownHand.length ? `【你的手牌】${ownHand.map(c => `${c.id}:${c.title}`).join('；')}` : ''
  ].filter(Boolean).join('\n\n');

  const userPrompt = situation
    ? `当前局面：${situation}${callerPrompt ? `\n同行者对你说：${callerPrompt}` : ''}\n请以「${persona.name}」的身份自然回应，必要时可调用你的个人工具。`
    : '请根据当前局面以你的角色身份做简短发言或行动。';

  const res = await chatCompletion(room.state.aiConfig, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ],
    tools: PERSONA_TOOLS,
    useFastModel: true,
    temperature: 0.8
  });

  let speech = res.content;
  const actionsExecuted = [];

  if (res.demo) {
    // Offline deterministic in-character response using ONLY persona's isolated KB & memory
    const clueHint = kbHits.find(h => h.scope === `persona:${agentId}`);
    const goal = persona.goals[0] || '先稳住局面再调查';
    speech = callerPrompt
      ? `（${persona.name}压低声音）听到你说的了。按我的经验，我们最好先围绕「${goal}」核实细节，别贸然行动。`
      : `（${persona.name}环顾四周）这里不太对劲。${clueHint ? `我想起一件事：${clueHint.text.slice(0, 60)}……` : '大家小心脚下，我来帮你们留意动静。'}`;
  } else {
    for (const tc of res.toolCalls) {
      try {
        if (tc.name === 'request_self_roll') {
          const out = applyEngineAction(room.state, persona.seatId, {
            op: 'roll_check',
            skill: tc.args.skill || '侦查',
            difficulty: tc.args.difficulty || 'regular'
          });
          recordPublicLogsToMemory(room, out.logs);
          actionsExecuted.push({ op: 'roll_check', result: out.result });
        } else if (tc.name === 'play_card' && tc.args.cardId) {
          const out = applyEngineAction(room.state, persona.seatId, {
            op: 'play_card',
            cardId: tc.args.cardId
          });
          recordPublicLogsToMemory(room, out.logs);
          actionsExecuted.push({ op: 'play_card', cardId: tc.args.cardId });
        } else if (tc.name === 'move_self_token' && persona.actorId) {
          const tok = room.state.board.tokens.find(t => t.actorId === persona.actorId);
          if (tok) {
            const out = applyEngineAction(room.state, persona.seatId, {
              op: 'move_token',
              tokenId: tok.id,
              x: tc.args.x,
              y: tc.args.y
            });
            actionsExecuted.push({ op: 'move_token', x: tc.args.x, y: tc.args.y, rev: out.rev });
          }
        }
      } catch (e) {
        actionsExecuted.push({ op: tc.name, blocked: e.message });
      }
    }
  }

  if (speech) {
    const talkRes = applyEngineAction(room.state, persona.seatId, {
      op: 'talk',
      kind: 'persona',
      byName: `${persona.avatar} ${persona.name}`,
      agentId,
      text: speech
    });
    recordPublicLogsToMemory(room, talkRes.logs);
  }

  return {
    agentId,
    name: persona.name,
    speech,
    actionsExecuted,
    isolatedContextAudit: {
      allowedKbScopes,
      hadWorldTruth: Boolean(isolatedState.secret),
      systemPromptLength: systemPrompt.length,
      kbHitsCount: kbHits.length
    }
  };
}

/**
 * Pull-Only Copilot (HUMAN_HOST mode ONLY, NEVER auto-pops):
 * - task === 'search'     : Pure offline BM25 search over shared_rules + director_module (NO auto-ruling!)
 * - task === 'write'      : Draft narrative / NPC speech into editable Proposal
 * - task === 'create_card': Draft new Event / Clue / Item card as editable Proposal (Guard-validated)
 * - task === 'spawn_ally' : Draft a spawn_persona_agent Proposal for KP review
 */
export async function summonCopilot(room, { task = 'search', prompt = '' } = {}) {
  const query = String(prompt || '').trim();

  if (task === 'search') {
    const hits = room.kb.search(query || room.state.board.name, ['shared_rules', 'director_module'], 6);
    return {
      kind: 'search_result',
      query,
      hits
    };
  }

  const kbHits = room.kb.search(query || room.state.board.name, ['shared_rules', 'director_module'], 4);
  const dirMem = room.memory.formatForPrompt('director');
  const recentLogs = room.state.log.slice(0, 8).reverse().map(l => `[${l.byName || l.kind}] ${l.text}`).join('\n');

  if (task === 'write') {
    const res = await chatCompletion(room.state.aiConfig, {
      messages: [
        {
          role: 'system',
          content: [
            '你是桌面跑团的文案副驾。请只根据 KP 的提示、团本资料和当前剧情，起草一段 80~180 字、可直接读给玩家听的氛围描写或 NPC 台词。',
            '不要替 KP 做规则裁决，也不要剧透未揭示的幕后真相。',
            room.state.secret.worldTruth ? `【团本真相（仅供把握基调，不可剧透）】${room.state.secret.worldTruth}` : '',
            kbHits.length ? `【团本参考】\n${kbHits.map(h => `- ${h.heading}: ${h.text}`).join('\n')}` : '',
            `【导演记忆】\n${dirMem}`
          ].filter(Boolean).join('\n\n')
        },
        {
          role: 'user',
          content: `近期日志：\n${recentLogs || '（刚开场）'}\n\nKP 点名要求：${query || '描写当前场景的紧张氛围'}`
        }
      ],
      temperature: 0.85
    });

    const narrative = res.demo
      ? `壁炉里的余烬发出一声轻微的爆裂，窗外的风雪顺着窗缝渗进大厅。${query ? `围绕「${query}」，` : ''}空气中浮起一股潮湿的旧纸与铁锈气味，仿佛某种被刻意遗忘的往事正缓缓苏醒。`
      : (res.content || '（模型返回空文本）');

    const proposal = {
      id: uid('prop'),
      source: 'COPILOT',
      task: 'write',
      status: 'PENDING',
      createdAt: Date.now(),
      narrative,
      actions: [],
      guardWarnings: [],
      kbRefs: kbHits.map(h => `${h.title} / ${h.heading}`)
    };
    room.state.proposals.unshift(proposal);
    return { kind: 'proposal', proposal };
  }

  if (task === 'create_card') {
    const res = await chatCompletion(room.state.aiConfig, {
      messages: [
        {
          role: 'system',
          content: [
            '你是跑团造卡助手。根据 KP 的描述，返回一个合法 JSON 对象（不要用 Markdown 包裹）：',
            '{"title":"卡名","kind":"EVENT|CLUE|ITEM","icon":"单emoji","description":"简明效果说明","effects":[{"op":"modify_stat","target":"self","stat":"hp|san","delta":-1}]}',
            '允许的 op 仅限: modify_stat, roll_check, draw_card, add_status, play_sfx, log。',
            kbHits.length ? `【团本参考】\n${kbHits.map(h => `- ${h.heading}: ${h.text}`).join('\n')}` : ''
          ].filter(Boolean).join('\n')
        },
        { role: 'user', content: `请为 KP 起草一张卡牌：${query || '一张突发的异常事件卡'}` }
      ],
      temperature: 0.7
    });

    let cardTpl = null;
    if (!res.demo && res.content) {
      const m = res.content.match(/\{[\s\S]*\}/);
      if (m) {
        try { cardTpl = JSON.parse(m[0]); } catch {}
      }
    }
    if (!cardTpl) {
      const isItem = /道具|钥匙|药|灯|枪|武器|书/.test(query);
      const isClue = /线索|日记|信|笔记|照片|血/.test(query);
      cardTpl = {
        title: query ? query.slice(0, 18) : '骤然熄灭的提灯',
        kind: isItem ? 'ITEM' : (isClue ? 'CLUE' : 'EVENT'),
        icon: isItem ? '🗝️' : (isClue ? '📜' : '⚡'),
        description: query
          ? `围绕「${query}」即兴生成的桌面卡牌。打出后触发检定或数值结算。`
          : '寒风扑灭了走廊尽头的提灯，黑暗中传来清晰的脚步声。',
        effects: isItem
          ? [{ op: 'modify_stat', target: 'self', stat: 'hp', delta: 2 }, { op: 'log', text: '使用道具稳住了状态。' }]
          : [{ op: 'roll_check', target: 'self', skill: '侦查', difficulty: 'regular', onFail: [{ op: 'modify_stat', target: 'self', stat: 'san', delta: -1 }] }]
      };
    }

    const v = validateAndClampEffects(cardTpl.effects || [], room.state.budgetLimits);
    const proposal = {
      id: uid('prop'),
      source: 'COPILOT',
      task: 'create_card',
      status: 'PENDING',
      createdAt: Date.now(),
      narrative: `🃏 建议在桌面生成卡牌「${cardTpl.icon || '🃏'} ${cardTpl.title}」：${cardTpl.description || ''}`,
      actions: [{
        op: 'spawn_card',
        toZoneId: 'table',
        faceUp: true,
        template: {
          title: String(cardTpl.title || '新卡牌').slice(0, 40),
          kind: cardTpl.kind || 'EVENT',
          icon: String(cardTpl.icon || '🃏').slice(0, 8),
          description: String(cardTpl.description || '').slice(0, 220),
          effects: v.clean
        }
      }],
      guardWarnings: v.warnings,
      kbRefs: kbHits.map(h => `${h.title} / ${h.heading}`)
    };
    room.state.proposals.unshift(proposal);
    return { kind: 'proposal', proposal };
  }

  if (task === 'spawn_ally') {
    const allyName = (query.match(/^([^\s，,：:]{2,10})/)?.[1]) || '林医生';
    const proposal = {
      id: uid('prop'),
      source: 'COPILOT',
      task: 'spawn_ally',
      status: 'PENDING',
      createdAt: Date.now(),
      narrative: `🤖 建议由 KP Agent 召唤 AI 队友「${allyName}」加入桌面（拥有独立隔离知识库与记忆）。`,
      actions: [{
        op: 'spawn_persona_agent',
        spec: {
          name: allyName,
          role: 'AI_ALLY',
          avatar: '🩺',
          personaPrompt: query || '冷静克制的随行医生，擅长急救与观察伤痕，绝不替玩家抢答核心谜题。',
          privateBackstory: `${allyName} 受雇随行照料伤员，只了解公开的委托内容。`,
          goals: ['照料受伤的调查员', '协助收集现场景物细节'],
          skills: { 急救: 70, 医学: 65, 侦查: 55, 心理学: 50 }
        }
      }],
      guardWarnings: [],
      kbRefs: []
    };
    room.state.proposals.unshift(proposal);
    return { kind: 'proposal', proposal };
  }

  throw new Error('未知副驾点名任务: ' + task);
}

/**
 * KP approves an editable Proposal (can modify narrative & toggle actions before execution).
 */
export function approveProposal(room, proposalId, edits = {}) {
  const prop = room.state.proposals.find(p => p.id === proposalId);
  if (!prop) throw new Error('提案不存在');
  if (prop.status !== 'PENDING') throw new Error('该提案已处理');

  room.history.record(room.state);
  room.memory.checkpoint(room.state.rev);

  const finalNarrative = edits.narrative !== undefined ? String(edits.narrative).trim() : prop.narrative;
  const actionsToRun = Array.isArray(edits.actions) ? edits.actions : prop.actions;
  const sfx = [];
  const results = [];

  if (finalNarrative) {
    const out = applyEngineAction(room.state, null, {
      op: 'talk',
      kind: 'ai',
      byName: '守密人',
      text: finalNarrative
    }, { bypassPerm: true });
    recordPublicLogsToMemory(room, out.logs);
  }

  for (const act of actionsToRun) {
    if (!act || act.disabled) continue;
    if (act.op === 'spawn_persona_agent') {
      const p = executeSpawnPersona(room, act.spec || act);
      results.push({ op: 'spawn_persona_agent', agentId: p.agentId, name: p.name });
    } else {
      const out = applyEngineAction(room.state, null, act, { bypassPerm: true });
      recordPublicLogsToMemory(room, out.logs);
      sfx.push(...(out.sfx || []));
      results.push({ op: act.op, rev: out.rev });
    }
  }

  prop.status = 'APPROVED';
  prop.narrative = finalNarrative;
  return { proposal: prop, results, sfx };
}

export function rejectProposal(room, proposalId) {
  const prop = room.state.proposals.find(p => p.id === proposalId);
  if (!prop) throw new Error('提案不存在');
  prop.status = 'REJECTED';
  return prop;
}

/**
 * Full Autonomous AI DM Turn (AI_AUTONOMOUS mode):
 * KP Agent orchestrates the turn -> Guard clamps actions -> executes deterministic actions
 * -> may spawn/invoke isolated child Persona Agents -> async non-blocking memory sync.
 */
export async function runAutonomousTurn(room, { triggerText = '', bySeatId = null } = {}) {
  const state = room.state;
  if (state.controlMode !== 'AI_AUTONOMOUS') {
    throw new Error('当前为真人主持桌；如需全自动 AI 推进，请先执行热交接切换至全自动 AI DM 模式');
  }

  room.history.record(state);
  room.memory.checkpoint(state.rev);

  const query = triggerText || (state.log[0] ? state.log[0].text : state.board.name);
  const kbHits = room.kb.search(query, ['shared_rules', 'director_module'], 5);
  const dirMem = room.memory.formatForPrompt('director');
  const recentLogs = state.log.slice(0, 10).reverse().map(l => `[${l.byName || l.kind}] ${l.text}`).join('\n');
  const personas = Object.values(state.secret.personas || {}).filter(p => p.status === 'active');
  const notes = (state.secret.directorNotes || []).splice(0, 5);

  const systemPrompt = [
    '你是全自动桌游与跑团主持人（KP Agent / 总导演）。全房玩家均为纯玩家视角，你负责公平控场、推进剧情、在合适时机发事件/线索卡或调用子 Agent（AI 队友/NPC）。',
    '【规则】1) 每次叙事控制在 90~200 字，氛围克制且给玩家留出明确选择；2) 数值与检定必须通过工具结算，严禁私自篡改；3) 若调用 invoke_persona_agent，传给子 Agent 的 situation 严禁泄露团本真相。',
    state.secret.worldTruth ? `【团本真相（绝不可直接剧透）】\n${state.secret.worldTruth}` : '',
    kbHits.length ? `【命中团本与规则片段】\n${kbHits.map(h => `- [${h.title}/${h.heading}] ${h.text}`).join('\n')}` : '',
    `【KP Agent 记忆】\n${dirMem}`,
    personas.length ? `【当前在场 AI 队友/NPC】\n${personas.map(p => `- agentId=${p.agentId}, name=${p.name}, role=${p.role}`).join('\n')}` : '【当前无已召唤的 AI 队友/NPC，如场面需要可用 spawn_persona_agent 召唤】',
    notes.length ? `【房主暗条指令（优先响应，勿暴露来源）】\n${notes.map(n => `- ${n.text}`).join('\n')}` : ''
  ].filter(Boolean).join('\n\n');

  const userPrompt = `当前轮次：第 ${state.turn.round} 轮\n在场角色：${Object.values(state.actors).map(a => `${a.name}(${a.id}, HP:${a.stats.hp?.cur ?? '-'}/${a.stats.hp?.max ?? '-'}, SAN:${a.stats.san?.cur ?? '-'})`).join('；')}\n近期记录：\n${recentLogs}\n\n触发输入：${triggerText || '请承接当前局势推进下一拍。'}`;

  const res = await chatCompletion(state.aiConfig, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ],
    tools: DIRECTOR_TOOLS,
    temperature: 0.75
  });

  const executed = [];
  const sfx = [];
  let narrative = res.content;

  if (res.demo) {
    // Rich offline demo AI DM turn: searches KB, draws/spawns prepPool card or requests check, and invokes active persona if any
    const topKb = kbHits[0];
    const prepCard = state.secret.prepPool.shift();
    narrative = topKb
      ? `【AI DM】你们的行动引起了场景的变化。${topKb.text.slice(0, 120)}……风雪拍打着窗棂，等待你们做出下一步决定。`
      : `【AI DM】昏暗的灯光微微闪烁，你注意到角落里似乎藏着未曾翻动的痕迹。${notes.length ? `（氛围随之收紧：${notes[0].text}）` : ''}接下来你们打算检查什么？`;

    const talkOut = applyEngineAction(state, null, {
      op: 'talk',
      kind: 'ai',
      byName: '🤖 AI DM',
      text: narrative
    }, { bypassPerm: true });
    recordPublicLogsToMemory(room, talkOut.logs);
    executed.push({ op: 'talk' });

    if (prepCard) {
      const cardOut = applyEngineAction(state, null, {
        op: 'spawn_card',
        toZoneId: 'table',
        faceUp: true,
        template: prepCard
      }, { bypassPerm: true });
      recordPublicLogsToMemory(room, cardOut.logs);
      sfx.push(...(cardOut.sfx || []));
      executed.push({ op: 'spawn_card', title: prepCard.title });
    } else if (/检定|搜|查|听|看|翻/.test(triggerText)) {
      const chkOut = applyEngineAction(state, null, {
        op: 'request_check',
        seatId: bySeatId || null,
        skill: /听/.test(triggerText) ? '聆听' : '侦查',
        difficulty: 'regular',
        reason: '察觉场景中的细微异样'
      }, { bypassPerm: true });
      recordPublicLogsToMemory(room, chkOut.logs);
      sfx.push(...(chkOut.sfx || []));
      executed.push({ op: 'request_check' });
    }

    if (personas.length) {
      const pOut = await invokePersonaAgent(room, personas[0].agentId, {
        situation: narrative,
        callerPrompt: triggerText
      });
      executed.push({ op: 'invoke_persona_agent', agentId: pOut.agentId, name: pOut.name });
    }
  } else {
    if (narrative) {
      const talkOut = applyEngineAction(state, null, {
        op: 'talk',
        kind: 'ai',
        byName: '🤖 AI DM',
        text: narrative
      }, { bypassPerm: true });
      recordPublicLogsToMemory(room, talkOut.logs);
      executed.push({ op: 'talk' });
    }

    for (const tc of res.toolCalls) {
      try {
        if (tc.name === 'spawn_persona_agent') {
          const p = executeSpawnPersona(room, tc.args);
          executed.push({ op: 'spawn_persona_agent', agentId: p.agentId, name: p.name });
        } else if (tc.name === 'invoke_persona_agent' && tc.args.agentId) {
          const pOut = await invokePersonaAgent(room, tc.args.agentId, {
            situation: tc.args.situation || narrative
          });
          executed.push({ op: 'invoke_persona_agent', agentId: pOut.agentId, name: pOut.name });
        } else if (tc.name === 'retire_persona_agent' && tc.args.agentId) {
          retirePersonaAgent(room, tc.args.agentId, tc.args.reason);
          executed.push({ op: 'retire_persona_agent', agentId: tc.args.agentId });
        } else if (tc.name === 'spawn_card') {
          const out = applyEngineAction(state, null, {
            op: 'spawn_card',
            toZoneId: tc.args.toZoneId || 'table',
            faceUp: tc.args.faceUp !== false,
            template: tc.args
          }, { bypassPerm: true });
          recordPublicLogsToMemory(room, out.logs);
          sfx.push(...(out.sfx || []));
          executed.push({ op: 'spawn_card', title: tc.args.title });
        } else if (tc.name === 'request_check') {
          const out = applyEngineAction(state, null, { op: 'request_check', ...tc.args }, { bypassPerm: true });
          recordPublicLogsToMemory(room, out.logs);
          sfx.push(...(out.sfx || []));
          executed.push({ op: 'request_check', skill: tc.args.skill });
        } else if (tc.name === 'modify_stat') {
          const out = applyEngineAction(state, null, { op: 'modify_stat', ...tc.args }, { bypassPerm: true });
          recordPublicLogsToMemory(room, out.logs);
          executed.push({ op: 'modify_stat', ...tc.args });
        } else if (tc.name === 'reveal_fog') {
          const out = applyEngineAction(state, null, {
            op: 'update_board',
            fogOp: { mode: 'reveal', shape: 'circle', x: tc.args.x ?? 0.5, y: tc.args.y ?? 0.5, r: tc.args.r ?? 0.14 }
          }, { bypassPerm: true });
          executed.push({ op: 'reveal_fog', rev: out.rev });
        }
      } catch (e) {
        executed.push({ op: tc.name, error: e.message });
      }
    }
  }

  // Non-blocking background memory distillation when live model is configured
  if (hasLiveProvider(state.aiConfig)) {
    distillDirectorMemoryAsync(room).catch(() => {});
  }

  return { narrative, executed, sfx, rev: state.rev };
}

async function distillDirectorMemoryAsync(room) {
  const recent = room.state.log.slice(0, 6).reverse().map(l => `[${l.byName || l.kind}] ${l.text}`).join('\n');
  if (!recent) return;
  const res = await chatCompletion(room.state.aiConfig, {
    messages: [
      {
        role: 'system',
        content: '你是记忆整理器。把以下跑团记录提炼为紧凑 JSON（不要 Markdown）：{"summary":"一句话纪要","openThreads":["未解伏笔1"]}'
      },
      { role: 'user', content: recent }
    ],
    useFastModel: true,
    maxTokens: 160,
    temperature: 0.2,
    timeoutMs: 12000
  });
  if (res.demo || !res.content) return;
  const m = res.content.match(/\{[\s\S]*\}/);
  if (!m) return;
  try {
    const parsed = JSON.parse(m[0]);
    room.memory.applyStructuredUpdate('director', room.state.rev, parsed);
  } catch {}
}
