import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { rollExpr, rollCocCheck } from '../src/engine/dice.js';
import { validateAndClampEffects } from '../src/engine/dsl.js';
import { redactStateFor } from '../src/engine/redactor.js';
import { createRoomState, joinSeat, applyEngineAction, RoomHistory } from '../src/engine/room-engine.js';
import { KnowledgeStore } from '../src/agents/knowledge-store.js';
import { MemoryStore } from '../src/agents/memory-store.js';
import {
  summonCopilot,
  approveProposal,
  rejectProposal,
  executeSpawnPersona,
  invokePersonaAgent
} from '../src/agents/orchestrator.js';
import { PRESETS } from '../src/presets/index.js';
import { mountPlugin, HOST_REQUIRED_ERROR } from '../src/plugin.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

test('1. Strict plugin-only guard: refuses standalone execution or missing LAN-coc-tool host', async () => {
  // Calling mountPlugin without valid LAN-coc-tool hostApi must reject
  await assert.rejects(() => mountPlugin(null), /不能独立运行/);
  await assert.rejects(() => mountPlugin({ hostId: 'other-app' }), /不能独立运行/);

  // Executing src/plugin.js directly via CLI must exit non-zero with refusal message
  let failed = false;
  try {
    execFileSync(process.execPath, [path.join(PLUGIN_ROOT, 'src/plugin.js')], { stdio: 'pipe' });
  } catch (err) {
    failed = true;
    assert.ok(String(err.stderr || '').includes('不能独立运行'));
  }
  assert.equal(failed, true, 'Direct execution of plugin.js must fail');
  assert.ok(HOST_REQUIRED_ERROR.includes('LAN-coc-tool'));
});

test('2. Dice engine & Guard DSL budget clamping', () => {
  const r = rollExpr('2d6+3');
  assert.ok(r.total >= 5 && r.total <= 15);
  assert.equal(r.parts[0].rolls.length, 2);

  const chk = rollCocCheck(60, { bp: 'bonus2', ruleMode: '7e' });
  assert.ok(chk.roll >= 1 && chk.roll <= 100);
  assert.equal(chk.candidates.length, 3);

  const guarded = validateAndClampEffects([
    { op: 'modify_stat', target: 'self', stat: 'hp', delta: -99 },
    { op: 'modify_stat', target: 'self', stat: 'san', delta: -50 },
    { op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 20 },
    { op: 'eval_arbitrary_js', code: 'process.exit(1)' }
  ], { maxSingleDamage: 5, maxSingleSanLoss: 6, maxCardsPerAction: 2 });

  assert.equal(guarded.clean.length, 3);
  assert.equal(guarded.clean[0].delta, -5);
  assert.equal(guarded.clean[1].delta, -6);
  assert.equal(guarded.clean[2].count, 2);
  assert.ok(guarded.warnings.length >= 4);
});

test('3. Physical view redaction isolates hands, decks, and AI_AUTONOMOUS admin spoilers', () => {
  const state = createRoomState({
    preset: PRESETS['coc-lite-mystery'],
    controlMode: 'HUMAN_HOST'
  });
  const kp = joinSeat(state, { name: 'KP', role: 'HOST_DM', isAdmin: true });
  const p1 = joinSeat(state, { name: '调查员A', role: 'PLAYER' });
  const p2 = joinSeat(state, { name: '调查员B', role: 'PLAYER' });

  applyEngineAction(state, p1.id, { op: 'draw_card', deckZoneId: 'deck_main', toZoneId: 'self_hand', count: 1 });

  const viewKp = redactStateFor(state, { seatId: kp.id });
  const viewP1 = redactStateFor(state, { seatId: p1.id });
  const viewP2 = redactStateFor(state, { seatId: p2.id });

  assert.ok(viewKp.secret.worldTruth.includes('老管家阿瑟'));
  assert.ok(viewKp.board.tokens.some(t => t.id === 'tok_cellar'));
  assert.equal(viewP1.secret, undefined);
  assert.equal(viewP1.board.tokens.some(t => t.id === 'tok_cellar'), false);
  assert.equal(viewP1.zones[`hand_${p1.id}`].cardIds.length, 1);
  assert.equal(viewP1.zones.deck_main.cardIds.length, 0);
  assert.equal(viewP2.zones[`hand_${p1.id}`].count, 1);
  assert.equal(viewP2.zones[`hand_${p1.id}`].cardIds.length, 0);

  const autoState = createRoomState({
    preset: PRESETS['coc-lite-mystery'],
    controlMode: 'AI_AUTONOMOUS'
  });
  const admin = joinSeat(autoState, { name: '房主玩家', role: 'PLAYER', isAdmin: true });
  const viewAdmin = redactStateFor(autoState, { seatId: admin.id });
  assert.equal(viewAdmin.isRoomAdmin, true);
  assert.equal(viewAdmin.secret, undefined);
  assert.equal(viewAdmin.board.tokens.some(t => t.id === 'tok_cellar'), false);
});

test('4. Scoped KnowledgeStore isolation & Per-Agent MemoryStore synchronized rev rollback', () => {
  const kb = new KnowledgeStore(PRESETS['coc-lite-mystery'].knowledgeDocs);
  kb.addDocument('persona:ally1', '林医生个人档案', '## 随身物品\n林医生包里带着镇静剂和一封诊所推荐信。');

  const dirHits = kb.search('壁炉 黄铜钥匙', ['shared_rules', 'director_module'], 3);
  assert.ok(dirHits.length >= 1 && dirHits[0].text.includes('黄铜钥匙'));

  const allySecretAttempt = kb.search('老管家阿瑟 酒窖 油灯 黄铜钥匙', ['shared_rules', 'persona:ally1'], 5);
  assert.equal(allySecretAttempt.some(h => h.scope === 'director_module'), false);

  const mem = new MemoryStore();
  mem.ensure('director');
  mem.ensure('ally_present');
  mem.ensure('ally_absent');
  mem.checkpoint(1);
  mem.recordEvent(2, { byName: '玩家A', text: '我在壁炉后面摸到了一把钥匙！', scene: '大厅' }, ['ally_present']);
  mem.checkpoint(2);
  mem.recordEvent(3, { byName: '玩家A', text: '我把钥匙扔进了火里', scene: '大厅' }, ['ally_present']);

  assert.equal(mem.get('ally_present').workingWindow.length, 2);
  assert.equal(mem.get('ally_absent').workingWindow.length, 0);
  mem.rollbackTo(2);
  assert.equal(mem.get('director').workingWindow.length, 1);
  assert.equal(mem.get('ally_present').workingWindow.length, 1);
});

test('5. KP Agent spawns & invokes isolated Persona Agent + Pull-only Copilot Proposal flow', async () => {
  const state = createRoomState({ preset: PRESETS['coc-lite-mystery'], controlMode: 'HUMAN_HOST' });
  joinSeat(state, { name: 'KP', role: 'HOST_DM', isAdmin: true });
  const room = {
    state,
    kb: new KnowledgeStore(PRESETS['coc-lite-mystery'].knowledgeDocs),
    memory: new MemoryStore(),
    history: new RoomHistory()
  };
  room.history.record(state);
  room.memory.checkpoint(state.rev);

  const searchRes = await summonCopilot(room, { task: 'search', prompt: '壁炉 钥匙' });
  assert.equal(searchRes.kind, 'search_result');
  assert.ok(searchRes.hits.length >= 1);

  const cardProp = await summonCopilot(room, { task: 'create_card', prompt: '冰冷的旧怀表' });
  const beforeCards = Object.keys(room.state.cards).length;
  approveProposal(room, cardProp.proposal.id, { narrative: 'KP 修改后的描述' });
  assert.equal(Object.keys(room.state.cards).length, beforeCards + 1);

  const writeProp = await summonCopilot(room, { task: 'write', prompt: '风暴' });
  rejectProposal(room, writeProp.proposal.id);
  assert.equal(writeProp.proposal.status, 'REJECTED');

  const persona = executeSpawnPersona(room, {
    name: '林医生',
    role: 'AI_ALLY',
    personaPrompt: '冷静克制的随行医生',
    privateBackstory: '我包里带着医用绷带和手电筒。',
    goals: ['保护伤员']
  });
  const reply = await invokePersonaAgent(room, persona.agentId, {
    situation: '大家刚进入暴雪山庄大厅',
    callerPrompt: '医生你有什么发现吗？'
  });
  assert.ok(reply.speech.length > 0);
  assert.equal(reply.isolatedContextAudit.hadWorldTruth, false);
  assert.deepEqual(reply.isolatedContextAudit.allowedKbScopes, ['shared_rules', `persona:${persona.agentId}`]);
});

test('6. Mounted inside LAN-coc-tool host: live host room sync, WebSocket E2E, Hot Handoff & undo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-aikp-host-test-'));
  let httpHandler = null;
  let wsHandler = null;
  let disposeFn = null;

  const mockHostSnapshots = {
    '阿卡姆主团': {
      view: {
        chars: [{
          name: '陈记者',
          attributes: { str: 50, con: 60, siz: 60, pow: 70, luck: 65 },
          skills: { 侦查: 75, 摄影: 60 }
        }],
        clues: [{ title: '带血的船票', text: '印着 1925 年印斯茅斯码头的旧船票' }]
      }
    }
  };

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const m = /^\/plugins\/coc-aikp(\/.*)?$/.exec(urlObj.pathname);
    if (m && httpHandler) {
      httpHandler(req, res, { urlObj, subPath: m[1] || '/' });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const m = /^\/plugins\/coc-aikp(\/.*)?$/.exec(urlObj.pathname);
    if (m && wsHandler) {
      wsHandler(req, socket, head, { urlObj, subPath: m[1] || '/' });
    } else {
      socket.destroy();
    }
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  await mountPlugin({
    hostId: 'LAN-coc-tool',
    hostName: '跑团助手',
    hostVersion: '1.2.0',
    pluginId: 'coc-aikp',
    mountPath: '/plugins/coc-aikp',
    dataDir: tmpDir,
    getPort: () => port,
    getLanAddresses: () => [],
    getHostRooms: () => [{ room: '阿卡姆主团', players: 2, hasPassword: false }],
    getHostRoomSnapshot: name => mockHostSnapshots[name] || null,
    registerHttpHandler: fn => { httpHandler = fn; },
    registerWsUpgradeHandler: fn => { wsHandler = fn; },
    onDispose: fn => { disposeFn = fn; },
    log: () => {}
  });

  const baseUrl = `http://127.0.0.1:${port}/plugins/coc-aikp`;
  try {
    // 1) Host info & static asset check
    const info = await fetch(`${baseUrl}/api/info`).then(r => r.json());
    assert.equal(info.host.hostId, 'LAN-coc-tool');
    assert.equal(info.hostRooms[0].room, '阿卡姆主团');
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);

    // 2) Create room & sync live investigators + clues directly from LAN-coc-tool host room!
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '宿主联动桌', presetId: 'coc-lite-mystery', controlMode: 'HUMAN_HOST', hostName: '大KP' })
    }).then(r => r.json());

    const syncRes = await fetch(`${baseUrl}/api/rooms/${createRes.roomId}/sync-host-room`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Aikp-Token': createRes.token },
      body: JSON.stringify({ hostRoom: '阿卡姆主团' })
    }).then(r => r.json());
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.syncedActors, 1);
    assert.equal(syncRes.syncedClues, 1);

    // 3) Connect over mounted plugin WebSocket (/plugins/coc-aikp/ws) & test Hot Handoff + AI Turn + Undo
    const connectClient = token => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/plugins/coc-aikp/ws?room=${createRes.roomId}&token=${token}`);
      const inbox = [];
      ws.addEventListener('message', ev => inbox.push(JSON.parse(String(ev.data))));
      ws.addEventListener('open', () => resolve({ ws, inbox }));
      ws.addEventListener('error', reject);
    });
    const waitMsg = async (client, predicate, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = client.inbox.find(predicate);
        if (hit) return hit;
        await new Promise(r => setTimeout(r, 25));
      }
      throw new Error('Timed out waiting for WS message');
    };

    const kpWs = await connectClient(createRes.token);
    const initState = await waitMsg(kpWs, m => m.type === 'state');
    assert.ok(Object.values(initState.state.actors).some(a => a.name === '陈记者'));
    assert.ok(Object.values(initState.state.cards).some(c => c.title === '带血的船票'));

    // Hot Handoff HUMAN_HOST -> AI_AUTONOMOUS -> AI Turn -> Undo -> HUMAN_HOST
    kpWs.inbox.length = 0;
    kpWs.ws.send(JSON.stringify({ type: 'handoff_mode', targetMode: 'AI_AUTONOMOUS' }));
    const afterAuto = await waitMsg(kpWs, m => m.type === 'state' && m.state.controlMode === 'AI_AUTONOMOUS');
    assert.equal(afterAuto.state.secret, undefined);

    const revBeforeAi = afterAuto.state.rev;
    kpWs.inbox.length = 0;
    kpWs.ws.send(JSON.stringify({ type: 'ai_turn', triggerText: '检查壁炉砖缝' }));
    const afterAi = await waitMsg(kpWs, m => m.type === 'state' && m.event?.kind === 'ai_turn');
    assert.ok(afterAi.state.rev > revBeforeAi);

    kpWs.inbox.length = 0;
    kpWs.ws.send(JSON.stringify({ type: 'undo_rev', targetRev: revBeforeAi }));
    const afterUndo = await waitMsg(kpWs, m => m.type === 'state' && m.event?.kind === 'undo');
    assert.equal(afterUndo.state.rev, revBeforeAi);

    kpWs.inbox.length = 0;
    kpWs.ws.send(JSON.stringify({ type: 'handoff_mode', targetMode: 'HUMAN_HOST' }));
    const afterHuman = await waitMsg(kpWs, m => m.type === 'state' && m.state.controlMode === 'HUMAN_HOST');
    assert.ok(afterHuman.state.secret.worldTruth.length > 0);

    kpWs.ws.close();
  } finally {
    if (disposeFn) await disposeFn();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
