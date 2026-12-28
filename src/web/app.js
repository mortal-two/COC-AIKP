import { BoardCanvas } from './canvas-board.js';

const $ = id => document.getElementById(id);

// Derive plugin mount path (e.g. "/plugins/coc-aikp") from current URL; refuse file:// standalone open
const BASE_PATH = (() => {
  const p = location.pathname.replace(/\/index\.html$/i, '').replace(/\/+$/, '');
  return p || '/plugins/coc-aikp';
})();

const app = {
  info: null,
  roomId: '',
  token: '',
  state: null,
  ws: null,
  board: null,
  sfxOn: true,
  audioCtx: null,
  selectedProvider: 'deepseek',
  activeMemAgentId: 'director',
  memData: null,
  lastPendingCheckId: ''
};

// ==================== SOUND SYNTH ====================
function playSfx(kind = 'dice') {
  if (!app.sfxOn) return;
  try {
    const ctx = app.audioCtx || (app.audioCtx = new (window.AudioContext || window.webkitAudioContext)());
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const t = ctx.currentTime;
    if (kind === 'bell') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, t);
      osc.frequency.exponentialRampToValueAtTime(330, t + 0.45);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      osc.start(t); osc.stop(t + 0.52);
    } else if (kind === 'card') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(360, t);
      osc.frequency.exponentialRampToValueAtTime(520, t + 0.08);
      gain.gain.setValueAtTime(0.1, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      osc.start(t); osc.stop(t + 0.11);
    } else {
      osc.type = 'square';
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.setValueAtTime(320, t + 0.05);
      gain.gain.setValueAtTime(0.07, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.start(t); osc.stop(t + 0.15);
    }
  } catch {}
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}

async function api(subUrl, opts = {}) {
  const fullUrl = subUrl.startsWith('/plugins/') ? subUrl : `${BASE_PATH}${subUrl}`;
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (app.token) headers['X-Aikp-Token'] = app.token;
  const res = await fetch(fullUrl, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function wsSend(obj) {
  if (!app.ws || app.ws.readyState !== 1) return toast('连接尚未就绪');
  app.ws.send(JSON.stringify(obj));
}

// ==================== LOBBY ====================
function blockWithoutHost(reason) {
  $('lobbyView').classList.add('hidden');
  $('tableView').classList.add('hidden');
  $('hostBlockView').classList.remove('hidden');
  if (reason) $('hostBlockMsg').textContent = reason;
}

async function initLobby() {
  if (location.protocol === 'file:') {
    blockWithoutHost('COC-AIKP 是「跑团助手 (LAN-coc-tool)」的专属插件，不能直接双击打开或独立运行。请先启动跑团助手，在「🧩 插件管理」中加载并打开本插件。');
    return;
  }
  try {
    app.info = await api('/api/info');
  } catch (e) {
    blockWithoutHost('未检测到运行中的「跑团助手 (LAN-coc-tool)」宿主服务器。请先启动跑团助手并在「🧩 插件管理」中打开本插件。');
    return;
  }
  if (!app.info || !app.info.host || app.info.host.hostId !== 'LAN-coc-tool') {
    blockWithoutHost('宿主校验失败：COC-AIKP 只能挂载在「跑团助手 (LAN-coc-tool)」内部运行。');
    return;
  }
  $('hostStatusBadge').textContent = `🔌 已挂载于宿主：${app.info.host.hostName} v${app.info.host.hostVersion} · 共用端口 ${app.info.host.port}`;

  const sel = $('selPreset');
  sel.innerHTML = '';
  for (const p of app.info.presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  const updateTagline = () => {
    const p = app.info.presets.find(x => x.id === sel.value);
    $('presetTagline').textContent = p ? p.tagline : '';
  };
  sel.onchange = updateTagline;
  updateTagline();

  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) $('inpJoinCode').value = urlRoom.toUpperCase();

  await refreshRooms();
  renderProviderPills();
}

async function refreshRooms() {
  try {
    const { rooms } = await api('/api/rooms');
    const box = $('activeRoomsList');
    if (!rooms.length) {
      box.innerHTML = '<div class="muted small-tip">暂无进行中的房间，直接在上方点选入口开一桌吧。</div>';
      return;
    }
    box.innerHTML = '';
    for (const r of rooms) {
      const row = document.createElement('div');
      row.className = 'room-row';
      row.innerHTML = `
        <div>
          <strong>${esc(r.name)}</strong>
          <span class="badge ${r.controlMode === 'AI_AUTONOMOUS' ? 'badge-cyan' : ''}">${r.controlMode === 'AI_AUTONOMOUS' ? '🤖 AI DM' : '🎭 真人主持'}</span>
          <span class="muted tiny-hint">码: ${esc(r.roomId)} · 在线 ${r.onlineCount}</span>
        </div>
        <button class="btn btn-xs btn-soft">填入房间码</button>
      `;
      row.querySelector('button').onclick = () => {
        $('inpJoinCode').value = r.roomId;
        $('inpJoinName').focus();
      };
      box.appendChild(row);
    }
  } catch {}
}

async function createAndEnter(controlMode) {
  try {
    const res = await api('/api/rooms', {
      method: 'POST',
      body: {
        name: $('inpRoomName').value.trim(),
        presetId: $('selPreset').value,
        controlMode,
        password: $('inpRoomPass').value,
        hostName: $('inpHostName').value.trim() || (controlMode === 'AI_AUTONOMOUS' ? '房主玩家' : '守密人')
      }
    });
    enterRoom(res.roomId, res.token, res.state);
  } catch (e) {
    toast(e.message);
  }
}

async function joinAndEnter() {
  const code = $('inpJoinCode').value.trim().toUpperCase();
  if (!code) return toast('请先输入房间码');
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      body: {
        name: $('inpJoinName').value.trim() || '调查员',
        password: $('inpJoinPass').value,
        role: $('selJoinRole').value
      }
    });
    enterRoom(res.roomId, res.token, res.state);
  } catch (e) {
    toast(e.message);
  }
}

function enterRoom(roomId, token, initialState) {
  app.roomId = roomId;
  app.token = token;
  app.state = initialState;
  history.replaceState(null, '', `?room=${encodeURIComponent(roomId)}`);
  $('lobbyView').classList.add('hidden');
  $('tableView').classList.remove('hidden');

  if (!app.board) {
    app.board = new BoardCanvas($('boardCanvas'), {
      onMoveToken(tokenId, x, y) {
        wsSend({ type: 'action', action: { op: 'move_token', tokenId, x, y } });
      },
      onFogReveal(x, y, r) {
        wsSend({ type: 'action', action: { op: 'update_board', fogOp: { mode: 'reveal', shape: 'circle', x, y, r } } });
      },
      onSpotlight(x, y) {
        wsSend({ type: 'ping_board', x, y });
      }
    });
  }

  renderAll();
  connectWs();
}

function connectWs() {
  if (app.ws) { try { app.ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}${BASE_PATH}/ws?room=${encodeURIComponent(app.roomId)}&token=${encodeURIComponent(app.token)}`);
  app.ws = ws;

  ws.onmessage = ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'state') {
      app.state = msg.state;
      renderAll();
      if (msg.event?.sfx) msg.event.sfx.forEach(s => playSfx(s));
      if (msg.event?.kind === 'proposal_created') openLatestProposalDrawer();
      if (msg.event?.kind === 'handoff') toast(msg.event.mode === 'AI_AUTONOMOUS' ? '🔄 已热交接至全自动 AI DM（纯玩家视角）' : '🔄 已接管为真人主持桌');
    } else if (msg.type === 'copilot_search') {
      openSearchDrawer(msg.query, msg.hits);
    } else if (msg.type === 'spotlight') {
      app.board?.addSpotlight(msg.x, msg.y, msg.byName);
    } else if (msg.type === 'toast') {
      toast(msg.text);
    } else if (msg.type === 'error') {
      toast('⚠ ' + msg.error);
    }
  };
  ws.onclose = () => {
    if (app.roomId && !$('tableView').classList.contains('hidden')) {
      setTimeout(() => { if (app.roomId) connectWs(); }, 2000);
    }
  };
}

// ==================== RENDERING ====================
function isHostDm() {
  return !!(app.state && app.state.myRole === 'HOST_DM' && app.state.controlMode === 'HUMAN_HOST');
}

function renderAll() {
  const s = app.state;
  if (!s) return;
  const host = isHostDm();
  const isAuto = s.controlMode === 'AI_AUTONOMOUS';
  const admin = !!s.isRoomAdmin;

  $('topRoomName').textContent = `${s.name} [${s.roomId}]`;
  const badge = $('topModeBadge');
  badge.textContent = isAuto ? '🤖 全自动 AI DM' : '🎭 真人主持';
  badge.className = `badge ${isAuto ? 'badge-cyan' : ''}`;
  $('topRoundBadge').textContent = `第 ${s.turn.round} 轮`;

  // Topbar role-based minimal bars
  $('kpCopilotBar').classList.toggle('hidden', !host);
  if (host) {
    $('btnToggleCopilot').textContent = s.copilotEnabled ? '✨ AI：开' : '✨ AI：关';
    $('btnToggleCopilot').className = `btn btn-xs ${s.copilotEnabled ? 'btn-gold' : ''}`;
    $('kpPullBtns').classList.toggle('hidden', !s.copilotEnabled);
  }
  $('autoAdminBar').classList.toggle('hidden', !(isAuto && admin));
  $('btnUndoRev').classList.toggle('hidden', !(host || admin));
  $('btnOpenAiConsole').classList.toggle('hidden', !(host || admin));

  // Board toolbar
  $('boardSceneName').textContent = s.board.name || '主桌面';
  $('kpBoardTools').classList.toggle('hidden', !host);
  $('btnShuffleDeck').classList.toggle('hidden', !host);
  $('btnAskCheck').classList.toggle('hidden', !host);
  $('kpPersonaFooter').classList.toggle('hidden', !host);
  $('studioCardSection').classList.toggle('hidden', !host);

  app.board?.setState(s);

  renderTableCards();
  renderHandDock();
  renderLogs();
  renderActors();
  renderWhisperOptions();
  checkPendingModal();
}

function renderTableCards() {
  const s = app.state;
  const host = isHostDm();
  const deckCount = s.zones.deck_main ? s.zones.deck_main.count : 0;
  $('deckCountBadge').textContent = `牌库 ${deckCount} 张`;

  const row = $('tableCardsList');
  const ids = s.zones.table ? s.zones.table.cardIds : [];
  if (!ids.length) {
    row.innerHTML = '<div class="muted small-tip" style="padding:12px 4px">公共桌面暂无卡牌，点击「抽 1 张」或让主持人/AI 生成事件卡。</div>';
    return;
  }
  row.innerHTML = '';
  for (const cid of ids) {
    const c = s.cards[cid];
    if (!c) continue;
    const tile = document.createElement('div');
    tile.className = `card-tile ${c.faceUp ? '' : 'facedown'}`;
    tile.innerHTML = `
      <div class="card-head">
        <span>${esc(c.icon || '🃏')} ${esc(c.title)}</span>
        <span class="badge badge-dim">${esc(c.kind)}</span>
      </div>
      <div class="card-desc">${esc(c.description || (c.faceUp ? '（无描述）' : '暗置状态'))}</div>
      <div class="card-foot"></div>
    `;
    const foot = tile.querySelector('.card-foot');
    if (c.faceUp && s.myRole !== 'SPECTATOR') {
      const btnPlay = mkBtn('▶ 触发/使用', 'btn btn-xs btn-soft', () => {
        wsSend({ type: 'action', action: { op: 'play_card', cardId: c.id, moveToTable: false } });
      });
      foot.appendChild(btnPlay);
    }
    if (host) {
      foot.appendChild(mkBtn(c.faceUp ? '翻暗' : '翻开', 'btn btn-xs btn-ghost', () => {
        wsSend({ type: 'action', action: { op: 'flip_card', cardId: c.id } });
      }));
    }
    row.appendChild(tile);
  }
}

function renderHandDock() {
  const s = app.state;
  const myHandZone = s.zones[`hand_${s.mySeatId}`];
  const otherSummary = $('otherHandsSummary');
  otherSummary.innerHTML = '';
  for (const z of Object.values(s.zones)) {
    if (z.type === 'HAND' && z.ownerSeatId !== s.mySeatId) {
      const sp = document.createElement('span');
      sp.className = 'badge badge-dim';
      sp.textContent = `${z.name}: ${z.count} 张`;
      otherSummary.appendChild(sp);
    }
  }

  const row = $('myHandList');
  if (!myHandZone) {
    $('handDock').classList.toggle('hidden', s.myRole === 'SPECTATOR');
    row.innerHTML = '<div class="muted small-tip">当前身份无手牌区。</div>';
    return;
  }
  $('handDock').classList.remove('hidden');
  if (!myHandZone.cardIds.length) {
    row.innerHTML = '<div class="muted small-tip" style="padding:10px 4px">手牌为空，点击上方「抽 1 张」从牌库抽牌。</div>';
    return;
  }
  row.innerHTML = '';
  for (const cid of myHandZone.cardIds) {
    const c = s.cards[cid];
    if (!c) continue;
    const tile = document.createElement('div');
    tile.className = 'card-tile';
    tile.innerHTML = `
      <div class="card-head">
        <span>${esc(c.icon || '🃏')} ${esc(c.title)}</span>
        <span class="badge badge-dim">${esc(c.kind)}</span>
      </div>
      <div class="card-desc">${esc(c.description || '')}</div>
      <div class="card-foot"></div>
    `;
    const foot = tile.querySelector('.card-foot');
    foot.appendChild(mkBtn('▶ 打出', 'btn btn-xs btn-gold', () => {
      wsSend({ type: 'action', action: { op: 'play_card', cardId: c.id } });
    }));
    foot.appendChild(mkBtn('↑ 放到桌面', 'btn btn-xs btn-ghost', () => {
      wsSend({ type: 'action', action: { op: 'move_card', cardId: c.id, toZoneId: 'table', faceUp: true } });
    }));
    row.appendChild(tile);
  }
}

function renderLogs() {
  const list = $('logList');
  list.innerHTML = '';
  for (const item of (app.state.log || [])) {
    const div = document.createElement('div');
    div.className = `log-item kind-${item.kind || 'sys'}`;
    const time = new Date(item.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const badge = item.to ? '🔒 密语 ' : (item.visibility === 'hostOnly' ? '👁 仅KP ' : '');
    div.innerHTML = `
      <div class="log-meta"><span>${badge}${esc(item.byName || '系统')}</span><span>${time}</span></div>
      <div>${esc(item.text)}</div>
    `;
    list.appendChild(div);
  }
}

function renderActors() {
  const s = app.state;
  const host = isHostDm();
  const box = $('actorsList');
  box.innerHTML = '';
  const actors = Object.values(s.actors || {});
  if (!actors.length) {
    box.innerHTML = '<div class="muted small-tip">暂无角色。</div>';
    return;
  }
  for (const a of actors) {
    const seat = a.seatId ? s.seats[a.seatId] : null;
    const isAiAlly = a.kind === 'AI_ALLY' && seat && seat.agentId;
    const card = document.createElement('div');
    card.className = 'actor-card';
    card.innerHTML = `
      <div class="actor-head">
        <div>
          <strong>${esc(a.avatar || '🕵️')} ${esc(a.name)}</strong>
          <span class="badge badge-dim">${esc(a.kind)}</span>
          ${a.statuses?.length ? `<span class="badge">${esc(a.statuses.join('·'))}</span>` : ''}
        </div>
        <div class="actor-btns"></div>
      </div>
      <div class="actor-stats"></div>
    `;
    const btns = card.querySelector('.actor-btns');
    if (isAiAlly && (host || s.isRoomAdmin)) {
      btns.appendChild(mkBtn('🗣 唤发言', 'btn btn-xs btn-soft', () => {
        const promptText = window.prompt(`让 AI 队友「${a.name}」对什么情况做出反应？（可留空）`, '');
        if (promptText === null) return;
        wsSend({ type: 'invoke_persona', agentId: seat.agentId, callerPrompt: promptText });
      }));
    }

    const statsBox = card.querySelector('.actor-stats');
    for (const [k, st] of Object.entries(a.stats || {})) {
      const pct = st.max ? Math.max(0, Math.min(100, Math.round((st.cur / st.max) * 100))) : 100;
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `
        <span style="width:42px">${esc(st.label || k)}</span>
        <div class="stat-bar"><div class="stat-fill ${k === 'san' ? 'san' : ''}" style="width:${pct}%"></div></div>
        <span style="min-width:46px;text-align:right">${st.cur}${st.max ? '/' + st.max : ''}</span>
      `;
      if (host) {
        row.appendChild(mkBtn('-1', 'btn btn-xs btn-ghost', () => {
          wsSend({ type: 'action', action: { op: 'modify_stat', target: a.id, stat: k, delta: -1 } });
        }));
        row.appendChild(mkBtn('+1', 'btn btn-xs btn-ghost', () => {
          wsSend({ type: 'action', action: { op: 'modify_stat', target: a.id, stat: k, delta: 1 } });
        }));
      }
      statsBox.appendChild(row);
    }
    box.appendChild(card);
  }
}

function renderWhisperOptions() {
  const sel = $('selWhisper');
  const cur = sel.value;
  sel.innerHTML = '<option value="">公开陈述</option>';
  for (const seat of Object.values(app.state.seats || {})) {
    if (seat.id === app.state.mySeatId) continue;
    const opt = document.createElement('option');
    opt.value = seat.id;
    opt.textContent = `🔒 密语 ${seat.name}`;
    sel.appendChild(opt);
  }
  sel.value = cur;
}

function checkPendingModal() {
  const chk = app.state?.turn?.pendingCheck;
  if (!chk) {
    app.lastPendingCheckId = '';
    return;
  }
  const targeted = !chk.seatId || chk.seatId === app.state.mySeatId;
  if (targeted && app.state.myRole !== 'SPECTATOR' && app.lastPendingCheckId !== chk.id) {
    app.lastPendingCheckId = chk.id;
    $('checkModalDesc').textContent = `请进行【${chk.skill}】检定${chk.reason ? `：${chk.reason}` : ''}`;
    $('inpCheckSkill').value = chk.skill;
    $('checkModal').classList.remove('hidden');
  }
}

// ==================== COPILOT DRAWER ====================
function openSearchDrawer(query, hits) {
  $('drawerTitle').textContent = `🔍 团本与规则检索：${query || '当前场景'}`;
  const body = $('drawerBody');
  body.innerHTML = '';
  if (!hits.length) {
    body.innerHTML = '<div class="muted">未检索到匹配片段。你可以在右上角「⚙ AI → 专属知识库」上传团本或规则文档。</div>';
  } else {
    for (const h of hits) {
      const card = document.createElement('div');
      card.className = 'kb-hit';
      card.innerHTML = `
        <div class="kb-hit-title">${h.scope === 'director_module' ? '🔒' : '🌐'} ${esc(h.title)} / ${esc(h.heading)}</div>
        <div class="kb-hit-text">${esc(h.text)}</div>
      `;
      const btnUse = mkBtn('填入发言框', 'btn btn-xs btn-soft', () => {
        $('inpChat').value = h.text.slice(0, 140);
        $('inpChat').focus();
      });
      btnUse.style.marginTop = '6px';
      card.appendChild(btnUse);
      body.appendChild(card);
    }
  }
  $('copilotDrawer').classList.remove('hidden');
}

function openLatestProposalDrawer() {
  const props = (app.state?.proposals || []).filter(p => p.status === 'PENDING');
  if (!props.length) return;
  const prop = props[0];
  $('drawerTitle').textContent = `✨ 副驾提案审核（编辑后放行）`;
  const body = $('drawerBody');
  body.innerHTML = '';

  const ta = document.createElement('textarea');
  ta.rows = 5;
  ta.value = prop.narrative || '';
  body.appendChild(ta);

  if (prop.guardWarnings?.length) {
    const warn = document.createElement('div');
    warn.className = 'badge';
    warn.textContent = '⚠ 规则护栏已钳位：' + prop.guardWarnings.join('；');
    body.appendChild(warn);
  }

  const actionsCopy = structuredClone(prop.actions || []);
  if (actionsCopy.length) {
    const list = document.createElement('div');
    list.style.display = 'flex';
    list.style.flexDirection = 'column';
    list.style.gap = '6px';
    actionsCopy.forEach((act, idx) => {
      const lbl = document.createElement('label');
      lbl.className = 'check-row';
      const title = act.op === 'spawn_card'
        ? `🃏 生成卡牌「${act.template?.title}」`
        : (act.op === 'spawn_persona_agent' ? `🤖 召唤 AI 队友「${act.spec?.name}」` : `⚙ ${act.op}`);
      lbl.innerHTML = `<input type="checkbox" checked /> <span>${esc(title)}</span>`;
      lbl.querySelector('input').onchange = e => { actionsCopy[idx].disabled = !e.target.checked; };
      list.appendChild(lbl);
    });
    body.appendChild(list);
  }

  const foot = document.createElement('div');
  foot.className = 'right-align';
  foot.appendChild(mkBtn('✕ 丢弃', 'btn btn-danger btn-sm', () => {
    wsSend({ type: 'proposal_decide', proposalId: prop.id, decision: 'reject' });
    $('copilotDrawer').classList.add('hidden');
  }));
  foot.appendChild(mkBtn('✓ 放行执行', 'btn btn-gold btn-sm', () => {
    wsSend({
      type: 'proposal_decide',
      proposalId: prop.id,
      decision: 'approve',
      edits: { narrative: ta.value, actions: actionsCopy }
    });
    $('copilotDrawer').classList.add('hidden');
  }));
  body.appendChild(foot);
  $('copilotDrawer').classList.remove('hidden');
}

// ==================== KP AI CONSOLE MODAL ====================
function renderProviderPills() {
  const box = $('providerPills');
  if (!app.info?.providers) return;
  box.innerHTML = '';
  for (const p of Object.values(app.info.providers)) {
    const btn = document.createElement('button');
    btn.className = `pill ${app.selectedProvider === p.id ? 'active' : ''}`;
    btn.textContent = p.label;
    btn.onclick = () => {
      app.selectedProvider = p.id;
      if (p.baseUrl) $('inpAiBaseUrl').value = p.baseUrl;
      if (p.model) $('inpAiModel').value = p.model;
      $('inpAiFastModel').value = p.fastModel || '';
      renderProviderPills();
    };
    box.appendChild(btn);
  }
}

async function openAiModal() {
  $('aiModal').classList.remove('hidden');
  const host = isHostDm();
  $('mtabMemoryBtn').classList.toggle('hidden', !host);
  $('btnDoHandoff').textContent = app.state.controlMode === 'HUMAN_HOST'
    ? '🔄 交接给全自动 AI DM（我切纯玩家入局）'
    : '🔄 接管为真人主持桌（取回上帝视角）';

  try {
    const { aiConfig } = await api(`/api/rooms/${app.roomId}/ai/config`);
    app.selectedProvider = aiConfig.provider || 'deepseek';
    renderProviderPills();
    $('inpAiBaseUrl').value = aiConfig.baseUrl || '';
    $('inpAiModel').value = aiConfig.model || '';
    $('inpAiFastModel').value = aiConfig.fastModel || '';
    $('inpAiKey').value = aiConfig.apiKeyMasked || '';
    $('chkDemoMode').checked = aiConfig.demoMode !== false;
  } catch (e) { toast(e.message); }

  await loadKbDocs();
  if (host) await loadMemories();
}

async function loadKbDocs() {
  try {
    const { docs } = await api(`/api/rooms/${app.roomId}/kb`);
    const list = $('kbDocsList');
    list.innerHTML = '';
    for (const d of docs) {
      const row = document.createElement('div');
      row.className = 'kb-doc-row';
      row.innerHTML = `
        <div>
          <span>${d.scope === 'director_module' ? '🔒 仅导演' : (d.scope === 'shared_rules' ? '🌐 共享规则' : `🤖 ${esc(d.scope)}`)}</span>
          <strong>${esc(d.title)}</strong>
          <span class="muted">(${d.chunkCount} 片段)</span>
        </div>
      `;
      row.appendChild(mkBtn('删除', 'btn btn-xs btn-ghost', async () => {
        await api(`/api/rooms/${app.roomId}/kb/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
        await loadKbDocs();
      }));
      list.appendChild(row);
    }
  } catch {}
}

async function loadMemories() {
  try {
    app.memData = await api(`/api/rooms/${app.roomId}/memory`);
    const tabs = $('memAgentTabs');
    tabs.innerHTML = '';
    const ids = Object.keys(app.memData.memories || {});
    if (!ids.includes(app.activeMemAgentId)) app.activeMemAgentId = ids[0] || 'director';
    for (const id of ids) {
      const p = app.memData.personas?.[id];
      const btn = document.createElement('button');
      btn.className = `pill ${app.activeMemAgentId === id ? 'active' : ''}`;
      btn.textContent = id === 'director' ? '🎭 director (KP Agent)' : `${p?.avatar || '🤖'} ${p?.name || id}`;
      btn.onclick = () => {
        app.activeMemAgentId = id;
        renderMemViewer();
        loadMemories();
      };
      tabs.appendChild(btn);
    }
    renderMemViewer();
  } catch {}
}

function renderMemViewer() {
  const mem = app.memData?.memories?.[app.activeMemAgentId];
  if (!mem) { $('memViewer').textContent = '（暂无记忆）'; return; }
  const lines = [
    `Agent: ${mem.agentId}  |  同步版本 rev: ${mem.rev}`,
    '',
    '【未收束伏笔 / 个人目标】',
    ...(mem.structuredFacts.openThreads || []).map(x => `• 伏笔: ${x}`),
    ...(mem.structuredFacts.personalGoals || []).map(x => `• 目标: ${x}`),
    '',
    '【L1 近期亲历窗口】',
    ...(mem.workingWindow || []).slice(-8).map(e => `[rev ${e.rev}] ${e.by}: ${e.text}`),
    '',
    '【L3 阶段纪要】',
    ...(mem.episodicSummaries || []).map(s => `[rev ${s.fromRev}-${s.toRev}] ${s.summary}`)
  ];
  $('memViewer').textContent = lines.join('\n');
}

// ==================== WIRE EVENTS ====================
function bindUI() {
  $('btnCreateHuman').onclick = () => createAndEnter('HUMAN_HOST');
  $('btnCreateAuto').onclick = () => createAndEnter('AI_AUTONOMOUS');
  $('btnJoinRoom').onclick = joinAndEnter;
  $('btnRefreshRooms').onclick = refreshRooms;

  $('btnBackLobby').onclick = () => {
    app.roomId = '';
    if (app.ws) { try { app.ws.close(); } catch {} }
    $('tableView').classList.add('hidden');
    $('lobbyView').classList.remove('hidden');
    refreshRooms();
  };

  $('btnCopyInvite').onclick = () => {
    const link = `${location.origin}${BASE_PATH}/?room=${encodeURIComponent(app.roomId)}`;
    navigator.clipboard?.writeText(link).then(() => toast('🔗 已复制邀请链接（与跑团助手共用 7788 端口，队友浏览器直开）'))
      .catch(() => window.prompt('复制此链接发给朋友：', link));
  };

  // Topbar AI pull-only controls (ONLY 3 pull buttons, zero auto-pop)
  $('btnToggleCopilot').onclick = () => wsSend({ type: 'toggle_copilot', enabled: !app.state.copilotEnabled });
  $('btnCopilotSearch').onclick = () => {
    const q = window.prompt('输入要检索的关键词（如：壁炉 / 钥匙 / 重伤 / 管家）：', '');
    if (q !== null) wsSend({ type: 'copilot_summon', task: 'search', prompt: q });
  };
  $('btnCopilotWrite').onclick = () => {
    const q = window.prompt('想让 AI 起草哪一段描写或 NPC 台词？', '壁炉大厅里的诡异动静');
    if (q !== null) wsSend({ type: 'copilot_summon', task: 'write', prompt: q });
  };
  $('btnCopilotCard').onclick = () => {
    const q = window.prompt('想即兴生成什么事件卡 / 线索卡 / 道具卡？', '突然响起的老旧留声机');
    if (q !== null) wsSend({ type: 'copilot_summon', task: 'create_card', prompt: q });
  };

  // Autonomous AI DM admin controls
  $('btnAiTurn').onclick = () => {
    const trigger = window.prompt('可附加一句当前局势提示（留空则直接承接最新日志）：', '');
    if (trigger !== null) wsSend({ type: 'ai_turn', triggerText: trigger });
  };
  $('btnDirectorNote').onclick = () => {
    const note = window.prompt('向 AI DM 递一张暗条（仅影响节奏，不暴露剧透）：', '可以加快一点紧张节奏');
    if (note) wsSend({ type: 'director_note', text: note });
  };
  $('btnTakeoverHuman').onclick = () => wsSend({ type: 'handoff_mode', targetMode: 'HUMAN_HOST' });

  $('btnUndoRev').onclick = () => wsSend({ type: 'undo_rev' });
  $('btnOpenAiConsole').onclick = openAiModal;
  $('btnOpenStudio').onclick = async () => {
    $('studioModal').classList.remove('hidden');
    try {
      const { rooms } = await api('/api/host-rooms');
      const sel = $('selHostSyncRoom');
      sel.innerHTML = rooms && rooms.length
        ? rooms.map(r => `<option value="${esc(r.room)}">${esc(r.room)} (${r.players}人)</option>`).join('')
        : '<option value="">跑团助手当前暂无已开播房间</option>';
    } catch {}
  };
  $('btnSyncHostRoom').onclick = async () => {
    const hostRoom = $('selHostSyncRoom').value;
    if (!hostRoom) return toast('请先在跑团助手 KP 端建房开播');
    try {
      const res = await api(`/api/rooms/${app.roomId}/sync-host-room`, { method: 'POST', body: { hostRoom } });
      $('studioModal').classList.add('hidden');
      toast(`🔗 已同步 ${res.syncedActors} 位调查员与 ${res.syncedClues} 条线索`);
    } catch (e) { toast(e.message); }
  };
  $('btnToggleSfx').onclick = () => {
    app.sfxOn = !app.sfxOn;
    $('btnToggleSfx').textContent = app.sfxOn ? '🔊' : '🔇';
  };

  // Board toolbar
  $('btnToggleGrid').onclick = () => {
    app.board.showGrid = !app.board.showGrid;
    if (isHostDm()) wsSend({ type: 'action', action: { op: 'update_board', grid: { enabled: app.board.showGrid } } });
  };
  $('btnResetView').onclick = () => app.board?.resetView();
  $('btnFogBrush').onclick = () => {
    app.board.fogBrushMode = !app.board.fogBrushMode;
    $('btnFogBrush').textContent = app.board.fogBrushMode ? '🌫 擦迷雾：开' : '🌫 擦迷雾：关';
    $('boardCanvas').classList.toggle('fog-mode', app.board.fogBrushMode);
  };
  $('btnFogRevealAll').onclick = () => wsSend({ type: 'action', action: { op: 'update_board', fogRevealAll: true } });
  $('btnFogReset').onclick = () => wsSend({ type: 'action', action: { op: 'update_board', fogReset: true } });
  $('inpBoardImg').onchange = e => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => wsSend({ type: 'action', action: { op: 'update_board', imgData: String(reader.result) } });
    reader.readAsDataURL(f);
  };
  $('btnAddToken').onclick = () => {
    const label = window.prompt('标记名称：', '线索点');
    if (!label) return;
    const icon = window.prompt('Emoji 图标：', '📌') || '📌';
    wsSend({ type: 'action', action: { op: 'add_token', label, icon } });
  };
  $('btnNextRound').onclick = () => wsSend({ type: 'action', action: { op: 'next_round' } });

  // Deck
  $('btnDrawToHand').onclick = () => wsSend({ type: 'action', action: { op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 1 } });
  $('btnShuffleDeck').onclick = () => wsSend({ type: 'action', action: { op: 'shuffle_deck', zoneId: 'deck_main' } });

  // Right dock tabs
  document.querySelectorAll('.side-tab').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.side-tab').forEach(x => x.classList.remove('active'));
      document.querySelectorAll('.side-pane').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
      $(btn.dataset.tab === 'log' ? 'tabLog' : 'tabActors').classList.add('active');
    };
  });

  // Quick dice & chat
  document.querySelectorAll('[data-roll]').forEach(btn => {
    btn.onclick = () => wsSend({ type: 'action', action: { op: 'roll_dice', expr: btn.dataset.roll } });
  });
  $('btnQuickCheck').onclick = () => {
    $('checkModalDesc').textContent = '发起一次技能检定（自动读取你角色卡上的对应技能值）';
    $('checkModal').classList.remove('hidden');
  };
  $('btnAskCheck').onclick = () => {
    const skill = window.prompt('要求调查员检定哪项技能？', '侦查');
    if (!skill) return;
    const reason = window.prompt('检定说明（可选）：', '') || '';
    wsSend({ type: 'action', action: { op: 'request_check', skill, reason } });
  };
  $('btnRollPendingCheck').onclick = () => {
    wsSend({
      type: 'action',
      action: {
        op: 'roll_check',
        skill: $('inpCheckSkill').value.trim() || '侦查',
        bp: $('selCheckBp').value
      }
    });
    $('checkModal').classList.add('hidden');
  };

  $('chatForm').onsubmit = e => {
    e.preventDefault();
    const text = $('inpChat').value.trim();
    if (!text) return;
    $('inpChat').value = '';
    const rMatch = /^\.r\s+(.+)$/i.exec(text);
    if (rMatch) {
      wsSend({ type: 'action', action: { op: 'roll_dice', expr: rMatch[1].trim() } });
      return;
    }
    const whisperTo = $('selWhisper').value;
    wsSend({
      type: 'action',
      action: { op: 'talk', text, to: whisperTo ? [whisperTo] : null }
    });
  };

  $('btnQuickSpawnAlly').onclick = () => {
    const name = window.prompt('由 KP Agent 召唤一位 AI 队友（名称）：', '林医生');
    if (!name) return;
    const personaPrompt = window.prompt('简述其性格与专长：', '冷静克制的随行医生，擅长急救与观察细节，绝不剧透。') || '';
    wsSend({ type: 'spawn_persona', spec: { name, role: 'AI_ALLY', avatar: '🩺', personaPrompt } });
  };

  // Drawer & Modal close
  $('btnCloseDrawer').onclick = () => $('copilotDrawer').classList.add('hidden');
  document.querySelectorAll('[data-close]').forEach(b => {
    b.onclick = () => $(b.dataset.close).classList.add('hidden');
  });

  // AI Modal tabs & actions
  document.querySelectorAll('.m-tab').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.m-tab').forEach(x => x.classList.remove('active'));
      document.querySelectorAll('.m-pane').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
      const map = { connect: 'mpaneConnect', kb: 'mpaneKb', memory: 'mpaneMemory', handoff: 'mpaneHandoff' };
      $(map[btn.dataset.mtab]).classList.add('active');
    };
  });

  const collectAiCfg = () => ({
    provider: app.selectedProvider,
    baseUrl: $('inpAiBaseUrl').value.trim(),
    model: $('inpAiModel').value.trim(),
    fastModel: $('inpAiFastModel').value.trim(),
    apiKey: $('inpAiKey').value.trim(),
    demoMode: $('chkDemoMode').checked
  });

  $('btnSaveAi').onclick = async () => {
    try {
      const res = await api(`/api/rooms/${app.roomId}/ai/config`, { method: 'POST', body: collectAiCfg() });
      $('inpAiKey').value = res.aiConfig.apiKeyMasked || '';
      toast('✓ AI 配置已保存');
    } catch (e) { toast(e.message); }
  };

  $('btnTestAi').onclick = async () => {
    $('aiTestStatus').textContent = '⏳ 正在测通模型接口...';
    try {
      const res = await api(`/api/rooms/${app.roomId}/ai/test`, { method: 'POST', body: collectAiCfg() });
      $('aiTestStatus').textContent = res.ok
        ? `✅ 测通成功！（${res.model}，耗时 ${res.latencyMs}ms）`
        : `⚠ ${res.error}`;
    } catch (e) {
      $('aiTestStatus').textContent = `⚠ ${e.message}`;
    }
  };

  // KB drag-and-drop & upload
  const readKbFile = file => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $('inpKbTitle').value = file.name.replace(/\.[^.]+$/, '');
      $('inpKbContent').value = String(reader.result || '');
    };
    reader.readAsText(file, 'utf-8');
  };
  $('inpKbFile').onchange = e => readKbFile(e.target.files?.[0]);
  const dz = $('kbDropZone');
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('dragover'); };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('dragover'); readKbFile(e.dataTransfer.files?.[0]); };
  $('btnAddKb').onclick = async () => {
    try {
      await api(`/api/rooms/${app.roomId}/kb`, {
        method: 'POST',
        body: {
          scope: $('selKbScope').value,
          title: $('inpKbTitle').value.trim() || '未命名资料',
          content: $('inpKbContent').value
        }
      });
      $('inpKbTitle').value = '';
      $('inpKbContent').value = '';
      toast('📚 已写入专属知识库');
      await loadKbDocs();
    } catch (e) { toast(e.message); }
  };

  $('btnAppendMem').onclick = async () => {
    const txt = $('inpMemThread').value.trim();
    if (!txt) return;
    const curThreads = app.memData?.memories?.[app.activeMemAgentId]?.structuredFacts?.openThreads || [];
    try {
      await api(`/api/rooms/${app.roomId}/memory/${encodeURIComponent(app.activeMemAgentId)}`, {
        method: 'POST',
        body: { openThreads: [...curThreads, txt] }
      });
      $('inpMemThread').value = '';
      toast('🧠 已写入 Agent 记忆');
      await loadMemories();
    } catch (e) { toast(e.message); }
  };

  $('btnDoHandoff').onclick = () => {
    const next = app.state.controlMode === 'HUMAN_HOST' ? 'AI_AUTONOMOUS' : 'HUMAN_HOST';
    wsSend({ type: 'handoff_mode', targetMode: next });
    $('aiModal').classList.add('hidden');
  };

  // Studio & LAN-coc-tool Bridge
  $('inpImportCoc').onchange = e => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(String(reader.result));
        wsSend({ type: 'action', action: { op: 'import_coc_card', cardJson: json } });
        $('studioModal').classList.add('hidden');
        toast('📥 已导入跑团助手角色卡');
      } catch { toast('JSON 解析失败，请确认是跑团助手导出的角色卡'); }
    };
    reader.readAsText(f, 'utf-8');
  };

  $('btnStudioSpawnCard').onclick = () => {
    const fxMap = {
      none: [],
      heal2: [{ op: 'modify_stat', target: 'self', stat: 'hp', delta: 2 }],
      'san-1': [{ op: 'modify_stat', target: 'self', stat: 'san', delta: -1 }],
      draw1: [{ op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 1 }],
      check_spot: [{ op: 'roll_check', target: 'self', skill: '侦查', difficulty: 'regular', onFail: [{ op: 'modify_stat', target: 'self', stat: 'san', delta: -1 }] }]
    };
    wsSend({
      type: 'action',
      action: {
        op: 'spawn_card',
        toZoneId: 'table',
        faceUp: true,
        template: {
          title: $('inpCardTitle').value.trim() || '自定义卡牌',
          kind: $('selCardKind').value,
          icon: $('inpCardIcon').value.trim() || '🃏',
          description: $('inpCardDesc').value.trim(),
          effects: fxMap[$('selCardPresetFx').value] || []
        }
      }
    });
    $('studioModal').classList.add('hidden');
    toast('🃏 新卡牌已放到公共桌面');
  };

  $('btnExportPack').onclick = async () => {
    try {
      const pack = await api(`/api/rooms/${app.roomId}/export`);
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${app.state.name || app.roomId}.aikp.json`;
      a.click();
    } catch (e) { toast(e.message); }
  };
}

function mkBtn(text, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.onclick = fn;
  return b;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

bindUI();
initLobby();
