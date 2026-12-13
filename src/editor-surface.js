// ==============================================================================
// FRI-REN NOTES - SINGLE-SURFACE CANVAS2D VIEWPORT EDITOR
// Eliminates dual-DOM overlay drift (0.00px cumulative drift from line 1 to 300k),
// renders only the visible viewport from Rust WASM typed arrays at locked FPS,
// and bridges keyboard/IME/clipboard via an invisible 1x1 input proxy.
// ==============================================================================

import { TokenKind } from './wasm-engine.js';
import { SWATCH_SLOT_CHAR, resolveThemeColorToken } from './theme-colors.js';

const GUTTER_WIDTH = 50;
const PADDING_LEFT = 20;
const PADDING_TOP = 32;
const PADDING_RIGHT = 32;
const TEXT_X_ORIGIN = GUTTER_WIDTH + PADDING_LEFT;

const LIGHT_THEME = {
  bg: '#f0ede9',
  gutterBg: 'rgba(0, 0, 0, 0.03)',
  gutterBorder: 'rgba(20, 20, 20, 0.35)',
  gutterText: 'rgba(20, 20, 20, 0.5)',
  gutterFoldBg: 'rgba(20, 20, 20, 0.10)',
  gutterFoldedBg: 'rgba(20, 20, 20, 0.20)',
  gutterFoldText: 'rgba(20, 20, 20, 0.85)',
  caret: '#2c241c',
  selectionBg: '#0b57d0',
  selectionText: '#ffffff',
  codeBg: 'rgba(0, 0, 0, 0.045)',
  searchBg: 'rgba(255, 180, 0, 0.4)',
  searchCurrentBg: 'rgba(255, 120, 0, 0.58)',
  searchCurrentUnderline: '#ff7800',
  placeholder: 'rgba(44, 36, 28, 0.42)',
  foldPillBg: 'rgba(20, 20, 20, 0.08)',
  foldPillText: 'rgba(20, 20, 20, 0.6)',
  tokens: {
    [TokenKind.Plain]: '#2c241c',
    [TokenKind.Heading]: '#b91c1c',
    [TokenKind.List]: '#166534',
    [TokenKind.Blockquote]: '#3730a3',
    [TokenKind.InlineCode]: '#1e40af',
    [TokenKind.CodeFence]: '#1e40af',
    [TokenKind.CodeLine]: '#1e40af',
    [TokenKind.Keyword]: '#7c3aed',
    [TokenKind.Function]: '#0284c7',
    [TokenKind.String]: '#b45309',
    [TokenKind.Number]: '#d97706',
    [TokenKind.Operator]: '#4b5563',
    [TokenKind.Punctuation]: '#6b7280',
    [TokenKind.Comment]: '#6b7280',
    [TokenKind.ClassName]: '#0d9488',
    [TokenKind.Bold]: '#111827',
    [TokenKind.Italic]: '#5f5d5a',
    [TokenKind.Wikilink]: '#7e4b2d',
    [TokenKind.Url]: '#1e40af',
    [TokenKind.ColorTag]: '#6b7280',
    [TokenKind.SizeTag]: '#b45309',
    [TokenKind.SketchTag]: '#8a7246',
    [TokenKind.Math]: '#7c3aed',
  },
};

const NIGHT_THEME = {
  bg: '#1c1814',
  gutterBg: 'rgba(0, 0, 0, 0.22)',
  gutterBorder: 'rgba(161, 138, 94, 0.45)',
  gutterText: 'rgba(161, 138, 94, 0.78)',
  gutterFoldBg: 'rgba(161, 138, 94, 0.14)',
  gutterFoldedBg: 'rgba(161, 138, 94, 0.28)',
  gutterFoldText: '#e5c07b',
  caret: '#a18a5e',
  selectionBg: '#1652c0',
  selectionText: '#ffffff',
  codeBg: 'rgba(255, 255, 255, 0.065)',
  searchBg: 'rgba(255, 210, 0, 0.22)',
  searchCurrentBg: 'rgba(255, 120, 0, 0.42)',
  searchCurrentUnderline: '#ff7800',
  placeholder: 'rgba(161, 138, 94, 0.42)',
  foldPillBg: 'rgba(161, 138, 94, 0.15)',
  foldPillText: '#e5c07b',
  tokens: {
    [TokenKind.Plain]: '#bfa594',
    [TokenKind.Heading]: '#ecb1a0',
    [TokenKind.List]: '#a1b58d',
    [TokenKind.Blockquote]: '#9da5e6',
    [TokenKind.InlineCode]: '#8cb4e6',
    [TokenKind.CodeFence]: '#8cb4e6',
    [TokenKind.CodeLine]: '#8cb4e6',
    [TokenKind.Keyword]: '#c678dd',
    [TokenKind.Function]: '#61afef',
    [TokenKind.String]: '#98c379',
    [TokenKind.Number]: '#e5c07b',
    [TokenKind.Operator]: '#abb2bf',
    [TokenKind.Punctuation]: '#abb2bf',
    [TokenKind.Comment]: '#7f848e',
    [TokenKind.ClassName]: '#e5c07b',
    [TokenKind.Bold]: '#e5e7eb',
    [TokenKind.Italic]: '#a8a29e',
    [TokenKind.Wikilink]: '#db8c5c',
    [TokenKind.Url]: '#c49a7a',
    [TokenKind.ColorTag]: '#7f848e',
    [TokenKind.SizeTag]: '#e5c07b',
    [TokenKind.SketchTag]: '#a18a5e',
    [TokenKind.Math]: '#c678dd',
  },
};

function expandTabsForDraw(text, startCol = 0) {
  if (!text.includes('\t')) return text;
  let out = '';
  let col = startCol;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\t') {
      const spaces = 4 - (col % 4);
      out += ' '.repeat(spaces);
      col += spaces;
    } else {
      out += ch;
      col++;
    }
  }
  return out;
}

function visualColAt(text, endIdx) {
  let col = 0;
  for (let i = 0; i < endIdx; i++) {
    if (text.charCodeAt(i) === 9) {
      col += 4 - (col % 4);
    } else {
      col++;
    }
  }
  return col;
}

function rgbToHex(rgb) {
  return '#' + (rgb & 0xffffff).toString(16).padStart(6, '0');
}

export class EditorSurface {
  constructor(app, engine) {
    this.app = app;
    this.engine = engine;
    this.wrapper = document.getElementById('editor-wrapper');
    this.canvas = document.getElementById('editor-canvas');
    this.inputProxy = document.getElementById('editor-input-proxy');
    this.scrollbar = document.getElementById('editor-scrollbar');
    this.scrollbarTrack = document.getElementById('editor-scrollbar-track');
    this.scrollbarThumb = document.getElementById('editor-scrollbar-thumb');

    this.ctx = this.canvas ? this.canvas.getContext('2d', { alpha: false }) : null;
    this.dpr = window.devicePixelRatio || 1;
    this.clientWidth = 800;
    this.clientHeight = 600;
    this.fontSize = 14;
    this.lineHeight = 22;
    this.charWidth = 8.4;

    this.scrollTop = 0;
    this.scrollLeft = 0;
    this._targetScrollTop = 0;
    this._scrollAnimRaf = null;
    this._isScrollbarDragging = false;

    // Selection state in UTF-16 code units
    this.selAnchor = 0;
    this.selFocus = 0;
    this.preferredX = null;

    // Caret & IME state
    this.isFocused = false;
    this.caretVisible = true;
    this.caretBlinkInterval = null;
    this.isComposing = false;
    this.compStart = 0;
    this.compLen = 0;

    // Mouse drag selection
    this.isDraggingSelection = false;
    this._dragAutoScrollRaf = null;
    this._lastMouseEvent = null;

    // Hitboxes recorded per frame
    this.visibleSwatches = [];
    this.hoveredSwatch = null;

    // Search state injected from app
    this.searchMatches = [];
    this.currentSearchIndex = -1;

    // Callbacks into app
    this.onChange = null;
    this.onStatsDirty = null;
    this.onSketchAnchorsUpdated = null;

    this._renderRaf = null;
    this._lastRenderedRevision = -1;
    this._resizeObserver = null;

    this.init();
  }

  init() {
    if (!this.wrapper || !this.canvas || !this.inputProxy || !this.ctx) return;

    this.updateTypography();
    this.resize();
    this.bindEvents();
    this.bindScrollbar();
    this.startCaretBlink();
  }

  getTheme() {
    return document.body.classList.contains('night-mode') ? NIGHT_THEME : LIGHT_THEME;
  }

  setFontSize(px) {
    this.fontSize = parseInt(px, 10) || 14;
    this.lineHeight = Math.round(this.fontSize * 1.6);
    this.updateTypography();
    this.resize();
  }

  updateTypography() {
    if (!this.ctx) return;
    this.ctx.font = `400 ${this.fontSize}px "JetBrains Mono", monospace`;
    this.charWidth = this.ctx.measureText('MMMMMMMMMM').width / 10 || this.fontSize * 0.6;
  }

  getUsableWidth() {
    return Math.max(80, this.clientWidth - TEXT_X_ORIGIN - PADDING_RIGHT);
  }

  getScrollHeight() {
    const stats = this.engine.getStats(false);
    const padBottom = Math.max(120, Math.round(this.clientHeight * 0.5));
    return Math.max(this.clientHeight, PADDING_TOP + stats.totalHeightPx + padBottom);
  }

  getMaxScrollTop() {
    return Math.max(0, this.getScrollHeight() - this.clientHeight);
  }

  resize() {
    if (!this.wrapper || !this.canvas || !this.ctx) return;
    const rect = this.wrapper.getBoundingClientRect();
    const w = Math.max(100, Math.round(rect.width));
    const h = Math.max(100, Math.round(rect.height));
    const dpr = window.devicePixelRatio || 1;

    let sizeChanged = false;
    if (this.clientWidth !== w || this.clientHeight !== h || this.dpr !== dpr) {
      this.clientWidth = w;
      this.clientHeight = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      sizeChanged = true;
    }

    this.updateTypography();
    if (this.engine.ready) {
      this.engine.setViewportMetrics(this.getUsableWidth(), this.charWidth, this.lineHeight);
    }
    this.clampScroll();
    this.syncDependents();
    if (sizeChanged && this.app.viewMode === 'editor' && this.engine.ready) {
      if (this._renderRaf) {
        cancelAnimationFrame(this._renderRaf);
        this._renderRaf = null;
      }
      this.renderFrame();
    } else {
      this.requestRender();
    }
  }

  clampScroll() {
    const maxY = this.getMaxScrollTop();
    if (this.scrollTop > maxY) this.scrollTop = maxY;
    if (this.scrollTop < 0) this.scrollTop = 0;
    if (this._targetScrollTop > maxY) this._targetScrollTop = maxY;
    if (this._targetScrollTop < 0) this._targetScrollTop = 0;
  }

  setScrollTop(y, syncWidgets = true) {
    const maxY = this.getMaxScrollTop();
    const clamped = Math.max(0, Math.min(maxY, Math.round(y)));
    this.scrollTop = clamped;
    this._targetScrollTop = clamped;
    if (syncWidgets) {
      this.syncDependents();
    }
    this.requestRender();
  }

  resetScroll() {
    if (this._scrollAnimRaf) {
      cancelAnimationFrame(this._scrollAnimRaf);
      this._scrollAnimRaf = null;
    }
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this._targetScrollTop = 0;
    this.syncDependents();
    this.requestRender();
  }

  syncDependents() {
    this.updateScrollbar();
  }

  syncSketchWidgets() {
    if (!this.app || !this.app.sketchManager || !this.engine.ready) return;
    const anchors = this.engine.collectSketchAnchors();
    this.app.sketchManager.syncAnchors(anchors, PADDING_TOP);
    this.app.sketchManager.syncViewport(this.scrollTop, this.scrollLeft, this.clientHeight, PADDING_TOP);
  }

  loadText(text, foldedHeaders = null) {
    this.engine.loadDocument(text || '');
    this.engine.setViewportMetrics(this.getUsableWidth(), this.charWidth, this.lineHeight);
    if (Array.isArray(foldedHeaders) && foldedHeaders.length > 0) {
      this.engine.setFoldedHeaders(foldedHeaders);
    }
    this.selAnchor = 0;
    this.selFocus = 0;
    this.preferredX = null;
    this.resetScroll();
    this.syncSketchWidgets();
    this.requestRender();
  }

  getText() {
    return this.engine.exportDocument();
  }

  getSelectionRange() {
    return {
      start: Math.min(this.selAnchor, this.selFocus),
      end: Math.max(this.selAnchor, this.selFocus),
      anchor: this.selAnchor,
      focus: this.selFocus,
    };
  }

  setSelection(anchor, focus = anchor, ensureVisible = false) {
    const maxLen = this.engine.getStats(false).totalUtf16;
    this.selAnchor = Math.max(0, Math.min(maxLen, anchor | 0));
    this.selFocus = Math.max(0, Math.min(maxLen, focus | 0));
    this.resetCaretBlink();
    if (ensureVisible) {
      this.scrollCaretIntoView();
    }
    this.positionInputProxy();
    this.requestRender();
  }

  scrollCaretIntoView() {
    if (!this.engine.ready) return;
    const xy = this.engine.utf16ToXy(this.selFocus);
    const docY = PADDING_TOP + xy.y;
    const margin = Math.max(24, this.lineHeight);
    if (docY < this.scrollTop + PADDING_TOP) {
      this.setScrollTop(Math.max(0, docY - PADDING_TOP));
    } else if (docY + this.lineHeight + margin > this.scrollTop + this.clientHeight) {
      this.setScrollTop(docY + this.lineHeight + margin - this.clientHeight);
    }
  }

  scrollToLine(lineIdx, center = true) {
    if (!this.engine.ready) return;
    this.engine.unfoldLineIfHidden(lineIdx);
    const y = this.engine.lineToY(lineIdx);
    const target = center ? Math.max(0, PADDING_TOP + y - this.clientHeight * 0.42) : Math.max(0, PADDING_TOP + y - 24);
    this.setScrollTop(target);
    this.syncSketchWidgets();
    this.requestRender();
  }

  focus() {
    if (!this.inputProxy) return;
    try {
      this.inputProxy.focus({ preventScroll: true });
    } catch (_) {
      this.inputProxy.focus();
    }
    this.isFocused = true;
    this.resetCaretBlink();
    this.positionInputProxy();
    this.requestRender();
  }

  positionInputProxy() {
    if (!this.inputProxy || !this.engine.ready) return;
    const xy = this.engine.utf16ToXy(this.selFocus);
    const left = Math.max(TEXT_X_ORIGIN, Math.min(this.clientWidth - 10, TEXT_X_ORIGIN + xy.x));
    const top = Math.max(0, Math.min(this.clientHeight - this.lineHeight, PADDING_TOP + xy.y - this.scrollTop));
    this.inputProxy.style.left = `${left}px`;
    this.inputProxy.style.top = `${top}px`;
    this.inputProxy.style.height = `${this.lineHeight}px`;
  }

  startCaretBlink() {
    if (this.caretBlinkInterval) clearInterval(this.caretBlinkInterval);
    this.caretBlinkInterval = setInterval(() => {
      if (!this.isFocused || this.app.viewMode !== 'editor') return;
      this.caretVisible = !this.caretVisible;
      this.requestRender();
    }, 530);
  }

  resetCaretBlink() {
    this.caretVisible = true;
  }

  applyEdit(startU16, endU16, insertText, nextFocus = null, recordUndo = true) {
    const beforeS = this.selAnchor;
    const beforeE = this.selFocus;
    const afterPos = nextFocus !== null ? nextFocus : Math.min(startU16, endU16) + (insertText ? insertText.length : 0);

    // Ensure target line isn't trapped inside a collapsed fold
    const { line } = this.engine.utf16ToLineCol(Math.min(startU16, endU16));
    this.engine.unfoldLineIfHidden(line);

    this.engine.applyEdit(
      Math.min(startU16, endU16),
      Math.max(startU16, endU16),
      insertText,
      beforeS,
      beforeE,
      afterPos,
      afterPos,
      recordUndo
    );

    this.selAnchor = afterPos;
    this.selFocus = afterPos;
    this.preferredX = null;
    this.clampScroll();
    this.scrollCaretIntoView();
    this.syncSketchWidgets();
    this.syncDependents();
    this.positionInputProxy();
    this.resetCaretBlink();
    this.requestRender();

    if (typeof this.onChange === 'function') {
      this.onChange();
    }
  }

  undo() {
    const res = this.engine.undo();
    if (!res) return false;
    this.selAnchor = res.start;
    this.selFocus = res.end;
    this.preferredX = null;
    this.clampScroll();
    this.scrollCaretIntoView();
    this.syncSketchWidgets();
    this.syncDependents();
    this.positionInputProxy();
    this.resetCaretBlink();
    this.requestRender();
    if (typeof this.onChange === 'function') this.onChange(true);
    return true;
  }

  redo() {
    const res = this.engine.redo();
    if (!res) return false;
    this.selAnchor = res.start;
    this.selFocus = res.end;
    this.preferredX = null;
    this.clampScroll();
    this.scrollCaretIntoView();
    this.syncSketchWidgets();
    this.syncDependents();
    this.positionInputProxy();
    this.resetCaretBlink();
    this.requestRender();
    if (typeof this.onChange === 'function') this.onChange(true);
    return true;
  }

  clientPointToCanvas(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  getUtf16AtClientPoint(clientX, clientY) {
    if (!this.engine.ready) return 0;
    const pt = this.clientPointToCanvas({ clientX, clientY });
    const relX = Math.max(0, pt.x - TEXT_X_ORIGIN + this.scrollLeft);
    const docY = Math.max(0, pt.y - PADDING_TOP + this.scrollTop);
    return this.engine.xyToUtf16(relX, docY);
  }

  findSwatchAt(x, y) {
    for (let i = 0; i < this.visibleSwatches.length; i++) {
      const sw = this.visibleSwatches[i];
      if (x >= sw.x - 3 && x <= sw.x + sw.w + 3 && y >= sw.y - 3 && y <= sw.y + sw.h + 3) {
        return sw;
      }
    }
    return null;
  }

  findGutterRowAt(y) {
    const docY = Math.max(0, y - PADDING_TOP + this.scrollTop);
    const vp = this.engine.prepareViewport(this.scrollTop - PADDING_TOP, this.clientHeight + PADDING_TOP, 8);
    for (let i = 0; i < vp.rowCount; i++) {
      const o = vp.rowsBase + i * 12;
      const topY = vp.i32[o + 3];
      const rowH = vp.i32[o + 4];
      if (docY >= topY && docY < topY + rowH) {
        return {
          docLine: vp.u32[o],
          flags: vp.u32[o + 5],
          lineTopY: topY,
        };
      }
    }
    return null;
  }

  bindEvents() {
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.wrapper);
    }

    this.inputProxy.addEventListener('focus', () => {
      this.isFocused = true;
      this.resetCaretBlink();
      this.requestRender();
    });

    this.inputProxy.addEventListener('blur', () => {
      this.isFocused = false;
      this.requestRender();
    });

    // Pointer hover cursor for swatches / gutter folds / text
    this.canvas.addEventListener('mousemove', (e) => {
      const pt = this.clientPointToCanvas(e);
      const sw = this.findSwatchAt(pt.x, pt.y);
      const hoverChanged =
        (this.hoveredSwatch?.docLine !== sw?.docLine) ||
        (this.hoveredSwatch?.colU16 !== sw?.colU16);
      this.hoveredSwatch = sw;
      if (hoverChanged) {
        this.requestRender();
      }
      if (sw) {
        this.canvas.style.cursor = 'pointer';
      } else if (pt.x < GUTTER_WIDTH) {
        const row = this.findGutterRowAt(pt.y);
        const isFoldable = row && (row.flags & (1 << 4)) !== 0;
        this.canvas.style.cursor = isFoldable ? 'pointer' : 'default';
      } else {
        this.canvas.style.cursor = 'text';
      }
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      if (this.app.sketchManager) this.app.sketchManager.bakeAll();

      const pt = this.clientPointToCanvas(e);

      // 1. Check inline color swatch click
      const sw = this.findSwatchAt(pt.x, pt.y);
      if (sw) {
        const rect = this.canvas.getBoundingClientRect();
        const anchorRect = {
          left: rect.left + sw.x,
          right: rect.left + sw.x + sw.w,
          top: rect.top + sw.y,
          bottom: rect.top + sw.y + sw.h,
          width: sw.w,
          height: sw.h,
        };
        this.app.openColorPickerForMacro(sw.docLine, anchorRect, sw.hex, sw.colU16);
        return;
      }

      // 2. Check gutter click (fold toggle or select line)
      if (pt.x < GUTTER_WIDTH) {
        const row = this.findGutterRowAt(pt.y);
        if (row && (row.flags & (1 << 4)) !== 0) {
          this.engine.toggleFold(row.docLine);
          this.clampScroll();
          this.syncSketchWidgets();
          this.syncDependents();
          this.requestRender();
          if (typeof this.app.persistFoldMetadataOnly === 'function') {
            this.app.persistFoldMetadataOnly();
          }
          return;
        }
      }

      // 3. Text click / double / triple / shift-select
      this.focus();
      if (!e.shiftKey && this.selAnchor === this.selFocus) {
        this.expandColorMacroAroundCursor(this.selFocus);
      }
      const relX = Math.max(0, pt.x - TEXT_X_ORIGIN + this.scrollLeft);
      const docY = Math.max(0, pt.y - PADDING_TOP + this.scrollTop);
      const pos = this.engine.xyToUtf16(relX, docY);

      if (e.detail === 2) {
        const word = this.engine.selectWordAt(pos);
        this.setSelection(word.start, word.end);
        this.preferredX = null;
        return;
      }
      if (e.detail >= 3) {
        const lineRange = this.engine.selectLineAt(pos);
        this.setSelection(lineRange.start, lineRange.end);
        this.preferredX = null;
        return;
      }

      if (e.shiftKey) {
        this.setSelection(this.selAnchor, pos);
      } else {
        this.setSelection(pos, pos);
      }
      this.preferredX = null;
      this.isDraggingSelection = true;
      this._lastMouseEvent = e;

      const onMove = (me) => {
        if (!this.isDraggingSelection) return;
        this._lastMouseEvent = me;
        this.updateDragSelection(me);
      };

      const onUp = () => {
        this.isDraggingSelection = false;
        if (this._dragAutoScrollRaf) {
          cancelAnimationFrame(this._dragAutoScrollRaf);
          this._dragAutoScrollRaf = null;
        }
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);

      const autoScrollTick = () => {
        if (!this.isDraggingSelection || !this._lastMouseEvent) return;
        const mpt = this.clientPointToCanvas(this._lastMouseEvent);
        let scrolled = false;
        if (mpt.y < 16) {
          this.setScrollTop(this.scrollTop - Math.max(8, (16 - mpt.y) * 0.6));
          scrolled = true;
        } else if (mpt.y > this.clientHeight - 16) {
          this.setScrollTop(this.scrollTop + Math.max(8, (mpt.y - (this.clientHeight - 16)) * 0.6));
          scrolled = true;
        }
        if (scrolled) this.updateDragSelection(this._lastMouseEvent);
        this._dragAutoScrollRaf = requestAnimationFrame(autoScrollTick);
      };
      this._dragAutoScrollRaf = requestAnimationFrame(autoScrollTick);
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      if (e.shiftKey) return; // Allow Shift+Right-Click native browser menu fallback
      e.preventDefault();
      e.stopPropagation();
      if (this.app.sketchManager) this.app.sketchManager.bakeAll();
      this.focus();

      const clickPos = this.getUtf16AtClientPoint(e.clientX, e.clientY);
      const sel = this.getSelectionRange();
      const hasSel = sel.end > sel.start;
      if (!hasSel || clickPos < sel.start || clickPos > sel.end) {
        this.setSelection(clickPos, clickPos);
        this.preferredX = null;
      }

      if (typeof this.app.openEditorContextMenu === 'function') {
        this.app.openEditorContextMenu(e, clickPos);
      }
    });

    // Unified smooth scrolling for BOTH text and embedded sketch blocks
    this.wrapper.addEventListener(
      'wheel',
      (e) => {
        if (this.app.viewMode !== 'editor' || this._isScrollbarDragging) return;
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= this.lineHeight;
        else if (e.deltaMode === 2) dy *= this.clientHeight || 400;

        if (!this._scrollAnimRaf) {
          this._targetScrollTop = this.scrollTop;
        }
        this._targetScrollTop = Math.max(0, Math.min(this.getMaxScrollTop(), this._targetScrollTop + dy));

        const step = () => {
          const diff = this._targetScrollTop - this.scrollTop;
          if (Math.abs(diff) <= 1) {
            this.scrollTop = this._targetScrollTop;
            this._scrollAnimRaf = null;
            this.syncDependents();
            this.positionInputProxy();
            if (this._renderRaf) {
              cancelAnimationFrame(this._renderRaf);
              this._renderRaf = null;
            }
            this.renderFrame();
            return;
          }
          this.scrollTop = Math.round(this.scrollTop + diff * 0.42);
          this.syncDependents();
          this.positionInputProxy();
          if (this._renderRaf) {
            cancelAnimationFrame(this._renderRaf);
            this._renderRaf = null;
          }
          this.renderFrame();
          this._scrollAnimRaf = requestAnimationFrame(step);
        };

        if (!this._scrollAnimRaf) {
          this._scrollAnimRaf = requestAnimationFrame(step);
        }
        e.preventDefault();
      },
      { passive: false }
    );

    // Keyboard & Input handling on hidden proxy
    this.inputProxy.addEventListener('compositionstart', () => {
      this.isComposing = true;
      const { start, end } = this.getSelectionRange();
      this.compStart = start;
      if (end > start) {
        this.applyEdit(start, end, '', start, false);
      }
      this.compLen = 0;
    });

    this.inputProxy.addEventListener('compositionupdate', (e) => {
      if (!this.isComposing) return;
      const data = e.data || '';
      const prevEnd = this.compStart + this.compLen;
      this.applyEdit(this.compStart, prevEnd, data, this.compStart + data.length, false);
      this.compLen = data.length;
    });

    this.inputProxy.addEventListener('compositionend', (e) => {
      if (!this.isComposing) return;
      const data = e.data || this.inputProxy.value || '';
      const prevEnd = this.compStart + this.compLen;
      this.isComposing = false;
      this.inputProxy.value = '';
      this.applyEdit(this.compStart, prevEnd, data, this.compStart + data.length, true);
      this.compLen = 0;
    });

    this.inputProxy.addEventListener('input', (e) => {
      if (this.isComposing || (e && e.isComposing)) return;
      const val = this.inputProxy.value;
      if (!val) return;
      this.inputProxy.value = '';
      const { start, end } = this.getSelectionRange();
      const afterCursor = start + val.length;
      this.applyEdit(start, end, val, afterCursor, true);
      if (!this.maybeAutoInsertColorSlot(afterCursor, val)) {
        this.maybeExpandColorMacro(afterCursor, val);
      }
      this.maybeFinalizeUntaggedSketch(this.selFocus);
    });

    this.inputProxy.addEventListener('copy', (e) => {
      const { start, end } = this.getSelectionRange();
      if (end <= start) return;
      e.preventDefault();
      const text = this.engine.sliceUtf16(start, end);
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', text);
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
    });

    this.inputProxy.addEventListener('cut', (e) => {
      const { start, end } = this.getSelectionRange();
      if (end <= start) return;
      e.preventDefault();
      const text = this.engine.sliceUtf16(start, end);
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', text);
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      this.engine.sealUndo();
      this.applyEdit(start, end, '', start, true);
    });

    this.inputProxy.addEventListener('paste', (e) => {
      const dt = e.clipboardData || window.clipboardData;
      if (!dt) return;
      const items = dt.items;
      if (items) {
        for (const item of items) {
          if (item.type && item.type.indexOf('image') !== -1) {
            e.preventDefault();
            const blob = item.getAsFile();
            if (blob && typeof this.app.handlePastedImageBlob === 'function') {
              this.app.handlePastedImageBlob(blob);
            }
            return;
          }
        }
      }
      const txt = dt.getData('text/plain');
      if (txt !== undefined && txt !== null) {
        e.preventDefault();
        this.inputProxy.value = '';
        if (txt.length === 0) return;
        const { start, end } = this.getSelectionRange();
        const normalizedTxt = this.normalizePastedColorTags(txt, start);
        this.engine.sealUndo();
        this.applyEdit(start, end, normalizedTxt, start + normalizedTxt.length, true);
        this.assignMissingSketchIdsInDoc();
      }
    });

    this.inputProxy.addEventListener('keydown', (e) => this.handleKeyDown(e));
  }

  updateDragSelection(e) {
    const pt = this.clientPointToCanvas(e);
    const relX = Math.max(0, pt.x - TEXT_X_ORIGIN + this.scrollLeft);
    const docY = Math.max(0, pt.y - PADDING_TOP + this.scrollTop);
    const pos = this.engine.xyToUtf16(relX, docY);
    this.setSelection(this.selAnchor, pos);
  }

  isLineCodeBody(lineIdx) {
    if (!this.engine.ready) return false;
    const y = this.engine.lineToY(lineIdx);
    const vp = this.engine.prepareViewport(Math.max(0, y - 2), this.lineHeight + 4, 0);
    for (let i = 0; i < vp.rowCount; i++) {
      const o = vp.rowsBase + i * 12;
      if (vp.u32[o] === lineIdx) {
        return (vp.u32[o + 5] & ((1 << 6) | (1 << 8))) !== 0;
      }
    }
    return false;
  }

  normalizePastedColorTags(txt, startU16) {
    if (!txt || !/color\s*=/i.test(txt)) return txt;
    const { line } = this.engine.utf16ToLineCol(startU16);
    if (this.isLineCodeBody(line)) return txt;
    const preserved = [];
    let masked = txt.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (m) => {
      const token = `\x00CBLK${preserved.length}\x00`;
      preserved.push(m);
      return token;
    });
    masked = masked.replace(
      /(\[|<)color\s*=\s*(?:([□■])\s*)?([a-zA-Z]+)\s*(\]|>)/gi,
      (full, openChar, _box, name) => {
        const hex = resolveThemeColorToken(name);
        if (!hex) return full;
        const closeChar = openChar === '<' ? '>' : ']';
        return `${openChar}color=${SWATCH_SLOT_CHAR} ${hex}${closeChar}`;
      }
    );
    for (let i = 0; i < preserved.length; i++) {
      masked = masked.split(`\x00CBLK${i}\x00`).join(preserved[i]);
    }
    return masked;
  }

  maybeAutoInsertColorSlot(cursorPos, typedVal) {
    if (typedVal !== '=') return false;
    const { line, col } = this.engine.utf16ToLineCol(cursorPos);
    if (this.isLineCodeBody(line)) return false;
    const lineText = this.engine.getLineText(line);
    const before = lineText.slice(0, col);
    const match = before.match(/(\[|<)color=$/i);
    if (!match) return false;

    const closeCh = match[1] === '<' ? '>' : ']';
    const after = lineText.slice(col);
    // Avoid duplicating if already contains a swatch char or #hex
    if (/^\s*(?:[□■]|#)/.test(after)) return false;

    const lineStart = this.engine.lineColToUtf16(line, 0);
    const atU16 = lineStart + col;
    if (after.startsWith(closeCh)) {
      const insertText = `${SWATCH_SLOT_CHAR} `;
      this.applyEdit(atU16, atU16, insertText, atU16 + insertText.length, true);
    } else {
      const insertText = `${SWATCH_SLOT_CHAR} ${closeCh}`;
      // Place caret right before the closing bracket so user can type a name (red/yellow) or pick a color
      this.applyEdit(atU16, atU16, insertText, atU16 + 2, true);
    }
    return true;
  }

  expandColorMacroAroundCursor(cursorPos) {
    if (!this.engine.ready) return false;
    const { line, col } = this.engine.utf16ToLineCol(cursorPos);
    if (this.isLineCodeBody(line)) return false;
    const lineText = this.engine.getLineText(line);
    if (!lineText) return false;

    const tagRe = /(\[|<)color\s*=\s*(?:([□■])\s*)?([a-zA-Z]+)\s*(\]|>)/gi;
    let m;
    let chosen = null;
    while ((m = tagRe.exec(lineText)) !== null) {
      const mStart = m.index;
      const mEnd = m.index + m[0].length;
      if (col >= mStart && col <= mEnd) {
        chosen = m;
        break;
      }
    }
    if (!chosen) return false;

    const resolvedHex = resolveThemeColorToken(chosen[3]);
    if (!resolvedHex) return false;

    const beforeTag = lineText.slice(0, chosen.index);
    const afterTag = lineText.slice(chosen.index + chosen[0].length);
    if (((beforeTag.match(/`/g) || []).length % 2 === 1) && afterTag.includes('`')) {
      return false;
    }

    const openChar = chosen[1];
    const closeChar = openChar === '<' ? '>' : ']';
    const replacement = `${openChar}color=${SWATCH_SLOT_CHAR} ${resolvedHex}${closeChar}`;
    if (chosen[0] === replacement) return false;

    const lineStart = this.engine.lineColToUtf16(line, 0);
    const startU16 = lineStart + chosen.index;
    const endU16 = startU16 + chosen[0].length;
    this.applyEdit(startU16, endU16, replacement, startU16 + replacement.length, true);
    return true;
  }

  maybeExpandColorMacro(cursorPos, typedVal) {
    if (!typedVal || (typedVal !== ']' && typedVal !== '>')) return false;
    return this.expandColorMacroAroundCursor(cursorPos);
  }

  tryTabSpellCompleteAtCursor(cursorPos) {
    if (!this.engine.ready || cursorPos <= 0) return false;
    const { line, col } = this.engine.utf16ToLineCol(cursorPos);
    if (col <= 0 || this.isLineCodeBody(line)) return false;

    const lineText = this.engine.getLineText(line);
    if (!lineText || lineText.trim().length === 0) return false;

    // Must be directly attached to a word character with no spacebar behind cursor
    const prevChar = lineText[col - 1];
    if (!prevChar || !/[a-zA-Z'\u2019]/.test(prevChar)) return false;

    // Skip inside inline `code`
    const beforeCursor = lineText.slice(0, col);
    if (((beforeCursor.match(/`/g) || []).length % 2) === 1) return false;

    const wordInfo = this.engine.extractAlphaWordAt(cursorPos);
    const word = wordInfo && wordInfo.word;
    if (!word || word.length < 2) return false;

    // Prose-only guard (match Rust/Context Menu rules: skip ALL_CAPS & camelCase)
    if (!/^[a-zA-Z][a-zA-Z'\u2019-]*$/.test(word)) return false;
    const isAllUpper = word.length > 1 && word === word.toUpperCase() && /[A-Z]/.test(word);
    if (isAllUpper || /[a-z][A-Z]/.test(word)) return false;

    const lineStart = this.engine.lineColToUtf16(line, 0);
    const localStart = wordInfo.start - lineStart;
    const localEnd = wordInfo.end - lineStart;
    if (localStart > 0) {
      const charBeforeWord = lineText[localStart - 1];
      if (charBeforeWord === '.' || charBeforeWord === '/' || charBeforeWord === '=' || charBeforeWord === '[') {
        return false;
      }
    }
    if (localEnd < lineText.length) {
      const charAfterWord = lineText[localEnd];
      if (charAfterWord === '(' || charAfterWord === '=' || charAfterWord === ':') {
        return false;
      }
    }

    // Only accept Tab replacement when word is misspelled or incomplete ("yet to come")
    if (this.engine.checkWord(word)) return false;

    const best = this.engine.tabCompleteWord(word);
    if (!best || best === word) return false;

    this.engine.sealUndo();
    this.applyEdit(wordInfo.start, wordInfo.end, best, wordInfo.start + best.length, true);
    this.engine.sealUndo();
    return true;
  }

  maybeFinalizeUntaggedSketch(cursorPos) {
    const { line } = this.engine.utf16ToLineCol(cursorPos);
    const lineText = this.engine.getLineText(line);
    const m = lineText.match(/\[sketch(?:\s+(\d+))?(?:\s+(\d+))?\]/i);
    if (m) {
      const w = m[1] ? Math.max(100, Math.min(1600, parseInt(m[1], 10))) : 300;
      const h = m[2] ? Math.max(80, Math.min(2000, parseInt(m[2], 10))) : w;
      const newId = 'sk-' + Math.random().toString(36).substring(2, 8);
      const replacement = `[sketch:${newId} ${w} ${h}]`;
      const lineStart = this.engine.lineColToUtf16(line, 0);
      const matchStart = lineStart + m.index;
      const matchEnd = matchStart + m[0].length;
      this.applyEdit(matchStart, matchEnd, replacement, matchStart + replacement.length, false);
    }
  }

  assignMissingSketchIdsInDoc() {
    const anchors = this.engine.collectSketchAnchors();
    for (let i = anchors.length - 1; i >= 0; i--) {
      const a = anchors[i];
      const m = a.text.match(/\[sketch(?:\s+(\d+))?(?:\s+(\d+))?\]/i);
      if (m) {
        const w = m[1] ? Math.max(100, Math.min(1600, parseInt(m[1], 10))) : 300;
        const h = m[2] ? Math.max(80, Math.min(2000, parseInt(m[2], 10))) : w;
        const newId = 'sk-' + Math.random().toString(36).substring(2, 8);
        const rep = `[sketch:${newId} ${w} ${h}]`;
        const s = this.engine.lineColToUtf16(a.docLine, m.index);
        this.applyEdit(s, s + m[0].length, rep, null, false);
      }
    }
  }

  handleKeyDown(e) {
    if (this.isComposing) return;
    const isCtrl = e.ctrlKey || e.metaKey;
    const keyLower = (e.key || '').toLowerCase();

    // If typing ']' / '>' right before an auto-closed bracket inside [color=...], overtype & expand color macro
    if (!isCtrl && !e.altKey && (e.key === ']' || e.key === '>')) {
      const { start, end } = this.getSelectionRange();
      if (start === end) {
        const nextCh = this.engine.sliceUtf16(end, end + 1);
        if (nextCh === e.key) {
          const { line, col } = this.engine.utf16ToLineCol(start);
          const lineText = this.engine.getLineText(line);
          const prefix = lineText.slice(0, col);
          if (/(?:\[|<)color\s*=[^\n]*$/i.test(prefix)) {
            e.preventDefault();
            const movedPos = end + 1;
            this.setSelection(movedPos, movedPos, true);
            this.maybeExpandColorMacro(movedPos, e.key);
            return;
          }
        }
      }
    }

    // Let global app shortcuts bubble cleanly unless handled specifically
    if (isCtrl && (keyLower === 'f' || keyLower === 'p' || keyLower === 'k' || e.key === '[' || e.key === ']')) {
      return;
    }
    if (e.key === 'F3' || e.key === 'Escape') {
      return;
    }

    // Fold shortcuts
    if (isCtrl && e.shiftKey && keyLower === 'u') {
      e.preventDefault();
      this.app.unfoldAllHeadings();
      return;
    }
    if (isCtrl && e.shiftKey && keyLower === 'f') {
      e.preventDefault();
      this.app.foldAllHeadings();
      return;
    }

    // Undo / Redo (routed cleanly; global document listener handles active sketch widgets first)
    if (isCtrl && keyLower === 'z') {
      e.preventDefault();
      e.stopPropagation();
      if (this.app.sketchManager && this.app.sketchManager.activeWidget && !this.app.sketchManager.activeWidget.isBaked) {
        if (e.shiftKey) this.app.sketchManager.activeWidget.redo();
        else this.app.sketchManager.activeWidget.undo();
        return;
      }
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (isCtrl && keyLower === 'y') {
      e.preventDefault();
      e.stopPropagation();
      if (this.app.sketchManager && this.app.sketchManager.activeWidget && !this.app.sketchManager.activeWidget.isBaked) {
        this.app.sketchManager.activeWidget.redo();
        return;
      }
      this.redo();
      return;
    }

    // Select All
    if (isCtrl && keyLower === 'a') {
      e.preventDefault();
      const total = this.engine.getStats(false).totalUtf16;
      this.setSelection(0, total, false);
      return;
    }

    const { start, end } = this.getSelectionRange();
    const hasSel = end > start;

    // Enter
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!hasSel) {
        this.expandColorMacroAroundCursor(start);
      }
      const cur = this.getSelectionRange();
      this.engine.sealUndo();
      this.applyEdit(cur.start, cur.end, '\n', cur.start + 1, true);
      return;
    }

    // Tab / Shift+Tab
    if (e.key === 'Tab') {
      e.preventDefault();
      if (!e.shiftKey && !hasSel) {
        if (this.expandColorMacroAroundCursor(start)) {
          return;
        }
        if (this.tryTabSpellCompleteAtCursor(start)) {
          return;
        }
      }
      const cur = this.getSelectionRange();
      this.engine.sealUndo();
      if (e.shiftKey) {
        const { line, col } = this.engine.utf16ToLineCol(cur.start);
        const lineText = this.engine.getLineText(line);
        let remove = 0;
        if (lineText.startsWith('  ')) remove = 2;
        else if (lineText.startsWith(' ') || lineText.startsWith('\t')) remove = 1;
        if (remove > 0) {
          const ls = this.engine.lineColToUtf16(line, 0);
          this.applyEdit(ls, ls + remove, '', ls + Math.max(0, col - remove), true);
        }
      } else {
        this.applyEdit(cur.start, cur.end, '  ', cur.start + 2, true);
      }
      return;
    }

    // Backspace
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (hasSel) {
        this.applyEdit(start, end, '', start, true);
      } else if (start > 0) {
        if (isCtrl) {
          const prevWord = this.engine.wordBoundary(start, false);
          this.engine.sealUndo();
          this.applyEdit(prevWord, start, '', prevWord, true);
        } else {
          // Handle surrogate pair cleanly if deleting an emoji
          const chunk = this.engine.sliceUtf16(Math.max(0, start - 2), start);
          const step =
            chunk.length === 2 &&
            chunk.charCodeAt(0) >= 0xd800 &&
            chunk.charCodeAt(0) <= 0xdbff &&
            chunk.charCodeAt(1) >= 0xdc00 &&
            chunk.charCodeAt(1) <= 0xdfff
              ? 2
              : 1;
          this.applyEdit(start - step, start, '', start - step, true);
        }
      }
      return;
    }

    // Delete
    if (e.key === 'Delete') {
      e.preventDefault();
      const total = this.engine.getStats(false).totalUtf16;
      if (hasSel) {
        this.applyEdit(start, end, '', start, true);
      } else if (end < total) {
        if (isCtrl) {
          const nextWord = this.engine.wordBoundary(end, true);
          this.engine.sealUndo();
          this.applyEdit(end, nextWord, '', end, true);
        } else {
          const chunk = this.engine.sliceUtf16(end, Math.min(total, end + 2));
          const step =
            chunk.length >= 2 &&
            chunk.charCodeAt(0) >= 0xd800 &&
            chunk.charCodeAt(0) <= 0xdbff &&
            chunk.charCodeAt(1) >= 0xdc00 &&
            chunk.charCodeAt(1) <= 0xdfff
              ? 2
              : 1;
          this.applyEdit(end, end + step, '', end, true);
        }
      }
      return;
    }

    // Navigation keys
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.preferredX = null;
      if (!e.shiftKey && hasSel) {
        this.setSelection(start, start, true);
        return;
      }
      let nextPos = this.selFocus;
      if (isCtrl) {
        nextPos = this.engine.wordBoundary(this.selFocus, false);
      } else if (this.selFocus > 0) {
        const chunk = this.engine.sliceUtf16(Math.max(0, this.selFocus - 2), this.selFocus);
        const step =
          chunk.length === 2 && chunk.charCodeAt(1) >= 0xdc00 && chunk.charCodeAt(1) <= 0xdfff && chunk.charCodeAt(0) >= 0xd800
            ? 2
            : 1;
        nextPos = this.selFocus - step;
      }
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, true);
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.preferredX = null;
      if (!e.shiftKey && hasSel) {
        this.setSelection(end, end, true);
        return;
      }
      if (!e.shiftKey && !isCtrl) {
        const nextCh = this.engine.sliceUtf16(this.selFocus, this.selFocus + 1);
        if ((nextCh === ']' || nextCh === '>') && this.expandColorMacroAroundCursor(this.selFocus)) {
          return;
        }
      }
      const total = this.engine.getStats(false).totalUtf16;
      let nextPos = this.selFocus;
      if (isCtrl) {
        nextPos = this.engine.wordBoundary(this.selFocus, true);
      } else if (this.selFocus < total) {
        const chunk = this.engine.sliceUtf16(this.selFocus, Math.min(total, this.selFocus + 2));
        const step =
          chunk.length >= 2 && chunk.charCodeAt(0) >= 0xd800 && chunk.charCodeAt(0) <= 0xdbff
            ? 2
            : 1;
        nextPos = this.selFocus + step;
      }
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, true);
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (!e.shiftKey && !hasSel) {
        this.expandColorMacroAroundCursor(this.selFocus);
      }
      const down = e.key === 'ArrowDown';
      if (this.preferredX === null) {
        this.preferredX = this.engine.utf16ToXy(this.selFocus).x;
      }
      const nextPos = this.engine.moveVertical(this.selFocus, down, this.preferredX);
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, true);
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      this.preferredX = null;
      const nextPos = isCtrl
        ? 0
        : this.engine.lineColToUtf16(this.engine.utf16ToLineCol(this.selFocus).line, 0);
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, true);
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      this.preferredX = null;
      if (!e.shiftKey && !hasSel) {
        this.expandColorMacroAroundCursor(this.selFocus);
      }
      const stats = this.engine.getStats(false);
      let nextPos;
      if (isCtrl) {
        nextPos = stats.totalUtf16;
      } else {
        const { line } = this.engine.utf16ToLineCol(this.selFocus);
        const lineText = this.engine.getLineText(line);
        nextPos = this.engine.lineColToUtf16(line, lineText.length);
      }
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, true);
      return;
    }

    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const delta = (e.key === 'PageDown' ? 1 : -1) * Math.max(this.lineHeight * 3, this.clientHeight - this.lineHeight * 2);
      const xy = this.engine.utf16ToXy(this.selFocus);
      const targetDocY = Math.max(0, xy.y + delta);
      const targetX = this.preferredX !== null ? this.preferredX : xy.x;
      const nextPos = this.engine.xyToUtf16(targetX, targetDocY);
      this.setScrollTop(this.scrollTop + delta);
      this.setSelection(e.shiftKey ? this.selAnchor : nextPos, nextPos, false);
    }
  }

  bindScrollbar() {
    if (!this.scrollbarThumb || !this.scrollbarTrack) return;
    let isDragging = false;
    let startY = 0;
    let startScrollTop = 0;

    const onMove = (e) => {
      if (!isDragging) return;
      const scrollH = this.getScrollHeight();
      const maxScroll = Math.max(0, scrollH - this.clientHeight);
      if (maxScroll <= 0) return;
      const trackH = this.scrollbarTrack.clientHeight || this.clientHeight;
      const thumbH = Math.max(24, Math.round((this.clientHeight / scrollH) * trackH));
      const avail = Math.max(1, trackH - thumbH);
      const dy = e.clientY - startY;
      this.setScrollTop(startScrollTop + (dy / avail) * maxScroll);
    };

    const onUp = () => {
      if (!isDragging) return;
      isDragging = false;
      this._isScrollbarDragging = false;
      this.scrollbarThumb.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    this.scrollbarThumb.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isDragging = true;
      this._isScrollbarDragging = true;
      startY = e.clientY;
      startScrollTop = this.scrollTop;
      this.scrollbarThumb.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    this.scrollbarTrack.addEventListener('pointerdown', (e) => {
      if (e.target === this.scrollbarThumb) return;
      const rect = this.scrollbarTrack.getBoundingClientRect();
      const clickY = e.clientY - rect.top;
      const scrollH = this.getScrollHeight();
      const maxScroll = Math.max(0, scrollH - this.clientHeight);
      if (maxScroll <= 0) return;
      const trackH = rect.height;
      const thumbH = Math.max(24, Math.round((this.clientHeight / scrollH) * trackH));
      const avail = Math.max(1, trackH - thumbH);
      const thumbTop = Math.max(0, Math.min(avail, clickY - thumbH / 2));
      this.setScrollTop((thumbTop / avail) * maxScroll);
    });
  }

  updateScrollbar() {
    if (!this.scrollbarThumb || !this.scrollbarTrack) return;
    const scrollH = this.getScrollHeight();
    const clientH = this.clientHeight;
    if (scrollH <= clientH + 1 || clientH <= 0) {
      this.scrollbarThumb.style.display = 'none';
      return;
    }
    this.scrollbarThumb.style.display = 'block';
    const trackH = this.scrollbarTrack.clientHeight || clientH;
    const thumbH = Math.max(24, Math.round((clientH / scrollH) * trackH));
    const avail = Math.max(1, trackH - thumbH);
    const maxScroll = Math.max(1, scrollH - clientH);
    const top = Math.round((this.scrollTop / maxScroll) * avail);
    this.scrollbarThumb.style.height = `${thumbH}px`;
    this.scrollbarThumb.style.transform = `translateY(${top}px)`;
  }

  requestRender() {
    if (this._renderRaf) return;
    this._renderRaf = requestAnimationFrame(() => {
      this._renderRaf = null;
      this.renderFrame();
    });
  }

  measureTextVisualX(segmentStr, u16OffsetInSeg) {
    const sub = segmentStr.slice(0, u16OffsetInSeg);
    if (!sub) return 0;
    const expanded = expandTabsForDraw(sub);
    // Pure ASCII monospace fast-path (exact multiples of charWidth, 0 Skia measureText calls)
    let ascii = true;
    for (let i = 0; i < expanded.length; i++) {
      if (expanded.charCodeAt(i) > 126) {
        ascii = false;
        break;
      }
    }
    if (ascii) {
      return expanded.length * this.charWidth;
    }
    return this.ctx.measureText(expanded).width;
  }

  renderFrame() {
    if (!this.ctx || !this.engine.ready) return;
    if (this.app.viewMode !== 'editor') return;

    const ctx = this.ctx;
    const theme = this.getTheme();
    const w = this.clientWidth;
    const h = this.clientHeight;
    const lh = this.lineHeight;
    const dpr = this.dpr;
    const highlightsOn = this.app.showEditorHighlights !== false;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background fill
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);

    // 2. Prepare visible rows + viewport-only spelling errors from Rust WASM
    const vp = this.engine.prepareViewport(Math.max(0, this.scrollTop - PADDING_TOP), h + PADDING_TOP, 4);
    const spellEnabled = this.app.showSpellcheck !== false;
    const spellErrors = spellEnabled ? this.engine.checkViewportSpelling() : [];
    const spellByLine = new Map();
    for (let k = 0; k < spellErrors.length; k++) {
      const err = spellErrors[k];
      let arr = spellByLine.get(err.docLine);
      if (!arr) {
        arr = [];
        spellByLine.set(err.docLine, arr);
      }
      arr.push(err);
    }

    const sel = this.getSelectionRange();
    const hasSel = sel.end > sel.start;
    const stats = this.engine.getStats(false);

    this.visibleSwatches.length = 0;
    ctx.font = `400 ${this.fontSize}px "JetBrains Mono", monospace`;
    ctx.textBaseline = 'middle';

    // Clip text region strictly to right of gutter
    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER_WIDTH, 0, w - GUTTER_WIDTH, h);
    ctx.clip();

    // Empty placeholder
    if (stats.totalUtf16 === 0) {
      ctx.fillStyle = theme.placeholder;
      ctx.fillText('Write your markdown here... (Paste images with Ctrl+V)', TEXT_X_ORIGIN, PADDING_TOP + lh * 0.5);
    }

    const searchMatches = this.searchMatches || [];
    const curSearchIdx = this.currentSearchIndex;

    // 3. Draw text area (code backdrops, search marks, selection rects, styled tokens, inline swatches)
    for (let i = 0; i < vp.rowCount; i++) {
      const o = vp.rowsBase + i * 12;
      const docLine = vp.u32[o];
      const lineStartU16 = vp.u32[o + 1];
      const lineU16Len = vp.u32[o + 2];
      const lineTopY = vp.i32[o + 3];
      const flags = vp.u32[o + 5];
      const segOffset = vp.u32[o + 6];
      const segCount = vp.u32[o + 7];
      const spanOffset = vp.u32[o + 8];
      const spanCount = vp.u32[o + 9];
      const textOff = vp.u32[o + 10];
      const textByteLen = vp.u32[o + 11];

      const isFolded = (flags & (1 << 5)) !== 0;
      const isCodeBody = (flags & (1 << 6)) !== 0;
      const lineText =
        textByteLen > 0
          ? vp.decoder.decode(vp.u8.subarray(vp.textPtr + textOff, vp.textPtr + textOff + textByteLen))
          : '';

      const baseScreenY = PADDING_TOP + lineTopY - this.scrollTop;

      // Skip rows completely outside canvas bounds
      const textAreaH = segCount * lh;
      if (baseScreenY + textAreaH < 0 || baseScreenY > h) {
        continue;
      }

      // Line-end selection indicator if selection crosses newline
      const lineEndWithNl = lineStartU16 + lineU16Len + 1;

      for (let sIdx = 0; sIdx < segCount; sIdx++) {
        const so = vp.segsBase + (segOffset + sIdx) * 2;
        const segStart = vp.u32[so];
        const segEnd = vp.u32[so + 1];
        const rowY = baseScreenY + sIdx * lh;
        if (rowY + lh < 0 || rowY > h) continue;

        const segStr = lineText.slice(segStart, segEnd);
        const segAbsStart = lineStartU16 + segStart;
        const segAbsEnd = lineStartU16 + segEnd;
        const textCenterY = rowY + lh * 0.5;

        // 3a. Code block backdrop
        if (highlightsOn && isCodeBody) {
          const wCode = segStr.length > 0 ? this.measureTextVisualX(segStr, segStr.length) : this.charWidth;
          ctx.fillStyle = theme.codeBg;
          ctx.fillRect(TEXT_X_ORIGIN - 2, rowY + 2, wCode + 4, lh - 4);
        }

        // 3b. Search marks intersecting this segment
        if (searchMatches.length > 0) {
          // Binary search first match >= segAbsStart
          let lo = 0,
            hi = searchMatches.length - 1,
            mIdx = searchMatches.length;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (searchMatches[mid].end > segAbsStart) {
              mIdx = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          while (mIdx < searchMatches.length && searchMatches[mIdx].start < segAbsEnd) {
            const m = searchMatches[mIdx];
            const ms = Math.max(segStart, m.start - lineStartU16) - segStart;
            const me = Math.min(segEnd, m.end - lineStartU16) - segStart;
            if (me > ms) {
              const x1 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, ms);
              const x2 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, me);
              const isCur = mIdx === curSearchIdx;
              ctx.fillStyle = isCur ? theme.searchCurrentBg : theme.searchBg;
              ctx.fillRect(x1, rowY + 2, x2 - x1, lh - 4);
              if (isCur) {
                ctx.fillStyle = theme.searchCurrentUnderline;
                ctx.fillRect(x1, rowY + lh - 3, x2 - x1, 2);
              }
            }
            mIdx++;
          }
        }

        // 3c. Selection highlight rect
        let selSegStart = -1;
        let selSegEnd = -1;
        if (hasSel && sel.end > segAbsStart && sel.start < (sIdx + 1 === segCount ? lineEndWithNl : segAbsEnd)) {
          selSegStart = Math.max(0, sel.start - segAbsStart);
          selSegEnd = Math.min(segStr.length, sel.end - segAbsStart);
          const x1 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, selSegStart);
          let x2 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, selSegEnd);
          if (sIdx + 1 === segCount && sel.end > segAbsEnd) {
            x2 += this.charWidth * 0.65; // trailing newline visual bar
          }
          if (x2 > x1) {
            ctx.fillStyle = theme.selectionBg;
            ctx.fillRect(x1, rowY + 1, x2 - x1, lh - 2);
          }
        }

        // 3d. Render styled text spans clipped cleanly to this segment
        if (segStr.length > 0) {
          if (!highlightsOn || spanCount === 0) {
            ctx.fillStyle = theme.tokens[TokenKind.Plain];
            ctx.fillText(expandTabsForDraw(segStr), TEXT_X_ORIGIN, textCenterY);
          } else {
            for (let spIdx = 0; spIdx < spanCount; spIdx++) {
              const spo = vp.spansBase + (spanOffset + spIdx) * 4;
              const spStart = vp.u32[spo];
              const spEnd = vp.u32[spo + 1];
              const kind = vp.u32[spo + 2];
              const rgb = vp.u32[spo + 3];

              const isZeroWidthSwatch =
                kind === TokenKind.ColorSwatchSlot &&
                spStart === spEnd &&
                spStart >= segStart &&
                (spStart < segEnd || (spStart === segEnd && sIdx + 1 === segCount));

              if (!isZeroWidthSwatch && (spEnd <= segStart || spStart >= segEnd)) continue;

              const locS = Math.max(spStart, segStart) - segStart;
              const locE = Math.min(spEnd, segEnd) - segStart;
              if (!isZeroWidthSwatch && locE <= locS) continue;

              const px = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, locS);

              if (kind === TokenKind.ColorSwatchSlot) {
                const hasHex = rgb !== 0xffffffff;
                const hexStr = hasHex ? rgbToHex(rgb) : '';
                const isHov =
                  this.hoveredSwatch &&
                  this.hoveredSwatch.docLine === docLine &&
                  this.hoveredSwatch.colU16 === spStart;

                if (isZeroWidthSwatch) {
                  // Legacy 0-space [color=#ffffff] or incomplete [color=: draw non-obscuring bar BELOW "=" so it NEVER overlaps adjacent text
                  const barW = Math.max(7, Math.round(this.charWidth - 1));
                  const barH = 3;
                  const bx = Math.round(px - this.charWidth + (this.charWidth - barW) * 0.5);
                  const by = Math.round(rowY + lh - barH - 2);
                  if (hasHex) {
                    ctx.fillStyle = hexStr;
                    ctx.fillRect(bx, by, barW, barH);
                  } else {
                    const grad = ctx.createLinearGradient(bx, by, bx + barW, by);
                    grad.addColorStop(0, '#c9544d');
                    grad.addColorStop(0.25, '#d9a441');
                    grad.addColorStop(0.5, '#6b9e5b');
                    grad.addColorStop(0.75, '#5282b8');
                    grad.addColorStop(1, '#9d6bb5');
                    ctx.fillStyle = grad;
                    ctx.fillRect(bx, by, barW, barH);
                  }
                  ctx.strokeStyle = isHov ? '#ffffff' : 'rgba(128,128,128,0.7)';
                  ctx.lineWidth = 1;
                  ctx.strokeRect(bx + 0.5, by + 0.5, barW - 1, barH - 1);

                  this.visibleSwatches.push({
                    docLine,
                    colU16: spStart,
                    x: bx,
                    y: by,
                    w: barW,
                    h: barH,
                    hex: hexStr,
                  });
                } else {
                  // Symbol/cell-attached interactive swatch: keep strictly inside cellW when adjacent to non-space chars
                  const cellW = this.charWidth;
                  const nextCode = locS + 1 < segStr.length ? segStr.charCodeAt(locS + 1) : 0;
                  const hasRightSpace = nextCode === 32 || nextCode === 9;
                  const pw = hasRightSpace
                    ? Math.max(8, Math.min(11, Math.round(cellW * 1.15), lh - 8))
                    : Math.max(7, Math.min(Math.floor(cellW) - 1, lh - 9));
                  const py = Math.round(rowY + (lh - pw) * 0.5);
                  const sx = hasRightSpace
                    ? Math.round(px + 1)
                    : Math.round(px + (cellW - pw) * 0.5);

                  if (hasHex) {
                    ctx.fillStyle = hexStr;
                    ctx.fillRect(sx, py, pw, pw);
                  } else {
                    const grad = ctx.createLinearGradient(sx, py, sx + pw, py + pw);
                    grad.addColorStop(0, '#c9544d');
                    grad.addColorStop(0.25, '#d9a441');
                    grad.addColorStop(0.5, '#6b9e5b');
                    grad.addColorStop(0.75, '#5282b8');
                    grad.addColorStop(1, '#9d6bb5');
                    ctx.fillStyle = grad;
                    ctx.fillRect(sx, py, pw, pw);
                  }

                  ctx.strokeStyle = isHov ? '#ffffff' : 'rgba(255,255,255,0.65)';
                  ctx.lineWidth = isHov ? 1.5 : 1;
                  ctx.strokeRect(sx + 0.5, py + 0.5, pw - 1, pw - 1);

                  this.visibleSwatches.push({
                    docLine,
                    colU16: spStart,
                    x: sx,
                    y: py,
                    w: pw,
                    h: pw,
                    hex: hexStr,
                  });
                }
                continue;
              }

              const piece = segStr.slice(locS, locE);

              // Inline code subtle backdrop
              if (kind === TokenKind.InlineCode) {
                const pw = this.measureTextVisualX(segStr, locE) - (px - TEXT_X_ORIGIN);
                ctx.fillStyle = theme.codeBg;
                ctx.fillRect(px - 1, rowY + 3, pw + 2, lh - 6);
              }

              // Resolve text color (white if fully inside active selection for crisp legibility)
              let fillColor =
                kind === TokenKind.CustomColorText && rgb !== 0xffffffff
                  ? rgbToHex(rgb)
                  : theme.tokens[kind] || theme.tokens[TokenKind.Plain];

              if (selSegStart !== -1 && locS >= selSegStart && locE <= selSegEnd) {
                fillColor = theme.selectionText;
              }
              ctx.fillStyle = fillColor;
              const startCol = locS > 0 && piece.includes('\t') ? visualColAt(segStr, locS) : 0;
              ctx.fillText(expandTabsForDraw(piece, startCol), px, textCenterY);

              if (kind === TokenKind.Url || kind === TokenKind.Wikilink) {
                const pw = this.measureTextVisualX(segStr, locE) - (px - TEXT_X_ORIGIN);
                ctx.fillStyle = fillColor;
                ctx.globalAlpha = 0.45;
                ctx.fillRect(px, rowY + lh - 4, pw, 1);
                ctx.globalAlpha = 1;
              }
            }
          }

          // Re-paint selected slice cleanly in white if selection split a span mid-run
          if (selSegStart !== -1 && selSegEnd > selSegStart) {
            const sx = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, selSegStart);
            const sw = this.measureTextVisualX(segStr, selSegEnd) - (sx - TEXT_X_ORIGIN);
            if (sw > 0) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(sx, rowY, sw, lh);
              ctx.clip();
              ctx.fillStyle = theme.selectionText;
              ctx.fillText(expandTabsForDraw(segStr), TEXT_X_ORIGIN, textCenterY);
              ctx.restore();
            }
          }

          // 3e. Wavy spellcheck underlines for misspelled words on this wrapped segment
          const lineSpellErrs = spellByLine.get(docLine);
          if (lineSpellErrs && lineSpellErrs.length > 0) {
            ctx.save();
            ctx.strokeStyle = '#d9534f';
            ctx.lineWidth = 1.15;
            const waveY = rowY + lh - 2.5;
            for (let se = 0; se < lineSpellErrs.length; se++) {
              const err = lineSpellErrs[se];
              if (err.endU16 <= segStart || err.startU16 >= segEnd) continue;
              const ws = Math.max(err.startU16, segStart) - segStart;
              const we = Math.min(err.endU16, segEnd) - segStart;
              if (we <= ws) continue;
              const wx1 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, ws);
              const wx2 = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, we);
              ctx.beginPath();
              ctx.moveTo(wx1, waveY);
              let up = true;
              for (let x = wx1 + 3; x <= wx2; x += 3) {
                ctx.lineTo(x, up ? waveY - 1.5 : waveY + 1);
                up = !up;
              }
              if (wx2 > wx1 + 1) {
                ctx.lineTo(wx2, waveY);
              }
              ctx.stroke();
            }
            ctx.restore();
          }
        }

        // Folded badge indicator at end of folded heading line
        if (isFolded && sIdx + 1 === segCount) {
          const endX = TEXT_X_ORIGIN + this.measureTextVisualX(segStr, segStr.length) + 8;
          const badgeW = 54;
          ctx.fillStyle = theme.foldPillBg;
          ctx.fillRect(endX, rowY + 4, badgeW, lh - 8);
          ctx.fillStyle = theme.foldPillText;
          ctx.font = `700 ${Math.max(10, this.fontSize - 3)}px "JetBrains Mono", monospace`;
          ctx.fillText('FOLDED', endX + 7, textCenterY);
          ctx.font = `400 ${this.fontSize}px "JetBrains Mono", monospace`;
        }
      }
    }

    // 4. Draw Caret
    if (this.isFocused && this.caretVisible) {
      const xy = this.engine.utf16ToXy(this.selFocus);
      const cx = TEXT_X_ORIGIN + xy.x;
      const cy = PADDING_TOP + xy.y - this.scrollTop;
      if (cy + lh >= 0 && cy <= h) {
        ctx.fillStyle = theme.caret;
        ctx.fillRect(Math.round(cx), cy + 3, 2, lh - 6);
      }
    }

    ctx.restore(); // End right-of-gutter clip

    // 5. Draw Gutter background, border, line numbers & fold arrows (EXACT same row Y coordinates!)
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, GUTTER_WIDTH, h);
    ctx.fillStyle = theme.gutterBg;
    ctx.fillRect(0, 0, GUTTER_WIDTH, h);

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = theme.gutterBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(GUTTER_WIDTH - 0.5, 0);
    ctx.lineTo(GUTTER_WIDTH - 0.5, h);
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const smallGutterFont = `400 ${Math.max(10, this.fontSize - 1)}px "JetBrains Mono", monospace`;
    const foldNumFont = `700 ${Math.max(10, this.fontSize - 1)}px "JetBrains Mono", monospace`;

    for (let i = 0; i < vp.rowCount; i++) {
      const o = vp.rowsBase + i * 12;
      const docLine = vp.u32[o];
      const lineTopY = vp.i32[o + 3];
      const flags = vp.u32[o + 5];
      const isFoldable = (flags & (1 << 4)) !== 0;
      const isFolded = (flags & (1 << 5)) !== 0;

      const rowY = PADDING_TOP + lineTopY - this.scrollTop;
      if (rowY + lh < 0 || rowY > h) continue;
      const cy = rowY + lh * 0.5;
      const label = String(docLine + 1);

      if (isFoldable) {
        ctx.font = foldNumFont;
        const textW = ctx.measureText(label).width;
        ctx.fillStyle = isFolded ? theme.gutterFoldedBg : theme.gutterFoldBg;
        ctx.fillRect(GUTTER_WIDTH - textW - 14, rowY + 3, textW + 10, lh - 6);

        ctx.fillStyle = isFolded ? theme.gutterFoldText : theme.gutterText;
        ctx.textAlign = 'left';
        ctx.fillText(isFolded ? '▶' : '▼', 4, cy);
        ctx.textAlign = 'right';
        ctx.fillText(label, GUTTER_WIDTH - 8, cy);
      } else {
        ctx.font = smallGutterFont;
        ctx.fillStyle = theme.gutterText;
        ctx.fillText(label, GUTTER_WIDTH - 8, cy);
      }
    }

    ctx.textAlign = 'left';
    ctx.restore();

    // 6. Lockstep-sync sketch DOM widgets in the EXACT same frame & coordinates as Canvas2D text
    if (this.app && this.app.sketchManager) {
      this.app.sketchManager.syncViewport(this.scrollTop, this.scrollLeft, h, PADDING_TOP);
    }
  }
}
