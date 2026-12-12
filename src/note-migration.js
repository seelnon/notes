/**
 * Fri-ren Notes - Legacy Note Migration & Preview CSS Scoper
 * Safely upgrades notes created in earlier versions (<!-- FOLD:id -->,
 * rawContent, foldMap, [/sketch], spacer blank lines, localStorage folds)
 * into clean non-destructive notes using foldedHeaders line indices.
 */

function decodeLegacyBase64Fold(id) {
  if (!id || id.startsWith('f_') || !/^[A-Za-z0-9+/=]+$/.test(id)) {
    return null;
  }
  try {
    return decodeURIComponent(escape(atob(id)));
  } catch (_) {
    return null;
  }
}

function parseLegacySketchTag(line) {
  if (!line || typeof line !== 'string') return null;
  const m = line.match(/\[sketch(?::([a-zA-Z0-9_-]+))?(?:\s+([a-zA-Z0-9_-]+))?(?:\s+(\d+))?(?:\s+(\d+))?(?:\s+([a-zA-Z0-9_-]+))?\]/i);
  if (!m) return null;
  let width = 300;
  let height = 300;
  const tokens = [m[2], m[3], m[4], m[5]].filter(Boolean);
  const nums = [];
  for (const t of tokens) {
    if (/^\d+$/.test(t)) nums.push(parseInt(t, 10));
  }
  if (nums.length >= 2) {
    width = nums[0];
    height = nums[1];
  } else if (nums.length === 1) {
    width = nums[0];
    height = nums[0];
  }
  height = Math.max(80, Math.min(2000, height));
  width = Math.max(100, Math.min(1600, width));
  return { width, height };
}

function expandFoldMarkersIteratively(text, foldMap) {
  if (!text || !text.includes('<!-- FOLD:')) {
    return { text: text || '', foldedHeaderLines: [], changed: false };
  }

  const visited = new Set();
  const foldedHeaderIndices = [];
  let currentText = text;
  let changed = false;

  // Iteratively expand up to 64 nesting passes so malformed cycles can never overflow the stack
  for (let pass = 0; pass < 64; pass++) {
    if (!currentText.includes('<!-- FOLD:')) break;

    const lines = currentText.split('\n');
    const outLines = [];
    let passExpanded = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const match = line.match(/^<!--\s*FOLD:(.*?)\s*-->$/);
      if (!match) {
        outLines.push(line);
        continue;
      }

      changed = true;
      passExpanded = true;
      const id = match[1].trim();
      if (visited.has(id)) {
        // Drop circular marker cleanly instead of recursing forever
        continue;
      }
      visited.add(id);

      // Walk backwards from previous non-blank line to find the heading that owned this fold
      if (pass === 0) {
        for (let b = outLines.length - 1; b >= 0; b--) {
          const prev = outLines[b];
          if (!prev || prev.trim() === '') continue;
          if (/^\s*#{1,6}\s+/.test(prev)) {
            foldedHeaderIndices.push(b);
          }
          break;
        }
      }

      let hidden = foldMap && Object.prototype.hasOwnProperty.call(foldMap, id) ? foldMap[id] : null;
      if (hidden === null || hidden === undefined) {
        hidden = decodeLegacyBase64Fold(id);
      }

      if (typeof hidden === 'string' && hidden.length > 0) {
        const expandedLines = hidden.split('\n');
        for (let k = 0; k < expandedLines.length; k++) {
          outLines.push(expandedLines[k]);
        }
      }
    }

    currentText = outLines.join('\n');
    if (!passExpanded) break;
  }

  return { text: currentText, foldedHeaderLines: foldedHeaderIndices, changed };
}

function stripLegacySketchSpacers(text) {
  if (!text) return '';
  const rawLines = text.split('\n');
  const cleanLines = [];
  let inSpacerUntil = -1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (/^\[\/sketch\]$/i.test(trimmed)) {
      continue;
    }

    const parsed = parseLegacySketchTag(trimmed);
    if (parsed) {
      const minHeight = (parsed.height || 300) + 74;
      const maxLegacySpacers = Math.max(3, Math.ceil(minHeight / 20));
      cleanLines.push(line);
      inSpacerUntil = i + maxLegacySpacers;
      continue;
    }

    if (i <= inSpacerUntil && trimmed === '') {
      continue;
    }

    if (i <= inSpacerUntil && trimmed !== '') {
      inSpacerUntil = -1;
    }

    cleanLines.push(line);
  }

  return cleanLines.join('\n');
}

function recoverLocalStorageFoldIndices(note, content) {
  if (!note || !content || typeof localStorage === 'undefined') return [];
  const key = `caveman-folded-${note.id || note.title || 'default'}`;
  const raw = localStorage.getItem(key);
  if (!raw) return [];

  let savedHeaders = null;
  try {
    savedHeaders = JSON.parse(raw);
  } catch (_) {
    return [];
  }
  if (!Array.isArray(savedHeaders) || savedHeaders.length === 0) return [];

  const targetSet = new Set(savedHeaders.map((s) => String(s).trim()).filter(Boolean));
  if (targetSet.size === 0) return [];

  const lines = content.split('\n');
  const indices = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^\s*#{1,6}\s+/.test(lines[i])) {
      if (targetSet.has(trimmed)) {
        indices.push(i);
      }
    }
  }
  return indices;
}

export function migrateLegacyNote(note) {
  if (!note || typeof note !== 'object') return false;

  const hasLegacyProps =
    note.rawContent !== undefined ||
    note.foldMap !== undefined ||
    note.folds !== undefined;

  const sourceText =
    typeof note.rawContent === 'string' && note.rawContent.length >= (note.content ? note.content.length : 0)
      ? note.rawContent
      : (note.content || note.rawContent || '');

  const hasLegacyMarkers =
    sourceText.includes('<!-- FOLD:') ||
    /\[\/sketch\]/i.test(sourceText);

  if (!hasLegacyProps && !hasLegacyMarkers && Array.isArray(note.foldedHeaders)) {
    return false;
  }

  const combinedFoldMap = Object.assign(
    {},
    note.folds && typeof note.folds === 'object' ? note.folds : {},
    note.foldMap && typeof note.foldMap === 'object' ? note.foldMap : {}
  );

  const expanded = expandFoldMarkersIteratively(sourceText, combinedFoldMap);
  let nextText = expanded.text;

  if (hasLegacyProps || nextText.includes('[/sketch]')) {
    nextText = stripLegacySketchSpacers(nextText);
  }

  let migrated = hasLegacyProps || expanded.changed || nextText !== (note.content || '');
  note.content = nextText;

  if (!Array.isArray(note.foldedHeaders)) {
    const recovered = expanded.foldedHeaderLines.length > 0
      ? expanded.foldedHeaderLines
      : recoverLocalStorageFoldIndices(note, nextText);
    if (recovered.length > 0) {
      note.foldedHeaders = Array.from(new Set(recovered)).sort((a, b) => a - b);
      migrated = true;
    } else {
      note.foldedHeaders = [];
    }
  } else {
    note.foldedHeaders = Array.from(
      new Set(note.foldedHeaders.filter((n) => Number.isInteger(n) && n >= 0))
    ).sort((a, b) => a - b);
  }

  if (note.rawContent !== undefined) {
    delete note.rawContent;
    migrated = true;
  }
  if (note.foldMap !== undefined) {
    delete note.foldMap;
    migrated = true;
  }
  if (note.folds !== undefined) {
    delete note.folds;
    migrated = true;
  }

  return migrated;
}

export function scopePreviewStyles(html) {
  if (!html) return '';
  return html.replace(/<style>([\s\S]*?)<\/style>/gi, (match, css) => {
    const scopedCss = css.replace(/([^\r\n,{}]+)(?=[^{}]*{)/g, (selector) => {
      return selector
        .split(',')
        .map((s) => {
          const part = s.trim();
          if (!part) return '';
          if (part.startsWith('@')) return part;
          if (part === 'from' || part === 'to' || /^\d+%$/.test(part)) return part;
          if (part === 'body' || part === 'html') return '#preview';
          if (part.startsWith(':')) return `#preview${part}`;
          return `#preview ${part}`;
        })
        .filter(Boolean)
        .join(', ');
    });
    return `<style>${scopedCss}</style>`;
  });
}
