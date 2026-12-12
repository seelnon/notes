/**
 * Fri-ren Notes - Database Module
 * Non-blocking IndexedDB storage without blocking JSON.parse(JSON.stringify) clones
 */
function sanitizeSketchesForDb(sketches) {
  if (!sketches || typeof sketches !== 'object') return undefined;
  const clean = {};
  for (const [id, data] of Object.entries(sketches)) {
    if (!data || typeof data !== 'object') continue;
    clean[id] = {
      id: data.id || id,
      width: data.width || 300,
      height: data.height || 300,
      bgColor: data.bgColor || '#241f1a',
      strokes: Array.isArray(data.strokes)
        ? data.strokes.map((s) => ({
            tool: s.tool,
            color: s.color,
            size: s.size,
            width: s.width,
            opacity: s.opacity,
            tipShape: s.tipShape,
            minSizeFactor: s.minSizeFactor,
            nonCompoundingOpacity: s.nonCompoundingOpacity,
            polygonPath: s.polygonPath,
            d: s.d,
            points: Array.isArray(s.points)
              ? s.points.map((p) => ({ x: p.x, y: p.y, pressure: p.pressure, size: p.size }))
              : undefined,
          }))
        : [],
    };
  }
  return clean;
}

export function buildSerializableNote(note) {
  const out = {
    title: note.title || 'Untitled',
    folder: note.folder || '',
    content: note.content || '',
    createdAt: note.createdAt || Date.now(),
    updatedAt: note.updatedAt || Date.now(),
    lastViewMode: note.lastViewMode || 'preview',
  };
  if (note.id !== undefined) out.id = note.id;
  if (Array.isArray(note.foldedHeaders) && note.foldedHeaders.length > 0) {
    out.foldedHeaders = note.foldedHeaders.slice();
  }
  if (note.sketches) {
    out.sketches = sanitizeSketchesForDb(note.sketches);
  }
  if (note.canvasData !== undefined) {
    out.canvasData = note.canvasData;
  }
  return out;
}

export class Vault {
  constructor() {
    this.dbName = 'CavemanVault_2';
    this.db = null;
  }

  async init() {
    if (this.db) return Promise.resolve();

    return new Promise((resolve, reject) => {
      try {
        const request = indexedDB.open(this.dbName, 2);

        request.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('notes')) {
            db.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });
          }
          if (!db.objectStoreNames.contains('images')) {
            db.createObjectStore('images', { keyPath: 'id' });
          }
        };

        request.onsuccess = (e) => {
          this.db = e.target.result;
          resolve();
        };

        request.onerror = (e) => {
          console.error('Vault activation error:', e.target.error);
          reject(e.target.error);
        };

        request.onblocked = () => {
          console.warn('Vault upgrade blocked. Please close other instances.');
        };
      } catch (err) {
        reject(err);
      }
    });
  }

  async getNotes() {
    return new Promise((resolve) => {
      const tx = this.db.transaction('notes', 'readonly');
      const store = tx.objectStore('notes');
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
    });
  }

  async saveNote(note) {
    return new Promise((resolve, reject) => {
      try {
        const cleanNote = buildSerializableNote(note);
        const tx = this.db.transaction('notes', 'readwrite');
        const store = tx.objectStore('notes');
        const request = store.put(cleanNote);
        request.onsuccess = () => resolve(request.result);
        request.onerror = (e) => reject(e);
      } catch (e) {
        console.error('Critical: Failed to serialize note for storage', e);
        reject(e);
      }
    });
  }

  async deleteNote(id) {
    return new Promise((resolve) => {
      const tx = this.db.transaction('notes', 'readwrite');
      const store = tx.objectStore('notes');
      const request = store.delete(id);
      request.onsuccess = () => resolve();
    });
  }

  async saveImage(id, dataUrl) {
    return new Promise((resolve) => {
      const tx = this.db.transaction('images', 'readwrite');
      const store = tx.objectStore('images');
      const request = store.put({ id, data: dataUrl });
      request.onsuccess = () => resolve();
    });
  }

  async getImage(id) {
    return new Promise((resolve) => {
      const tx = this.db.transaction('images', 'readonly');
      const store = tx.objectStore('images');
      const request = store.get(id);
      request.onsuccess = () => resolve(request.result ? request.result.data : null);
    });
  }

  async deleteImage(id) {
    return new Promise((resolve) => {
      const tx = this.db.transaction('images', 'readwrite');
      const store = tx.objectStore('images');
      const request = store.delete(id);
      request.onsuccess = () => resolve();
    });
  }

  async getAllImages() {
    return new Promise((resolve) => {
      const tx = this.db.transaction('images', 'readonly');
      const store = tx.objectStore('images');
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
    });
  }

  async clear() {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['notes', 'images'], 'readwrite');
      tx.objectStore('notes').clear();
      tx.objectStore('images').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = (e) => reject(e);
    });
  }
}
