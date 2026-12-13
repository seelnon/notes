// ==============================================================================
// FRI-REN NOTES - THEME-TUNED NAMED COLORS & MACRO PALETTE
// Harmonized to parchment light (#f0ede9 / #E4E3E0) & Altus dark (#1c1814 / #241f1a)
// Must stay synced with rust-core/src/lexer.rs parse_named_color().
// ==============================================================================

export const SWATCH_SLOT_CHAR = '□';

export const THEME_NAMED_COLORS = Object.freeze({
  red: '#c9544d',
  crimson: '#a83834',
  yellow: '#d9a441',
  gold: '#c49a45',
  green: '#6b9e5b',
  blue: '#5282b8',
  cyan: '#4b96a1',
  teal: '#4b96a1',
  orange: '#cf7a3e',
  amber: '#cf7a3e',
  purple: '#9d6bb5',
  violet: '#9d6bb5',
  pink: '#c47189',
  rose: '#c47189',
  brown: '#8f6743',
  sepia: '#8f6743',
  gray: '#7c766e',
  grey: '#7c766e',
  white: '#e6dfd3',
  ivory: '#e6dfd3',
  black: '#231f1b',
  ink: '#231f1b',
});

export const THEME_COLOR_PRESETS = Object.freeze([
  { name: 'red', hex: '#c9544d', label: 'Red' },
  { name: 'orange', hex: '#cf7a3e', label: 'Orange' },
  { name: 'yellow', hex: '#d9a441', label: 'Yellow' },
  { name: 'gold', hex: '#c49a45', label: 'Gold' },
  { name: 'green', hex: '#6b9e5b', label: 'Green' },
  { name: 'cyan', hex: '#4b96a1', label: 'Cyan' },
  { name: 'blue', hex: '#5282b8', label: 'Blue' },
  { name: 'purple', hex: '#9d6bb5', label: 'Purple' },
  { name: 'pink', hex: '#c47189', label: 'Pink' },
  { name: 'white', hex: '#e6dfd3', label: 'Ivory' },
  { name: 'gray', hex: '#7c766e', label: 'Ash' },
  { name: 'black', hex: '#231f1b', label: 'Ink' },
]);

export function resolveThemeColorToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const cleaned = rawToken.replace(/[□■]/g, '').trim();
  if (!cleaned) return null;

  if (cleaned.startsWith('#')) {
    const hex = cleaned.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return '#' + hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
      return '#' + hex.slice(0, 6).toLowerCase();
    }
    return null;
  }

  const named = THEME_NAMED_COLORS[cleaned.toLowerCase()];
  return named || null;
}
