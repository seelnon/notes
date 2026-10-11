/**
 * Caveman Notes - Tree Manager Module
 * Manages sidebar folder hierarchy, tree rendering, drag-and-drop organization,
 * folder tinting/emoji settings popovers, note renaming, and relative timestamps.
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
      this.collapsedFolders = this.collapsedFolders.filter(f => f !== name);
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

    const updates = this.notes
      .filter(note => !note.isPublic)
      .filter(note => {
        const folder = (note.folder || '').toUpperCase();
        return folder === oldFolderPath || folder.startsWith(oldFolderPath + '/');
      })
      .map(async note => {
        const folder = note.folder || '';
        const folderUpper = folder.toUpperCase();
        
        let updatedFolder;
        if (folderUpper === oldFolderPath) {
          updatedFolder = newFolderPath;
        } else {
          updatedFolder = newFolderPath + folder.slice(oldFolderPath.length);
        }
        
        note.folder = updatedFolder;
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

  async renameNote(noteId, newTitle) {
    if (!newTitle) return;
    const note = this.notes.find(n => n.id === noteId);
    if (!note || note.isPublic) return;
    
    if (note.title === newTitle) {
      this.renamingNoteId = null;
      this.renderNoteList();
      return;
    }

    note.title = note.isPublic ? note.title : newTitle;
    if (!note.isPublic) {
      note.updatedAt = Date.now();
      await this.vault.saveNote(note);
    }
    this.renamingNoteId = null;
    await this.app.loadNotes();
    
    if (this.currentNote && this.currentNote.id === noteId && this.titleInput) {
      this.titleInput.value = note.title;
    }
  }

  async moveNoteToFolder(noteId, folderPath) {
    const note = this.notes.find(n => n.id.toString() === noteId.toString());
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

    // Emoji Picker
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

    // Color Picker
    const colorTitle = document.createElement('div');
    colorTitle.className = 'popover-title';
    colorTitle.textContent = 'TINT COLOR';
    popover.appendChild(colorTitle);

    const colorGrid = document.createElement('div');
    colorGrid.className = 'color-grid';
    const colors = [...this.tintPalette, ''];

    colors.forEach(c => {
      const swatch = document.createElement('div');
      swatch.className = `color-swatch ${settings.color === c ? 'active' : ''}`;
      if (!c) swatch.classList.add('empty');
      if (c) swatch.style.backgroundColor = c;
      swatch.onclick = () => {
        settings.color = c;
        this.folderSettings[folderPath] = { ...settings };
        this.saveFolderSettings();
        this.renderNoteList();
        popover.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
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
    
    // ROOT DROP TARGET (for moving notes out of folders)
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
      .sort((a,b) => (a.title || '').localeCompare(b.title || ''))
      .filter(note => {
        if (!query) return true;
        return (note._searchIndex || '').includes(query);
      });

    // Build hierarchical tree
    const root = { folders: {}, notes: [] };

    filtered.forEach(note => {
      const parts = (note.folder || '').split('/').filter(p => p.length > 0);
      let current = root;
      parts.forEach(part => {
        const key = part.toUpperCase();
        if (!current.folders[key]) {
          current.folders[key] = { folders: {}, notes: [], path: (current.path ? current.path + '/' : '') + key };
        }
        current = current.folders[key];
      });
      current.notes.push(note);
    });

    this.renderTree(root, this.noteListEl, 0);
  }

  renderTree(node, container, depth) {
    // Sort and render subfolders
    Object.keys(node.folders).sort().forEach(name => {
      const folder = node.folders[name];
      if (this.app.isFolderColorVisible && !this.app.isFolderColorVisible(folder.path)) {
        return;
      }
      const isCollapsed = this.collapsedFolders.includes(folder.path);
      const isRenaming = this.renamingFolder === folder.path;
      
      const header = document.createElement('div');
      header.className = `sidebar-folder-label ${isCollapsed ? 'collapsed' : ''} ${isRenaming ? 'renaming' : ''}`;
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
            this.renderNoteList();
          }
        };
        input.onblur = handleRename;
        input.onclick = (e) => e.stopPropagation();
      } else {
        const settings = this.folderSettings[folder.path] || {};
        const tint = settings.color || '';
        if (tint) {
          header.style.backgroundColor = `${tint}33`; // 20% alpha
        } else {
          header.style.backgroundColor = '';
        }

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
          if (this.app.dblClickRenaming && now - this.app.lastFolderClick.time < this.app.FAST_DBL_CLICK_THRESHOLD && this.app.lastFolderClick.path === folder.path) {
            this.renamingFolder = folder.path;
            this.renderNoteList();
          } else {
            this.toggleFolder(folder.path);
          }
          this.app.lastFolderClick = { time: now, path: folder.path };
        };

        // DRAG AND DROP: FOLDER DROP TARGET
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

    // Render notes in this folder
    node.notes.forEach(note => {
      const isRenaming = this.renamingNoteId === note.id;
      const el = document.createElement('div');
      el.className = `note-item ${this.currentNote && this.currentNote.id === note.id ? 'active' : ''} ${isRenaming ? 'renaming' : ''}`;
      el.style.paddingLeft = `${depth > 0 ? 16 + (depth * 12) : 16}px`;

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
          if (this.app.dblClickRenaming && now - this.app.lastNoteClick.time < this.app.FAST_DBL_CLICK_THRESHOLD && this.app.lastNoteClick.id === note.id) {
            if (!note.isPublic) {
              this.renamingNoteId = note.id;
              this.renderNoteList();
            }
          } else {
            this.app.selectNote(note);
          }
          this.app.lastNoteClick = { time: now, id: note.id };
        };

        // DRAG AND DROP: NOTE DRAGGABLE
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
    if (diff < 3600) return `${Math.floor(diff/60)}M`;
    if (diff < 86400) return `${Math.floor(diff/3600)}H`;
    return `${Math.floor(diff/86400)}D`;
  }
}
