export const PRESETS = {
  'coc-lite-mystery': {
    id: 'coc-lite-mystery',
    name: '暴雪山庄 · 20 分钟微型克苏鲁',
    tagline: '适合 1~4 人体验双模式（真人主持 / 全自动 AI DM）、迷雾探索、线索卡与 AI 队友',
    ruleMode: 'house',
    mainDeckName: '突发事件与线索牌库',
    budgetLimits: {
      maxSingleDamage: 5,
      maxSingleHeal: 4,
      maxSingleSanLoss: 6,
      maxCardsPerAction: 2,
      maxEffectsPerCard: 4
    },
    worldTruth: '山庄老管家阿瑟在三年前为了挽救濒死的庄主，在地下酒窖抄录了《寒霜残页》。暴雪夜里他再次启动了铜钟仪式，只要敲响三声就会唤醒冰隙下的无形低语；但只要取下壁炉暗格里的黄铜钥匙并打开酒窖门熄灭祭坛油灯，即可阻止仪式。',
    board: {
      name: '暴雪山庄 · 一楼大厅',
      imgData: '',
      w: 1600,
      h: 1000,
      grid: { enabled: true, size: 64 },
      fog: {
        enabled: true,
        ops: [{ mode: 'reveal', shape: 'circle', x: 0.32, y: 0.56, r: 0.24 }]
      },
      tokens: [
        { id: 'tok_fireplace', kind: 'prop', label: '壁炉', icon: '🔥', x: 0.22, y: 0.26, hidden: false, kpNote: '壁炉右侧砖缝可侦查发现暗格与黄铜钥匙' },
        { id: 'tok_study', kind: 'prop', label: '书房门', icon: '🚪', x: 0.72, y: 0.30, hidden: false, kpNote: '门后藏有老管家的残缺日记' },
        { id: 'tok_cellar', kind: 'prop', label: '酒窖暗门', icon: '🗝️', x: 0.78, y: 0.72, hidden: true, kpNote: '通往仪式祭坛，需黄铜钥匙或困难开锁' }
      ],
      overlays: [
        { id: 'ov_cellar', name: '地下酒窖祭坛', revealed: false, x: 0.70, y: 0.64, w: 0.24, h: 0.26 }
      ]
    },
    actors: [
      {
        id: 'npc_butler',
        name: '老管家阿瑟',
        kind: 'NPC',
        seatId: null,
        avatar: '🕯️',
        hidden: false,
        statuses: [],
        stats: {
          hp: { label: '体力', cur: 10, max: 10, visible: 'host' },
          san: { label: '理智', cur: 35, max: 99, visible: 'host' }
        },
        skills: { 话术: 65, 潜行: 55 },
        secret: '袖口沾有新鲜油灯煤灰，刻意隐瞒酒窖暗门的位置。'
      }
    ],
    cards: [
      {
        id: 'c_snow_letter',
        kind: 'CLUE',
        title: '被撕去半页的邀请函',
        icon: '✉️',
        description: '落款写着“午夜三声钟响前请勿离开壁炉大厅”。字迹颤抖。',
        zoneId: 'table',
        faceUp: true,
        x: 0.34,
        y: 0.62,
        effects: [{ op: 'log', text: '你们反复核对了邀请函背面的日期——竟是三年前的今晚。' }]
      },
      {
        id: 'c_brass_key',
        kind: 'ITEM',
        title: '壁炉暗格的黄铜钥匙',
        icon: '🗝️',
        description: '冰凉沉重的老式黄铜钥匙，齿痕与酒窖暗门吻合。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [{ op: 'reveal_overlay', overlayId: 'ov_cellar' }, { op: 'play_sfx', soundId: 'bell' }]
      },
      {
        id: 'c_cold_draft',
        kind: 'EVENT',
        title: '穿堂寒风与低语',
        icon: '❄️',
        description: '门缝灌入刺骨寒风，仿佛有人在耳边轻诵陌生音节。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [
          {
            op: 'roll_check',
            target: 'self',
            skill: '聆听',
            difficulty: 'regular',
            onSuccess: [{ op: 'log', text: '你分辨出低语来自地板正下方——那里有空腔！' }],
            onFail: [{ op: 'modify_stat', target: 'self', stat: 'san', delta: -1 }]
          }
        ]
      },
      {
        id: 'c_medkit',
        kind: 'ITEM',
        title: '旅行急救箱',
        icon: '🩹',
        description: '装有绷带与镇静剂的皮盒（可用 2 次），恢复 2 点体力。',
        charges: 2,
        zoneId: 'deck_main',
        faceUp: false,
        effects: [{ op: 'modify_stat', target: 'self', stat: 'hp', delta: 2 }]
      },
      {
        id: 'c_diary_page',
        kind: 'CLUE',
        title: '《寒霜残页》抄本',
        icon: '📜',
        description: '残页记载了熄灭祭坛油灯即可中断仪式的方法，但直视符文会令人眩晕。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [{ op: 'modify_stat', target: 'self', stat: 'san', delta: -2 }]
      }
    ],
    prepPool: [
      {
        kind: 'EVENT',
        title: '第一声铜钟敲响',
        icon: '🔔',
        description: '厚重的钟声从地下隐隐传来，挂钟的指针突然逆转了一格。',
        effects: [{ op: 'modify_stat', target: 'all_players', stat: 'san', delta: -1 }, { op: 'play_sfx', soundId: 'bell' }]
      },
      {
        kind: 'CLUE',
        title: '沾着煤灰的白手套',
        icon: '🧤',
        description: '掉落在书房门槛旁的丝质手套，指尖带着酒窖油灯特有的松油味。',
        effects: [{ op: 'log', text: '手套尺码与老管家阿瑟完全吻合。' }]
      }
    ],
    knowledgeDocs: [
      {
        scope: 'shared_rules',
        title: 'CoC 7e 桌面速查规则',
        content: [
          '## 检定与成功等级',
          '掷 1d100 与技能值比较：出目 <= 技能值为常规成功；<= 技能/2 为困难成功；<= 技能/5 为极难成功。',
          '房规模式下 1~5 为大成功，96~100 为大失败；标准 7e 模式下 1 为大成功，技能 <50 时 96~100 大失败，技能 >=50 时 100 大失败。',
          '## 奖惩骰',
          '奖励骰多掷 1~2 枚十位骰取最小值；惩罚骰多掷 1~2 枚十位骰取最大值。',
          '## 重伤与疯狂',
          '单次伤害达到体力上限一半触发重伤。单次失去 5 点及以上理智值时，需过灵感（INT）检定，成功则进入临时疯狂。'
        ].join('\n')
      },
      {
        scope: 'director_module',
        title: '《暴雪山庄》守密人团本资料',
        content: [
          '## 一楼大厅与壁炉',
          '调查员在大厅壁炉旁进行【侦查】检定（常规难度）：成功后发现壁炉右侧松动的青砖，里面藏着「黄铜钥匙」和一张泛黄的旧全家福。',
          '## 书房线索',
          '书房书桌抽屉没有上锁，进行【图书馆使用】或【侦查】检定可翻出老管家阿瑟三年前的日记，记录他如何在酒窖用油灯与铜钟维持庄主微弱的呼吸。',
          '## 老管家阿瑟的应对',
          '若调查员对阿瑟使用【心理学】检定：他眼神闪烁，每次有人靠近地毯边缘都会下意识挡步。若被逼问，他会借口去添柴火试图溜向酒窖。',
          '## 地下酒窖与结局',
          '掀开大厅东南角地毯可见酒窖暗门（需黄铜钥匙或困难开锁）。进入酒窖后可看见点燃的三盏黑油灯与铜钟；在第三声钟响前扑灭油灯即可平安迎黎明。'
        ].join('\n')
      }
    ]
  },

  'tavern-card-brawl': {
    id: 'tavern-card-brawl',
    name: '酒馆乱斗 · 通用卡牌桌游',
    tagline: '纯卡牌驱动的轻策略桌游模板，支持手牌出牌、DSL 数值结算与 AI 酒馆裁判/AI 牌友',
    ruleMode: 'house',
    mainDeckName: '酒馆行动牌库',
    budgetLimits: {
      maxSingleDamage: 6,
      maxSingleHeal: 6,
      maxSingleSanLoss: 6,
      maxCardsPerAction: 3,
      maxEffectsPerCard: 5
    },
    worldTruth: '这是一场轻松热闹的奇幻酒馆混战，酒馆老板会不时抛出“免费麦酒”“飞来木椅”等即兴事件卡活跃气氛。',
    board: {
      name: '橡木酒馆 · 中央牌桌',
      imgData: '',
      w: 1600,
      h: 1000,
      grid: { enabled: true, size: 80 },
      fog: { enabled: false, ops: [] },
      tokens: [
        { id: 'tok_bar', kind: 'prop', label: '吧台', icon: '🍺', x: 0.50, y: 0.16, hidden: false, kpNote: '' }
      ],
      overlays: []
    },
    actors: [],
    cards: [
      {
        id: 't_ale',
        kind: 'ITEM',
        title: '冰镇蜂蜜麦酒',
        icon: '🍺',
        description: '大口喝下！恢复自己 3 点体力并再抽 1 张牌。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [
          { op: 'modify_stat', target: 'self', stat: 'hp', delta: 3 },
          { op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 1 }
        ]
      },
      {
        id: 't_chair',
        kind: 'EVENT',
        title: '飞旋橡木椅',
        icon: '🪑',
        description: '向选定目标（或全场）抡起木椅，造成 3 点伤害！',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [{ op: 'modify_stat', target: 'all_players', stat: 'hp', delta: -2 }, { op: 'play_sfx', soundId: 'dice' }]
      },
      {
        id: 't_feint',
        kind: 'EVENT',
        title: '虚晃一招',
        icon: '🎭',
        description: '顺手牵羊，从公共牌库连抽 2 张手牌。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [{ op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 2 }]
      },
      {
        id: 't_brawl_cheer',
        kind: 'EVENT',
        title: '酒客起哄',
        icon: '🎺',
        description: '酒馆士气高涨！全员恢复 2 点理智并获得「微醺」状态。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [
          { op: 'modify_stat', target: 'all_players', stat: 'san', delta: 2 },
          { op: 'add_status', target: 'all_players', status: '微醺' }
        ]
      },
      {
        id: 't_lucky_coin',
        kind: 'ITEM',
        title: '赌徒幸运币',
        icon: '🪙',
        description: '抛起硬币！恢复 2 点体力并抽 1 张牌。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [
          { op: 'modify_stat', target: 'self', stat: 'hp', delta: 2 },
          { op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 1 }
        ]
      },
      {
        id: 't_spicy_stew',
        kind: 'ITEM',
        title: '火焰辣椒炖肉',
        icon: '🍲',
        description: '辣到喷火！恢复 4 点体力，获得「亢奋」状态。',
        zoneId: 'deck_main',
        faceUp: false,
        effects: [
          { op: 'modify_stat', target: 'self', stat: 'hp', delta: 4 },
          { op: 'add_status', target: 'self', status: '亢奋' }
        ]
      }
    ],
    prepPool: [
      {
        kind: 'EVENT',
        title: '酒馆老板敲钟：加赛一轮！',
        icon: '🔔',
        description: '吧台送出加餐，全场恢复 2 点体力。',
        effects: [{ op: 'modify_stat', target: 'all_players', stat: 'hp', delta: 2 }]
      }
    ],
    knowledgeDocs: [
      {
        scope: 'shared_rules',
        title: '酒馆乱斗基础规则',
        content: [
          '## 回合流程',
          '每位玩家开局抽 2 张手牌，轮到自己时可抽 1 张牌并打出任意手牌触发卡牌效果。',
          '## 胜利与趣味事件',
          '保持体力大于 0 并收集最多筹码者获胜；主持人或 AI DM 可随时造卡加入新道具。'
        ].join('\n')
      },
      {
        scope: 'director_module',
        title: '酒馆裁判风格指南',
        content: [
          '## 控场节奏',
          '保持轻快幽默的奇幻酒馆氛围，每次造卡尽量带 1~2 条有趣的数值或抽牌效果。'
        ].join('\n')
      }
    ]
  }
};

export function listPresetSummaries() {
  return Object.values(PRESETS).map(p => ({
    id: p.id,
    name: p.name,
    tagline: p.tagline,
    ruleMode: p.ruleMode
  }));
}
