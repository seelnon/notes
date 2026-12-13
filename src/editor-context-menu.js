// ==============================================================================
// FRI-REN NOTES - EDITOR CANVAS RIGHT-CLICK MENU
// Obsidian-style categorized cascading submenus (Style / Paragraph / Insert / Edit)
// with Rust/WASM 128k-word spelling corrections always open on top,
// while keeping Shift+Right-Click as an instant native browser menu escape hatch.
// ==============================================================================

import { THEME_COLOR_PRESETS } from './theme-colors.js';

export class EditorContextMenu {
  constructor(app) {
    this.app = app;
  }

  saveCustomWord(word) {
    if (!word) return;
    this.app.wasmEngine.addCustomWord(word);
    try {
      const raw = localStorage.getItem('caveman-custom-dict');
      const arr = raw ? JSON.parse(raw) : [];
      const set = new Set(Array.isArray(arr) ? arr : []);
      set.add(word);
      localStorage.setItem('caveman-custom-dict', JSON.stringify([...set]));
    } catch (_) {}
    if (this.app.editorSurface) {
      this.app.editorSurface.requestRender();
    }
    this.app.statusMessenger(`Added "${word}" to dictionary`, 'success');
  }

  shouldOfferSpellcheck(word) {
    if (!word || word.length < 2) return false;
    if (!/^[a-zA-Z][a-zA-Z'\u2019-]*$/.test(word)) return false;
    const isAllUpper = word.length > 1 && word === word.toUpperCase() && /[A-Z]/.test(word);
    if (isAllUpper) return false;
    if (/[a-z][A-Z]/.test(word)) return false;
    return true;
  }

  makeMenuItem({ label, icon = '', danger = false, muted = false, disabled = false, hasSubmenu = false, onClick = null }) {
    const btn = document.createElement('div');
    btn.className = `brutalist-context-item${danger ? ' danger' : ''}${muted ? ' muted' : ''}${disabled ? ' disabled' : ''}${hasSubmenu ? ' has-submenu' : ''}`;

    const iconSpan = document.createElement('span');
    iconSpan.className = 'context-item-icon';
    iconSpan.textContent = icon;
    btn.appendChild(iconSpan);

    const labelSpan = document.createElement('span');
    labelSpan.className = 'context-item-label';
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);

    if (hasSubmenu) {
      const chev = document.createElement('span');
      chev.className = 'context-submenu-arrow';
      chev.textContent = '›';
      btn.appendChild(chev);
    }

    if (typeof onClick === 'function' && !disabled) {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.app.closeContextMenu();
        onClick();
      });
    }
    return btn;
  }

  makeDivider() {
    const hr = document.createElement('div');
    hr.className = 'brutalist-context-divider';
    return hr;
  }

  appendSubmenuItems(subEl, items, anchorRect) {
    items.forEach((item) => {
      if (item.divider) {
        subEl.appendChild(this.makeDivider());
        return;
      }
      if (item.colorRow) {
        const row = document.createElement('div');
        row.className = 'context-color-row';
        const names = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'white'];
        names.forEach((name) => {
          const preset = THEME_COLOR_PRESETS.find((p) => p.name === name);
          if (!preset) return;
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'context-color-chip';
          chip.style.backgroundColor = preset.hex;
          chip.title = `${preset.label} (${preset.name})`;
          chip.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this.app.closeContextMenu();
            if (this.app.styleDrawer) {
              this.app.styleDrawer.runAction('color', preset.name);
            }
          });
          row.appendChild(chip);
        });
        subEl.appendChild(row);
        return;
      }
      subEl.appendChild(
        this.makeMenuItem({
          label: item.label,
          icon: item.icon || '',
          danger: Boolean(item.danger),
          muted: Boolean(item.muted),
          disabled: Boolean(item.disabled),
          onClick: () => {
            if (typeof item.onClick === 'function') {
              item.onClick(anchorRect);
            } else if (item.styleAction && this.app.styleDrawer) {
              this.app.styleDrawer.runAction(item.styleAction, item.styleArg || '', null);
            }
          },
        })
      );
    });
  }

  makeCategoryRow({ label, icon, items, menuEl, anchorRect }) {
    const wrapper = document.createElement('div');
    wrapper.className = 'brutalist-submenu-anchor';

    const rowBtn = this.makeMenuItem({
      label,
      icon,
      hasSubmenu: true,
    });

    const sub = document.createElement('div');
    sub.className = 'brutalist-context-menu brutalist-context-submenu';
    this.appendSubmenuItems(sub, items, anchorRect);

    wrapper.appendChild(rowBtn);
    wrapper.appendChild(sub);

    const openThisSubmenu = () => {
      const others = menuEl.querySelectorAll('.brutalist-submenu-anchor.open');
      others.forEach((o) => {
        if (o !== wrapper) o.classList.remove('open');
      });
      wrapper.classList.add('open');
      const rowRect = rowBtn.getBoundingClientRect();
      const parentRect = menuEl.getBoundingClientRect();
      sub.style.left = `${parentRect.right - 2}px`;
      sub.style.top = `${rowRect.top - 4}px`;

      const subRect = sub.getBoundingClientRect();
      let left = parentRect.right - 2;
      let top = rowRect.top - 4;
      if (left + subRect.width > window.innerWidth - 8) {
        left = Math.max(8, parentRect.left - subRect.width + 2);
      }
      if (top + subRect.height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - subRect.height - 8);
      }
      sub.style.left = `${left}px`;
      sub.style.top = `${top}px`;
    };

    wrapper.addEventListener('mouseenter', openThisSubmenu);
    rowBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openThisSubmenu();
    });

    return wrapper;
  }

  open(e, clickU16) {
    const surface = this.app.editorSurface;
    const wasm = this.app.wasmEngine;
    if (!surface || !wasm || !wasm.ready) return;

    this.app.closeContextMenu();
    if (this.app.activePopover) {
      this.app.activePopover.remove();
      this.app.activePopover = null;
    }

    const menu = document.createElement('div');
    menu.className = 'brutalist-context-menu editor-context-menu';

    const anchorRect = {
      left: e.clientX,
      right: e.clientX + 12,
      top: e.clientY,
      bottom: e.clientY + 12,
      width: 12,
      height: 12,
    };

    // 1. Spellcheck Section — ALWAYS OPEN ON TOP when right-clicking a misspelled/unknown word
    let hasSpellBlock = false;
    const wordInfo = wasm.extractAlphaWordAt(clickU16);
    if (wordInfo && this.shouldOfferSpellcheck(wordInfo.word)) {
      const isValid = wasm.checkWord(wordInfo.word);
      if (!isValid) {
        hasSpellBlock = true;
        menu.appendChild(this.app.createContextHeader(`SPELLING: ${wordInfo.word}`));
        const suggestions = wasm.suggestWord(wordInfo.word, 4);
        if (suggestions.length > 0) {
          suggestions.forEach((sug) => {
            menu.appendChild(
              this.makeMenuItem({
                label: sug,
                icon: '✓',
                onClick: () => {
                  surface.engine.sealUndo();
                  surface.applyEdit(
                    wordInfo.start,
                    wordInfo.end,
                    sug,
                    wordInfo.start + sug.length,
                    true
                  );
                  surface.focus();
                },
              })
            );
          });
        } else {
          menu.appendChild(
            this.makeMenuItem({
              label: 'No suggestions found',
              icon: '?',
              muted: true,
            })
          );
        }

        menu.appendChild(
          this.makeMenuItem({
            label: `Add "${wordInfo.word}"`,
            icon: '+',
            onClick: () => {
              this.saveCustomWord(wordInfo.word);
              surface.focus();
            },
          })
        );
      }
    }

    if (hasSpellBlock) {
      menu.appendChild(this.makeDivider());
    }

    // 2. Categorized Obsidian-Style Submenus: Style / Paragraph / Insert / Edit
    const sel = surface.getSelectionRange();
    const hasSel = sel.end > sel.start;

    menu.appendChild(
      this.makeCategoryRow({
        label: 'Style',
        icon: '✎',
        menuEl: menu,
        anchorRect,
        items: [
          { label: 'Bold (**)', icon: 'B', styleAction: 'bold' },
          { label: 'Italic (*)', icon: 'I', styleAction: 'italic' },
          { label: 'Strikethrough (~~)', icon: 'S', styleAction: 'strike' },
          { label: 'Highlight (==)', icon: '🖍', styleAction: 'highlight' },
          { label: 'Underline ([u])', icon: 'U', styleAction: 'underline' },
          { divider: true },
          { label: 'Inline Code (`)', icon: '</>', styleAction: 'code' },
          { label: 'Math ($)', icon: 'Σ', styleAction: 'math' },
          {
            label: 'Color Ink...',
            icon: '🎨',
            onClick: (rect) => {
              if (this.app.styleDrawer) {
                this.app.styleDrawer.openCustomColorPicker(rect);
              }
            },
          },
          { colorRow: true },
          { label: 'Size 18px', icon: 'A+', styleAction: 'size', styleArg: '18' },
          { divider: true },
          { label: 'Clear formatting', icon: '⌫', styleAction: 'clear-format' },
          {
            label: 'Toggle Style Ribbon',
            icon: '▾',
            onClick: () => {
              if (this.app.styleDrawer) {
                this.app.styleDrawer.toggle();
              }
            },
          },
        ],
      })
    );

    menu.appendChild(
      this.makeCategoryRow({
        label: 'Paragraph',
        icon: '¶',
        menuEl: menu,
        anchorRect,
        items: [
          { label: 'Normal text', icon: 'P', styleAction: 'block', styleArg: 'p' },
          { label: 'Heading 1', icon: 'H1', styleAction: 'block', styleArg: 'h1' },
          { label: 'Heading 2', icon: 'H2', styleAction: 'block', styleArg: 'h2' },
          { label: 'Heading 3', icon: 'H3', styleAction: 'block', styleArg: 'h3' },
          { divider: true },
          { label: 'Bullet list', icon: '•', styleAction: 'block', styleArg: 'ul' },
          { label: 'Numbered list', icon: '1.', styleAction: 'block', styleArg: 'ol' },
          { label: 'Task list', icon: '☑', styleAction: 'block', styleArg: 'task' },
          { label: 'Quote', icon: '❝', styleAction: 'block', styleArg: 'quote' },
          { divider: true },
          { label: 'Header liner ({liner})', icon: '―', styleAction: 'liner' },
        ],
      })
    );

    menu.appendChild(
      this.makeCategoryRow({
        label: 'Insert',
        icon: '+',
        menuEl: menu,
        anchorRect,
        items: [
          { label: 'Image ([img])', icon: '🖼', styleAction: 'img' },
          { label: 'Video ([video])', icon: '▶', styleAction: 'video' },
          { label: 'Iframe ([iframe])', icon: '▣', styleAction: 'iframe' },
          { divider: true },
          { label: 'Inline Sketch', icon: '✎', styleAction: 'sketch' },
          { label: 'Math Block ($$)', icon: 'Σ', styleAction: 'math' },
          { label: '[[Wikilink]]', icon: '⌘', styleAction: 'link' },
          { label: 'Divider (---)', icon: '―', styleAction: 'hr' },
        ],
      })
    );

    menu.appendChild(
      this.makeCategoryRow({
        label: 'Edit',
        icon: '☰',
        menuEl: menu,
        anchorRect,
        items: [
          {
            label: 'Cut',
            icon: '✂',
            disabled: !hasSel,
            muted: !hasSel,
            onClick: () => {
              const text = wasm.sliceUtf16(sel.start, sel.end);
              if (navigator.clipboard) {
                navigator.clipboard.writeText(text).catch(() => {});
              }
              surface.engine.sealUndo();
              surface.applyEdit(sel.start, sel.end, '', sel.start, true);
              surface.focus();
            },
          },
          {
            label: 'Copy',
            icon: '⧉',
            disabled: !hasSel,
            muted: !hasSel,
            onClick: () => {
              const text = wasm.sliceUtf16(sel.start, sel.end);
              if (navigator.clipboard) {
                navigator.clipboard.writeText(text).catch(() => {});
              }
              surface.focus();
            },
          },
          {
            label: 'Paste',
            icon: '📋',
            onClick: async () => {
              try {
                if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
                  const txt = await navigator.clipboard.readText();
                  if (txt && txt.length > 0) {
                    const cur = surface.getSelectionRange();
                    const normalized = surface.normalizePastedColorTags(txt, cur.start);
                    surface.engine.sealUndo();
                    surface.applyEdit(cur.start, cur.end, normalized, cur.start + normalized.length, true);
                    surface.assignMissingSketchIdsInDoc();
                    surface.focus();
                    return;
                  }
                }
              } catch (_) {}
              this.app.statusMessenger('Use Ctrl+V to paste clipboard', 'info');
              surface.focus();
            },
          },
          {
            label: 'Paste as plain text',
            icon: 'T',
            onClick: async () => {
              try {
                if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
                  const txt = await navigator.clipboard.readText();
                  if (txt && txt.length > 0) {
                    const cur = surface.getSelectionRange();
                    surface.engine.sealUndo();
                    surface.applyEdit(cur.start, cur.end, txt, cur.start + txt.length, true);
                    surface.focus();
                    return;
                  }
                }
              } catch (_) {}
              this.app.statusMessenger('Use Ctrl+Shift+V to paste clipboard', 'info');
              surface.focus();
            },
          },
          { divider: true },
          {
            label: 'Select All',
            icon: '▣',
            onClick: () => {
              const total = wasm.getStats(false).totalUtf16;
              surface.setSelection(0, total);
              surface.focus();
            },
          },
          {
            label: 'Undo',
            icon: '↶',
            onClick: () => {
              surface.undo();
              surface.focus();
            },
          },
          {
            label: 'Redo',
            icon: '↷',
            onClick: () => {
              surface.redo();
              surface.focus();
            },
          },
        ],
      })
    );

    const footerHint = document.createElement('div');
    footerHint.className = 'brutalist-context-footer-hint';
    footerHint.textContent = 'Shift+Right-Click: Browser Menu';
    menu.appendChild(footerHint);

    document.body.appendChild(menu);
    this.app.activeContextMenu = menu;

    const menuRect = menu.getBoundingClientRect();
    const posX = Math.min(e.clientX, window.innerWidth - menuRect.width - 8);
    const posY = Math.min(e.clientY, window.innerHeight - menuRect.height - 8);
    menu.style.left = `${Math.max(8, posX)}px`;
    menu.style.top = `${Math.max(8, posY)}px`;
  }
}
