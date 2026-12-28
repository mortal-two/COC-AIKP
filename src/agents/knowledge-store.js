import crypto from 'node:crypto';

/**
 * Scoped Static Knowledge Base (Zero external vector DB required):
 * - Physical scope isolation:
 *   - "shared_rules"    : visible to KP, Director Agent, AI Allies
 *   - "director_module" : visible ONLY to KP and Director Agent (never Personas / Players)
 *   - "persona:<id>"    : visible ONLY to that Persona Agent and KP
 * - Heading-aware chunking + CJK/EN BM25 offline millisecond search.
 */
export class KnowledgeStore {
  constructor(initialDocs = []) {
    this.docs = [];   // [{ id, scope, title, chunkCount, createdAt }]
    this.chunks = []; // [{ id, docId, scope, title, heading, text, tokens, len }]
    for (const d of initialDocs) {
      this.addDocument(d.scope, d.title, d.content, d.id);
    }
  }

  tokenize(text) {
    const s = String(text || '').toLowerCase();
    const out = [];
    // English words / numbers
    for (const m of s.matchAll(/[a-z0-9_]+/g)) {
      if (m[0].length >= 2 || /^\d+$/.test(m[0])) out.push(m[0]);
    }
    // Chinese character unigrams + bigrams for accurate Chinese BM25 without external segmentation libraries
    const cjkRuns = s.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length; i++) {
        out.push(run[i]);
        if (i + 1 < run.length) out.push(run.slice(i, i + 2));
      }
    }
    return out;
  }

  chunkText(title, content, maxChars = 480) {
    const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
    const sections = [];
    let curHeading = title || '正文';
    let buf = [];

    const flush = () => {
      const joined = buf.join('\n').trim();
      if (!joined) return;
      if (joined.length <= maxChars) {
        sections.push({ heading: curHeading, text: joined });
      } else {
        const paras = joined.split(/\n{2,}/);
        let cur = '';
        for (const p of paras) {
          if (cur && (cur.length + p.length + 2 > maxChars)) {
            sections.push({ heading: curHeading, text: cur.trim() });
            cur = p;
          } else {
            cur = cur ? `${cur}\n\n${p}` : p;
          }
        }
        if (cur.trim()) sections.push({ heading: curHeading, text: cur.trim() });
      }
      buf = [];
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const h = /^(#{1,4})\s+(.+)$/.exec(line) || /^(第[一二三四五六七八九十0-9]+[章节幕部分回].{0,30})$/.exec(line.trim());
      if (h) {
        flush();
        curHeading = (h[2] || h[1]).trim();
      } else {
        buf.push(line);
      }
    }
    flush();
    return sections;
  }

  addDocument(scope, title, content, docId = null) {
    const id = docId || `kb_${crypto.randomBytes(4).toString('hex')}`;
    const cleanScope = String(scope || 'director_module');
    const cleanTitle = String(title || '未命名文档').slice(0, 80);
    const parts = this.chunkText(cleanTitle, content);

    this.removeDocument(id);
    for (let i = 0; i < parts.length; i++) {
      const tokens = this.tokenize(`${cleanTitle} ${parts[i].heading} ${parts[i].text}`);
      const tf = {};
      for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
      this.chunks.push({
        id: `${id}#${i}`,
        docId: id,
        scope: cleanScope,
        title: cleanTitle,
        heading: parts[i].heading,
        text: parts[i].text,
        tf,
        len: Math.max(1, tokens.length)
      });
    }
    const meta = { id, scope: cleanScope, title: cleanTitle, chunkCount: parts.length, createdAt: Date.now() };
    this.docs.push(meta);
    return meta;
  }

  removeDocument(docId) {
    this.docs = this.docs.filter(d => d.id !== docId);
    this.chunks = this.chunks.filter(c => c.docId !== docId);
  }

  listDocuments(allowedScopes = null) {
    if (!allowedScopes) return this.docs.slice();
    const set = new Set(allowedScopes);
    return this.docs.filter(d => set.has(d.scope));
  }

  /**
   * BM25 search strictly restricted to allowedScopes.
   */
  search(query, allowedScopes, topK = 5) {
    const qTokens = this.tokenize(query);
    if (!qTokens.length) return [];
    const scopeSet = new Set(Array.isArray(allowedScopes) ? allowedScopes : [allowedScopes]);
    const pool = this.chunks.filter(c => scopeSet.has(c.scope));
    if (!pool.length) return [];

    const N = pool.length;
    const avgLen = pool.reduce((acc, c) => acc + c.len, 0) / N;
    const df = {};
    const uniqueQ = [...new Set(qTokens)];
    for (const qt of uniqueQ) {
      let cnt = 0;
      for (const c of pool) if (c.tf[qt]) cnt += 1;
      df[qt] = cnt;
    }

    const k1 = 1.5;
    const b = 0.75;
    const rawQueryLower = String(query || '').trim().toLowerCase();

    const scored = [];
    for (const c of pool) {
      let score = 0;
      for (const qt of uniqueQ) {
        const freq = c.tf[qt] || 0;
        if (!freq) continue;
        const idf = Math.log(1 + (N - df[qt] + 0.5) / (df[qt] + 0.5));
        score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (c.len / avgLen))));
      }
      if (rawQueryLower.length >= 2 && c.text.toLowerCase().includes(rawQueryLower)) {
        score += 3.0; // exact substring boost
      }
      if (score > 0) {
        scored.push({
          chunkId: c.id,
          docId: c.docId,
          scope: c.scope,
          title: c.title,
          heading: c.heading,
          text: c.text,
          score: Number(score.toFixed(3))
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(10, topK)));
  }

  serialize() {
    const byDoc = new Map();
    for (const d of this.docs) byDoc.set(d.id, { ...d, chunks: [] });
    for (const c of this.chunks) {
      const d = byDoc.get(c.docId);
      if (d) d.chunks.push({ heading: c.heading, text: c.text });
    }
    return [...byDoc.values()].map(d => ({
      id: d.id,
      scope: d.scope,
      title: d.title,
      content: d.chunks.map(x => `## ${x.heading}\n${x.text}`).join('\n\n')
    }));
  }
}
