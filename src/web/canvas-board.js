/**
 * Lightweight interactive tabletop canvas:
 * - Pan / zoom
 * - Optional grid & base image
 * - Draggable tokens (players drag own token; KP drags all)
 * - KP fog-of-war reveal brush
 * - Right-click spotlight ping animation
 */
export class BoardCanvas {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cb = callbacks;
    this.state = null;
    this.cam = { x: 0, y: 0, scale: 1 };
    this.fogBrushMode = false;
    this.showGrid = true;
    this.imgCache = { src: '', img: null };
    this.pings = []; // [{ x, y, byName, ts }]

    this._drag = null;
    this._bindEvents();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    requestAnimationFrame(() => this._loop());
  }

  setState(state) {
    this.state = state;
    if (state?.board?.grid) this.showGrid = !!state.board.grid.enabled;
    const src = state?.board?.imgData || '';
    if (src && src !== this.imgCache.src) {
      const img = new Image();
      img.onload = () => { this.imgCache = { src, img }; };
      img.src = src;
    } else if (!src) {
      this.imgCache = { src: '', img: null };
    }
  }

  addSpotlight(x, y, byName) {
    this.pings.push({ x, y, byName, ts: performance.now() });
  }

  resetView() {
    this.cam = { x: 0, y: 0, scale: 1 };
  }

  _resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(200, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = rect.width;
    this.viewH = rect.height;
  }

  _boardRect() {
    const bw = this.state?.board?.w || 1600;
    const bh = this.state?.board?.h || 1000;
    const fit = Math.min((this.viewW - 24) / bw, (this.viewH - 24) / bh);
    const w = bw * fit * this.cam.scale;
    const h = bh * fit * this.cam.scale;
    const x = (this.viewW - w) / 2 + this.cam.x;
    const y = (this.viewH - h) / 2 + this.cam.y;
    return { x, y, w, h };
  }

  _screenToNorm(sx, sy) {
    const r = this._boardRect();
    return {
      x: Math.max(0.01, Math.min(0.99, (sx - r.x) / r.w)),
      y: Math.max(0.01, Math.min(0.99, (sy - r.y) / r.h))
    };
  }

  _hitToken(sx, sy) {
    if (!this.state?.board?.tokens) return null;
    const r = this._boardRect();
    const list = this.state.board.tokens;
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      const tx = r.x + t.x * r.w;
      const ty = r.y + t.y * r.h;
      if (Math.hypot(sx - tx, sy - ty) <= 22) return t;
    }
    return null;
  }

  _canMoveToken(tok) {
    if (!this.state) return false;
    if (this.state.myRole === 'HOST_DM' && this.state.controlMode === 'HUMAN_HOST') return true;
    const actor = tok.actorId ? this.state.actors?.[tok.actorId] : null;
    return !!(actor && actor.seatId === this.state.mySeatId);
  }

  _bindEvents() {
    this.canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const n = this._screenToNorm(e.clientX - rect.left, e.clientY - rect.top);
      if (this.cb.onSpotlight) this.cb.onSpotlight(n.x, n.y);
    });

    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      this.cam.scale = Math.max(0.5, Math.min(3.0, this.cam.scale * factor));
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', e => {
      if (e.button === 2) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.fogBrushMode && this.state?.myRole === 'HOST_DM') {
        const n = this._screenToNorm(sx, sy);
        if (this.cb.onFogReveal) this.cb.onFogReveal(n.x, n.y, 0.09);
        return;
      }

      const hit = this._hitToken(sx, sy);
      if (hit && this._canMoveToken(hit)) {
        this._drag = { kind: 'token', token: hit, origX: hit.x, origY: hit.y };
        this.canvas.classList.add('dragging');
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }

      this._drag = { kind: 'pan', startX: e.clientX, startY: e.clientY, camX: this.cam.x, camY: this.cam.y };
      this.canvas.classList.add('dragging');
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', e => {
      if (!this._drag) return;
      if (this._drag.kind === 'pan') {
        this.cam.x = this._drag.camX + (e.clientX - this._drag.startX);
        this.cam.y = this._drag.camY + (e.clientY - this._drag.startY);
      } else if (this._drag.kind === 'token') {
        const rect = this.canvas.getBoundingClientRect();
        const n = this._screenToNorm(e.clientX - rect.left, e.clientY - rect.top);
        this._drag.token.x = n.x;
        this._drag.token.y = n.y;
      }
    });

    const endDrag = () => {
      if (!this._drag) return;
      if (this._drag.kind === 'token' && this.cb.onMoveToken) {
        this.cb.onMoveToken(this._drag.token.id, this._drag.token.x, this._drag.token.y);
      }
      this._drag = null;
      this.canvas.classList.remove('dragging');
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
  }

  _loop() {
    this._render();
    requestAnimationFrame(() => this._loop());
  }

  _render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.viewW || 800, this.viewH || 500);
    if (!this.state?.board) return;

    const r = this._boardRect();
    const isHost = this.state.myRole === 'HOST_DM' && this.state.controlMode === 'HUMAN_HOST';

    // Board base
    ctx.save();
    ctx.fillStyle = '#181c26';
    ctx.strokeStyle = 'rgba(212,175,106,0.35)';
    ctx.lineWidth = 1.5;
    ctx.fillRect(r.x, r.y, r.w, r.h);

    if (this.imgCache.img) {
      ctx.drawImage(this.imgCache.img, r.x, r.y, r.w, r.h);
    } else {
      // Subtle atmospheric room blueprint fallback
      const grad = ctx.createRadialGradient(r.x + r.w * 0.5, r.y + r.h * 0.5, 20, r.x + r.w * 0.5, r.y + r.h * 0.5, r.w * 0.6);
      grad.addColorStop(0, '#222838');
      grad.addColorStop(1, '#141822');
      ctx.fillStyle = grad;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }

    // Grid
    if (this.showGrid) {
      const cols = 16;
      const rows = 10;
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 1;
      for (let i = 1; i < cols; i++) {
        const gx = r.x + (r.w / cols) * i;
        ctx.beginPath(); ctx.moveTo(gx, r.y); ctx.lineTo(gx, r.y + r.h); ctx.stroke();
      }
      for (let j = 1; j < rows; j++) {
        const gy = r.y + (r.h / rows) * j;
        ctx.beginPath(); ctx.moveTo(r.x, gy); ctx.lineTo(r.x + r.w, gy); ctx.stroke();
      }
    }

    // Overlays (secret areas)
    for (const ov of (this.state.board.overlays || [])) {
      const ox = r.x + (ov.x || 0.5) * r.w;
      const oy = r.y + (ov.y || 0.5) * r.h;
      const ow = (ov.w || 0.2) * r.w;
      const oh = (ov.h || 0.2) * r.h;
      ctx.fillStyle = ov.revealed ? 'rgba(103,197,135,0.16)' : 'rgba(212,175,106,0.12)';
      ctx.strokeStyle = ov.revealed ? '#67c587' : 'rgba(212,175,106,0.6)';
      ctx.setLineDash(ov.revealed ? [] : [5, 5]);
      ctx.fillRect(ox, oy, ow, oh);
      ctx.strokeRect(ox, oy, ow, oh);
      ctx.setLineDash([]);
      ctx.fillStyle = '#ece7dc';
      ctx.font = '12px sans-serif';
      ctx.fillText(ov.revealed ? `🚪 ${ov.name}` : `🔒 ${ov.name} (未揭示)`, ox + 6, oy + 16);
    }

    // Fog of War layer (using offscreen composite so reveal circles carve clean holes)
    const fog = this.state.board.fog;
    if (fog && fog.enabled) {
      const off = this._fogCanvas || (this._fogCanvas = document.createElement('canvas'));
      off.width = Math.max(1, Math.round(r.w));
      off.height = Math.max(1, Math.round(r.h));
      const fctx = off.getContext('2d');
      fctx.clearRect(0, 0, off.width, off.height);
      fctx.fillStyle = isHost ? 'rgba(8, 10, 16, 0.55)' : 'rgba(8, 10, 16, 0.94)';
      fctx.fillRect(0, 0, off.width, off.height);
      fctx.globalCompositeOperation = 'destination-out';
      for (const op of (fog.ops || [])) {
        if (op.shape === 'rect') {
          fctx.fillRect((op.x || 0) * off.width, (op.y || 0) * off.height, (op.w || 1) * off.width, (op.h || 1) * off.height);
        } else {
          fctx.beginPath();
          fctx.arc((op.x || 0.5) * off.width, (op.y || 0.5) * off.height, (op.r || 0.12) * off.width, 0, Math.PI * 2);
          fctx.fill();
        }
      }
      fctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(off, r.x, r.y);
    }

    // Tokens
    for (const t of (this.state.board.tokens || [])) {
      const tx = r.x + t.x * r.w;
      const ty = r.y + t.y * r.h;
      ctx.save();
      if (t.hidden) ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(tx, ty, 19, 0, Math.PI * 2);
      ctx.fillStyle = t.kind === 'pc' ? '#2c3d59' : (t.kind === 'ai_ally' ? '#3a2d5c' : '#2b251c');
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = t.kind === 'pc' ? '#59c8d8' : (t.kind === 'ai_ally' ? '#c084fc' : '#d4af6a');
      ctx.stroke();

      ctx.font = '18px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t.icon || '📍', tx, ty + 1);

      ctx.font = '11px sans-serif';
      const label = t.hidden ? `👁 ${t.label}` : t.label;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = 'rgba(12, 14, 20, 0.85)';
      ctx.fillRect(tx - tw / 2, ty + 21, tw, 16);
      ctx.fillStyle = '#ece7dc';
      ctx.fillText(label, tx, ty + 29);
      ctx.restore();
    }

    // Spotlight Pings
    const now = performance.now();
    this.pings = this.pings.filter(p => now - p.ts < 2200);
    for (const p of this.pings) {
      const progress = (now - p.ts) / 2200;
      const px = r.x + p.x * r.w;
      const py = r.y + p.y * r.h;
      ctx.beginPath();
      ctx.arc(px, py, 10 + progress * 46, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(240, 207, 139, ${1 - progress})`;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = `rgba(240, 207, 139, ${1 - progress})`;
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.byName || '注意这里', px, py - 14);
    }

    ctx.strokeStyle = 'rgba(212,175,106,0.35)';
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.restore();
  }
}
