import { Vault } from './db.js';
import { Editor } from './editor.js';
import { GraphModule } from './graph.js';
import { ExportMenu } from './export.js';
import { ColorPicker } from './color-picker.js';
import { SketchManager } from './sketch.js';
import { wasmEngine } from './wasm-engine.js';
import { EditorSurface } from './editor-surface.js';
import { TreeManager } from './tree-manager.js';
import { VaultIOManager } from './vault-io.js';
import { migrateLegacyNote, scopePreviewStyles } from './note-migration.js';
import { SWATCH_SLOT_CHAR, resolveThemeColorToken } from './theme-colors.js';
import { StyleDrawer } from './style-drawer.js';
import { EditorContextMenu } from './editor-context-menu.js';

class CavemanApp {
  constructor() {
    window.app = this;

    this.vault = new Vault();
    this.editorModule = new Editor(this.vault);
    this.graphModule = new GraphModule(this);
    this.exportMenu = new ExportMenu(this);
    this.colorPicker = new ColorPicker();
    this.wasmEngine = wasmEngine;
    this.editorSurface = new EditorSurface(this, this.wasmEngine);
    this.sketchManager = new SketchManager(this);
    this.treeManager = new TreeManager(this);
    this.vaultIO = new VaultIOManager(this);
    this.styleDrawer = new StyleDrawer(this);
    this.editorContextMenu = new EditorContextMenu(this);

    this.notes = [];
    this.publicNotes = [];
    this.currentNote = null;
    this.viewMode = null; // 'preview' | 'editor' | 'canvas'
    this.isNightMode = false;

    // DOM Elements
    this.noteListEl = document.getElementById('note-list');
    this.editorWrapper = document.getElementById('editor-wrapper');
    this.previewEl = document.getElementById('preview');
    this.canvasPanel = document.getElementById('canvas-panel');
    this.titleInput = document.getElementById('note-title');
    this.folderInput = document.getElementById('note-folder');
    this.newNoteBtn = document.getElementById('new-note');
    this.newFolderBtn = document.getElementById('new-folder-btn');
    this.sidebarEl = document.getElementById('sidebar');
    this.togglePreviewBtn = document.getElementById('toggle-preview');
    this.canvasModeBtn = document.getElementById('canvas-mode-btn');
    this.unfoldAllBtn = document.getElementById('unfold-all-btn');
    this.deleteNoteBtn = document.getElementById('delete-note');
    this.exportBtn = document.getElementById('export-btn');
    this.exportNoteBtn = document.getElementById('download-pdf-btn');
    this.importInput = document.getElementById('import-vault');
    this.charCountEl = document.getElementById('char-count');
    this.lastSavedEl = document.getElementById('last-saved');
    this.searchInput = document.getElementById('search-notes');
    this.themeToggle = document.getElementById('theme-control');
    this.viewBtn = document.getElementById('view-btn');
    this.viewMenu = document.getElementById('view-menu');
    this.printBackgroundCheck = document.getElementById('print-background-check');
    this.printContinuousCheck = document.getElementById('print-continuous-check');
    this.dbBtn = document.getElementById('db-btn');
    this.graphBtn = document.getElementById('graph-btn');
    this.dbMenu = document.getElementById('db-menu');
    this.graphMenu = document.getElementById('graph-menu');
    this.statusResizer = document.getElementById('status-resizer');
    this.closeOverlayBtns = document.querySelectorAll('.close-overlay');
    this.paletteGridEl = document.getElementById('settings-palette-grid');
    this.editorSketchWidgets = document.getElementById('editor-sketch-widgets');

    // Search Widget Elements
    this.editorSearchWidget = document.getElementById('editor-search-widget');
    this.editorSearchInput = document.getElementById('editor-search-input');
    this.editorSearchResults = document.getElementById('editor-search-results');
    this.editorSearchNext = document.getElementById('editor-search-next');
    this.editorSearchPrev = document.getElementById('editor-search-prev');
    this.editorSearchClose = document.getElementById('editor-search-close');
    this.editorSearchMatches = [];
    this.currentSearchMatchIndex = -1;

    // Folder Color Filter Elements & State
    this.colorFilterBar = document.getElementById('color-filter-bar');
    this.colorFilterToggle = document.getElementById('color-filter-toggle');
    this.colorFilterLine = document.getElementById('color-filter-line');
    this.colorFilterPanel = document.getElementById('color-filter-panel');
    this.colorFilterSwatches = document.getElementById('color-filter-swatches');
    this.colorFilterAllBtn = document.getElementById('color-filter-all');
    this.colorFilterNoneBtn = document.getElementById('color-filter-none');
    this.isColorFilterOpen = false;

    // Sidebar / Preferences State
    this.collapsedFolders = JSON.parse(localStorage.getItem('caveman-collapsed-folders') || '[]');
    this.customFolders = JSON.parse(localStorage.getItem('caveman-custom-folders') || '[]');
    this.folderSettings = JSON.parse(localStorage.getItem('caveman-folder-settings') || '{}');
    this.DEFAULT_PALETTE = [
      '#ffadad', '#ffd6a5', '#fdffb6', '#caffbf', '#9bf6ff',
      '#a0c4ff', '#bdb2ff', '#ffc6ff', '#fffffc'
    ];
    this.tintPalette = JSON.parse(
      localStorage.getItem('caveman-tint-palette') || JSON.stringify(this.DEFAULT_PALETTE)
    );
    this.activeContextMenu = null;
    this.activePopover = null;
    this.previewJumpBuffer = '';
    this.previewJumpTimer = null;
    this.renamingFolder = null;
    this.renamingNoteId = null;
    this.lastFolderClick = { time: 0, path: null };
    this.lastNoteClick = { time: 0, id: null };
    this.FAST_DBL_CLICK_THRESHOLD = 250;
    this.dblClickRenaming = localStorage.getItem('caveman-dbl-click-rename') !== 'false';
    this.showEditorHighlights = localStorage.getItem('caveman-show-editor-highlights') !== 'false';
    this.showSpellcheck = localStorage.getItem('caveman-spellcheck') !== 'false';

    const allFolderColors = this.getFolderColorPalette().map((c) => c.toLowerCase());
    const savedColorFilter = localStorage.getItem('caveman-folder-color-filter');
    if (savedColorFilter) {
      try {
        const parsed = JSON.parse(savedColorFilter);
        this.activeFolderColors = Array.isArray(parsed)
          ? new Set(parsed.map((c) => String(c).toLowerCase()))
          : new Set(allFolderColors);
      } catch (_) {
        this.activeFolderColors = new Set(allFolderColors);
      }
    } else {
      this.activeFolderColors = new Set(allFolderColors);
    }

    this.imageCache = new Map();
    this.saveTimeout = null;
    this.sketchSaveTimer = null;
    this._statsDebounceTimer = null;
    this._searchDebounceTimer = null;
    this._forkingPublic = false;
    this._dirtyContent = false;
    this._lastSavedTitle = null;
    this._lastSavedFolder = null;

    this.initLazyLoader();
    this.init();

    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (this.editorSurface) {
          this.editorSurface.resize();
          this.editorSurface.syncSketchWidgets();
        }
      });
    }
  }

  initLazyLoader() {
    this.imageObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            this.loadLazyImage(entry.target);
            this.imageObserver.unobserve(entry.target);
          }
        });
      },
      { rootMargin: '200px' }
    );
  }

  async loadLazyImage(imgEl) {
    const imgId = imgEl.dataset.imgId;
    if (!imgId) return;

    if (this.imageCache.has(imgId)) {
      imgEl.src = this.imageCache.get(imgId);
      imgEl.classList.remove('lazy-vault-img');
      return;
    }

    const dataUrl = await this.vault.getImage(imgId);
    if (dataUrl) {
      this.imageCache.set(imgId, dataUrl);
      imgEl.src = dataUrl;
      imgEl.classList.remove('lazy-vault-img');
    }
  }

  async init() {
    try {
      const savedNightMode = localStorage.getItem('caveman-night-mode');
      if (savedNightMode === 'true') {
        this.isNightMode = true;
        document.body.classList.add('night-mode');
        document.documentElement.classList.add('night-mode');
      }
      this.updatePrismTheme();

      await this.wasmEngine.init();
      try {
        const savedDict = JSON.parse(localStorage.getItem('caveman-custom-dict') || '[]');
        if (Array.isArray(savedDict)) {
          savedDict.forEach((w) => {
            if (typeof w === 'string' && w.trim()) this.wasmEngine.addCustomWord(w.trim());
          });
        }
      } catch (_) {}
      await this.vault.init();

      this.editorSurface.onChange = () => this.handleEditorChange();

      await this.loadNotes();

      this.dblClickRenameCheck = document.getElementById('dbl-click-rename-check');
      if (this.dblClickRenameCheck) {
        this.dblClickRenameCheck.checked = this.dblClickRenaming;
      }

      if (this.notes.length > 0) {
        const lastNoteId = localStorage.getItem('caveman-last-note-id');
        const lastNote = this.notes.find((n) => String(n.id) === String(lastNoteId));
        await this.selectNote(lastNote || this.notes[0]);
      } else {
        await this.createNewNote();
      }

      this.treeManager.renderPaletteInSettings();
      this.initColorFilter();

      this.showHighlightsCheck = document.getElementById('show-editor-highlights-check');
      if (this.showHighlightsCheck) {
        this.showHighlightsCheck.checked = this.showEditorHighlights;
      }

      this.showSpellcheckCheck = document.getElementById('show-spellcheck-check');
      if (this.showSpellcheckCheck) {
        this.showSpellcheckCheck.checked = this.showSpellcheck;
      }

      this.nativeEngineCheck = document.getElementById('native-engine-check');
      if (this.nativeEngineCheck) {
        this.nativeEngineCheck.checked = Boolean(this.wasmEngine && this.wasmEngine.ready);
        this.nativeEngineCheck.disabled = true;
      }

      this.attachEventListeners();

      this.loadPublicNotes()
        .then(() => this.loadNotes())
        .catch((err) => console.warn('Scroll acquisition failed', err));
    } catch (err) {
      console.error('CRITICAL: Ancient monolith failed to activate.', err);
    }
  }

  attachEventListeners() {
    window.addEventListener('beforeunload', () => {
      if (this.currentNote && !this.currentNote.isPublic && (this.saveTimeout || this.sketchSaveTimer || this._dirtyContent)) {
        this.flushEditorToCurrentNote(false);
        this.vault.saveNote(this.currentNote);
      }
    });

    window.addEventListener('mousedown', (e) => {
      if (this.activeContextMenu && !this.activeContextMenu.contains(e.target)) {
        this.closeContextMenu();
      }
      if (this.activePopover && !this.activePopover.contains(e.target)) {
        this.activePopover.remove();
        this.activePopover = null;
        this.renderNoteList();
      }
    });

    document.addEventListener('pointerdown', (e) => {
      if (!this.sketchManager || !this.sketchManager.activeWidget) return;
      const target = e.target;
      if (
        target &&
        target.closest &&
        (target.closest('.sketch-widget-block') ||
          target.closest('.sketch-wheel-popover') ||
          target.closest('.sketch-bg-popover'))
      ) {
        return;
      }
      this.sketchManager.bakeAll();
    });

    if (this.sidebarEl) {
      this.sidebarEl.addEventListener('contextmenu', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
        this.openContextMenu(e);
      });
    }

    if (this.newFolderBtn) {
      this.newFolderBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.createNewFolder('');
      });
    }

    if (this.dblClickRenameCheck) {
      this.dblClickRenameCheck.addEventListener('change', () => {
        this.dblClickRenaming = this.dblClickRenameCheck.checked;
        localStorage.setItem('caveman-dbl-click-rename', this.dblClickRenaming);
      });
    }

    if (this.showHighlightsCheck) {
      this.showHighlightsCheck.addEventListener('change', () => {
        this.showEditorHighlights = this.showHighlightsCheck.checked;
        localStorage.setItem('caveman-show-editor-highlights', this.showEditorHighlights);
        if (this.editorSurface) this.editorSurface.requestRender();
      });
    }

    if (this.showSpellcheckCheck) {
      this.showSpellcheckCheck.addEventListener('change', () => {
        this.showSpellcheck = this.showSpellcheckCheck.checked;
        localStorage.setItem('caveman-spellcheck', this.showSpellcheck);
        if (this.editorSurface) this.editorSurface.requestRender();
      });
    }

    // New Note button + long-press easter egg
    let newNoteTimer = null;
    let longPressTriggered = false;

    this.newNoteBtn.addEventListener('pointerdown', () => {
      longPressTriggered = false;
      newNoteTimer = setTimeout(() => {
        this.createCustodesNote();
        longPressTriggered = true;
        this.newNoteBtn.classList.add('easter-egg-trigger');
        setTimeout(() => this.newNoteBtn.classList.remove('easter-egg-trigger'), 500);
      }, 2500);
    });

    const releaseNewNote = () => {
      if (newNoteTimer) {
        clearTimeout(newNoteTimer);
        newNoteTimer = null;
      }
    };
    this.newNoteBtn.addEventListener('pointerup', releaseNewNote);
    this.newNoteBtn.addEventListener('pointerleave', releaseNewNote);
    this.newNoteBtn.addEventListener('click', (e) => {
      if (longPressTriggered) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.createNewNote();
    });

    // Search Widget
    this.editorSearchInput.addEventListener('input', () => this.performSearch());
    this.editorSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) this.goToPrevMatch();
        else this.goToNextMatch();
      } else if (e.key === 'Escape') {
        this.hideSearch();
      }
    });
    this.editorSearchNext.addEventListener('click', () => this.goToNextMatch());
    this.editorSearchPrev.addEventListener('click', () => this.goToPrevMatch());
    this.editorSearchClose.addEventListener('click', () => this.hideSearch());

    // Header / Toolbar Inputs & Actions
    this.titleInput.addEventListener('input', () => this.handleMetadataInput());
    this.folderInput.addEventListener('input', () => this.handleMetadataInput());
    this.togglePreviewBtn.addEventListener('click', () => this.toggleEditorMode());
    this.canvasModeBtn.addEventListener('click', () => this.toggleCanvasMode());
    if (this.unfoldAllBtn) {
      this.unfoldAllBtn.addEventListener('click', () => this.unfoldAllHeadings());
    }
    this.deleteNoteBtn.addEventListener('click', () => this.deleteCurrentNote());

    this.exportBtn.addEventListener('click', () => this.vaultIO.exportVault());
    this.exportNoteBtn.addEventListener('click', () => {
      if (this.viewMode === 'canvas') {
        this.exportMenu.open();
      } else {
        this.vaultIO.exportNoteAsPDF();
      }
    });
    this.importInput.addEventListener('change', (e) => this.vaultIO.importVault(e));
    this.searchInput.addEventListener('input', () => this.renderNoteList());
    this.themeToggle.addEventListener('click', () => this.toggleTheme());

    // Status folder width resizer
    const savedFolderWidth = localStorage.getItem('caveman-folder-width') || '80';
    this.folderInput.style.width = `${savedFolderWidth}px`;
    this.isResizingStatus = false;

    this.statusResizer.addEventListener('mousedown', (e) => {
      this.isResizingStatus = true;
      document.body.style.cursor = 'ew-resize';
      this.statusResizer.classList.add('active');
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isResizingStatus) return;
      const rect = this.folderInput.getBoundingClientRect();
      const newWidth = Math.max(40, Math.min(600, e.clientX - rect.left));
      this.folderInput.style.width = `${newWidth}px`;
      localStorage.setItem('caveman-folder-width', newWidth);
    });

    window.addEventListener('mouseup', () => {
      if (this.isResizingStatus) {
        this.isResizingStatus = false;
        document.body.style.cursor = '';
        this.statusResizer.classList.remove('active');
      }
    });

    window.addEventListener('resize', () => this.handleEditorResize());

    this.previewEl.addEventListener('click', (e) => this.handlePreviewClick(e));

    this.viewBtn.addEventListener('click', () => this.openViewMenu());
    this.printBackgroundCheck.addEventListener('change', () => {
      const checked = this.printBackgroundCheck.checked;
      localStorage.setItem('caveman-print-bg', checked);
      document.body.classList.toggle('print-with-background', checked);
      document.documentElement.classList.toggle('print-with-background', checked);
    });
    this.printContinuousCheck.addEventListener('change', () => {
      const checked = this.printContinuousCheck.checked;
      localStorage.setItem('caveman-print-continuous', checked);
      document.body.classList.toggle('print-continuous', checked);
    });

    this.dbBtn.addEventListener('click', () => this.vaultIO.openDatabaseMenu());
    this.graphBtn.addEventListener('click', () => {
      this.closeOverlays();
      this.graphBtn.classList.add('active');
      this.graphModule.open();
    });

    this.closeOverlayBtns.forEach((btn) =>
      btn.addEventListener('click', () => {
        this.closeOverlays();
        this.graphModule.close();
      })
    );

    document.querySelectorAll('.zoom-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => this.setZoom(e.target.dataset.size));
    });

    const savedZoom = localStorage.getItem('caveman-zoom') || '14';
    this.setZoom(savedZoom);

    const savedPrintBg = localStorage.getItem('caveman-print-bg') === 'true';
    this.printBackgroundCheck.checked = savedPrintBg;
    document.body.classList.toggle('print-with-background', savedPrintBg);
    document.documentElement.classList.toggle('print-with-background', savedPrintBg);

    const savedPrintContinuous = localStorage.getItem('caveman-print-continuous') === 'true';
    this.printContinuousCheck.checked = savedPrintContinuous;
    document.body.classList.toggle('print-continuous', savedPrintContinuous);

    window.addEventListener('beforeprint', () => {
      if (this.currentNote && this.currentNote.title) {
        document.title = this.currentNote.title;
      }
      if (document.body.classList.contains('print-continuous')) {
        const previewHeight = this.previewEl.scrollHeight;
        const heightCm = Math.ceil(previewHeight / 37.8) + 2;
        const style = document.createElement('style');
        style.id = 'continuous-print-style';
        style.innerHTML = `@page { size: 21cm ${heightCm}cm !important; margin: 0 !important; }`;
        document.head.appendChild(style);
      }
    });

    window.addEventListener('afterprint', () => {
      document.title =
        this.currentNote && this.currentNote.title
          ? `${this.currentNote.title} - Fri-ren Notes`
          : 'Fri-ren Notes';
      const style = document.getElementById('continuous-print-style');
      if (style) style.remove();
    });

    document.getElementById('toggle-sidebar-btn').addEventListener('click', () => this.toggleSidebar());
    document.getElementById('purge-vault-btn').addEventListener('click', () => this.vaultIO.purgeVault());
    document.getElementById('purge-images-btn').addEventListener('click', () => this.vaultIO.purgeUnusedImages());

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      const isCtrlOrMeta = e.ctrlKey || e.metaKey;
      const keyLower = e.key ? e.key.toLowerCase() : '';

      if (e.key === 'Escape') {
        this.resetPreviewJump();
        if (this.activeContextMenu) this.closeContextMenu();
        this.closeOverlays();
        this.graphModule.close();
        if (this.editorSearchWidget && !this.editorSearchWidget.classList.contains('hidden')) {
          this.hideSearch();
        }
        return;
      }

      // View/Preview mode: Piano-number percentage scrolling (e.g. 8 -> 8%, 83 -> 83%, 111 -> 100%)
      if (this.viewMode === 'preview' && !isCtrlOrMeta && !e.altKey) {
        const ae = document.activeElement;
        const tag = ae ? ae.tagName : '';
        const isEditable =
          (ae && ae.isContentEditable) || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        const overlayOpen =
          (this.viewMenu && !this.viewMenu.classList.contains('hidden')) ||
          (this.dbMenu && !this.dbMenu.classList.contains('hidden')) ||
          (this.graphMenu && !this.graphMenu.classList.contains('hidden'));

        if (!isEditable && !overlayOpen && !this.activeContextMenu && !this.activePopover) {
          if (/^[0-9]$/.test(e.key)) {
            e.preventDefault();
            this.handlePreviewDigitKey(e.key);
            return;
          }
          if (e.key === 'Enter' && this.previewJumpBuffer.length > 0) {
            e.preventDefault();
            this.commitPreviewDigitJump();
            return;
          }
        }
      }

      if (isCtrlOrMeta && (keyLower === 'p' || e.key === ']')) {
        e.preventDefault();
        this.toggleEditorMode();
        return;
      }
      if (isCtrlOrMeta && keyLower === 'k') {
        e.preventDefault();
        this.toggleCanvasMode();
        return;
      }
      if (isCtrlOrMeta && e.key === '[') {
        e.preventDefault();
        this.toggleSidebar();
        return;
      }
      if (isCtrlOrMeta && keyLower === 'f' && !e.shiftKey) {
        e.preventDefault();
        if (this.viewMode !== 'editor') {
          this.switchView('editor');
        }
        this.showSearch();
        return;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        if (this.editorSearchWidget.classList.contains('hidden')) {
          this.showSearch();
        } else if (e.shiftKey) {
          this.goToPrevMatch();
        } else {
          this.goToNextMatch();
        }
        return;
      }

      // Global undo/redo fallback when sketch is active or canvas isn't eating it
      if (isCtrlOrMeta && (keyLower === 'z' || keyLower === 'y')) {
        if (this.sketchManager && this.sketchManager.activeWidget && !this.sketchManager.activeWidget.isBaked) {
          e.preventDefault();
          if (keyLower === 'y' || e.shiftKey) this.sketchManager.activeWidget.redo();
          else this.sketchManager.activeWidget.undo();
          return;
        }
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        const isProxy = document.activeElement && document.activeElement.id === 'editor-input-proxy';
        if (!isProxy && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) {
          return;
        }
        if (this.viewMode === 'editor') {
          e.preventDefault();
          if (keyLower === 'y' || e.shiftKey) this.editorSurface.redo();
          else this.editorSurface.undo();
        }
      }
    });
  }

  toggleTheme() {
    document.body.classList.toggle('night-mode');
    document.documentElement.classList.toggle('night-mode');
    const isNight = document.body.classList.contains('night-mode');
    this.isNightMode = isNight;
    localStorage.setItem('caveman-night-mode', isNight ? 'true' : 'false');
    this.updatePrismTheme();

    if (this.sketchManager) this.sketchManager.updateTheme(isNight);
    if (this.canvasModule) this.canvasModule.render();
    if (this.editorSurface) this.editorSurface.requestRender();
  }

  updatePrismTheme() {
    const isNight = document.body.classList.contains('night-mode');
    const prismTheme = document.getElementById('prism-theme');
    if (prismTheme) {
      prismTheme.href = isNight ? './lib/prism-tomorrow.min.css' : './lib/prism.min.css';
    }
  }

  async loadPublicNotes() {
    try {
      const response = await fetch(`./server/server.json?_t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      this.publicNotes = [];

      for (const p of data.public_notes) {
        const md = await fetch(`./server/${p.file}?_t=${Date.now()}`, { cache: 'no-store' });
        const content = await md.text();
        this.publicNotes.push({
          ...p,
          id: `public:${p.file}`,
          content,
          updatedAt: Date.now(),
          isPublic: true,
        });
      }
    } catch (_) {
      console.warn('Ancient vault unreachable.');
    }
  }

  async loadNotes() {
    await this.loadPublicNotes();
    const localNotes = await this.vault.getNotes();

    for (const ln of localNotes) {
      if (migrateLegacyNote(ln)) {
        this.vault.saveNote(ln).catch(() => {});
      }
    }

    const publicNotes = this.publicNotes || [];
    const filteredPublic = publicNotes.filter((pn) => {
      const pnPath = (pn.folder || '').toUpperCase() + '/' + pn.title;
      return !localNotes.some(
        (ln) => ((ln.folder || '').toUpperCase() + '/' + ln.title) === pnPath
      );
    });

    this.notes = [...filteredPublic, ...localNotes].map((note) => ({
      ...note,
      _searchIndex: `${note.folder || ''} ${note.title || ''} ${(note.content || '').slice(0, 65536)}`.toLowerCase(),
    }));

    if (this.currentNote) {
      const found = this.notes.find((n) => n.id.toString() === this.currentNote.id.toString());
      if (found) {
        this.currentNote = found;
      }
    }

    this.renderNoteList();
  }

  renderNoteList() {
    this.treeManager.renderNoteList();
  }

  toggleFolder(folderName) {
    this.treeManager.toggleFolder(folderName);
  }

  createNewFolder(parentPath = '') {
    this.treeManager.createNewFolder(parentPath);
  }

  // --- Folder Color Filter ---
  getFolderColorPalette() {
    const list = [...(this.tintPalette || this.DEFAULT_PALETTE)];
    if (!list.includes('')) list.push('');
    while (list.length < 10) list.push('');
    return list.slice(0, 10);
  }

  initColorFilter() {
    if (!this.colorFilterToggle || !this.colorFilterPanel) return;

    this.colorFilterToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleColorFilterDropdown();
    });

    this.colorFilterToggle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const palette = this.getFolderColorPalette();
      const allEnabled = palette.every((c) => this.activeFolderColors.has(c.toLowerCase()));
      this.setAllFolderColors(!allEnabled);
    });

    this.colorFilterToggle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleColorFilterDropdown();
      }
    });

    if (this.colorFilterAllBtn) {
      this.colorFilterAllBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setAllFolderColors(true);
      });
    }

    if (this.colorFilterNoneBtn) {
      this.colorFilterNoneBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setAllFolderColors(false);
      });
    }

    this.renderColorFilterSwatches();
    this.updateColorFilterLineState();
  }

  toggleColorFilterDropdown(forcedState) {
    this.isColorFilterOpen =
      typeof forcedState === 'boolean' ? forcedState : !this.isColorFilterOpen;
    if (this.colorFilterPanel) {
      this.colorFilterPanel.classList.toggle('open', this.isColorFilterOpen);
    }
    if (this.colorFilterToggle) {
      this.colorFilterToggle.classList.toggle('open', this.isColorFilterOpen);
      this.colorFilterToggle.setAttribute('aria-expanded', this.isColorFilterOpen ? 'true' : 'false');
    }
  }

  renderColorFilterSwatches() {
    if (!this.colorFilterSwatches) return;
    this.colorFilterSwatches.innerHTML = '';
    const palette = this.getFolderColorPalette();
    const colorNames = {
      '#ffadad': 'Coral',
      '#ffd6a5': 'Peach',
      '#fdffb6': 'Yellow',
      '#caffbf': 'Green',
      '#9bf6ff': 'Cyan',
      '#a0c4ff': 'Blue',
      '#bdb2ff': 'Purple',
      '#ffc6ff': 'Pink',
      '#fffffc': 'White',
      '': 'No Tint (Default)',
    };

    palette.forEach((color) => {
      const norm = color.toLowerCase();
      const isActive = this.activeFolderColors.has(norm);
      const swatch = document.createElement('div');
      swatch.className = `color-filter-swatch ${isActive ? 'active' : 'toggled-off'} ${!color ? 'empty' : ''}`;
      if (color) swatch.style.backgroundColor = color;
      const label = colorNames[norm] || (color || 'No Tint');
      swatch.title = `${label} - ${isActive ? 'Active (Click to hide folders)' : 'Hidden (Click to show folders)'}`;
      swatch.setAttribute('role', 'checkbox');
      swatch.setAttribute('aria-checked', isActive ? 'true' : 'false');
      swatch.setAttribute('aria-label', `Filter by ${label}`);

      swatch.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleFolderColor(color);
      });
      this.colorFilterSwatches.appendChild(swatch);
    });

    this.updateColorFilterLineState();
  }

  toggleFolderColor(color) {
    const norm = color.toLowerCase();
    if (this.activeFolderColors.has(norm)) this.activeFolderColors.delete(norm);
    else this.activeFolderColors.add(norm);
    this.saveFolderColorFilter();
    this.renderColorFilterSwatches();
    this.renderNoteList();
  }

  setAllFolderColors(enableAll) {
    const palette = this.getFolderColorPalette();
    if (enableAll) this.activeFolderColors = new Set(palette.map((c) => c.toLowerCase()));
    else this.activeFolderColors.clear();
    this.saveFolderColorFilter();
    this.renderColorFilterSwatches();
    this.renderNoteList();
  }

  saveFolderColorFilter() {
    localStorage.setItem('caveman-folder-color-filter', JSON.stringify([...this.activeFolderColors]));
  }

  updateColorFilterLineState() {
    if (!this.colorFilterLine) return;
    const palette = this.getFolderColorPalette();
    const allEnabled = palette.every((c) => this.activeFolderColors.has(c.toLowerCase()));
    this.colorFilterLine.classList.toggle('is-filtering', !allEnabled);
    this.colorFilterToggle?.setAttribute(
      'title',
      allEnabled
        ? 'Filter folders by color - Click to toggle panel'
        : 'Folder color filtering active - Click to toggle panel'
    );
  }

  isFolderColorVisible(folderPath) {
    if (!this.activeFolderColors) return true;
    const settings = this.folderSettings[folderPath] || {};
    const color = (settings.color || '').toLowerCase();
    return this.activeFolderColors.has(color);
  }

  // --- Context Menu ---
  createContextHeader(text) {
    const header = document.createElement('div');
    header.className = 'brutalist-context-header';
    header.textContent = text;
    return header;
  }

  closeContextMenu() {
    if (this.activeContextMenu) {
      this.activeContextMenu.remove();
      this.activeContextMenu = null;
    }
  }

  collectAllFolderPaths(out = []) {
    const set = new Set();
    (this.customFolders || []).forEach((f) => {
      let acc = '';
      f.split('/').forEach((p) => {
        acc = acc ? `${acc}/${p}` : p;
        set.add(acc);
      });
    });
    this.notes.forEach((n) => {
      if (!n.folder) return;
      let acc = '';
      n.folder
        .toUpperCase()
        .split('/')
        .forEach((p) => {
          acc = acc ? `${acc}/${p}` : p;
          set.add(acc);
        });
    });
    set.forEach((p) => out.push(p));
    return out;
  }

  openContextMenu(e) {
    e.preventDefault();
    e.stopPropagation();

    this.closeContextMenu();
    if (this.activePopover) {
      this.activePopover.remove();
      this.activePopover = null;
    }

    const folderEl = e.target.closest('.sidebar-folder-label');
    const noteEl = e.target.closest('.note-item');

    let contextType = 'root';
    let targetFolder = '';
    let targetNote = null;

    if (folderEl && folderEl.dataset.folderPath) {
      contextType = 'folder';
      targetFolder = folderEl.dataset.folderPath;
    } else if (noteEl && noteEl.dataset.noteId) {
      contextType = 'note';
      targetNote = this.notes.find((n) => n.id.toString() === noteEl.dataset.noteId.toString());
      if (targetNote) targetFolder = targetNote.folder || '';
    }

    const menu = document.createElement('div');
    menu.className = 'brutalist-context-menu';
    const items = [];

    if (contextType === 'folder') {
      const folderName = targetFolder.split('/').pop();
      menu.appendChild(this.createContextHeader(`FOLDER: ${folderName}`));
      items.push({ label: '+ Create Document', icon: '📄', action: () => this.createNewNoteInFolder(targetFolder) });
      items.push({ label: '+ Create Folder', icon: '📁', action: () => this.createNewFolder(targetFolder) });
      items.push({
        label: 'Rename Folder',
        icon: '✎',
        action: () => {
          this.renamingFolder = targetFolder;
          this.renderNoteList();
        },
      });
      items.push({
        label: 'Folder Icon & Tint',
        icon: '🎨',
        action: () => this.treeManager.openFolderSettings(targetFolder, folderEl),
      });
      const isCol = this.collapsedFolders.includes(targetFolder);
      items.push({
        label: isCol ? 'Expand Folder' : 'Collapse Folder',
        icon: isCol ? '▼' : '▶',
        action: () => this.toggleFolder(targetFolder),
      });
      items.push({
        label: 'Delete Folder',
        icon: '✕',
        danger: true,
        action: () => this.treeManager.deleteFolder(targetFolder),
      });
    } else if (contextType === 'note') {
      const noteTitle = targetNote && targetNote.title ? targetNote.title : 'Untitled';
      menu.appendChild(this.createContextHeader(`DOC: ${noteTitle}`));
      items.push({ label: '+ Create Document', icon: '📄', action: () => this.createNewNoteInFolder(targetFolder) });
      items.push({ label: '+ Create Folder', icon: '📁', action: () => this.createNewFolder(targetFolder) });
      if (targetNote && !targetNote.isPublic) {
        items.push({
          label: 'Rename Document',
          icon: '✎',
          action: () => {
            this.renamingNoteId = targetNote.id;
            this.renderNoteList();
          },
        });
        items.push({ label: 'Duplicate Document', icon: '⧉', action: () => this.duplicateNote(targetNote) });
        items.push({
          label: 'Delete Document',
          icon: '✕',
          danger: true,
          action: async () => {
            await this.vault.deleteNote(targetNote.id);
            await this.loadNotes();
            if (this.currentNote && this.currentNote.id === targetNote.id) {
              if (this.notes.length > 0) this.selectNote(this.notes[0]);
              else this.createNewNote();
            }
          },
        });
      }
    } else {
      menu.appendChild(this.createContextHeader('PROJECT EXPLORER'));
      items.push({ label: '+ Create Document', icon: '📄', action: () => this.createNewNoteInFolder('') });
      items.push({ label: '+ Create Folder', icon: '📁', action: () => this.createNewFolder('') });
      items.push({
        label: 'Expand All Folders',
        icon: '▼',
        action: () => {
          this.collapsedFolders = [];
          localStorage.setItem('caveman-collapsed-folders', '[]');
          this.renderNoteList();
        },
      });
      items.push({
        label: 'Collapse All Folders',
        icon: '▶',
        action: () => {
          const allFolderPaths = [];
          this.collectAllFolderPaths(allFolderPaths);
          this.collapsedFolders = allFolderPaths;
          localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
          this.renderNoteList();
        },
      });
    }

    items.forEach((item) => {
      const btn = document.createElement('div');
      btn.className = `brutalist-context-item ${item.danger ? 'danger' : ''}`;

      const iconSpan = document.createElement('span');
      iconSpan.className = 'context-item-icon';
      iconSpan.textContent = item.icon || '';
      btn.appendChild(iconSpan);

      const labelSpan = document.createElement('span');
      labelSpan.className = 'context-item-label';
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);

      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.closeContextMenu();
        item.action();
      });
      menu.appendChild(btn);
    });

    document.body.appendChild(menu);
    this.activeContextMenu = menu;

    const menuRect = menu.getBoundingClientRect();
    let posX = Math.min(e.clientX, window.innerWidth - menuRect.width - 8);
    let posY = Math.min(e.clientY, window.innerHeight - menuRect.height - 8);
    menu.style.left = `${Math.max(8, posX)}px`;
    menu.style.top = `${Math.max(8, posY)}px`;
  }

  openEditorContextMenu(e, clickU16) {
    if (this.editorContextMenu) {
      this.editorContextMenu.open(e, clickU16);
    }
  }

  // --- Note Lifecycle ---
  async createNewNote() {
    await this.flushEditorToCurrentNote(true);
    const note = {
      title: '',
      folder: '',
      content: '',
      foldedHeaders: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    note._searchIndex = '  ';
    const id = await this.vault.saveNote(note);
    note.id = id;
    this.notes.push(note);
    await this.selectNote(note);
  }

  async createNewNoteInFolder(folderPath = '') {
    await this.flushEditorToCurrentNote(true);
    const note = {
      title: '',
      folder: folderPath,
      content: '',
      foldedHeaders: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    note._searchIndex = `${note.folder}  `.toLowerCase();
    const id = await this.vault.saveNote(note);
    note.id = id;
    this.notes.push(note);

    if (folderPath) {
      let acc = '';
      folderPath.split('/').forEach((p) => {
        acc = acc ? `${acc}/${p}` : p;
        this.collapsedFolders = this.collapsedFolders.filter((f) => f !== acc);
      });
      localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
    }

    await this.selectNote(note);
    this.titleInput.focus();
  }

  async duplicateNote(note) {
    if (!note) return;
    await this.flushEditorToCurrentNote(true);
    const dupTitle = note.title ? `${note.title} (COPY)` : 'Untitled (COPY)';
    const dup = {
      title: dupTitle,
      folder: note.folder || '',
      content: note.content || '',
      foldedHeaders: Array.isArray(note.foldedHeaders) ? note.foldedHeaders.slice() : [],
      sketches: note.sketches ? structuredClone(note.sketches) : undefined,
      canvasData: note.canvasData ? structuredClone(note.canvasData) : undefined,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    dup._searchIndex = `${dup.folder} ${dup.title} ${dup.content.slice(0, 65536)}`.toLowerCase();
    const id = await this.vault.saveNote(dup);
    dup.id = id;
    this.notes.push(dup);
    await this.selectNote(dup);
  }

  async createCustodesNote() {
    await this.flushEditorToCurrentNote(true);
    const content = `<div class="imperial-records-container">
  <div class="imperial-header">
    <img src="./server/adeptus_custodes_icon_330x192.png" class="imperial-seal" alt="Adeptus Custodes Seal" />
    <div class="header-data">
      <div>++++ TRANSMITTED: +[REDACTED]+ ++++</div>
      <div>++++ RECEIVED: +SOL SYSTEM+ ++++</div>
      <br/>
      <div>++++ FROM: ADEPTUS CUSTODES // TALONS OF THE EMPEROR ++++</div>
      <div>++++ TO: ALL LOYAL SUBJECTS OF THE IMPERIUM ++++</div>
    </div>
  </div>

  <div class="imperial-titles">
    <h1 class="imperial-title-main">✠ ADEPTUS CUSTODES ✠</h1>
    <h2 class="imperial-title-sub">✵ OFFICIAL NOTIFICATION ✵</h2>
    <h3 class="imperial-title-will">BY THE WILL OF THE IMMORTAL EMPEROR OF MANKIND</h3>
  </div>

  <hr class="imperial-hr" />

  | Squad Designation | Regiment Name | Logistics Rating | Information |
  | :--- | :--- | :--- | :--- |
  | **THE GILDED HOST** | 1st Guard | **EXTREMIS** | SECTOR SECURED |

  <hr class="imperial-hr" />

  <h3 class="imperial-section-header">PERSONNEL STATUS RECORD</h3>

  | NAME | STATUS | DEMEANOUR | CAUSE OF DEATH |
  | :--- | :--- | :--- | :--- |
  | **Shield-Captain Tyvar** | ACTIVE | RESOLUTE | - |
  | **Custode Valerian** | ACTIVE | STOIC | - |
  | **Sister Aleya** | ACTIVE | SILENT | - |
  | **Venerable Contemptor** | DORMANT | ANCIENT | - |

  <hr class="imperial-hr" />

  <blockquote class="imperial-quote">
    <strong>"THOUGHT FOR THE DAY: Wisdom is the beginning of fear."</strong>
  </blockquote>

  <hr class="imperial-hr" />

  <div class="imperial-footer">
    <p><em>Verified by the Inquisition.</em></p>
    <p class="final-seal"><strong>✠ IN THE EMPEROR'S NAME ✠</strong></p>
  </div>
</div>`;

    const note = {
      title: 'ADEPTUS CUSTODES - OFFICIAL NOTICE',
      folder: 'IMPERIAL RECORDS',
      content,
      lastViewMode: 'preview',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    note._searchIndex = `${note.folder} ${note.title} ${note.content}`.toLowerCase();

    const id = await this.vault.saveNote(note);
    note.id = id;
    this.notes.push(note);
    await this.selectNote(note);
    this.switchView('preview');
  }

  async selectNote(note) {
    if (!note) return;
    this.hideSearch(false);

    if (this.currentNote && !this.currentNote.isPublic && this.currentNote !== note) {
      await this.flushEditorToCurrentNote(true);
    }

    if (this.sketchManager) {
      this.sketchManager.bakeAll();
      this.sketchManager.clearWidgets();
    }

    if (note.isPublic && note.file) {
      try {
        const res = await fetch(`./server/${note.file}?_t=${Date.now()}`, { cache: 'no-store' });
        if (res.ok) {
          note.content = await res.text();
        }
      } catch (err) {
        console.warn('Could not fetch fresh public note:', err);
      }
    }

    if (!note.isPublic && migrateLegacyNote(note)) {
      this.vault.saveNote(note).catch(() => {});
    }

    this.currentNote = note;
    this._dirtyContent = false;
    this.titleInput.value = note.title || '';
    this.folderInput.value = note.folder || '';
    document.title = note.title ? `${note.title} - Fri-ren Notes` : 'Fri-ren Notes';
    localStorage.setItem('caveman-last-note-id', note.id);

    this.editorSurface.searchMatches = [];
    this.editorSurface.currentSearchIndex = -1;
    this.editorSurface.loadText(note.content || '', Array.isArray(note.foldedHeaders) ? note.foldedHeaders : []);

    // Reset delete button
    this.confirmDelete = false;
    this.deleteNoteBtn.textContent = 'Delete';
    this.deleteNoteBtn.classList.remove('btn-danger');
    if (this.deleteTimeout) clearTimeout(this.deleteTimeout);
    this.deleteNoteBtn.style.display = note.isPublic ? 'none' : 'block';

    this.renderNoteList();

    if (!this.canvasModule && window.CanvasLite) {
      this.canvasModule = new window.CanvasLite('canvas-lite-root', (data) => this.handleCanvasChange(data));
    }
    if (this.canvasModule) {
      this.canvasModule.setData(note.canvasData);
    }

    const lastMode = note.lastViewMode || 'preview';
    this.switchView(lastMode);

    if (lastMode === 'preview') this.updatePreview();
    this.updateStats();
    this.previewEl.scrollTop = 0;
  }

  flushEditorToCurrentNote(saveToVault = false) {
    if (!this.currentNote || this.currentNote.isPublic) return Promise.resolve();

    let changed = false;
    if (this.wasmEngine.ready) {
      const content = this.editorSurface.getText();
      if (this.currentNote.content !== content) {
        this.currentNote.content = content;
        changed = true;
      }
      const nextFolds = this.wasmEngine.getFoldedHeaders();
      const prevFolds = Array.isArray(this.currentNote.foldedHeaders) ? this.currentNote.foldedHeaders : [];
      if (
        nextFolds.length !== prevFolds.length ||
        nextFolds.some((v, idx) => v !== prevFolds[idx])
      ) {
        this.currentNote.foldedHeaders = nextFolds;
        changed = true;
      }
    }

    if (this.titleInput && this.currentNote.title !== this.titleInput.value) {
      this.currentNote.title = this.titleInput.value;
      changed = true;
    }
    if (this.folderInput && this.currentNote.folder !== this.folderInput.value) {
      this.currentNote.folder = this.folderInput.value;
      changed = true;
    }

    if (changed || this._dirtyContent) {
      this._dirtyContent = false;
      this.currentNote.updatedAt = Date.now();
      this.currentNote._searchIndex = `${this.currentNote.folder || ''} ${this.currentNote.title || ''} ${(this.currentNote.content || '').slice(0, 65536)}`.toLowerCase();
      if (saveToVault) {
        clearTimeout(this.saveTimeout);
        this.saveTimeout = null;
        return this.vault.saveNote(this.currentNote).then(() => {
          if (this.lastSavedEl) {
            this.lastSavedEl.textContent = `Saved: ${new Date().toLocaleTimeString()}`;
          }
        });
      }
    }
    return Promise.resolve();
  }

  async forkPublicNoteIfNeeded() {
    if (!this.currentNote || !this.currentNote.isPublic || this._forkingPublic) return false;
    this._forkingPublic = true;
    try {
      const sel = this.editorSurface ? this.editorSurface.getSelectionRange() : { anchor: 0, focus: 0 };
      const scrollTop = this.editorSurface ? this.editorSurface.scrollTop : 0;
      const foldedHeaders = this.wasmEngine.ready ? this.wasmEngine.getFoldedHeaders() : [];
      const content = this.wasmEngine.ready ? this.editorSurface.getText() : (this.currentNote.content || '');

      const newNote = {
        title: this.titleInput ? this.titleInput.value : this.currentNote.title,
        folder: this.folderInput ? this.folderInput.value : this.currentNote.folder,
        content,
        foldedHeaders,
        sketches: this.currentNote.sketches ? structuredClone(this.currentNote.sketches) : undefined,
        canvasData: this.currentNote.canvasData ? structuredClone(this.currentNote.canvasData) : undefined,
        lastViewMode: this.viewMode || 'editor',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      const newId = await this.vault.saveNote(newNote);
      newNote.id = newId;
      newNote._searchIndex = `${newNote.folder || ''} ${newNote.title || ''} ${newNote.content.slice(0, 65536)}`.toLowerCase();

      this.currentNote = newNote;
      localStorage.setItem('caveman-last-note-id', newNote.id);
      this.deleteNoteBtn.style.display = 'block';
      await this.loadNotes();

      // Re-anchor selection & scroll without resetting viewport
      if (this.editorSurface && this.viewMode === 'editor') {
        this.editorSurface.setSelection(sel.anchor, sel.focus, false);
        this.editorSurface.setScrollTop(scrollTop);
        this.editorSurface.syncSketchWidgets();
      }
      return true;
    } finally {
      this._forkingPublic = false;
    }
  }

  handleEditorChange() {
    if (!this.currentNote) return;

    if (this.currentNote.isPublic) {
      this.forkPublicNoteIfNeeded();
      return;
    }

    this._dirtyContent = true;
    this.currentNote.content = this.editorSurface.getText();
    this.currentNote.foldedHeaders = this.wasmEngine.getFoldedHeaders();
    this.currentNote.updatedAt = Date.now();
    this.currentNote._searchIndex = `${this.currentNote.folder || ''} ${this.currentNote.title || ''} ${this.currentNote.content.slice(0, 65536)}`.toLowerCase();

    if (this.viewMode === 'preview') {
      this.updatePreview();
    }

    clearTimeout(this._statsDebounceTimer);
    this._statsDebounceTimer = setTimeout(() => this.updateStats(), 200);

    if (this.editorSearchWidget && !this.editorSearchWidget.classList.contains('hidden')) {
      clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = setTimeout(() => this.performSearch(false), 150);
    }

    this.scheduleNoteSave();
  }

  handleMetadataInput() {
    if (!this.currentNote) return;

    const newTitle = this.titleInput.value;
    const newFolder = this.folderInput.value;
    document.title = newTitle ? `${newTitle} - Fri-ren Notes` : 'Fri-ren Notes';

    if (this.currentNote.title === newTitle && this.currentNote.folder === newFolder) return;

    if (this.currentNote.isPublic) {
      this.forkPublicNoteIfNeeded();
      return;
    }

    this._dirtyContent = true;
    this.currentNote.title = newTitle;
    this.currentNote.folder = newFolder;
    this.currentNote.updatedAt = Date.now();
    this.currentNote._searchIndex = `${newFolder} ${newTitle} ${(this.currentNote.content || '').slice(0, 65536)}`.toLowerCase();

    if (this.viewMode === 'preview') this.updatePreview();
    this.scheduleNoteSave();
  }

  scheduleNoteSave() {
    clearTimeout(this.saveTimeout);
    if (this.lastSavedEl) this.lastSavedEl.textContent = 'Saving...';
    this.saveTimeout = setTimeout(async () => {
      this.saveTimeout = null;
      if (!this.currentNote || this.currentNote.isPublic) return;
      this.flushEditorToCurrentNote(false);
      await this.vault.saveNote(this.currentNote);
      if (this._lastSavedTitle !== this.currentNote.title || this._lastSavedFolder !== this.currentNote.folder) {
        this._lastSavedTitle = this.currentNote.title;
        this._lastSavedFolder = this.currentNote.folder;
        this.renderNoteList();
      }
      if (this.lastSavedEl) {
        this.lastSavedEl.textContent = `Saved: ${new Date().toLocaleTimeString()}`;
      }
    }, 600);
  }

  scheduleSketchSave() {
    if (!this.currentNote) return;
    if (this.currentNote.isPublic) {
      this.forkPublicNoteIfNeeded();
      return;
    }
    this.currentNote.updatedAt = Date.now();
    clearTimeout(this.sketchSaveTimer);
    this.sketchSaveTimer = setTimeout(() => {
      this.sketchSaveTimer = null;
      if (this.currentNote && !this.currentNote.isPublic) {
        this.vault.saveNote(this.currentNote).catch(() => {});
        if (this.lastSavedEl) {
          this.lastSavedEl.textContent = `Saved: ${new Date().toLocaleTimeString()}`;
        }
      }
    }, 250);
  }

  // Non-destructive fold metadata persistence (no markdown mutation)
  persistFoldMetadataOnly() {
    if (!this.currentNote || !this.wasmEngine.ready) return;
    this.currentNote.foldedHeaders = this.wasmEngine.getFoldedHeaders();
    this.currentNote.updatedAt = Date.now();
    this.updateStats();
    if (!this.currentNote.isPublic) {
      this.vault
        .saveNote(this.currentNote)
        .then(() => {
          if (this.lastSavedEl) {
            this.lastSavedEl.textContent = `Saved: ${new Date().toLocaleTimeString()}`;
          }
        })
        .catch(() => {});
    }
  }

  foldAllHeadings() {
    if (!this.wasmEngine.ready || !this.editorSurface) return;
    this.wasmEngine.foldAll();
    this.editorSurface.clampScroll();
    this.editorSurface.syncSketchWidgets();
    this.editorSurface.syncDependents();
    this.editorSurface.requestRender();
    this.persistFoldMetadataOnly();
  }

  unfoldAllHeadings() {
    if (!this.wasmEngine.ready || !this.editorSurface) return;
    this.wasmEngine.unfoldAll();
    this.editorSurface.clampScroll();
    this.editorSurface.syncSketchWidgets();
    this.editorSurface.syncDependents();
    this.editorSurface.requestRender();
    this.persistFoldMetadataOnly();
  }

  async handleCanvasChange(data) {
    if (!this.currentNote) return;
    if (this.currentNote.isPublic) {
      this.currentNote.canvasData = data;
      await this.forkPublicNoteIfNeeded();
      return;
    }
    this.currentNote.canvasData = data;
    this.currentNote.updatedAt = Date.now();
    await this.vault.saveNote(this.currentNote);
    if (this.lastSavedEl) {
      this.lastSavedEl.textContent = `Saved: ${new Date().toLocaleTimeString()}`;
    }
  }

  updateStats() {
    if (!this.charCountEl) return;
    if (this.wasmEngine && this.wasmEngine.ready) {
      const stats = this.wasmEngine.getStats(true);
      const foldSuffix = stats.foldedCount > 0 ? ` | Folds: ${stats.foldedCount}` : '';
      this.charCountEl.textContent = `Chars: ${stats.totalUtf16} | Words: ${stats.totalWords} | Lines: ${stats.totalLines}${foldSuffix} [RUST/WASM]`;
      return;
    }
    const len = this.currentNote && this.currentNote.content ? this.currentNote.content.length : 0;
    this.charCountEl.textContent = `Chars: ${len}`;
  }

  // --- Preview, Wikilinks & Interactive Task Checkboxes ---
  async handlePreviewClick(e) {
    const target = e.target;
    const wikilink = target.closest('.wikilink');
    if (wikilink) {
      const title = wikilink.dataset.target;
      await this.navigateToNote(title);
      return;
    }

    if (target.tagName === 'INPUT' && target.type === 'checkbox' && this.currentNote) {
      const allCheckboxes = Array.from(this.previewEl.querySelectorAll('input[type="checkbox"]'));
      const targetIndex = allCheckboxes.indexOf(target);
      if (targetIndex === -1) return;

      const isChecked = target.checked;
      const content = this.wasmEngine.ready ? this.editorSurface.getText() : (this.currentNote.content || '');
      const lines = content.split('\n');
      const taskPattern = /^(\s*(?:[-*+•]|\d+\.)\s+)\[([ xX])\]/;
      let currentCheckboxIndex = 0;

      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(taskPattern);
        if (match) {
          if (currentCheckboxIndex === targetIndex) {
            const markCol = match[1].length;
            const rep = `[${isChecked ? 'x' : ' '}]`;
            if (this.wasmEngine.ready) {
              const startU16 = this.wasmEngine.lineColToUtf16(i, markCol);
              this.editorSurface.applyEdit(startU16, startU16 + 3, rep, null, true);
            } else {
              lines[i] = `${match[1]}${rep}${lines[i].slice(match[0].length)}`;
              this.currentNote.content = lines.join('\n');
              await this.vault.saveNote(this.currentNote);
            }
            return;
          }
          currentCheckboxIndex++;
        }
      }
    }
  }

  async navigateToNote(title) {
    let targetNote = this.notes.find((n) => {
      const fullPath = ((n.folder || '').toUpperCase() ? (n.folder || '').toUpperCase() + '/' : '') + n.title;
      const searchTitle = title.toUpperCase();
      return (n.title || '').toUpperCase() === searchTitle || fullPath.toUpperCase() === searchTitle;
    });

    if (!targetNote) {
      targetNote = this.notes.find((n) => (n.title || '').toLowerCase() === title.toLowerCase());
    }

    if (!targetNote) {
      this.renderMissingNoteUI(title);
      return;
    }
    await this.selectNote(targetNote);
  }

  renderMissingNoteUI(title) {
    this.previewEl.innerHTML = `
      <div class="missing-note-container">
        <div class="missing-note-card">
          <div class="missing-note-icon">?</div>
          <h1 class="missing-note-title">NOTE NOT FOUND</h1>
          <p class="missing-note-path">Path: <code>${this.escapeHtml(title)}</code></p>
          <p>The wisdom you seek has not been inscribed in the vault yet.</p>
          <div class="missing-note-actions">
            <button id="create-missing-note" class="btn btn-brutalist">CREATE IT</button>
            <button id="cancel-missing-note" class="btn">GO BACK</button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('create-missing-note').onclick = async () => {
      const parts = title.split('/');
      const newTitle = parts.pop();
      const newFolder = parts.join('/').toUpperCase();
      const note = {
        title: newTitle,
        folder: newFolder,
        content: `# ${newTitle}\n\nLinked from [[${this.currentNote ? this.currentNote.title : ''}]]`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const id = await this.vault.saveNote(note);
      note.id = id;
      await this.loadNotes();
      const target = this.notes.find((n) => n.id === id);
      if (target) await this.selectNote(target);
    };

    document.getElementById('cancel-missing-note').onclick = () => this.updatePreview();
  }

  async updatePreview() {
    if (!this.currentNote) return;

    this.previewEl.classList.toggle('imperial-records', this.currentNote.folder === 'IMPERIAL RECORDS');

    let html = await this.editorModule.processMarkdown(this.currentNote.content || '');
    html = scopePreviewStyles(html);

    const mention = `[[${this.currentNote.title}]]`;
    const backlinks = this.notes.filter(
      (n) => n.id !== this.currentNote.id && (n.content || '').includes(mention)
    );

    if (backlinks.length > 0) {
      html += `
        <div class="backlinks-section">
          <h4>LINKED MENTIONS (${backlinks.length})</h4>
          <div class="backlinks-list">
            ${backlinks
              .map(
                (bn) => `
              <div class="backlink-item wikilink" data-target="${this.escapeHtml(bn.title || '')}">
                <span class="bn-title">${this.escapeHtml(bn.title || 'Untitled')}</span>
                <span class="bn-folder">${this.escapeHtml(bn.folder || 'root')}</span>
              </div>`
              )
              .join('')}
          </div>
        </div>
      `;
    }

    this.previewEl.innerHTML = html;

    this.previewEl.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
      const text = h.textContent.trim();
      const letters = text.replace(/[^a-zA-Z]/g, '');
      if (letters.length > 0 && letters === letters.toUpperCase()) {
        h.classList.add('header-allcaps');
      }
    });

    this.previewEl.querySelectorAll('.lazy-vault-img').forEach((img) => {
      this.imageObserver.observe(img);
    });
  }

  resetPreviewJump() {
    if (this.previewJumpTimer) {
      clearTimeout(this.previewJumpTimer);
      this.previewJumpTimer = null;
    }
    this.previewJumpBuffer = '';
  }

  handlePreviewDigitKey(digit) {
    if (this.previewJumpTimer) {
      clearTimeout(this.previewJumpTimer);
      this.previewJumpTimer = null;
    }
    this.previewJumpBuffer += digit;

    if (this.previewJumpBuffer.length >= 3) {
      this.commitPreviewDigitJump();
      return;
    }

    this.previewJumpTimer = setTimeout(() => {
      this.commitPreviewDigitJump();
    }, 320);
  }

  commitPreviewDigitJump() {
    if (!this.previewJumpBuffer) {
      this.resetPreviewJump();
      return;
    }
    const rawVal = parseInt(this.previewJumpBuffer, 10);
    const pct = Number.isFinite(rawVal) ? Math.max(0, Math.min(100, rawVal)) : 0;
    this.resetPreviewJump();
    this.scrollPreviewToPercent(pct);
  }

  scrollPreviewToPercent(pct) {
    if (!this.previewEl) return;
    const maxScroll = Math.max(0, this.previewEl.scrollHeight - this.previewEl.clientHeight);
    const targetTop = Math.round((maxScroll * pct) / 100);
    this.previewEl.scrollTo({ top: targetTop, behavior: 'smooth' });
  }

  switchView(mode) {
    this.resetPreviewJump();
    if (this.colorPicker) this.colorPicker.close();
    if (this.viewMode === mode && this.currentNote?.lastViewMode === mode) {
      if (mode === 'editor' && this.editorSurface) {
        this.editorSurface.resize();
        this.editorSurface.syncSketchWidgets();
      }
      return;
    }

    if (this.viewMode === 'editor' && mode !== 'editor') {
      if (this.sketchManager) this.sketchManager.bakeAll();
      this.flushEditorToCurrentNote(true);
    }

    this.viewMode = mode;
    if (this.currentNote && !this.currentNote.isPublic) {
      this.currentNote.lastViewMode = mode;
      this.vault.saveNote(this.currentNote).catch(() => {});
    }

    this.editorWrapper.classList.add('hidden');
    this.previewEl.classList.add('hidden');
    this.canvasPanel.classList.add('hidden');

    if (this.styleDrawer) {
      this.styleDrawer.onViewModeChange(mode);
    }

    this.togglePreviewBtn.classList.remove('active');
    this.canvasModeBtn.classList.remove('active');

    if (mode === 'editor') {
      this.editorWrapper.classList.remove('hidden');
      this.togglePreviewBtn.textContent = 'View';
      this.editorSurface.resize();
      this.editorSurface.syncSketchWidgets();
      if (this.sketchManager) this.sketchManager.bakeAll();
      requestAnimationFrame(() => {
        if (this.viewMode === 'editor') {
          this.editorSurface.resize();
          this.editorSurface.syncSketchWidgets();
          this.editorSurface.requestRender();
        }
      });
    } else if (mode === 'preview') {
      this.previewEl.classList.remove('hidden');
      this.previewEl.scrollTop = 0;
      this.togglePreviewBtn.textContent = 'Edit';
      this.togglePreviewBtn.classList.add('active');
      this.updatePreview();
    } else if (mode === 'canvas') {
      this.canvasPanel.classList.remove('hidden');
      this.canvasModeBtn.classList.add('active');
      if (this.canvasModule) {
        this.canvasModule.onResize();
        this.canvasModule.render();
      }
    }
  }

  toggleEditorMode() {
    this.switchView(this.viewMode === 'editor' ? 'preview' : 'editor');
  }

  toggleCanvasMode() {
    this.switchView(this.viewMode === 'canvas' ? 'preview' : 'canvas');
  }

  async deleteCurrentNote() {
    if (!this.currentNote || this.currentNote.isPublic) return;

    if (!this.confirmDelete) {
      this.confirmDelete = true;
      this.deleteNoteBtn.textContent = 'REALLY?';
      this.deleteNoteBtn.classList.add('btn-danger');
      this.deleteTimeout = setTimeout(() => {
        this.confirmDelete = false;
        this.deleteNoteBtn.textContent = 'Delete';
        this.deleteNoteBtn.classList.remove('btn-danger');
      }, 3000);
      return;
    }

    clearTimeout(this.deleteTimeout);
    this.confirmDelete = false;
    this.deleteNoteBtn.textContent = 'Delete';
    this.deleteNoteBtn.classList.remove('btn-danger');

    await this.vault.deleteNote(this.currentNote.id);
    this.currentNote = null;
    await this.loadNotes();
    if (this.notes.length > 0) {
      await this.selectNote(this.notes[0]);
    } else {
      await this.createNewNote();
    }
  }

  // --- Image Paste Into Editor ---
  async handlePastedImageBlob(blob) {
    if (!blob) return;
    const noteIdOnStart = this.currentNote ? this.currentNote.id : null;

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 1920;
        let width = img.width;
        let height = img.height;

        if (width > MAX_WIDTH) {
          height *= MAX_WIDTH / width;
          width = MAX_WIDTH;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/png');
        const imgId = this.editorModule.generateImageId();
        this.imageCache.set(imgId, dataUrl);
        await this.vault.saveImage(imgId, dataUrl);

        const reference = `![[${imgId}]]`;
        if (this.currentNote && this.currentNote.id === noteIdOnStart && this.wasmEngine.ready) {
          const curSel = this.editorSurface.getSelectionRange();
          const s = curSel.start;
          const e = curSel.end;
          this.editorSurface.applyEdit(s, e, reference, s + reference.length, true);
          this.editorSurface.focus();
        } else {
          const originalNote = this.notes.find((n) => n.id === noteIdOnStart);
          if (originalNote && !originalNote.isPublic) {
            originalNote.content = (originalNote.content || '') + (originalNote.content ? '\n\n' : '') + reference;
            originalNote.updatedAt = Date.now();
            await this.vault.saveNote(originalNote);
            this.renderNoteList();
          }
        }
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(blob);
  }

  // --- Overlays, Zoom, Sidebar & Layout ---
  openViewMenu() {
    this.closeOverlays();
    this.viewMenu.classList.remove('hidden');
    this.viewBtn.classList.add('active');
  }

  closeOverlays() {
    this.viewMenu.classList.add('hidden');
    this.dbMenu.classList.add('hidden');
    this.graphMenu.classList.add('hidden');
    this.viewBtn.classList.remove('active');
    this.dbBtn.classList.remove('active');
    this.graphBtn.classList.remove('active');
  }

  handleEditorResize() {
    if (this.viewMode === 'editor' && this.editorSurface) {
      this.editorSurface.resize();
      this.editorSurface.syncSketchWidgets();
    } else if (this.viewMode === 'canvas' && this.canvasModule) {
      this.canvasModule.onResize();
    }
  }

  setZoom(size) {
    const s = parseInt(size, 10) || 14;
    const lh = Math.round(s * 1.6);
    localStorage.setItem('caveman-zoom', size);
    document.documentElement.style.setProperty('--zoom-scale', s + 'px');
    document.documentElement.style.setProperty('--editor-line-height', lh + 'px');
    document.querySelectorAll('.zoom-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.size === String(size));
    });
    if (this.editorSurface) {
      this.editorSurface.setFontSize(s);
      this.editorSurface.syncSketchWidgets();
    }
  }

  toggleSidebar() {
    if (this.sidebarEl) this.sidebarEl.classList.toggle('hidden');
    this.handleEditorResize();
    setTimeout(() => this.handleEditorResize(), 50);
  }

  // --- Search Widget ---
  showSearch() {
    this.editorSearchWidget.classList.remove('hidden');
    if (this.wasmEngine.ready && this.editorSurface) {
      const sel = this.editorSurface.getSelectionRange();
      if (sel.end > sel.start && sel.end - sel.start < 200) {
        const selectedText = this.wasmEngine.sliceUtf16(sel.start, sel.end);
        if (selectedText && selectedText.trim().length > 0 && !selectedText.includes('\n')) {
          this.editorSearchInput.value = selectedText;
        }
      }
    }
    this.editorSearchInput.focus();
    this.editorSearchInput.select();
    this.performSearch(true);
  }

  hideSearch(refocusEditor = true) {
    if (!this.editorSearchWidget) return;
    this.editorSearchWidget.classList.add('hidden');
    this.editorSearchMatches = [];
    this.currentSearchMatchIndex = -1;
    if (this.editorSurface) {
      this.editorSurface.searchMatches = [];
      this.editorSurface.currentSearchIndex = -1;
      this.editorSurface.requestRender();
      if (refocusEditor && this.viewMode === 'editor') {
        this.editorSurface.focus();
      }
    }
  }

  performSearch(shouldJump = true) {
    const query = this.editorSearchInput.value;
    if (!query || query.length < 1 || !this.wasmEngine.ready) {
      this.editorSearchMatches = [];
      this.currentSearchMatchIndex = -1;
      this.editorSurface.searchMatches = [];
      this.editorSurface.currentSearchIndex = -1;
      this.editorSurface.requestRender();
      this.updateSearchUI();
      return;
    }

    this.editorSearchMatches = this.wasmEngine.search(query, false);
    this.editorSurface.searchMatches = this.editorSearchMatches;

    if (this.editorSearchMatches.length > 0) {
      if (this.currentSearchMatchIndex === -1 || this.currentSearchMatchIndex >= this.editorSearchMatches.length || shouldJump) {
        this.currentSearchMatchIndex = 0;
      }
      this.editorSurface.currentSearchIndex = this.currentSearchMatchIndex;
      if (shouldJump) {
        this.highlightMatch(false);
      } else {
        this.editorSurface.requestRender();
      }
    } else {
      this.currentSearchMatchIndex = -1;
      this.editorSurface.currentSearchIndex = -1;
      this.editorSurface.requestRender();
    }
    this.updateSearchUI();
  }

  updateSearchUI() {
    const total = this.editorSearchMatches.length;
    const current = total > 0 ? this.currentSearchMatchIndex + 1 : 0;
    this.editorSearchResults.textContent = `${current}/${total}`;
  }

  highlightMatch(stealFocus = false) {
    if (this.currentSearchMatchIndex < 0 || this.currentSearchMatchIndex >= this.editorSearchMatches.length) return;
    const match = this.editorSearchMatches[this.currentSearchMatchIndex];
    this.editorSurface.currentSearchIndex = this.currentSearchMatchIndex;
    this.editorSurface.scrollToLine(match.lineIdx, true);
    this.editorSurface.setSelection(match.start, match.end, false);
    if (stealFocus) this.editorSurface.focus();
  }

  goToNextMatch() {
    if (this.editorSearchMatches.length === 0) return;
    this.currentSearchMatchIndex = (this.currentSearchMatchIndex + 1) % this.editorSearchMatches.length;
    this.highlightMatch(false);
    this.updateSearchUI();
  }

  goToPrevMatch() {
    if (this.editorSearchMatches.length === 0) return;
    this.currentSearchMatchIndex =
      (this.currentSearchMatchIndex - 1 + this.editorSearchMatches.length) %
      this.editorSearchMatches.length;
    this.highlightMatch(false);
    this.updateSearchUI();
  }

  // --- Inline [color=□ #hex] Macro Color Picker ---
  openColorPickerForMacro(targetLineIdx, anchorRectOrEl, initialHex = '', targetColU16 = null) {
    if (!this.colorPicker || !this.wasmEngine.ready || !this.editorSurface) return;

    const targetIdx = typeof targetLineIdx === 'number' ? targetLineIdx : 0;
    const resolvedInit = resolveThemeColorToken(initialHex) || initialHex;
    const startColor =
      resolvedInit && resolvedInit.length >= 4
        ? (resolvedInit.startsWith('#') ? resolvedInit : '#' + resolvedInit)
        : (this.isNightMode ? '#a18a5e' : '#141414');

    const anchorRect =
      anchorRectOrEl && typeof anchorRectOrEl.getBoundingClientRect === 'function'
        ? anchorRectOrEl.getBoundingClientRect()
        : anchorRectOrEl;

    const lockedScrollTop = this.editorSurface.scrollTop;
    const tagRegex = /(\[|<)color\s*=\s*(?:[□■]\s*)?(?:#[0-9a-fA-F]*|[a-zA-Z]+)?\s*(\]|>)?/gi;

    this.colorPicker.open({
      anchorEl: this.editorSurface.canvas,
      anchorRect,
      initialColor: startColor,
      onSelect: (selectedHex) => {
        const stats = this.wasmEngine.getStats(false);
        const totalLines = stats.totalLines;
        let lIdx = targetIdx;
        let lineText = lIdx >= 0 && lIdx < totalLines ? this.wasmEngine.getLineText(lIdx) : '';

        tagRegex.lastIndex = 0;
        if (!tagRegex.test(lineText)) {
          lIdx = -1;
          for (let d = 1; d <= 2; d++) {
            for (const cand of [targetIdx - d, targetIdx + d]) {
              if (cand >= 0 && cand < totalLines) {
                const candidateLine = this.wasmEngine.getLineText(cand);
                tagRegex.lastIndex = 0;
                if (tagRegex.test(candidateLine)) {
                  lIdx = cand;
                  lineText = candidateLine;
                  break;
                }
              }
            }
            if (lIdx !== -1) break;
          }
        }
        if (lIdx === -1) return;

        tagRegex.lastIndex = 0;
        const matches = [...lineText.matchAll(tagRegex)];
        if (matches.length === 0) return;

        let chosen = matches[0];
        if (typeof targetColU16 === 'number' && matches.length > 1) {
          let bestDist = Infinity;
          for (const candidate of matches) {
            const dist = Math.abs((candidate.index + 7) - targetColU16);
            if (dist < bestDist) {
              bestDist = dist;
              chosen = candidate;
            }
          }
        }

        const openChar = chosen[1];
        const closeChar = openChar === '<' ? '>' : ']';
        const cleanHex = selectedHex.replace(/^#/, '').toLowerCase();
        const newTag = `${openChar}color=${SWATCH_SLOT_CHAR} #${cleanHex}${closeChar}`;
        if (chosen[0] === newTag) return;

        const savedSel = this.editorSurface.getSelectionRange();
        const lineStart = this.wasmEngine.lineColToUtf16(lIdx, 0);
        const startU16 = lineStart + chosen.index;
        const endU16 = startU16 + chosen[0].length;
        const lenDelta = newTag.length - chosen[0].length;
        const nextFocus =
          savedSel.focus > endU16
            ? savedSel.focus + lenDelta
            : Math.min(savedSel.focus, startU16 + newTag.length);

        this.editorSurface.applyEdit(startU16, endU16, newTag, nextFocus, false);
        this.editorSurface.setScrollTop(lockedScrollTop);
      },
      onClose: () => {
        this.editorSurface.setScrollTop(lockedScrollTop);
        this.editorSurface.focus();
      },
    });
  }

  // --- Utilities ---
  statusMessenger(msg, type = 'info') {
    if (!this.lastSavedEl) return;
    this.lastSavedEl.textContent = msg;
    if (type === 'success') this.lastSavedEl.style.color = '#44ff44';
    else if (type === 'error') this.lastSavedEl.style.color = '#ff4444';
    else this.lastSavedEl.style.color = '';

    setTimeout(() => {
      if (this.lastSavedEl) {
        this.lastSavedEl.textContent = 'Ready';
        this.lastSavedEl.style.color = '';
      }
    }, 4000);
  }

  escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;',
    }[m]));
  }
}

new CavemanApp();
