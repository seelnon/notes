/**
 * Fri-ren Notes - Tree Manager Module
 * Manages sidebar folder hierarchy, custom empty folders, tree rendering,
 * drag-and-drop organization, folder tinting/emoji settings, and inline renaming.
 */

export class TreeManager {
  constructor(app) {
    this.app = app;
  }

  get notes() {
    return this.app.notes;
  }

  set notes(val) {
    this.app.notes = val;
  }

  get vault() {
    return this.app.vault;
  }

  get currentNote() {
    return this.app.currentNote;
  }

  get folderInput() {
    return this.app.folderInput;
  }

  get titleInput() {
    return this.app.titleInput;
  }

  get noteListEl() {
    return this.app.noteListEl;
  }

  get searchInput() {
    return this.app.searchInput;
  }

  get paletteGridEl() {
    return this.app.paletteGridEl;
  }

  get collapsedFolders() {
    return this.app.collapsedFolders;
  }

  set collapsedFolders(val) {
    this.app.collapsedFolders = val;
  }

  get customFolders() {
    return this.app.customFolders;
  }

  set customFolders(val) {
    this.app.customFolders = val;
  }

  get folderSettings() {
    return this.app.folderSettings;
  }

  set folderSettings(val) {
    this.app.folderSettings = val;
  }

  get tintPalette() {
    return this.app.tintPalette;
  }

  set tintPalette(val) {
    this.app.tintPalette = val;
  }

  get renamingFolder() {
    return this.app.renamingFolder;
  }

  set renamingFolder(val) {
    this.app.renamingFolder = val;
  }

  get renamingNoteId() {
    return this.app.renamingNoteId;
  }

  set renamingNoteId(val) {
    this.app.renamingNoteId = val;
  }

  toggleFolder(folderName) {
    const name = folderName.toUpperCase();
    if (this.collapsedFolders.includes(name)) {
      this.collapsedFolders = this.collapsedFolders.filter((f) => f !== name);
    } else {
      this.collapsedFolders.push(name);
    }
    localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
    this.renderNoteList();
  }

  async renameFolder(oldFolderPath, newFolderName) {
    if (!newFolderName || !oldFolderPath) return;

    const parts = oldFolderPath.split('/');
    const newPathParts = [...parts];
    newPathParts[newPathParts.length - 1] = newFolderName.toUpperCase();
    const newFolderPath = newPathParts.join('/');

    if (oldFolderPath === newFolderPath) {
      this.renamingFolder = null;
      this.renderNoteList();
      return;
    }

    if (this.customFolders) {
      this.customFolders = this.customFolders.map((f) => {
        if (f === oldFolderPath) return newFolderPath;
        if (f.startsWith(oldFolderPath + '/')) return newFolderPath + f.slice(oldFolderPath.length);
        return f;
      });
      this.customFolders = [...new Set(this.customFolders)];
      localStorage.setItem('caveman-custom-folders', JSON.stringify(this.customFolders));
    }

    if (this.collapsedFolders) {
      this.collapsedFolders = this.collapsedFolders.map((f) => {
        if (f === oldFolderPath) return newFolderPath;
        if (f.startsWith(oldFolderPath + '/')) return newFolderPath + f.slice(oldFolderPath.length);
        return f;
      });
      localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
    }

    if (this.folderSettings && this.folderSettings[oldFolderPath]) {
      this.folderSettings[newFolderPath] = this.folderSettings[oldFolderPath];
      delete this.folderSettings[oldFolderPath];
      this.saveFolderSettings();
    }

    const updates = this.notes
      .filter((note) => !note.isPublic)
      .filter((note) => {
        const folder = (note.folder || '').toUpperCase();
        return folder === oldFolderPath || folder.startsWith(oldFolderPath + '/');
      })
      .map(async (note) => {
        const folder = note.folder || '';
        const folderUpper = folder.toUpperCase();
        note.folder =
          folderUpper === oldFolderPath
            ? newFolderPath
            : newFolderPath + folder.slice(oldFolderPath.length);
        note.updatedAt = Date.now();
        await this.vault.saveNote(note);
      });

    await Promise.all(updates);
    this.renamingFolder = null;
    await this.app.loadNotes();

    if (this.currentNote && this.folderInput) {
      this.folderInput.value = this.currentNote.folder || '';
    }
  }

  async deleteFolder(folderPath) {
    if (!folderPath) return;

    if (this.customFolders) {
      this.customFolders = this.customFolders.filter(
        (f) => f !== folderPath && !f.startsWith(folderPath + '/')
      );
      localStorage.setItem('caveman-custom-folders', JSON.stringify(this.customFolders));
    }

    if (this.collapsedFolders) {
      this.collapsedFolders = this.collapsedFolders.filter(
        (f) => f !== folderPath && !f.startsWith(folderPath + '/')
      );
      localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
    }

    if (this.folderSettings) {
      delete this.folderSettings[folderPath];
      this.saveFolderSettings();
    }

    const parentFolder = folderPath.includes('/')
      ? folderPath.substring(0, folderPath.lastIndexOf('/'))
      : '';
    const notesInFolder = this.notes.filter(
      (note) =>
        !note.isPublic &&
        ((note.folder || '').toUpperCase() === folderPath ||
          (note.folder || '').toUpperCase().startsWith(folderPath + '/'))
    );

    for (const note of notesInFolder) {
      note.folder = parentFolder;
      note.updatedAt = Date.now();
      await this.vault.saveNote(note);
    }

    if (this.currentNote && (this.currentNote.folder || '').toUpperCase().startsWith(folderPath)) {
      this.currentNote.folder = parentFolder;
      if (this.folderInput) this.folderInput.value = parentFolder;
    }

    this.app.statusMessenger('Folder deleted.', 'info');
    await this.app.loadNotes();
  }

  createNewFolder(parentPath = '') {
    const baseName = 'NEW_FOLDER';
    let candidateName = baseName;
    let counter = 1;

    const existingUpper = new Set([
      ...(this.customFolders || []).map((f) => f.toUpperCase()),
      ...this.notes.map((n) => (n.folder || '').toUpperCase()),
    ]);

    let fullPath = parentPath ? `${parentPath}/${candidateName}`.toUpperCase() : candidateName;
    while (existingUpper.has(fullPath)) {
      candidateName = `${baseName}_${counter++}`;
      fullPath = parentPath ? `${parentPath}/${candidateName}`.toUpperCase() : candidateName;
    }

    if (!this.customFolders) this.customFolders = [];
    if (!this.customFolders.includes(fullPath)) {
      this.customFolders.push(fullPath);
      localStorage.setItem('caveman-custom-folders', JSON.stringify(this.customFolders));
    }

    if (this.app.activeFolderColors && !this.app.activeFolderColors.has('')) {
      this.app.activeFolderColors.add('');
      this.app.saveFolderColorFilter();
      this.app.renderColorFilterSwatches();
    }

    if (parentPath) {
      const parts = parentPath.split('/');
      let acc = '';
      parts.forEach((p) => {
        acc = acc ? `${acc}/${p}` : p;
        this.collapsedFolders = this.collapsedFolders.filter((f) => f !== acc);
      });
      localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.collapsedFolders));
    }

    this.renamingFolder = fullPath;
    this.renderNoteList();
  }

  async renameNote(noteId, newTitle) {
    if (!newTitle) return;
    const note = this.notes.find((n) => n.id === noteId);
    if (!note || note.isPublic) return;

    if (note.title === newTitle) {
      this.renamingNoteId = null;
      this.renderNoteList();
      return;
    }

    note.title = newTitle;
    note.updatedAt = Date.now();
    await this.vault.saveNote(note);
    this.renamingNoteId = null;
    await this.app.loadNotes();

    if (this.currentNote && this.currentNote.id === noteId && this.titleInput) {
      this.titleInput.value = note.title;
      document.title = note.title ? `${note.title} - Fri-ren Notes` : 'Fri-ren Notes';
    }
  }

  async moveNoteToFolder(noteId, folderPath) {
    const note = this.notes.find((n) => n.id.toString() === noteId.toString());
    if (!note || note.isPublic) return;
    if (note.folder === folderPath) return;

    note.folder = folderPath;
    note.updatedAt = Date.now();
    await this.vault.saveNote(note);
    await this.app.loadNotes();

    if (this.currentNote && this.currentNote.id.toString() === noteId.toString() && this.folderInput) {
      this.folderInput.value = folderPath;
    }
  }

  openFolderSettings(folderPath, triggerEl) {
    if (this.app.activePopover) {
      this.app.activePopover.remove();
    }

    const rect = triggerEl.getBoundingClientRect();
    const popover = document.createElement('div');
    popover.className = 'folder-settings-popover';
    popover.style.top = `${rect.bottom + 5}px`;
    popover.style.left = `${Math.max(10, rect.left)}px`;

    const settings = this.folderSettings[folderPath] || { color: '#fffffc', emoji: '' };

    const emojiTitle = document.createElement('div');
    emojiTitle.className = 'popover-title';
    emojiTitle.textContent = 'FOLDER ICON';
    popover.appendChild(emojiTitle);

    const emojiField = document.createElement('div');
    emojiField.className = 'emoji-picker-field';
    const emojiInput = document.createElement('input');
    emojiInput.type = 'text';
    emojiInput.className = 'emoji-picker-input';
    emojiInput.placeholder = 'Emoji...';
    emojiInput.value = settings.emoji || '';
    emojiField.appendChild(emojiInput);
    popover.appendChild(emojiField);

    const colorTitle = document.createElement('div');
    colorTitle.className = 'popover-title';
    colorTitle.textContent = 'TINT COLOR';
    popover.appendChild(colorTitle);

    const colorGrid = document.createElement('div');
    colorGrid.className = 'color-grid';
    const colors = [...this.tintPalette, ''];

    colors.forEach((c) => {
      const swatch = document.createElement('div');
      swatch.className = `color-swatch ${settings.color === c ? 'active' : ''}`;
      if (!c) swatch.classList.add('empty');
      if (c) swatch.style.backgroundColor = c;
      swatch.onclick = () => {
        settings.color = c;
        this.folderSettings[folderPath] = { ...settings };
        this.saveFolderSettings();
        this.renderNoteList();
        popover.querySelectorAll('.color-swatch').forEach((s) => s.classList.remove('active'));
        swatch.classList.add('active');
      };
      colorGrid.appendChild(swatch);
    });
    popover.appendChild(colorGrid);

    emojiInput.oninput = () => {
      settings.emoji = emojiInput.value.trim().slice(0, 2);
      this.folderSettings[folderPath] = { ...settings };
      this.saveFolderSettings();
      this.renderNoteList();
    };

    emojiInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        this.renderNoteList();
        popover.remove();
        this.app.activePopover = null;
      }
    };

    document.body.appendChild(popover);
    this.app.activePopover = popover;
  }

  saveFolderSettings() {
    localStorage.setItem('caveman-folder-settings', JSON.stringify(this.folderSettings));
  }

  savePalette() {
    localStorage.setItem('caveman-tint-palette', JSON.stringify(this.tintPalette));
  }

  renderPaletteInSettings() {
    if (!this.paletteGridEl) return;
    this.paletteGridEl.innerHTML = '';
    this.tintPalette.forEach((color, index) => {
      const item = document.createElement('div');
      item.className = 'palette-item';
      item.style.backgroundColor = color;

      const input = document.createElement('input');
      input.type = 'color';
      input.value = color;
      input.oninput = (e) => {
        const newColor = e.target.value;
        this.tintPalette[index] = newColor;
        item.style.backgroundColor = newColor;
        this.savePalette();
        if (typeof this.app.renderColorFilterSwatches === 'function') {
          this.app.renderColorFilterSwatches();
        }
        this.renderNoteList();
      };

      item.appendChild(input);
      this.paletteGridEl.appendChild(item);
    });
  }

  renderNoteList() {
    if (!this.noteListEl) return;
    const query = this.searchInput ? this.searchInput.value.toLowerCase() : '';
    this.noteListEl.innerHTML = '';

    this.noteListEl.ondragover = (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      this.noteListEl.classList.add('drag-over-root');
    };
    this.noteListEl.ondragleave = () => {
      this.noteListEl.classList.remove('drag-over-root');
    };
    this.noteListEl.ondrop = async (e) => {
      if (e.target !== this.noteListEl) return;
      e.preventDefault();
      this.noteListEl.classList.remove('drag-over-root');
      const noteId = e.dataTransfer.getData('text/plain');
      if (noteId) {
        await this.moveNoteToFolder(noteId, '');
      }
    };

    const filtered = (this.notes || [])
      .slice()
      .sort((a, b) => (a.title || '').localeCompare(b.title || ''))
      .filter((note) => {
        if (!query) return true;
        return (note._searchIndex || '').includes(query);
      });

    const root = { folders: {}, notes: [] };

    (this.customFolders || []).forEach((folderPath) => {
      if (!folderPath) return;
      if (query && !folderPath.toLowerCase().includes(query)) return;
      const parts = folderPath.split('/').filter((p) => p.length > 0);
      let current = root;
      parts.forEach((part) => {
        const key = part.toUpperCase();
        if (!current.folders[key]) {
          current.folders[key] = {
            folders: {},
            notes: [],
            path: (current.path ? current.path + '/' : '') + key,
          };
        }
        current = current.folders[key];
      });
    });

    filtered.forEach((note) => {
      const parts = (note.folder || '').split('/').filter((p) => p.length > 0);
      let current = root;
      parts.forEach((part) => {
        const key = part.toUpperCase();
        if (!current.folders[key]) {
          current.folders[key] = {
            folders: {},
            notes: [],
            path: (current.path ? current.path + '/' : '') + key,
          };
        }
        current = current.folders[key];
      });
      current.notes.push(note);
    });

    this.renderTree(root, this.noteListEl, 0);
  }

  renderTree(node, container, depth) {
    Object.keys(node.folders)
      .sort()
      .forEach((name) => {
        const folder = node.folders[name];
        if (this.app.isFolderColorVisible && !this.app.isFolderColorVisible(folder.path)) {
          return;
        }
        const isCollapsed = this.collapsedFolders.includes(folder.path);
        const isRenaming = this.renamingFolder === folder.path;

        const header = document.createElement('div');
        header.className = `sidebar-folder-label ${isCollapsed ? 'collapsed' : ''} ${isRenaming ? 'renaming' : ''}`;
        header.dataset.folderPath = folder.path;
        header.style.paddingLeft = '4px';

        if (isRenaming) {
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'folder-rename-input';
          input.style.marginLeft = `${depth * 12}px`;
          input.value = name;
          header.appendChild(input);

          setTimeout(() => {
            input.focus();
            input.select();
          }, 10);

          const handleRename = async () => {
            const newName = input.value.trim().toUpperCase();
            if (newName && newName !== name) {
              await this.renameFolder(folder.path, newName);
            } else {
              this.renamingFolder = null;
              this.renderNoteList();
            }
          };

          input.onkeydown = (e) => {
            if (e.key === 'Enter') handleRename();
            if (e.key === 'Escape') {
              this.renamingFolder = null;
              if (this.customFolders && this.customFolders.includes(folder.path)) {
                const hasNotes = this.notes.some((n) => {
                  const f = (n.folder || '').toUpperCase();
                  return f === folder.path || f.startsWith(folder.path + '/');
                });
                if (!hasNotes && (name.startsWith('NEW_FOLDER') || name === '')) {
                  this.customFolders = this.customFolders.filter((f) => f !== folder.path);
                  localStorage.setItem('caveman-custom-folders', JSON.stringify(this.customFolders));
                }
              }
              this.renderNoteList();
            }
          };
          input.onblur = handleRename;
          input.onclick = (e) => e.stopPropagation();
        } else {
          const settings = this.folderSettings[folder.path] || {};
          const tint = settings.color || '';
          header.style.backgroundColor = tint ? `${tint}33` : '';

          const configTrigger = document.createElement('div');
          configTrigger.className = 'folder-config-trigger';
          configTrigger.textContent = settings.emoji || '⋮';
          configTrigger.onclick = (e) => {
            e.stopPropagation();
            this.openFolderSettings(folder.path, configTrigger);
          };
          header.appendChild(configTrigger);

          const labelText = document.createElement('span');
          labelText.className = 'folder-label-text';
          labelText.textContent = name.toUpperCase();
          labelText.style.paddingLeft = `${depth * 12}px`;
          header.appendChild(labelText);

          header.onclick = (e) => {
            e.stopPropagation();
            const now = Date.now();
            if (
              this.app.dblClickRenaming &&
              now - this.app.lastFolderClick.time < this.app.FAST_DBL_CLICK_THRESHOLD &&
              this.app.lastFolderClick.path === folder.path
            ) {
              this.renamingFolder = folder.path;
              this.renderNoteList();
            } else {
              this.toggleFolder(folder.path);
            }
            this.app.lastFolderClick = { time: now, path: folder.path };
          };

          header.ondragover = (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            header.classList.add('drag-over');
          };
          header.ondragleave = () => {
            header.classList.remove('drag-over');
          };
          header.ondrop = async (e) => {
            e.preventDefault();
            e.stopPropagation();
            header.classList.remove('drag-over');
            const noteId = e.dataTransfer.getData('text/plain');
            if (noteId) {
              await this.moveNoteToFolder(noteId, folder.path);
            }
          };
        }

        container.appendChild(header);

        if (!isCollapsed && !isRenaming) {
          const folderContent = document.createElement('div');
          folderContent.className = 'folder-content';
          this.renderTree(folder, folderContent, depth + 1);
          container.appendChild(folderContent);
        }
      });

    node.notes.forEach((note) => {
      const isRenaming = this.renamingNoteId === note.id;
      const el = document.createElement('div');
      el.className = `note-item ${this.currentNote && this.currentNote.id === note.id ? 'active' : ''} ${isRenaming ? 'renaming' : ''}`;
      el.dataset.noteId = note.id;
      el.style.paddingLeft = `${depth > 0 ? 16 + depth * 12 : 16}px`;

      if (isRenaming) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'note-rename-input';
        input.value = note.title;
        el.appendChild(input);

        setTimeout(() => {
          input.focus();
          input.select();
        }, 10);

        const handleRename = async () => {
          const newTitle = input.value.trim();
          if (newTitle && newTitle !== note.title) {
            await this.renameNote(note.id, newTitle);
          } else {
            this.renamingNoteId = null;
            this.renderNoteList();
          }
        };

        input.onkeydown = (e) => {
          if (e.key === 'Enter') handleRename();
          if (e.key === 'Escape') {
            this.renamingNoteId = null;
            this.renderNoteList();
          }
        };
        input.onblur = handleRename;
        input.onclick = (e) => e.stopPropagation();
      } else {
        const titleSpan = document.createElement('span');
        titleSpan.textContent = note.title || 'Untitled';
        if (note.isPublic) el.classList.add('note-public');
        titleSpan.style.overflow = 'hidden';
        titleSpan.style.textOverflow = 'ellipsis';
        titleSpan.style.whiteSpace = 'nowrap';

        const timeSpan = document.createElement('span');
        timeSpan.className = 'opacity-60';
        timeSpan.style.fontSize = '9px';
        timeSpan.style.marginLeft = '8px';
        timeSpan.textContent = this.formatRelativeTime(note.updatedAt);

        el.appendChild(titleSpan);
        el.appendChild(timeSpan);

        el.onclick = () => {
          const now = Date.now();
          if (
            this.app.dblClickRenaming &&
            now - this.app.lastNoteClick.time < this.app.FAST_DBL_CLICK_THRESHOLD &&
            this.app.lastNoteClick.id === note.id
          ) {
            if (!note.isPublic) {
              this.renamingNoteId = note.id;
              this.renderNoteList();
            }
          } else {
            this.app.selectNote(note);
          }
          this.app.lastNoteClick = { time: now, id: note.id };
        };

        if (!note.isPublic) {
          el.draggable = true;
          el.ondragstart = (e) => {
            e.dataTransfer.setData('text/plain', note.id.toString());
            e.dataTransfer.effectAllowed = 'move';
            el.style.opacity = '0.5';
          };
          el.ondragend = () => {
            el.style.opacity = '1';
          };
        }
      }

      container.appendChild(el);
    });
  }

  formatRelativeTime(ts) {
    if (!ts) return '';
    const diff = (Date.now() - ts) / 1000;
    if (diff < 60) return 'NOW';
    if (diff < 3600) return `${Math.floor(diff / 60)}M`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}H`;
    return `${Math.floor(diff / 86400)}D`;
  }
}
