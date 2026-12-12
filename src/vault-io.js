import { buildSerializableNote } from './db.js';
import { migrateLegacyNote } from './note-migration.js';

/**
 * Fri-ren Notes - Vault I/O, Import/Export & Maintenance Module
 */
export class VaultIOManager {
  constructor(app) {
    this.app = app;
    this._vaultPurgeStep = 0;
    this._purgeGlobalTimeout = null;
    this._purgeImgStep = 0;
    this._purgeImgTimeout = null;
  }

  async openDatabaseMenu() {
    this.app.closeOverlays();
    this.app.dbMenu.classList.remove('hidden');
    this.app.dbBtn.classList.add('active');

    const notes = await this.app.vault.getNotes();
    const images = await this.app.vault.getAllImages();

    document.getElementById('stat-count').textContent = notes.length;
    document.getElementById('stat-imgs').textContent = images.length;

    let totalSize = 0;
    notes.forEach((n) => {
      totalSize += n.content ? n.content.length : 0;
    });
    images.forEach((img) => {
      totalSize += img.data ? img.data.length : 0;
    });

    document.getElementById('stat-size').textContent = (totalSize / 1024).toFixed(1) + ' KB';
  }

  async exportCurrentNote() {
    if (!this.app.currentNote) return;
    this.app.flushEditorToCurrentNote(false);
    const filename = `${this.app.currentNote.title || 'untitled'}.md`.replace(/[/\\?%*:|"<>]/g, '-');
    const blob = new Blob([this.app.currentNote.content || ''], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  exportNoteAsPDF() {
    if (!this.app.currentNote) return;

    this.app.flushEditorToCurrentNote(false);
    const wasEditing = this.app.viewMode === 'editor';
    if (wasEditing) {
      this.app.switchView('preview');
    }

    const docTitle = (this.app.currentNote.title || '').trim() || 'Untitled Note';
    document.title = docTitle;

    if (window.self !== window.top && this.app.lastSavedEl) {
      this.app.lastSavedEl.textContent = 'Open in NEW TAB to print PDF';
      this.app.lastSavedEl.style.color = '#ff4444';
      setTimeout(() => {
        if (this.app.lastSavedEl) {
          this.app.lastSavedEl.textContent = 'Ready';
          this.app.lastSavedEl.style.color = '';
        }
      }, 3000);
    }

    setTimeout(() => {
      document.title = docTitle;
      window.focus();
      try {
        window.print();
      } catch (e) {
        console.error('Print failed:', e);
        this.app.statusMessenger('Export failed. Opening new tab...', 'error');
        setTimeout(() => {
          const win = window.open(window.location.href, '_blank');
          if (!win) {
            this.app.statusMessenger('Popup blocked!', 'error');
          }
        }, 2000);
      }

      if (wasEditing) {
        setTimeout(() => this.app.switchView('editor'), 800);
      }
    }, 600);
  }

  async exportVault() {
    if (typeof JSZip === 'undefined') {
      this.app.statusMessenger('JSZip library missing', 'error');
      return;
    }

    this.app.flushEditorToCurrentNote(false);
    this.app.statusMessenger('Creating ZIP...', 'info');
    try {
      const zip = new JSZip();
      const images = await this.app.vault.getAllImages();
      const notesToExport = this.app.notes
        .filter((n) => !n.isPublic)
        .map((n) => buildSerializableNote(n));

      zip.file('notes.json', JSON.stringify(notesToExport, null, 2));
      zip.file('folder-settings.json', JSON.stringify(this.app.folderSettings || {}, null, 2));
      zip.file('custom-folders.json', JSON.stringify(this.app.customFolders || [], null, 2));
      zip.file('tint-palette.json', JSON.stringify(this.app.tintPalette || [], null, 2));
      zip.file('collapsed-folders.json', JSON.stringify(this.app.collapsedFolders || [], null, 2));

      const imgFolder = zip.folder('images');
      for (const img of images) {
        const base64Data = img.data ? img.data.split(',')[1] : null;
        if (base64Data) {
          imgFolder.file(`${img.id}.png`, base64Data, { base64: true });
        }
      }

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `caveman-vault-full-${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      this.app.statusMessenger('Exported ZIP', 'success');
    } catch (e) {
      console.error(e);
      this.app.statusMessenger('Export Failed', 'error');
    }
  }

  async importVault(e) {
    const file = e.target.files[0];
    if (!file) return;

    if (!window.JSZip && typeof JSZip === 'undefined') {
      this.app.statusMessenger('JSZip library missing', 'error');
      return;
    }

    if (file.name.toLowerCase().endsWith('.zip')) {
      await this.importZip(file);
    } else {
      await this.importJson(file);
    }
    e.target.value = '';
  }

  async importJson(file) {
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (data.notes) {
          for (const note of data.notes) {
            migrateLegacyNote(note);
            await this.app.vault.saveNote(note);
          }
          if (data.images) {
            for (const img of data.images) {
              await this.app.vault.saveImage(img.id, img.data);
            }
          }
          if (data.folderSettings) {
            this.app.folderSettings = { ...this.app.folderSettings, ...data.folderSettings };
            localStorage.setItem('caveman-folder-settings', JSON.stringify(this.app.folderSettings));
          }
          if (data.customFolders) {
            this.app.customFolders = [...new Set([...(this.app.customFolders || []), ...data.customFolders])];
            localStorage.setItem('caveman-custom-folders', JSON.stringify(this.app.customFolders));
          }
          if (data.tintPalette) {
            this.app.tintPalette = data.tintPalette;
            localStorage.setItem('caveman-tint-palette', JSON.stringify(this.app.tintPalette));
          }
          if (data.collapsedFolders) {
            this.app.collapsedFolders = [...new Set([...this.app.collapsedFolders, ...data.collapsedFolders])];
            localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.app.collapsedFolders));
          }
          this.app.statusMessenger(`Imported ${data.notes.length} notes.`, 'success');
          await this.app.loadNotes();
          if (this.app.notes.length > 0) this.app.selectNote(this.app.notes[0]);
        }
      } catch (err) {
        this.app.statusMessenger('Invalid file format', 'error');
        console.error(err);
      }
    };
    reader.readAsText(file);
  }

  async importZip(file) {
    this.app.statusMessenger('Unzipping...', 'info');
    try {
      const zip = await JSZip.loadAsync(file);
      const notesFile = zip.file('notes.json');
      if (!notesFile) throw new Error('No notes.json found in ZIP');

      const notesData = JSON.parse(await notesFile.async('string'));
      for (const note of notesData) {
        migrateLegacyNote(note);
        await this.app.vault.saveNote(note);
      }

      const settingsFile = zip.file('folder-settings.json');
      if (settingsFile) {
        const settingsData = JSON.parse(await settingsFile.async('string'));
        this.app.folderSettings = { ...this.app.folderSettings, ...settingsData };
        localStorage.setItem('caveman-folder-settings', JSON.stringify(this.app.folderSettings));
      }

      const customFoldersFile = zip.file('custom-folders.json');
      if (customFoldersFile) {
        const customFoldersData = JSON.parse(await customFoldersFile.async('string'));
        this.app.customFolders = [...new Set([...(this.app.customFolders || []), ...customFoldersData])];
        localStorage.setItem('caveman-custom-folders', JSON.stringify(this.app.customFolders));
      }

      const paletteFile = zip.file('tint-palette.json');
      if (paletteFile) {
        const paletteData = JSON.parse(await paletteFile.async('string'));
        this.app.tintPalette = paletteData;
        localStorage.setItem('caveman-tint-palette', JSON.stringify(this.app.tintPalette));
      }

      const collapsedFile = zip.file('collapsed-folders.json');
      if (collapsedFile) {
        const collapsedData = JSON.parse(await collapsedFile.async('string'));
        this.app.collapsedFolders = [...new Set([...this.app.collapsedFolders, ...collapsedData])];
        localStorage.setItem('caveman-collapsed-folders', JSON.stringify(this.app.collapsedFolders));
      }

      const imgFolder = zip.folder('images');
      if (imgFolder) {
        const files = [];
        imgFolder.forEach((_, entry) => {
          if (!entry.dir) files.push(entry);
        });

        for (const f of files) {
          const id = f.name.split('/').pop().replace('.png', '').replace('.jpg', '').replace('.jpeg', '');
          const binaryData = await f.async('base64');
          const dataUrl = `data:image/png;base64,${binaryData}`;
          await this.app.vault.saveImage(id, dataUrl);
        }
      }

      this.app.statusMessenger(`Imported ${notesData.length} items.`, 'success');
      await this.app.loadNotes();
      if (this.app.notes.length > 0) this.app.selectNote(this.app.notes[0]);
    } catch (e) {
      console.error(e);
      this.app.statusMessenger('ZIP import failed', 'error');
    }
  }

  async purgeVault() {
    const btn = document.getElementById('purge-vault-btn');
    this._vaultPurgeStep++;

    if (this._purgeGlobalTimeout) clearTimeout(this._purgeGlobalTimeout);

    if (this._vaultPurgeStep === 1) {
      btn.textContent = 'REALLY? (IRREVERSIBLE)';
      btn.className = 'btn-danger';
    } else if (this._vaultPurgeStep === 2) {
      btn.textContent = 'EVERYTHING WILL BE GONE!';
      btn.className = 'btn-danger-dark';
    } else if (this._vaultPurgeStep === 3) {
      btn.textContent = 'ARE YOU REALLY REALLY SURE?';
      btn.className = 'btn-danger-extreme';
    } else if (this._vaultPurgeStep === 4) {
      await this.app.vault.clear();
      localStorage.removeItem('caveman-last-note-id');
      location.reload();
      return;
    }

    this._purgeGlobalTimeout = setTimeout(() => {
      this._vaultPurgeStep = 0;
      btn.textContent = 'PURGE ENTIRE VAULT';
      btn.className = '';
    }, 4000);
  }

  async purgeUnusedImages() {
    this.app.flushEditorToCurrentNote(false);
    const allNotes = await this.app.vault.getNotes();
    const images = await this.app.vault.getAllImages();
    const usedImageIds = new Set();

    const imgPattern = /!\[\[(img-[a-zA-Z0-9_-]*)(?:\s+[^\]]+)?\]\]/g;
    allNotes.forEach((note) => {
      const content = note.content || '';
      let match;
      while ((match = imgPattern.exec(content)) !== null) {
        usedImageIds.add(match[1].trim());
      }
      imgPattern.lastIndex = 0;
    });

    const unused = images.filter((img) => !usedImageIds.has(img.id));
    const btn = document.getElementById('purge-images-btn');

    if (unused.length === 0) {
      this.app.statusMessenger('Vault is clean.', 'success');
      btn.textContent = 'Purge Unused Images';
      btn.classList.remove('btn-danger');
      return;
    }

    this._purgeImgStep++;

    if (this._purgeImgStep === 1) {
      btn.textContent = `CONFIRM PURGE (${unused.length})?`;
      btn.classList.add('btn-danger');
      this._purgeImgTimeout = setTimeout(() => {
        this._purgeImgStep = 0;
        btn.textContent = 'Purge Unused Images';
        btn.classList.remove('btn-danger');
      }, 3000);
      return;
    }

    if (this._purgeImgStep === 2) {
      clearTimeout(this._purgeImgTimeout);
      for (const img of unused) {
        await this.app.vault.deleteImage(img.id);
      }
      this.app.statusMessenger(`Purged ${unused.length} images.`, 'success');
      this._purgeImgStep = 0;
      btn.textContent = 'Purge Unused Images';
      btn.classList.remove('btn-danger');
      this.openDatabaseMenu();
    }
  }
}
