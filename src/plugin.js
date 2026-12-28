import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { PRESETS, listPresetSummaries } from './presets/index.js';
import { createRoomState, RoomHistory, joinSeat, handoffControlMode, applyEngineAction, appendLog, importLanCocCard } from './engine/room-engine.js';
import { spawnCard } from './engine/deck.js';
import { redactStateFor } from './engine/redactor.js';
import { KnowledgeStore } from './agents/knowledge-store.js';
import { MemoryStore } from './agents/memory-store.js';
import { PROVIDER_PRESETS, normalizeAiConfig, maskAiConfig, testConnection } from './agents/llm-client.js';
import {
  summonCopilot,
  approveProposal,
  rejectProposal,
  runAutonomousTurn,
  executeSpawnPersona,
  invokePersonaAgent,
  retirePersonaAgent,
  recordPublicLogsToMemory
} from './agents/orchestrator.js';
import { upgradeWsConnection } from './ws-lite.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, './web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp'
};

export const HOST_REQUIRED_ERROR = 'COC-AIKP 是「跑团助手 (LAN-coc-tool)」的专属插件，不能独立运行。请先启动跑团助手，在「🧩 插件管理」中加载本插件目录后使用。';

function assertValidHost(hostApi) {
  if (
    !hostApi ||
    hostApi.hostId !== 'LAN-coc-tool' ||
    typeof hostApi.registerHttpHandler !== 'function' ||
    typeof hostApi.registerWsUpgradeHandler !== 'function' ||
    !hostApi.dataDir
  ) {
    throw new Error(HOST_REQUIRED_ERROR);
  }
}

function readBody(req, limitBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', c => {
      total += c.length;
      if (total > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Aikp-Token',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function createRoomStore(dataDir) {
  const roomsDir = path.join(dataDir, 'rooms');
  fs.mkdirSync(roomsDir, { recursive: true });
  const rooms = new Map();

  function saveRoom(room) {
    try {
      const safeState = structuredClone(room.state);
      if (safeState.aiConfig) safeState.aiConfig = { ...safeState.aiConfig, apiKey: '' };
      const payload = {
        state: safeState,
        kb: room.kb.serialize(),
        memory: room.memory.serialize()
      };
      fs.writeFileSync(path.join(roomsDir, `${room.state.roomId}.json`), JSON.stringify(payload, null, 2), 'utf8');
    } catch {}
  }

  function loadPersistedRooms() {
    if (!fs.existsSync(roomsDir)) return;
    for (const fname of fs.readdirSync(roomsDir)) {
      if (!fname.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(roomsDir, fname), 'utf8'));
        if (!raw || !raw.state || !raw.state.roomId) continue;
        const room = {
          state: raw.state,
          kb: new KnowledgeStore(raw.kb || []),
          memory: new MemoryStore(raw.memory || null),
          history: new RoomHistory(),
          tokens: new Map(),
          clients: new Set()
        };
        room.history.record(room.state);
        room.memory.checkpoint(room.state.rev);
        rooms.set(room.state.roomId, room);
      } catch {}
    }
  }

  function createRoom({ name, presetId, controlMode, password, hostName }) {
    const preset = PRESETS[presetId] || PRESETS['coc-lite-mystery'];
    const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();
    const state = createRoomState({
      roomId,
      name: name || preset.name,
      preset,
      controlMode,
      password
    });

    const kb = new KnowledgeStore(preset.knowledgeDocs || []);
    const memory = new MemoryStore();
    memory.ensure('director', { rev: state.rev, openThreads: ['探索当前场景线索'] });

    const history = new RoomHistory();
    const room = { state, kb, memory, history, tokens: new Map(), clients: new Set() };

    const isAuto = state.controlMode === 'AI_AUTONOMOUS';
    const seat = joinSeat(state, {
      name: hostName || (isAuto ? '房主玩家' : '守密人'),
      role: isAuto ? 'PLAYER' : 'HOST_DM',
      isAdmin: true
    });

    const token = crypto.randomBytes(16).toString('hex');
    room.tokens.set(token, { seatId: seat.id });

    history.record(state);
    memory.checkpoint(state.rev);
    rooms.set(roomId, room);
    saveRoom(room);
    return { room, seat, token };
  }

  function broadcastRoom(room, extraEvent = null) {
    for (const c of room.clients) {
      if (c.ws.closed) continue;
      const view = redactStateFor(room.state, { seatId: c.seatId });
      c.ws.sendJson({ type: 'state', state: view, event: extraEvent });
    }
  }

  loadPersistedRooms();
  return { rooms, createRoom, saveRoom, broadcastRoom };
}

function checkpointRoom(room) {
  room.history.record(room.state);
  room.memory.checkpoint(room.state.rev);
}

/**
 * Sync live investigators & public clues directly from a running LAN-coc-tool room snapshot.
 */
function syncFromHostSnapshot(room, hostRoomName, snap) {
  const view = snap && snap.view ? snap.view : null;
  if (!view) throw new Error(`宿主房间「${hostRoomName}」尚未同步局面快照，请先在跑团助手 KP 端建房开播`);

  let syncedActors = 0;
  let syncedClues = 0;

  if (Array.isArray(view.chars)) {
    for (const ch of view.chars) {
      if (!ch || !ch.name) continue;
      if (ch.attributes) {
        importLanCocCard(room.state, null, { __type: 'coc-card', card: ch });
        syncedActors += 1;
      } else {
        const id = `host_${ch.id || crypto.randomBytes(3).toString('hex')}`;
        room.state.actors[id] = {
          id,
          name: String(ch.name).slice(0, 40),
          kind: 'PC',
          seatId: null,
          avatar: '🕵️',
          hidden: false,
          statuses: [],
          stats: {
            hp: { label: '体力', cur: Number(ch.hp?.cur ?? ch.hp ?? 11), max: Number(ch.hp?.max ?? 11), visible: 'public' },
            san: { label: '理智', cur: Number(ch.san?.cur ?? ch.san ?? 60), max: 99, visible: 'public' }
          },
          skills: { ...(ch.skills || {}) }
        };
        syncedActors += 1;
      }
    }
  }

  if (Array.isArray(view.clues)) {
    const existingTitles = new Set(Object.values(room.state.cards).map(c => c.title));
    for (const cl of view.clues) {
      const title = String(cl?.title || cl?.name || '').trim();
      if (!title || existingTitles.has(title)) continue;
      spawnCard(room.state, {
        kind: 'CLUE',
        title,
        icon: '📜',
        description: String(cl.text || cl.desc || cl.content || '').slice(0, 220),
        effects: []
      }, 'table', { faceUp: true });
      existingTitles.add(title);
      syncedClues += 1;
    }
  }

  room.state.rev += 1;
  const entry = appendLog(room.state, {
    kind: 'sys',
    visibility: 'public',
    text: `🔗 已从跑团助手宿主房间「${hostRoomName}」同步 ${syncedActors} 位调查员与 ${syncedClues} 张公开线索卡。`
  });
  recordPublicLogsToMemory(room, [entry]);
  return { syncedActors, syncedClues };
}

/**
 * Official Plugin Mount Entrypoint — ONLY invoked by LAN-coc-tool (跑团助手) Plugin Host.
 */
export async function mountPlugin(hostApi) {
  assertValidHost(hostApi);

  const store = createRoomStore(hostApi.dataDir);
  const mountPath = hostApi.mountPath || '/plugins/coc-aikp';

  function authSeat(room, req, urlObj) {
    const token = req.headers['x-aikp-token'] || urlObj.searchParams.get('token') || '';
    const info = room.tokens.get(token);
    if (!info) return null;
    const seat = room.state.seats[info.seatId];
    return seat ? { seat, seatId: seat.id, token } : null;
  }

  // 1. Register HTTP sub-router under /plugins/coc-aikp/*
  hostApi.registerHttpHandler(async (req, res, { urlObj, subPath }) => {
    try {
      if (subPath === '/api/info' && req.method === 'GET') {
        return sendJson(res, 200, {
          name: 'COC-AIKP',
          version: '0.1.0',
          mountPath,
          host: {
            hostId: hostApi.hostId,
            hostName: hostApi.hostName,
            hostVersion: hostApi.hostVersion,
            port: hostApi.getPort()
          },
          presets: listPresetSummaries(),
          providers: PROVIDER_PRESETS,
          lanAddresses: hostApi.getLanAddresses(),
          hostRooms: hostApi.getHostRooms()
        });
      }

      if (subPath === '/api/host-rooms' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, rooms: hostApi.getHostRooms() });
      }

      if (subPath === '/api/rooms' && req.method === 'GET') {
        const list = [...store.rooms.values()].map(r => ({
          roomId: r.state.roomId,
          name: r.state.name,
          controlMode: r.state.controlMode,
          hasPassword: !!r.state.password,
          onlineCount: Object.values(r.state.seats).filter(s => s.online).length,
          round: r.state.turn.round
        }));
        return sendJson(res, 200, { rooms: list });
      }

      if (subPath === '/api/rooms' && req.method === 'POST') {
        const body = await readBody(req);
        const { room, seat, token } = store.createRoom({
          name: body.name,
          presetId: body.presetId,
          controlMode: body.controlMode,
          password: body.password,
          hostName: body.hostName
        });
        return sendJson(res, 201, {
          roomId: room.state.roomId,
          token,
          seat,
          state: redactStateFor(room.state, { seatId: seat.id })
        });
      }

      const roomMatch = /^\/api\/rooms\/([^/]+)(\/.*)?$/.exec(subPath);
      if (roomMatch) {
        const roomId = decodeURIComponent(roomMatch[1]);
        const sub = roomMatch[2] || '';
        const room = store.rooms.get(roomId);
        if (!room) return sendJson(res, 404, { error: '房间不存在' });

        if (sub === '/join' && req.method === 'POST') {
          const body = await readBody(req);
          if (room.state.password && String(body.password || '') !== room.state.password) {
            return sendJson(res, 401, { error: '房间密码错误' });
          }
          const reqRole = body.role === 'SPECTATOR' ? 'SPECTATOR' : 'PLAYER';
          const seat = joinSeat(room.state, {
            seatId: body.seatId || undefined,
            name: body.name || (reqRole === 'SPECTATOR' ? '观察者' : '调查员'),
            role: reqRole,
            isAdmin: false
          });
          const token = crypto.randomBytes(16).toString('hex');
          room.tokens.set(token, { seatId: seat.id });
          room.state.rev += 1;
          const entry = appendLog(room.state, {
            kind: 'sys',
            visibility: 'public',
            text: `👋 ${seat.name}（${seat.role === 'SPECTATOR' ? '观察者' : '玩家'}）加入了桌面。`
          });
          recordPublicLogsToMemory(room, [entry]);
          store.saveRoom(room);
          store.broadcastRoom(room);
          return sendJson(res, 200, {
            roomId,
            token,
            seat,
            state: redactStateFor(room.state, { seatId: seat.id })
          });
        }

        const auth = authSeat(room, req, urlObj);
        if (!auth) return sendJson(res, 401, { error: '未授权或会话已失效，请重新加入房间' });
        const isHostOrAdmin = auth.seat.isAdmin || auth.seat.role === 'HOST_DM';
        const isHostDm = auth.seat.role === 'HOST_DM' && room.state.controlMode === 'HUMAN_HOST';

        if (sub === '/sync-host-room' && req.method === 'POST') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可从宿主房间同步数据' });
          const body = await readBody(req);
          const hostRoomName = String(body.hostRoom || '').trim();
          if (!hostRoomName) return sendJson(res, 400, { error: '请指定跑团助手宿主房间名' });
          const snap = hostApi.getHostRoomSnapshot(hostRoomName);
          checkpointRoom(room);
          const result = syncFromHostSnapshot(room, hostRoomName, snap);
          store.saveRoom(room);
          store.broadcastRoom(room);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (sub === '/ai/config' && req.method === 'GET') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可查看 AI 配置' });
          return sendJson(res, 200, {
            aiConfig: maskAiConfig(room.state.aiConfig),
            providers: PROVIDER_PRESETS,
            copilotEnabled: !!room.state.copilotEnabled
          });
        }

        if (sub === '/ai/config' && req.method === 'POST') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可配置 AI' });
          const body = await readBody(req);
          room.state.aiConfig = normalizeAiConfig(body, room.state.aiConfig);
          if (typeof body.copilotEnabled === 'boolean') room.state.copilotEnabled = body.copilotEnabled;
          store.saveRoom(room);
          store.broadcastRoom(room);
          return sendJson(res, 200, { ok: true, aiConfig: maskAiConfig(room.state.aiConfig) });
        }

        if (sub === '/ai/test' && req.method === 'POST') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可测试 AI 连接' });
          const body = await readBody(req);
          const candidate = normalizeAiConfig(body, room.state.aiConfig);
          const result = await testConnection(candidate);
          return sendJson(res, 200, result);
        }

        if (sub === '/kb' && req.method === 'GET') {
          const allowed = isHostDm ? null : ['shared_rules'];
          return sendJson(res, 200, { docs: room.kb.listDocuments(allowed) });
        }

        if (sub === '/kb' && req.method === 'POST') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可上传知识库资料' });
          const body = await readBody(req);
          if (!body.content || !String(body.content).trim()) return sendJson(res, 400, { error: '文档内容不能为空' });
          const meta = room.kb.addDocument(String(body.scope || 'director_module'), body.title || '未命名资料', String(body.content));
          store.saveRoom(room);
          return sendJson(res, 201, { doc: meta, docs: room.kb.listDocuments() });
        }

        const kbDelMatch = /^\/kb\/([^/]+)$/.exec(sub);
        if (kbDelMatch && req.method === 'DELETE') {
          if (!isHostOrAdmin) return sendJson(res, 403, { error: '仅房主或主持方可删除知识库资料' });
          room.kb.removeDocument(decodeURIComponent(kbDelMatch[1]));
          store.saveRoom(room);
          return sendJson(res, 200, { ok: true, docs: room.kb.listDocuments() });
        }

        if (sub === '/memory' && req.method === 'GET') {
          if (!isHostDm) return sendJson(res, 403, { error: '全自动防剧透模式或玩家视角下禁止查看导演记忆库' });
          return sendJson(res, 200, {
            memories: room.memory.memories,
            personas: room.state.secret.personas || {}
          });
        }

        const memMatch = /^\/memory\/([^/]+)$/.exec(sub);
        if (memMatch && req.method === 'POST') {
          if (!isHostDm) return sendJson(res, 403, { error: '仅真人主持可编辑 Agent 记忆' });
          const aid = decodeURIComponent(memMatch[1]);
          const body = await readBody(req);
          const updated = room.memory.applyStructuredUpdate(aid, room.state.rev, body);
          store.saveRoom(room);
          return sendJson(res, 200, { memory: updated });
        }

        if (sub === '/export' && req.method === 'GET') {
          if (!isHostDm) return sendJson(res, 403, { error: '仅真人主持可导出完整桌面工程包' });
          const safeState = structuredClone(room.state);
          if (safeState.aiConfig) safeState.aiConfig = { ...safeState.aiConfig, apiKey: '' };
          return sendJson(res, 200, {
            __type: 'coc-aikp-pack',
            version: '0.1.0',
            exportedAt: new Date().toISOString(),
            state: safeState,
            kb: room.kb.serialize(),
            memory: room.memory.serialize()
          });
        }

        return sendJson(res, 404, { error: '未找到插件接口' });
      }

      // Static plugin frontend assets
      let rel = (subPath === '/' || subPath === '') ? '/index.html' : subPath;
      rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(WEB_DIR, rel);
      if (!filePath.startsWith(WEB_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      sendJson(res, 400, { error: err.message || '请求失败' });
    }
  });

  // 2. Register WebSocket upgrade handler under /plugins/coc-aikp/ws
  hostApi.registerWsUpgradeHandler((req, socket, head, { urlObj, subPath }) => {
    if (subPath !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    upgradeWsConnection(req, socket, head, ws => {
      const roomId = urlObj.searchParams.get('room') || '';
      const token = urlObj.searchParams.get('token') || '';
      const room = store.rooms.get(roomId);
      const tokenInfo = room ? room.tokens.get(token) : null;
      if (!room || !tokenInfo || !room.state.seats[tokenInfo.seatId]) {
        ws.sendJson({ type: 'error', error: '房间或凭证无效' });
        ws.close(4001, 'Unauthorized');
        return;
      }

      const clientRec = { ws, seatId: tokenInfo.seatId };
      room.clients.add(clientRec);
      room.state.seats[tokenInfo.seatId].online = true;
      store.broadcastRoom(room);

      ws.on('close', () => {
        room.clients.delete(clientRec);
        const stillHere = [...room.clients].some(c => c.seatId === tokenInfo.seatId);
        if (!stillHere && room.state.seats[tokenInfo.seatId]) {
          room.state.seats[tokenInfo.seatId].online = false;
          store.broadcastRoom(room);
        }
      });

      ws.on('message', async raw => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return ws.sendJson({ type: 'error', error: '消息格式错误' }); }
        const seat = room.state.seats[tokenInfo.seatId];
        if (!seat) return;
        const isHostDm = seat.role === 'HOST_DM' && room.state.controlMode === 'HUMAN_HOST';

        try {
          if (msg.type === 'ping') { ws.sendJson({ type: 'pong', ts: Date.now() }); return; }

          if (msg.type === 'action') {
            checkpointRoom(room);
            const res = applyEngineAction(room.state, seat.id, msg.action || {});
            recordPublicLogsToMemory(room, res.logs || []);
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'action', op: msg.action?.op, sfx: res.sfx || [] });
            return;
          }

          if (msg.type === 'toggle_copilot') {
            if (!isHostDm) throw new Error('仅真人主持可开关 AI 副驾');
            room.state.copilotEnabled = !!msg.enabled;
            store.saveRoom(room);
            store.broadcastRoom(room);
            return;
          }

          if (msg.type === 'copilot_summon') {
            if (!isHostDm) throw new Error('仅真人主持可点名召唤 AI 副驾');
            const out = await summonCopilot(room, { task: msg.task, prompt: msg.prompt });
            if (out.kind === 'search_result') {
              ws.sendJson({ type: 'copilot_search', query: out.query, hits: out.hits });
            } else {
              store.saveRoom(room);
              store.broadcastRoom(room, { kind: 'proposal_created', proposalId: out.proposal.id });
            }
            return;
          }

          if (msg.type === 'proposal_decide') {
            if (!isHostDm) throw new Error('仅真人主持可审批 AI 提案');
            if (msg.decision === 'approve') {
              const out = approveProposal(room, msg.proposalId, msg.edits || {});
              store.saveRoom(room);
              store.broadcastRoom(room, { kind: 'proposal_approved', sfx: out.sfx || [] });
            } else {
              rejectProposal(room, msg.proposalId);
              store.saveRoom(room);
              store.broadcastRoom(room);
            }
            return;
          }

          if (msg.type === 'spawn_persona') {
            if (!isHostDm) throw new Error('仅真人主持可通过 KP Agent 召唤 AI 队友');
            checkpointRoom(room);
            const p = executeSpawnPersona(room, msg.spec || {});
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'persona_spawned', agentId: p.agentId });
            return;
          }

          if (msg.type === 'invoke_persona') {
            if (!isHostDm && !seat.isAdmin) throw new Error('无权调度子 Agent');
            checkpointRoom(room);
            const out = await invokePersonaAgent(room, msg.agentId, {
              situation: msg.situation || '',
              callerPrompt: msg.callerPrompt || ''
            });
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'persona_spoke', agentId: out.agentId });
            return;
          }

          if (msg.type === 'retire_persona') {
            if (!isHostDm) throw new Error('仅真人主持可让子 Agent 退场');
            retirePersonaAgent(room, msg.agentId, msg.reason || '');
            store.saveRoom(room);
            store.broadcastRoom(room);
            return;
          }

          if (msg.type === 'handoff_mode') {
            if (!seat.isAdmin && seat.role !== 'HOST_DM') throw new Error('仅房主可执行主持模式热交接');
            checkpointRoom(room);
            const out = handoffControlMode(room.state, seat.id, msg.targetMode);
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'handoff', mode: out.mode });
            return;
          }

          if (msg.type === 'director_note') {
            if (!seat.isAdmin && !isHostDm) throw new Error('仅房主可向 AI DM 递暗条');
            const text = String(msg.text || '').trim().slice(0, 240);
            if (!text) return;
            room.state.secret.directorNotes.push({ id: crypto.randomBytes(3).toString('hex'), text, ts: Date.now() });
            ws.sendJson({ type: 'toast', text: '📝 暗条已私密递交 AI DM，下一拍生效' });
            store.saveRoom(room);
            return;
          }

          if (msg.type === 'ai_turn') {
            if (room.state.controlMode !== 'AI_AUTONOMOUS') throw new Error('当前不是全自动 AI DM 模式');
            const out = await runAutonomousTurn(room, { triggerText: msg.triggerText || '', bySeatId: seat.id });
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'ai_turn', sfx: out.sfx || [] });
            return;
          }

          if (msg.type === 'undo_rev') {
            if (!seat.isAdmin && !isHostDm) throw new Error('仅房主或主持方可撤销回滚');
            const targetRev = msg.targetRev != null ? Number(msg.targetRev) : Math.max(1, room.state.rev - 1);
            const restored = room.history.rollbackTo(room.state, targetRev);
            if (!restored) throw new Error('没有可回滚的历史快照');
            room.state = restored;
            room.memory.rollbackTo(room.state.rev);
            store.saveRoom(room);
            store.broadcastRoom(room, { kind: 'undo', rev: room.state.rev });
            return;
          }

          if (msg.type === 'ping_board') {
            for (const c of room.clients) {
              if (!c.ws.closed) {
                c.ws.sendJson({ type: 'spotlight', x: Number(msg.x) || 0.5, y: Number(msg.y) || 0.5, byName: seat.name });
              }
            }
            return;
          }
        } catch (err) {
          ws.sendJson({ type: 'error', error: err.message || '操作失败' });
        }
      });
    });
  });

  hostApi.onDispose(() => {
    for (const r of store.rooms.values()) {
      for (const c of r.clients) c.ws.close(1001, 'Host shutting down');
    }
  });

  return { store, mountPath };
}

// Explicitly refuse standalone execution
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirect) {
  console.error('\n❌ ' + HOST_REQUIRED_ERROR + '\n');
  process.exit(1);
}
