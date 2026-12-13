// ==============================================================================
// FRI-REN NOTES - SLIDING TEXT STYLING DRAWER & SHARED FORMATTING ENGINE
// Used by both the Word-style toolbar ribbon and the editor right-click menu.
// ==============================================================================

import { SWATCH_SLOT_CHAR, THEME_COLOR_PRESETS, resolveThemeColorToken } from './theme-colors.js';

export class StyleDrawer {
  constructor(app) {
    this.app = app;
    this.isOpen = false;
    try {
      this.isOpen = localStorage.getItem('caveman-style-drawer-open') === 'true';
    } catch (_) {}
    this.toggleBtn = document.getElementById('toggle-style-drawer');
    this.drawerEl = document.getElementById('editor-style-drawer');
    this.sizeSelect = document.getElementById('drawer-size-select');
    this.colorChipsEl = document.getElementById('drawer-color-chips');
    this.customColorBtn = document.getElementById('drawer-color-custom');

    this.init();
  }

  init() {
    this.syncDom();
    if (this.toggleBtn) {
      this.toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggle();
      });
    }

    if (!this.drawerEl) return;

    this.renderColorChips();

    this.drawerEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-style-action]');
      if (!btn) return;
      e.preventDefault();
      const action = btn.dataset.styleAction;
      const arg = btn.dataset.styleArg || '';
      this.runAction(action, arg, btn);
    });

    if (this.sizeSelect) {
      this.sizeSelect.addEventListener('change', () => {
        const val = this.sizeSelect.value;
        if (!val) return;
        this.applySize(val);
        this.sizeSelect.value = '';
      });
    }

    if (this.customColorBtn) {
      this.customColorBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openCustomColorPicker(this.customColorBtn.getBoundingClientRect());
      });
    }
  }

  renderColorChips() {
    if (!this.colorChipsEl) return;
    this.colorChipsEl.innerHTML = '';
    const drawerNames = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'white'];
    drawerNames.forEach((name) => {
      const preset = THEME_COLOR_PRESETS.find((p) => p.name === name);
      if (!preset) return;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'drawer-color-chip';
      chip.style.backgroundColor = preset.hex;
      chip.title = `${preset.label} (${preset.name} -> ${preset.hex})`;
      chip.dataset.styleAction = 'color';
      chip.dataset.styleArg = preset.name;
      chip.setAttribute('aria-label', `Color ${preset.label}`);
      this.colorChipsEl.appendChild(chip);
    });
  }

  syncDom() {
    const isEditor = Boolean(this.app && this.app.viewMode === 'editor');
    if (this.drawerEl) {
      this.drawerEl.classList.toggle('open', this.isOpen);
      this.drawerEl.classList.toggle('view-hidden', !isEditor);
      this.drawerEl.setAttribute('aria-hidden', this.isOpen && isEditor ? 'false' : 'true');
    }
    if (this.toggleBtn) {
      this.toggleBtn.classList.toggle('active', this.isOpen && isEditor);
      this.toggleBtn.classList.toggle('hidden', !isEditor);
    }
  }

  setOpen(open) {
    this.isOpen = Boolean(open);
    try {
      localStorage.setItem('caveman-style-drawer-open', this.isOpen ? 'true' : 'false');
    } catch (_) {}
    this.syncDom();
    if (this.app && this.app.editorSurface && this.app.viewMode === 'editor') {
      requestAnimationFrame(() => {
        if (this.app.editorSurface) this.app.editorSurface.resize();
      });
      setTimeout(() => {
        if (this.app.editorSurface) this.app.editorSurface.resize();
      }, 200);
    }
  }

  toggle() {
    if (!this.app) return;
    if (this.app.viewMode !== 'editor') {
      this.setOpen(true);
      this.app.switchView('editor');
      this.app.editorSurface?.focus();
      return;
    }
    this.setOpen(!this.isOpen);
    this.app.editorSurface?.focus();
  }

  onViewModeChange(_mode) {
    this.syncDom();
  }

  ensureEditorVisible() {
    if (!this.app || !this.app.editorSurface) return false;
    if (this.app.viewMode !== 'editor') {
      this.app.switchView('editor');
    }
    return true;
  }

  runAction(action, arg = '', anchorEl = null) {
    if (!this.ensureEditorVisible()) return;
    switch (action) {
      case 'block':
        this.setBlockType(arg);
        break;
      case 'liner':
        this.toggleLiner();
        break;
      case 'bold':
        this.wrapInline('**', '**');
        break;
      case 'italic':
        this.wrapInline('*', '*');
        break;
      case 'strike':
        this.wrapInline('~~', '~~');
        break;
      case 'highlight':
        this.wrapInline('==', '==');
        break;
      case 'underline':
        this.wrapInline('[u]', '[/u]');
        break;
      case 'code':
        this.wrapInline('`', '`');
        break;
      case 'link':
        this.wrapInline('[[', ']]');
        break;
      case 'clear-format':
        this.clearFormatting();
        break;
      case 'size':
        this.applySize(arg || '18');
        break;
      case 'color':
        this.applyColor(arg);
        break;
      case 'img':
        this.insertMediaTag('img');
        break;
      case 'video':
        this.insertMediaTag('video');
        break;
      case 'iframe':
        this.insertMediaTag('iframe');
        break;
      case 'sketch':
        this.insertSketch();
        break;
      case 'math':
        this.insertMath();
        break;
      case 'hr':
        this.insertDivider();
        break;
      case 'pick-color':
        this.openCustomColorPicker(
          anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : null
        );
        break;
      default:
        break;
    }
  }

  getLineSpanForSelection(surface) {
    const engine = surface.engine;
    const sel = surface.getSelectionRange();
    const startLC = engine.utf16ToLineCol(sel.start);
    let endPos = sel.end;
    if (endPos > sel.start) {
      const prevChar = engine.sliceUtf16(endPos - 1, endPos);
      if (prevChar === '\n') endPos -= 1;
    }
    const endLC = engine.utf16ToLineCol(Math.max(sel.start, endPos));
    const startLine = startLC.line;
    const endLine = endLC.line;
    const blockStart = engine.lineColToUtf16(startLine, 0);
    const endLineText = engine.getLineText(endLine);
    const blockEnd = engine.lineColToUtf16(endLine, endLineText.length);
    const lines = [];
    for (let i = startLine; i <= endLine; i++) {
      lines.push(engine.getLineText(i));
    }
    return { startLine, endLine, blockStart, blockEnd, lines, sel };
  }

  stripBlockPrefix(line) {
    return line
      .replace(/^(\s*)(?:#{1,6}\s+|>\s*|[-*+•]\s+\[[ xX]\]\s+|[-*+•]\s+|\d+\.\s+)/, '$1');
  }

  setBlockType(kind) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();

    const { blockStart, blockEnd, lines, sel } = this.getLineSpanForSelection(surface);

    const outLines = lines.map((line, idx) => {
      const mIndent = line.match(/^(\s*)/);
      const indent = mIndent ? mIndent[1] : '';
      const raw = line.slice(indent.length);
      const clean = this.stripBlockPrefix(raw);

      if (kind === 'p') return indent + clean.replace(/\s*\{liner\}\s*$/i, '');
      if (kind === 'h1') return `${indent}${/^#\s+/.test(raw) ? clean : '# ' + clean}`;
      if (kind === 'h2') return `${indent}${/^##\s+/.test(raw) ? clean : '## ' + clean}`;
      if (kind === 'h3') return `${indent}${/^###\s+/.test(raw) ? clean : '### ' + clean}`;
      if (kind === 'quote') return `${indent}${/^>\s*/.test(raw) ? clean : '> ' + clean}`;
      if (kind === 'ul') return `${indent}${/^[-*+•]\s+(?!\[[ xX]\])/.test(raw) ? clean : '- ' + clean}`;
      if (kind === 'ol') return `${indent}${/^\d+\.\s+/.test(raw) ? clean : `${idx + 1}. ` + clean}`;
      if (kind === 'task') return `${indent}${/^[-*+•]\s+\[[ xX]\]\s+/.test(raw) ? clean : '- [ ] ' + clean}`;
      return line;
    });

    const replacement = outLines.join('\n');
    const nextPos =
      lines.length === 1 && sel.start === sel.end
        ? blockStart + replacement.length
        : blockStart + replacement.length;

    surface.applyEdit(blockStart, blockEnd, replacement, nextPos, true);
    surface.focus();
  }

  toggleLiner() {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();

    const { blockStart, blockEnd, lines } = this.getLineSpanForSelection(surface);
    const updated = lines.map((line) => {
      if (/\s*\{liner\}\s*$/i.test(line)) {
        return line.replace(/\s*\{liner\}\s*$/i, '');
      }
      return line.length > 0 ? `${line} {liner}` : '# Heading {liner}';
    });
    const replacement = updated.join('\n');
    surface.applyEdit(blockStart, blockEnd, replacement, blockStart + replacement.length, true);
    surface.focus();
  }

  _isCoreWrapped(core, openTag, closeTag) {
    if (!core || core.length < openTag.length + closeTag.length) return false;
    if (!core.startsWith(openTag) || !core.endsWith(closeTag)) return false;
    // Distinguish bold (**...**) from single-asterisk italic (*...*)
    if (openTag === '*' && closeTag === '*') {
      if (core.startsWith('**') && core.endsWith('**')) {
        return core.startsWith('***') && core.endsWith('***') && core.length > 6;
      }
    }
    return true;
  }

  _splitLineForInlineWrap(line, startsAtCol0) {
    let blockPrefix = '';
    if (startsAtCol0) {
      const mPrefix = line.match(
        /^(\s*(?:#{1,6}\s+|>\s*|[-*+•]\s+\[[ xX]\]\s+|[-*+•]\s+|\d+\.\s+))/
      );
      if (mPrefix) {
        blockPrefix = mPrefix[1];
      }
    }
    const rest = line.slice(blockPrefix.length);
    const mLead = rest.match(/^[ \t]*/);
    const leadWs = mLead ? mLead[0] : '';
    const afterLead = rest.slice(leadWs.length);
    const mTrail = afterLead.match(/[ \t]*$/);
    const trailWs = mTrail ? mTrail[0] : '';
    const core = trailWs.length > 0 ? afterLead.slice(0, afterLead.length - trailWs.length) : afterLead;
    return { blockPrefix, leadWs, core, trailWs };
  }

  wrapInline(openTag, closeTag) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();

    const sel = surface.getSelectionRange();
    if (sel.start === sel.end) {
      const insertText = `${openTag}${closeTag}`;
      const caretInside = sel.start + openTag.length;
      surface.applyEdit(sel.start, sel.end, insertText, caretInside, true);
      surface.focus();
      return;
    }

    const startCol = surface.engine.utf16ToLineCol(sel.start).col;
    const selectedText = surface.engine.sliceUtf16(sel.start, sel.end);
    const rawLines = selectedText.split('\n');

    const parsed = rawLines.map((line, idx) =>
      this._splitLineForInlineWrap(line, idx === 0 ? startCol === 0 : true)
    );
    const wrappable = parsed.filter((p) => p.core.length > 0);

    if (wrappable.length === 0) {
      surface.focus();
      return;
    }

    const allWrapped = wrappable.every((p) => this._isCoreWrapped(p.core, openTag, closeTag));

    const outLines = parsed.map((p, idx) => {
      if (p.core.length === 0) return rawLines[idx];
      if (allWrapped) {
        const inner = p.core.slice(openTag.length, p.core.length - closeTag.length);
        return `${p.blockPrefix}${p.leadWs}${inner}${p.trailWs}`;
      }
      if (this._isCoreWrapped(p.core, openTag, closeTag)) {
        return rawLines[idx];
      }
      return `${p.blockPrefix}${p.leadWs}${openTag}${p.core}${closeTag}${p.trailWs}`;
    });

    const replacement = outLines.join('\n');
    surface.applyEdit(sel.start, sel.end, replacement, sel.start + replacement.length, true);

    if (rawLines.length === 1) {
      const p = parsed[0];
      const prefixLen = p.blockPrefix.length + p.leadWs.length;
      if (allWrapped) {
        const innerLen = p.core.length - openTag.length - closeTag.length;
        surface.setSelection(sel.start + prefixLen, sel.start + prefixLen + innerLen);
      } else {
        surface.setSelection(
          sel.start + prefixLen + openTag.length,
          sel.start + prefixLen + openTag.length + p.core.length
        );
      }
    } else {
      surface.setSelection(sel.start, sel.start + replacement.length);
    }
    surface.focus();
  }

  clearFormatting() {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();

    let sel = surface.getSelectionRange();
    if (sel.start === sel.end) {
      const lr = surface.engine.selectLineAt(sel.start);
      sel = { start: lr.start, end: lr.end };
    }
    if (sel.end <= sel.start) return;

    const raw = surface.engine.sliceUtf16(sel.start, sel.end);
    const cleaned = raw
      .replace(/\[color\s*=[^\]]*\]|\[\/color\]|<color\s*=[^>]*>|<\/color>/gi, '')
      .replace(/\[size\s*=[^\]]*\]|\[\/size\]|<size\s*=[^>]*>|<\/size>/gi, '')
      .replace(/\[(?:u|underline)\]|\[\/(?:u|underline)\]|<(?:u|underline)>|<\/(?:u|underline)>/gi, '')
      .replace(/\*\*\*([^\n*]+?)\*\*\*/g, '$1')
      .replace(/\*\*([^\n*]+?)\*\*/g, '$1')
      .replace(/\*([^\n*]+?)\*/g, '$1')
      .replace(/~~([^\n~]+?)~~/g, '$1')
      .replace(/==([^\n=]+?)==/g, '$1')
      .replace(/__([^\n_]+?)__/g, '$1')
      .replace(/`([^`\n]+?)`/g, '$1');

    if (cleaned !== raw) {
      surface.applyEdit(sel.start, sel.end, cleaned, sel.start + cleaned.length, true);
      surface.setSelection(sel.start, sel.start + cleaned.length);
    }
    surface.focus();
  }

  applySize(sizePx) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    const size = Math.max(8, Math.min(96, parseInt(sizePx, 10) || 16));
    surface.engine.sealUndo();

    const sel = surface.getSelectionRange();
    const open = `[size=${size}]`;
    const close = '[/size]';
    if (sel.start === sel.end) {
      surface.applyEdit(sel.start, sel.end, `${open}${close}`, sel.start + open.length, true);
    } else {
      let inner = surface.engine.sliceUtf16(sel.start, sel.end);
      const existing = inner.match(/^\[size=\d+\]([\s\S]*)\[\/size\]$/i);
      if (existing) inner = existing[1];
      const wrapped = `${open}${inner}${close}`;
      surface.applyEdit(sel.start, sel.end, wrapped, sel.start + wrapped.length, true);
      surface.setSelection(sel.start + open.length, sel.start + open.length + inner.length);
    }
    surface.focus();
  }

  applyColor(colorToken) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    const hex = resolveThemeColorToken(colorToken) || colorToken;
    if (!hex || !hex.startsWith('#')) return;
    surface.engine.sealUndo();

    const sel = surface.getSelectionRange();
    const open = `[color=${SWATCH_SLOT_CHAR} ${hex}]`;
    const close = '[/color]';

    if (sel.start === sel.end) {
      // Check if cursor sits right on an existing [color=...] tag on the current line
      const { line } = surface.engine.utf16ToLineCol(sel.start);
      const lineText = surface.engine.getLineText(line);
      const existingTag = lineText.match(/(\[|<)color\s*=\s*(?:[□■]\s*)?(?:#[0-9a-fA-F]*|[a-zA-Z]+)?(\]|>)/i);
      const lineStart = surface.engine.lineColToUtf16(line, 0);
      if (
        existingTag &&
        sel.start >= lineStart + existingTag.index &&
        sel.start <= lineStart + existingTag.index + existingTag[0].length
      ) {
        const sU16 = lineStart + existingTag.index;
        const eU16 = sU16 + existingTag[0].length;
        surface.applyEdit(sU16, eU16, open, sU16 + open.length, true);
        surface.focus();
        return;
      }

      surface.applyEdit(sel.start, sel.end, `${open}${close}`, sel.start + open.length, true);
      surface.focus();
      return;
    }

    let inner = surface.engine.sliceUtf16(sel.start, sel.end);
    const wrappedMatch = inner.match(/^\[color\s*=[^\]]+\]([\s\S]*)\[\/color\]$/i);
    if (wrappedMatch) {
      inner = wrappedMatch[1];
    }
    const wrapped = `${open}${inner}${close}`;
    surface.applyEdit(sel.start, sel.end, wrapped, sel.start + wrapped.length, true);
    surface.setSelection(sel.start + open.length, sel.start + open.length + inner.length);
    surface.focus();
  }

  openCustomColorPicker(anchorRect = null) {
    if (!this.app || !this.app.colorPicker || !this.app.editorSurface) return;
    const surface = this.app.editorSurface;
    const savedSel = surface.getSelectionRange();
    const lockedScroll = surface.scrollTop;
    const initialColor = this.app.isNightMode ? '#d9a441' : '#c9544d';

    const rect = anchorRect || surface.canvas.getBoundingClientRect();
    let appliedRange = null;

    this.app.colorPicker.open({
      anchorEl: surface.canvas,
      anchorRect: rect,
      initialColor,
      onSelect: (selectedHex) => {
        const cleanHex = '#' + selectedHex.replace(/^#/, '').toLowerCase();
        const open = `[color=${SWATCH_SLOT_CHAR} ${cleanHex}]`;
        const close = '[/color]';

        if (!appliedRange) {
          surface.engine.sealUndo();
          if (savedSel.start === savedSel.end) {
            surface.applyEdit(savedSel.start, savedSel.end, `${open}${close}`, savedSel.start + open.length, true);
            appliedRange = {
              tagStart: savedSel.start,
              tagEnd: savedSel.start + open.length,
              innerLen: 0,
            };
          } else {
            let inner = surface.engine.sliceUtf16(savedSel.start, savedSel.end);
            const wrappedMatch = inner.match(/^\[color\s*=[^\]]+\]([\s\S]*)\[\/color\]$/i);
            if (wrappedMatch) inner = wrappedMatch[1];
            const wrapped = `${open}${inner}${close}`;
            surface.applyEdit(savedSel.start, savedSel.end, wrapped, savedSel.start + open.length + inner.length, true);
            appliedRange = {
              tagStart: savedSel.start,
              tagEnd: savedSel.start + open.length,
              innerLen: inner.length,
            };
          }
        } else {
          // Live-update the color tag without creating extra duplicate wrappers
          surface.applyEdit(
            appliedRange.tagStart,
            appliedRange.tagEnd,
            open,
            appliedRange.tagStart + open.length + appliedRange.innerLen,
            false
          );
          appliedRange.tagEnd = appliedRange.tagStart + open.length;
        }
        surface.setScrollTop(lockedScroll);
      },
      onClose: () => {
        surface.setScrollTop(lockedScroll);
        surface.focus();
      },
    });
  }

  insertSketch(w = 300, h = 240) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();
    const sel = surface.getSelectionRange();
    const { col } = surface.engine.utf16ToLineCol(sel.start);
    const id = 'sk-' + Math.random().toString(36).substring(2, 8);
    const prefix = col > 0 ? '\n' : '';
    const snippet = `${prefix}[sketch:${id} ${w} ${h}]\n`;
    surface.applyEdit(sel.start, sel.end, snippet, sel.start + snippet.length, true);
    surface.focus();
  }

  insertMath() {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();
    const sel = surface.getSelectionRange();
    if (sel.start === sel.end) {
      const snippet = '$$  $$';
      surface.applyEdit(sel.start, sel.end, snippet, sel.start + 3, true);
    } else {
      const inner = surface.engine.sliceUtf16(sel.start, sel.end);
      const wrap = inner.includes('\n') ? `$$\n${inner}\n$$` : `$${inner}$`;
      surface.applyEdit(sel.start, sel.end, wrap, sel.start + wrap.length, true);
    }
    surface.focus();
  }

  insertDivider() {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    surface.engine.sealUndo();
    const sel = surface.getSelectionRange();
    const { col } = surface.engine.utf16ToLineCol(sel.start);
    const snippet = `${col > 0 ? '\n' : ''}---\n`;
    surface.applyEdit(sel.start, sel.end, snippet, sel.start + snippet.length, true);
    surface.focus();
  }

  insertMediaTag(kind) {
    const surface = this.app.editorSurface;
    if (!surface || !surface.engine.ready) return;
    const cleanKind = kind === 'video' ? 'video' : kind === 'iframe' ? 'iframe' : 'img';
    surface.engine.sealUndo();
    const sel = surface.getSelectionRange();
    if (sel.end > sel.start) {
      const selected = surface.engine.sliceUtf16(sel.start, sel.end).trim();
      const snippet = `[${cleanKind} ${selected}]`;
      surface.applyEdit(sel.start, sel.end, snippet, sel.start + snippet.length, true);
    } else {
      const prefix = `[${cleanKind} `;
      const snippet = `${prefix}]`;
      surface.applyEdit(sel.start, sel.end, snippet, sel.start + prefix.length, true);
    }
    surface.focus();
  }
}
