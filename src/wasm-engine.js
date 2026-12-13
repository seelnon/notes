// ==============================================================================
// FRI-REN NOTES - RUST / WASM DOCUMENT ENGINE BRIDGE
// Direct zero-bloat linear-memory FFI to Rope, Undo, Fold, Sketch-Anchor,
// Incremental State-Machine Lexer, Layout Prefix-Sums, and Substring Search.
// ==============================================================================

export const TokenKind = Object.freeze({
  Plain: 0,
  Heading: 1,
  List: 2,
  Blockquote: 3,
  InlineCode: 4,
  CodeFence: 5,
  CodeLine: 6,
  Keyword: 7,
  Function: 8,
  String: 9,
  Number: 10,
  Operator: 11,
  Punctuation: 12,
  Comment: 13,
  ClassName: 14,
  Bold: 15,
  Italic: 16,
  Wikilink: 17,
  Url: 18,
  ColorTag: 19,
  CustomColorText: 20,
  SizeTag: 21,
  SketchTag: 22,
  Math: 23,
  ColorSwatchSlot: 24,
});

export class RustWasmEngine {
  constructor() {
    this.ready = false;
    this.instance = null;
    this.exports = null;
    this.memory = null;
    this.u8 = null;
    this.i32 = null;
    this.u32 = null;
    this.encoder = new TextEncoder();
    this.decoder = new TextDecoder('utf-8');
  }

  async init() {
    if (this.ready) return true;
    const resp = await fetch('./src/wasm/engine.wasm', { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`Failed to fetch ./src/wasm/engine.wasm: ${resp.status}`);
    }
    const { instance } = await (WebAssembly.instantiateStreaming
      ? WebAssembly.instantiateStreaming(resp)
      : resp.arrayBuffer().then((buf) => WebAssembly.instantiate(buf)));

    this.instance = instance;
    this.exports = instance.exports;
    this.memory = this.exports.memory;
    this._refreshViews();
    this.ready = true;
    return true;
  }

  _refreshViews() {
    if (!this.memory) return;
    if (!this.u8 || this.u8.buffer !== this.memory.buffer) {
      const buf = this.memory.buffer;
      this.u8 = new Uint8Array(buf);
      this.i32 = new Int32Array(buf);
      this.u32 = new Uint32Array(buf);
    }
  }

  _writeStringToIo(str) {
    const bytes = this.encoder.encode(str || '');
    const ptr = this.exports.wasm_alloc_io(bytes.length + 16);
    this._refreshViews();
    this.u8.set(bytes, ptr);
    return bytes.length;
  }

  _readStringFromPtr(ptr, byteLen) {
    if (!byteLen) return '';
    this._refreshViews();
    return this.decoder.decode(this.u8.subarray(ptr, ptr + byteLen));
  }

  loadDocument(text) {
    if (!this.ready) return;
    const byteLen = this._writeStringToIo(text || '');
    this.exports.wasm_load_document(byteLen);
    this._refreshViews();
  }

  exportDocument() {
    if (!this.ready) return '';
    const byteLen = this.exports.wasm_export_document();
    const ptr = this.exports.wasm_get_io_ptr();
    return this._readStringFromPtr(ptr, byteLen);
  }

  sliceUtf16(startU16, endU16) {
    if (!this.ready || endU16 <= startU16) return '';
    const byteLen = this.exports.wasm_slice_utf16_to_io(startU16 >>> 0, endU16 >>> 0);
    const ptr = this.exports.wasm_get_io_ptr();
    return this._readStringFromPtr(ptr, byteLen);
  }

  getLineText(lineIdx) {
    if (!this.ready) return '';
    const byteLen = this.exports.wasm_get_line_utf8(lineIdx >>> 0);
    const ptr = this.exports.wasm_get_io_ptr();
    return this._readStringFromPtr(ptr, byteLen);
  }

  applyEdit(startU16, endU16, insertText, selBeforeS, selBeforeE, selAfterS, selAfterE, recordUndo = true) {
    if (!this.ready) return 0;
    const byteLen = this._writeStringToIo(insertText || '');
    const rev = this.exports.wasm_apply_edit(
      startU16 >>> 0,
      endU16 >>> 0,
      byteLen >>> 0,
      selBeforeS >>> 0,
      selBeforeE >>> 0,
      selAfterS >>> 0,
      selAfterE >>> 0,
      performance.now(),
      recordUndo ? 1 : 0
    );
    this._refreshViews();
    return rev >>> 0;
  }

  sealUndo() {
    if (!this.ready) return;
    this.exports.wasm_seal_undo();
  }

  undo() {
    if (!this.ready) return null;
    const ok = this.exports.wasm_undo();
    if (!ok) return null;
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return { start: this.i32[p], end: this.i32[p + 1] };
  }

  redo() {
    if (!this.ready) return null;
    const ok = this.exports.wasm_redo();
    if (!ok) return null;
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return { start: this.i32[p], end: this.i32[p + 1] };
  }

  setViewportMetrics(usableWidthPx, charWidthPx, lineHeightPx) {
    if (!this.ready) return 24;
    const totalH = this.exports.wasm_set_viewport_metrics(usableWidthPx, charWidthPx, lineHeightPx | 0);
    this._refreshViews();
    return totalH | 0;
  }

  prepareViewport(scrollY, viewHeightPx, overscanLines = 16) {
    if (!this.ready) {
      return { rowCount: 0, i32: null, u32: null, u8: null, rowsBase: 0, segsBase: 0, spansBase: 0, textPtr: 0 };
    }
    const rowCount = this.exports.wasm_prepare_viewport(scrollY | 0, viewHeightPx | 0, overscanLines | 0) >>> 0;
    this._refreshViews();
    return {
      rowCount,
      i32: this.i32,
      u32: this.u32,
      u8: this.u8,
      decoder: this.decoder,
      rowsBase: this.exports.wasm_get_viewport_rows_ptr() >>> 2,
      segsBase: this.exports.wasm_get_viewport_segments_ptr() >>> 2,
      spansBase: this.exports.wasm_get_viewport_spans_ptr() >>> 2,
      textPtr: this.exports.wasm_get_viewport_text_ptr() >>> 0,
    };
  }

  collectSketchAnchors() {
    if (!this.ready) return [];
    const count = this.exports.wasm_collect_sketch_anchors() >>> 0;
    if (count === 0) return [];
    this._refreshViews();
    const base = this.exports.wasm_get_sketch_anchors_ptr() >>> 2;
    const textPtr = this.exports.wasm_get_sketch_text_ptr() >>> 0;
    const anchors = new Array(count);
    for (let i = 0; i < count; i++) {
      const o = base + i * 6;
      const textOff = this.u32[o + 4];
      const textLen = this.u32[o + 5];
      anchors[i] = {
        docLine: this.u32[o],
        lineBottomY: this.i32[o + 1],
        width: this.u32[o + 2],
        height: this.u32[o + 3],
        text: textLen > 0 ? this.decoder.decode(this.u8.subarray(textPtr + textOff, textPtr + textOff + textLen)) : '',
      };
    }
    return anchors;
  }

  utf16ToLineCol(u16Pos) {
    if (!this.ready) return { line: 0, col: 0 };
    this.exports.wasm_utf16_to_line_col(u16Pos >>> 0);
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return { line: this.i32[p], col: this.i32[p + 1] };
  }

  lineColToUtf16(lineIdx, colU16) {
    if (!this.ready) return 0;
    return this.exports.wasm_line_col_to_utf16(lineIdx >>> 0, colU16 >>> 0) >>> 0;
  }

  xyToUtf16(relX, docY) {
    if (!this.ready) return 0;
    return this.exports.wasm_xy_to_utf16(relX, docY | 0) >>> 0;
  }

  utf16ToXy(u16Pos) {
    if (!this.ready) return { x: 0, y: 0, docLine: 0, wrappedRow: 0, segStartU16: 0 };
    this.exports.wasm_utf16_to_xy(u16Pos >>> 0);
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return {
      x: this.i32[p],
      y: this.i32[p + 1],
      docLine: this.i32[p + 2],
      wrappedRow: this.i32[p + 3],
      segStartU16: this.i32[p + 4],
    };
  }

  moveVertical(u16Pos, down, targetXPx) {
    if (!this.ready) return u16Pos;
    return this.exports.wasm_move_vertical(u16Pos >>> 0, down ? 1 : 0, targetXPx) >>> 0;
  }

  wordBoundary(u16Pos, right) {
    if (!this.ready) return u16Pos;
    return this.exports.wasm_word_boundary(u16Pos >>> 0, right ? 1 : 0) >>> 0;
  }

  selectWordAt(u16Pos) {
    if (!this.ready) return { start: u16Pos, end: u16Pos };
    this.exports.wasm_select_word_at(u16Pos >>> 0);
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return { start: this.i32[p], end: this.i32[p + 1] };
  }

  selectLineAt(u16Pos) {
    if (!this.ready) return { start: u16Pos, end: u16Pos };
    this.exports.wasm_select_line_at(u16Pos >>> 0);
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    return { start: this.i32[p], end: this.i32[p + 1] };
  }

  toggleFold(lineIdx) {
    if (!this.ready) return false;
    return this.exports.wasm_toggle_fold(lineIdx >>> 0) === 1;
  }

  foldAll() {
    if (!this.ready) return;
    this.exports.wasm_fold_all();
  }

  unfoldAll() {
    if (!this.ready) return;
    this.exports.wasm_unfold_all();
  }

  getFoldedHeaders() {
    if (!this.ready) return [];
    const count = this.exports.wasm_get_folded_headers() >>> 0;
    if (count === 0) return [];
    this._refreshViews();
    const base = this.exports.wasm_get_folded_headers_ptr() >>> 2;
    const arr = new Array(count);
    for (let i = 0; i < count; i++) {
      arr[i] = this.u32[base + i];
    }
    return arr;
  }

  setFoldedHeaders(headerLines) {
    if (!this.ready || !Array.isArray(headerLines)) return;
    const count = headerLines.length;
    if (count === 0) {
      this.exports.wasm_set_folded_headers(0);
      return;
    }
    const ptr = this.exports.wasm_alloc_io(count * 4);
    this._refreshViews();
    const base = ptr >>> 2;
    for (let i = 0; i < count; i++) {
      this.u32[base + i] = headerLines[i] >>> 0;
    }
    this.exports.wasm_set_folded_headers(count >>> 0);
  }

  lineToY(lineIdx) {
    if (!this.ready) return 0;
    return this.exports.wasm_line_to_y(lineIdx >>> 0) | 0;
  }

  unfoldLineIfHidden(lineIdx) {
    if (!this.ready) return false;
    return this.exports.wasm_unfold_line_if_hidden(lineIdx >>> 0) === 1;
  }

  search(query, caseSensitive = false) {
    if (!this.ready || !query) return [];
    const qLen = this._writeStringToIo(query);
    const count = this.exports.wasm_search_text(qLen >>> 0, caseSensitive ? 1 : 0) >>> 0;
    if (count === 0) return [];
    this._refreshViews();
    const base = this.exports.wasm_get_search_matches_ptr() >>> 2;
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const o = base + i * 3;
      out[i] = {
        start: this.u32[o],
        end: this.u32[o + 1],
        lineIdx: this.u32[o + 2],
      };
    }
    return out;
  }

  extractAlphaWordAt(u16Pos) {
    if (!this.ready || typeof this.exports.wasm_extract_alpha_word_at !== 'function') {
      return { word: '', start: u16Pos, end: u16Pos };
    }
    const byteLen = this.exports.wasm_extract_alpha_word_at(u16Pos >>> 0) >>> 0;
    this._refreshViews();
    const p = this.exports.wasm_get_pair_ptr() >> 2;
    const start = this.i32[p];
    const end = this.i32[p + 1];
    const word = byteLen > 0 ? this._readStringFromPtr(this.exports.wasm_get_io_ptr(), byteLen) : '';
    return { word, start, end };
  }

  checkWord(word) {
    if (!this.ready || !word || typeof this.exports.wasm_spell_check_word !== 'function') return true;
    const byteLen = this._writeStringToIo(word);
    return this.exports.wasm_spell_check_word(byteLen >>> 0) === 1;
  }

  suggestWord(word, maxSuggestions = 5) {
    if (!this.ready || !word || typeof this.exports.wasm_spell_suggest_word !== 'function') return [];
    const byteLen = this._writeStringToIo(word);
    const outLen = this.exports.wasm_spell_suggest_word(byteLen >>> 0, maxSuggestions >>> 0) >>> 0;
    if (outLen === 0) return [];
    const joined = this._readStringFromPtr(this.exports.wasm_get_io_ptr(), outLen);
    return joined ? joined.split('\n').filter(Boolean) : [];
  }

  tabCompleteWord(word) {
    if (!this.ready || !word || typeof this.exports.wasm_spell_tab_complete !== 'function') return '';
    const byteLen = this._writeStringToIo(word);
    const outLen = this.exports.wasm_spell_tab_complete(byteLen >>> 0) >>> 0;
    if (outLen === 0) return '';
    return this._readStringFromPtr(this.exports.wasm_get_io_ptr(), outLen) || '';
  }

  addCustomWord(word) {
    if (!this.ready || !word || typeof this.exports.wasm_spell_add_custom_word !== 'function') return;
    const byteLen = this._writeStringToIo(word);
    this.exports.wasm_spell_add_custom_word(byteLen >>> 0);
  }

  checkViewportSpelling() {
    if (!this.ready || typeof this.exports.wasm_spell_check_viewport_spans !== 'function') return [];
    const count = this.exports.wasm_spell_check_viewport_spans() >>> 0;
    if (count === 0) return [];
    this._refreshViews();
    const base = this.exports.wasm_get_spell_error_spans_ptr() >>> 2;
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const o = base + i * 3;
      out[i] = {
        docLine: this.u32[o],
        startU16: this.u32[o + 1],
        endU16: this.u32[o + 2],
      };
    }
    return out;
  }

  getStats(computeWords = false) {
    if (!this.ready) {
      return { totalLines: 0, totalWords: 0, totalUtf16: 0, totalHeightPx: 24, revision: 0, foldedCount: 0 };
    }
    const ptr = computeWords ? this.exports.wasm_compute_stats() : this.exports.wasm_get_stats_ptr();
    this._refreshViews();
    const o = ptr >>> 2;
    return {
      totalLines: this.u32[o],
      totalWords: this.u32[o + 1],
      totalUtf16: this.u32[o + 2],
      totalHeightPx: this.i32[o + 3],
      revision: this.u32[o + 4],
      foldedCount: this.u32[o + 5],
    };
  }
}

export const wasmEngine = new RustWasmEngine();
