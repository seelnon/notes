// Incremental State-Machine Markdown + Code + Macro Lexer
// Maintains compact u32 end-of-line block states for O(1) edit convergence
// and tokenizes ONLY visible lines into flat TokenSpan structs.

use crate::rope::Rope;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    Plain = 0,
    Heading = 1,
    List = 2,
    Blockquote = 3,
    InlineCode = 4,
    CodeFence = 5,
    CodeLine = 6,
    Keyword = 7,
    Function = 8,
    String = 9,
    Number = 10,
    Operator = 11,
    Punctuation = 12,
    Comment = 13,
    ClassName = 14,
    Bold = 15,
    Italic = 16,
    Wikilink = 17,
    Url = 18,
    ColorTag = 19,
    CustomColorText = 20,
    SizeTag = 21,
    SketchTag = 22,
    Math = 23,
    ColorSwatchSlot = 24,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct TokenSpan {
    pub start_utf16: u32,
    pub end_utf16: u32,
    pub kind: u32,
    pub rgb: u32, // 0xRRGGBB, or 0xFFFFFFFF if none / empty swatch
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodeLang {
    None = 0,
    Rust = 1,
    JavaScript = 2,
    Python = 3,
    Cpp = 4,
    Json = 5,
    Css = 6,
    Markup = 7,
    Bash = 8,
    Lua = 9,
    PlainText = 10,
}

impl CodeLang {
    pub fn from_fence(lang: &str) -> Self {
        match lang.trim().to_ascii_lowercase().as_str() {
            "rs" | "rust" => CodeLang::Rust,
            "js" | "javascript" | "jsx" | "ts" | "typescript" | "tsx" | "mjs" => CodeLang::JavaScript,
            "py" | "python" => CodeLang::Python,
            "c" | "cpp" | "c++" | "cc" | "h" | "hpp" => CodeLang::Cpp,
            "json" | "jsonc" => CodeLang::Json,
            "css" | "scss" => CodeLang::Css,
            "html" | "xml" | "svg" => CodeLang::Markup,
            "sh" | "bash" | "zsh" | "shell" => CodeLang::Bash,
            "lua" => CodeLang::Lua,
            _ => CodeLang::PlainText,
        }
    }

    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => CodeLang::Rust,
            2 => CodeLang::JavaScript,
            3 => CodeLang::Python,
            4 => CodeLang::Cpp,
            5 => CodeLang::Json,
            6 => CodeLang::Css,
            7 => CodeLang::Markup,
            8 => CodeLang::Bash,
            9 => CodeLang::Lua,
            10 => CodeLang::PlainText,
            _ => CodeLang::None,
        }
    }
}

/// Bit-packed block state at boundary between lines:
/// bits 0..4: CodeLang (0 = not in code fence)
/// bits 4..6: fence delimiter (0 = ```, 1 = ~~~)
/// bit 6: has open multiline [color=#...]
/// bits 8..32: 24-bit color RGB
#[inline]
pub fn pack_state(lang: CodeLang, tilde_fence: bool, has_color: bool, rgb: u32) -> u32 {
    let l = (lang as u32) & 0xF;
    let f = if tilde_fence { 1u32 << 4 } else { 0 };
    let c = if has_color { 1u32 << 6 } else { 0 };
    let r = (rgb & 0x00FF_FFFF) << 8;
    l | f | c | r
}

#[inline]
pub fn unpack_state(state: u32) -> (CodeLang, bool, bool, u32) {
    let lang = CodeLang::from_u8((state & 0xF) as u8);
    let tilde = ((state >> 4) & 1) != 0;
    let has_color = ((state >> 6) & 1) != 0;
    let rgb = (state >> 8) & 0x00FF_FFFF;
    (lang, tilde, has_color, rgb)
}

#[derive(Clone, Debug, Default)]
pub struct LineMeta {
    pub start_state: u32,
    pub end_state: u32,
    pub heading_level: u8,
    pub is_code_fence: bool,
    pub sketch_width: u16,
    pub sketch_height: u16, // 0 if no sketch on this line
    pub has_sketch: bool,
    pub color_macro_count: u8,
    pub has_any_color_open: bool,
    pub has_unclosed_opener: bool,
    pub has_dangling_closer: bool,
    pub raw_eol_color: bool,
    pub raw_eol_rgb: u32,
    pub first_swatch_col_utf16: u16,
    pub first_swatch_rgb: u32, // 0xFFFFFFFF = empty
    pub first_swatch_valid: bool,
}

#[derive(Clone, Debug)]
pub struct SketchTagInfo {
    pub id: Option<String>,
    pub width: u16,
    pub height: u16,
    pub start_byte: usize,
    pub end_byte: usize,
}

#[inline]
fn parse_hex_digit(b: u8) -> i32 {
    match b {
        b'0'..=b'9' => (b - b'0') as i32,
        b'a'..=b'f' => (b - b'a' + 10) as i32,
        b'A'..=b'F' => (b - b'A' + 10) as i32,
        _ => -1,
    }
}

pub fn parse_named_color(name: &str) -> Option<u32> {
    match name.to_ascii_lowercase().as_str() {
        "red" => Some(0xC9544D),
        "crimson" => Some(0xA83834),
        "yellow" => Some(0xD9A441),
        "gold" => Some(0xC49A45),
        "green" => Some(0x6B9E5B),
        "blue" => Some(0x5282B8),
        "cyan" | "teal" => Some(0x4B96A1),
        "orange" | "amber" => Some(0xCF7A3E),
        "purple" | "violet" => Some(0x9D6BB5),
        "pink" | "rose" => Some(0xC47189),
        "brown" | "sepia" => Some(0x8F6743),
        "gray" | "grey" => Some(0x7C766E),
        "white" | "ivory" => Some(0xE6DFD3),
        "black" | "ink" => Some(0x231F1B),
        _ => None,
    }
}

#[inline]
fn is_swatch_box_bytes(bytes: &[u8], pos: usize) -> bool {
    pos + 3 <= bytes.len()
        && bytes[pos] == 0xE2
        && bytes[pos + 1] == 0x96
        && (bytes[pos + 2] == 0xA1 || bytes[pos + 2] == 0xA0)
}

struct ColorTagScan {
    end_byte: usize,
    end_u16: usize,
    slot_start_u16: usize,
    slot_end_u16: usize,
    has_color: bool,
    rgb: u32,
    closed: bool,
}

fn scan_color_tag_interior(bytes: &[u8], tag_start_byte: usize, tag_start_u16: usize, close_ch: u8) -> ColorTagScan {
    let mut pos = tag_start_byte + 7;
    let mut cur_u16 = tag_start_u16 + 7;
    let ws_start = pos;
    let eq_end_u16 = cur_u16;

    while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
        pos += 1;
        cur_u16 += 1;
    }

    let mut slot_start_u16 = eq_end_u16;
    let mut slot_end_u16 = eq_end_u16;

    if is_swatch_box_bytes(bytes, pos) {
        slot_start_u16 = cur_u16;
        slot_end_u16 = cur_u16 + 1;
        pos += 3;
        cur_u16 += 1;
        while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
            pos += 1;
            cur_u16 += 1;
        }
    } else if pos > ws_start {
        slot_start_u16 = eq_end_u16;
        slot_end_u16 = eq_end_u16 + 1;
    }

    let mut parsed_rgb: u32 = 0;
    let mut has_color = false;

    if pos < bytes.len() && bytes[pos] == b'#' {
        pos += 1;
        cur_u16 += 1;
        let mut hex_digits = 0usize;
        while pos < bytes.len() {
            let d = parse_hex_digit(bytes[pos]);
            if d >= 0 {
                if hex_digits < 6 {
                    parsed_rgb = (parsed_rgb << 4) | (d as u32);
                }
                hex_digits += 1;
                pos += 1;
                cur_u16 += 1;
            } else {
                break;
            }
        }
        if hex_digits == 3 {
            let r = (parsed_rgb >> 8) & 0xF;
            let g = (parsed_rgb >> 4) & 0xF;
            let b_c = parsed_rgb & 0xF;
            parsed_rgb = (r * 17) << 16 | (g * 17) << 8 | (b_c * 17);
        }
        has_color = hex_digits >= 3;
    } else if pos < bytes.len() && bytes[pos].is_ascii_alphabetic() {
        let name_start = pos;
        while pos < bytes.len() && bytes[pos].is_ascii_alphabetic() {
            pos += 1;
            cur_u16 += 1;
        }
        if let Ok(name_str) = std::str::from_utf8(&bytes[name_start..pos]) {
            if let Some(named_rgb) = parse_named_color(name_str) {
                parsed_rgb = named_rgb;
                has_color = true;
            }
        }
        while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
            pos += 1;
            cur_u16 += 1;
        }
    }

    let mut closed = false;
    if pos < bytes.len() && bytes[pos] == close_ch {
        pos += 1;
        cur_u16 += 1;
        closed = true;
    }

    ColorTagScan {
        end_byte: pos,
        end_u16: cur_u16,
        slot_start_u16,
        slot_end_u16,
        has_color,
        rgb: if has_color { parsed_rgb } else { 0xFFFF_FFFF },
        closed,
    }
}

#[inline]
fn is_color_open_at(bytes: &[u8], i: usize) -> bool {
    if i + 7 > bytes.len() {
        return false;
    }
    let b = bytes[i];
    if b != b'[' && b != b'<' {
        return false;
    }
    bytes[i + 1].to_ascii_lowercase() == b'c'
        && bytes[i + 2].to_ascii_lowercase() == b'o'
        && bytes[i + 3].to_ascii_lowercase() == b'l'
        && bytes[i + 4].to_ascii_lowercase() == b'o'
        && bytes[i + 5].to_ascii_lowercase() == b'r'
        && bytes[i + 6] == b'='
}

#[inline]
fn is_color_close_at(bytes: &[u8], i: usize) -> bool {
    if i + 8 > bytes.len() {
        return false;
    }
    let open = bytes[i];
    let close = if open == b'[' {
        b']'
    } else if open == b'<' {
        b'>'
    } else {
        return false;
    };
    bytes[i + 1] == b'/'
        && bytes[i + 2].to_ascii_lowercase() == b'c'
        && bytes[i + 3].to_ascii_lowercase() == b'o'
        && bytes[i + 4].to_ascii_lowercase() == b'l'
        && bytes[i + 5].to_ascii_lowercase() == b'o'
        && bytes[i + 6].to_ascii_lowercase() == b'r'
        && bytes[i + 7] == close
}

pub fn parse_sketch_tag_at(line: &str, from_byte: usize) -> Option<SketchTagInfo> {
    let lower_bytes = line.as_bytes();
    if from_byte + 7 > lower_bytes.len() {
        return None;
    }
    let mut start_idx = None;
    for i in from_byte..=(lower_bytes.len() - 7) {
        if lower_bytes[i] == b'['
            && lower_bytes[i + 1].to_ascii_lowercase() == b's'
            && lower_bytes[i + 2].to_ascii_lowercase() == b'k'
            && lower_bytes[i + 3].to_ascii_lowercase() == b'e'
            && lower_bytes[i + 4].to_ascii_lowercase() == b't'
            && lower_bytes[i + 5].to_ascii_lowercase() == b'c'
            && lower_bytes[i + 6].to_ascii_lowercase() == b'h'
        {
            let next_ok = i + 7 == lower_bytes.len()
                || lower_bytes[i + 7] == b':'
                || lower_bytes[i + 7] == b']'
                || lower_bytes[i + 7].is_ascii_whitespace();
            if next_ok {
                start_idx = Some(i);
                break;
            }
        }
    }
    let start = start_idx?;
    let rest = &line[start + 7..];
    let close = rest.find(']')?;
    let inner = &rest[..close];

    let mut id: Option<String> = None;
    let mut after_colon = inner;
    if let Some(stripped) = inner.strip_prefix(':') {
        let mut parts = stripped.split_whitespace();
        if let Some(first) = parts.next() {
            if !first.is_empty() {
                id = Some(first.to_string());
            }
        }
        let consumed = stripped.find(char::is_whitespace).unwrap_or(stripped.len());
        after_colon = &stripped[consumed..];
    }

    let mut num_tokens: [u32; 2] = [0; 2];
    let mut num_count = 0usize;
    for tok in after_colon.split_whitespace() {
        if !tok.is_empty() && tok.bytes().all(|b| b.is_ascii_digit()) {
            if num_count < 2 {
                num_tokens[num_count] = tok.parse::<u32>().unwrap_or(300);
                num_count += 1;
            }
        } else if id.is_none() && tok.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            id = Some(tok.to_string());
        }
    }

    let (w, h) = match num_count {
        2 => (num_tokens[0], num_tokens[1]),
        1 => (num_tokens[0], num_tokens[0]),
        _ => (300, 300),
    };

    Some(SketchTagInfo {
        id,
        width: w.clamp(100, 1600) as u16,
        height: h.clamp(80, 2000) as u16,
        start_byte: start,
        end_byte: start + 7 + close + 1,
    })
}

pub fn parse_sketch_tag(line: &str) -> Option<SketchTagInfo> {
    parse_sketch_tag_at(line, 0)
}

pub fn analyze_line_meta(line: &str, start_state: u32) -> LineMeta {
    let mut meta = LineMeta {
        start_state,
        end_state: start_state,
        ..Default::default()
    };

    let (mut lang, mut tilde_fence, mut has_color, mut color_rgb) = unpack_state(start_state);

    let trimmed = line.trim();
    if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
        let ch = trimmed.as_bytes()[0];
        let is_tilde = ch == b'~';
        if lang == CodeLang::None {
            meta.is_code_fence = true;
            let info = trimmed[3..].trim();
            lang = CodeLang::from_fence(info);
            tilde_fence = is_tilde;
        } else if tilde_fence == is_tilde {
            meta.is_code_fence = true;
            lang = CodeLang::None;
            tilde_fence = false;
        }
    } else if lang == CodeLang::None {
        // Check Markdown heading
        let leading = line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
        let bytes = line.as_bytes();
        if leading < bytes.len() && bytes[leading] == b'#' {
            let mut lvl = 0usize;
            while leading + lvl < bytes.len() && bytes[leading + lvl] == b'#' && lvl < 6 {
                lvl += 1;
            }
            if leading + lvl < bytes.len() && (bytes[leading + lvl] == b' ' || bytes[leading + lvl] == b'\t') {
                meta.heading_level = lvl as u8;
            }
        }
    }

    // Check sketch tag (outside code fences)
    if lang == CodeLang::None && !meta.is_code_fence {
        if let Some(sk) = parse_sketch_tag(line) {
            meta.has_sketch = true;
            meta.sketch_width = sk.width;
            meta.sketch_height = sk.height;
        }
    }

    // Scan color tags only outside code blocks/fences
    let mut opened_on_line = false;
    if lang == CodeLang::None && !meta.is_code_fence {
        let bytes = line.as_bytes();
        let mut i = 0usize;
        let mut u16_col = 0usize;
        while i < bytes.len() {
            let b = bytes[i];
            if is_color_open_at(bytes, i) {
                let close_ch = if b == b'<' { b'>' } else { b']' };
                let scan = scan_color_tag_interior(bytes, i, u16_col, close_ch);
                if !meta.first_swatch_valid {
                    meta.first_swatch_valid = true;
                    meta.first_swatch_col_utf16 = scan.slot_start_u16 as u16;
                    meta.first_swatch_rgb = scan.rgb;
                }
                meta.color_macro_count = meta.color_macro_count.saturating_add(1);
                meta.has_any_color_open = true;
                if scan.closed && scan.has_color {
                    has_color = true;
                    color_rgb = scan.rgb;
                    opened_on_line = true;
                }
                i = scan.end_byte;
                u16_col = scan.end_u16;
                continue;
            }
            if is_color_close_at(bytes, i) {
                if !opened_on_line {
                    meta.has_dangling_closer = true;
                }
                has_color = false;
                color_rgb = 0;
                opened_on_line = false;
                u16_col += 8;
                i += 8;
                continue;
            }
            let (sb, su) = if b < 0x80 {
                (1, 1)
            } else if b < 0xE0 {
                (2, 1)
            } else if b < 0xF0 {
                (3, 1)
            } else {
                (4, 2)
            };
            i += sb;
            u16_col += su;
        }
    } else {
        has_color = false;
        color_rgb = 0;
    }

    meta.has_unclosed_opener = opened_on_line && has_color;
    meta.raw_eol_color = has_color;
    meta.raw_eol_rgb = color_rgb;
    meta.end_state = pack_state(lang, tilde_fence, has_color, color_rgb);
    meta
}

pub struct IncrementalLexer {
    pub lines: Vec<LineMeta>,
    pub any_color_open_lines: Vec<u32>,
    pub dangling_closer_lines: Vec<u32>,
}

impl IncrementalLexer {
    pub fn new() -> Self {
        Self {
            lines: Vec::new(),
            any_color_open_lines: Vec::new(),
            dangling_closer_lines: Vec::new(),
        }
    }

    #[inline]
    fn can_propagate_color_after(&self, line_idx: usize) -> bool {
        let idx = line_idx as u32;
        let close_pos = self.dangling_closer_lines.partition_point(|&c| c <= idx);
        if close_pos >= self.dangling_closer_lines.len() {
            return false;
        }
        let next_close = self.dangling_closer_lines[close_pos];
        let open_pos = self.any_color_open_lines.partition_point(|&o| o <= idx);
        if open_pos < self.any_color_open_lines.len() && self.any_color_open_lines[open_pos] < next_close {
            return false;
        }
        true
    }

    #[inline]
    fn resolve_end_state(&self, line_idx: usize, meta: &mut LineMeta) -> u32 {
        let (lang, tilde, has_color, _rgb) = unpack_state(meta.end_state);
        if has_color && meta.has_unclosed_opener && !self.can_propagate_color_after(line_idx) {
            let resolved = pack_state(lang, tilde, false, 0);
            meta.end_state = resolved;
            return resolved;
        }
        meta.end_state
    }

    pub fn rebuild_all(&mut self, rope: &Rope) {
        let count = rope.line_count();
        self.lines.clear();
        self.lines.reserve(count);
        self.any_color_open_lines.clear();
        self.dangling_closer_lines.clear();

        let mut line_buf = String::with_capacity(256);
        let mut state = 0u32;
        for i in 0..count {
            rope.read_line_into(i, &mut line_buf);
            let meta = analyze_line_meta(&line_buf, state);
            if meta.has_any_color_open {
                self.any_color_open_lines.push(i as u32);
            }
            if meta.has_dangling_closer {
                self.dangling_closer_lines.push(i as u32);
            }
            state = meta.end_state;
            self.lines.push(meta);
        }

        // Resolve multi-line vs 1-line-only [color=#...] blocks if any closers or openers exist
        if !self.any_color_open_lines.is_empty() {
            let mut cur_state = 0u32;
            for i in 0..count {
                let m = &mut self.lines[i];
                if m.start_state != cur_state {
                    rope.read_line_into(i, &mut line_buf);
                    *m = analyze_line_meta(&line_buf, cur_state);
                }
                let idx = i as u32;
                let (lang, tilde, has_color, rgb) = unpack_state(m.end_state);
                if has_color && m.has_unclosed_opener {
                    let close_pos = self.dangling_closer_lines.partition_point(|&c| c <= idx);
                    let propagates = if close_pos < self.dangling_closer_lines.len() {
                        let next_close = self.dangling_closer_lines[close_pos];
                        let open_pos = self.any_color_open_lines.partition_point(|&o| o <= idx);
                        open_pos >= self.any_color_open_lines.len() || self.any_color_open_lines[open_pos] >= next_close
                    } else {
                        false
                    };
                    if !propagates {
                        m.end_state = pack_state(lang, tilde, false, 0);
                    } else {
                        m.end_state = pack_state(lang, tilde, true, rgb);
                    }
                }
                cur_state = m.end_state;
            }
        }
    }

    fn update_sorted_line_index(vec: &mut Vec<u32>, start_line: usize, old_end_line: usize, line_delta: isize, hits: &[usize]) {
        let start_u = start_line as u32;
        let old_end_u = old_end_line as u32;
        if vec.is_empty() && hits.is_empty() {
            return;
        }
        let mut next = Vec::with_capacity(vec.len() + hits.len());
        for &v in vec.iter() {
            if v < start_u {
                next.push(v);
            } else {
                break;
            }
        }
        for &h in hits {
            next.push(h as u32);
        }
        let tail_start = vec.partition_point(|&v| v <= old_end_u);
        for &v in &vec[tail_start..] {
            next.push(((v as isize) + line_delta).max(0) as u32);
        }
        *vec = next;
    }

    /// Incrementally updates `lines` when `[start_line ..= old_end_line]` was replaced with `new_line_count` lines.
    /// Re-scans forward ONLY until `end_state` converges to existing cached `start_state`!
    pub fn update_range(&mut self, rope: &Rope, start_line: usize, old_end_line: usize, new_line_count: usize) -> (usize, usize) {
        let total = rope.line_count();
        if self.lines.is_empty() {
            self.rebuild_all(rope);
            return (0, total);
        }

        let old_span = (old_end_line + 1).min(self.lines.len()).saturating_sub(start_line);
        let line_delta = new_line_count as isize - old_span as isize;

        let had_color_in_old = self.lines[start_line..(start_line + old_span).min(self.lines.len())]
            .iter()
            .any(|m| m.has_any_color_open || m.has_dangling_closer);

        let new_items = vec![LineMeta::default(); new_line_count];
        let splice_end = (start_line + old_span).min(self.lines.len());
        self.lines.splice(start_line..splice_end, new_items);

        if self.lines.len() != total {
            self.rebuild_all(rope);
            return (0, total);
        }

        let mut line_buf = String::with_capacity(256);
        let mut new_open_hits: Vec<usize> = Vec::new();
        let mut new_close_hits: Vec<usize> = Vec::new();
        let mut color_topology_changed = had_color_in_old;

        // Pre-scan newly inserted/edited lines using actual preceding fence/color state
        let mut pre_state = if start_line > 0 && start_line - 1 < self.lines.len() {
            self.lines[start_line - 1].end_state
        } else {
            0u32
        };
        for i in start_line..(start_line + new_line_count).min(self.lines.len()) {
            rope.read_line_into(i, &mut line_buf);
            let tmp_meta = analyze_line_meta(&line_buf, pre_state);
            pre_state = tmp_meta.end_state;
            if tmp_meta.has_any_color_open {
                new_open_hits.push(i);
                color_topology_changed = true;
            }
            if tmp_meta.has_dangling_closer {
                new_close_hits.push(i);
                color_topology_changed = true;
            }
        }

        if color_topology_changed || line_delta != 0 {
            Self::update_sorted_line_index(&mut self.any_color_open_lines, start_line, old_end_line, line_delta, &new_open_hits);
            Self::update_sorted_line_index(&mut self.dangling_closer_lines, start_line, old_end_line, line_delta, &new_close_hits);
        }

        // If color closer/opener topology changed in the edited block, an earlier unclosed opener might now gain or lose multi-line scope!
        let mut scan_from = start_line;
        if color_topology_changed && !self.any_color_open_lines.is_empty() {
            let p = self.any_color_open_lines.partition_point(|&o| (o as usize) < start_line);
            if p > 0 {
                let prev_open = self.any_color_open_lines[p - 1] as usize;
                let prev_has_unclosed = self.lines.get(prev_open).map(|m| m.has_unclosed_opener).unwrap_or(false);
                if prev_has_unclosed {
                    scan_from = prev_open;
                }
            }
        }

        let mut dirty_end = start_line + new_line_count;

        // Phase 1: if an earlier unclosed opener needs re-evaluation, propagate forward up to start_line
        // (stopping early as soon as its downstream start_state matches again, NEVER skipping start_line!)
        if scan_from < start_line {
            let mut p1_state = if scan_from > 0 {
                self.lines[scan_from - 1].end_state
            } else {
                0u32
            };
            let mut p1 = scan_from;
            while p1 < start_line {
                let old_start = self.lines[p1].start_state;
                let old_end = self.lines[p1].end_state;
                if p1 > scan_from && old_start == p1_state {
                    break;
                }
                rope.read_line_into(p1, &mut line_buf);
                let mut meta = analyze_line_meta(&line_buf, p1_state);
                p1_state = self.resolve_end_state(p1, &mut meta);
                self.lines[p1] = meta;
                dirty_end = dirty_end.max(p1 + 1);
                if p1_state == old_end {
                    break;
                }
                p1 += 1;
            }
        }

        // Phase 2: always rescan the edited span and propagate downstream until start_state converges
        let mut state = if start_line > 0 && start_line - 1 < self.lines.len() {
            self.lines[start_line - 1].end_state
        } else {
            0u32
        };

        let mut i = start_line;
        while i < self.lines.len() {
            let old_start = self.lines[i].start_state;
            if i >= start_line + new_line_count && old_start == state {
                break;
            }
            rope.read_line_into(i, &mut line_buf);
            let mut meta = analyze_line_meta(&line_buf, state);
            state = self.resolve_end_state(i, &mut meta);
            self.lines[i] = meta;
            dirty_end = dirty_end.max(i + 1);
            i += 1;
        }
        (scan_from, dirty_end)
    }

    pub fn find_heading_fold_end(&self, header_line: usize) -> Option<usize> {
        if header_line >= self.lines.len() {
            return None;
        }
        let lvl = self.lines[header_line].heading_level;
        if lvl == 0 {
            return None;
        }
        let mut end = header_line + 1;
        while end < self.lines.len() {
            let m = &self.lines[end];
            let (lang, _, _, _) = unpack_state(m.start_state);
            if lang == CodeLang::None && !m.is_code_fence && m.heading_level > 0 && m.heading_level <= lvl {
                break;
            }
            end += 1;
        }
        if end > header_line + 1 {
            Some(end - 1)
        } else {
            None
        }
    }
}

#[inline]
fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$'
}

#[inline]
fn is_ident_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn is_keyword(lang: CodeLang, word: &str) -> bool {
    match lang {
        CodeLang::Rust => matches!(
            word,
            "fn" | "let" | "mut" | "const" | "static" | "pub" | "struct" | "enum" | "impl" | "trait"
                | "for" | "in" | "while" | "loop" | "if" | "else" | "match" | "return" | "break"
                | "continue" | "use" | "mod" | "crate" | "self" | "Self" | "super" | "where"
                | "async" | "await" | "move" | "ref" | "type" | "unsafe" | "extern" | "as" | "true" | "false"
        ),
        CodeLang::JavaScript => matches!(
            word,
            "function" | "const" | "let" | "var" | "return" | "if" | "else" | "for" | "while" | "do"
                | "switch" | "case" | "break" | "continue" | "default" | "class" | "extends" | "new"
                | "this" | "super" | "import" | "export" | "from" | "as" | "async" | "await" | "try"
                | "catch" | "finally" | "throw" | "typeof" | "instanceof" | "in" | "of" | "true"
                | "false" | "null" | "undefined" | "yield" | "static" | "get" | "set"
        ),
        CodeLang::Python => matches!(
            word,
            "def" | "class" | "return" | "if" | "elif" | "else" | "for" | "while" | "break" | "continue"
                | "import" | "from" | "as" | "pass" | "raise" | "try" | "except" | "finally" | "with"
                | "yield" | "lambda" | "and" | "or" | "not" | "in" | "is" | "None" | "True" | "False"
                | "async" | "await" | "global" | "nonlocal"
        ),
        CodeLang::Cpp => matches!(
            word,
            "int" | "float" | "double" | "char" | "bool" | "void" | "auto" | "const" | "constexpr"
                | "static" | "inline" | "struct" | "class" | "enum" | "namespace" | "using" | "template"
                | "typename" | "public" | "private" | "protected" | "virtual" | "override" | "return"
                | "if" | "else" | "for" | "while" | "do" | "switch" | "case" | "break" | "continue"
                | "nullptr" | "true" | "false" | "new" | "delete" | "sizeof" | "typedef"
        ),
        CodeLang::Lua => matches!(
            word,
            "function" | "local" | "end" | "if" | "then" | "else" | "elseif" | "for" | "while" | "do"
                | "repeat" | "until" | "return" | "break" | "in" | "and" | "or" | "not" | "nil"
                | "true" | "false"
        ),
        CodeLang::Bash => matches!(
            word,
            "if" | "then" | "else" | "elif" | "fi" | "for" | "in" | "do" | "done" | "while" | "case"
                | "esac" | "function" | "return" | "exit" | "export" | "local" | "echo" | "cd" | "true" | "false"
        ),
        _ => false,
    }
}

fn push_span(out: &mut Vec<TokenSpan>, start_u16: usize, end_u16: usize, kind: TokenKind, rgb: u32) {
    if end_u16 < start_u16 || (end_u16 == start_u16 && kind != TokenKind::ColorSwatchSlot) {
        return;
    }
    if kind != TokenKind::ColorSwatchSlot {
        if let Some(last) = out.last_mut() {
            if last.kind == kind as u32 && last.rgb == rgb && last.end_utf16 == start_u16 as u32 {
                last.end_utf16 = end_u16 as u32;
                return;
            }
        }
    }
    out.push(TokenSpan {
        start_utf16: start_u16 as u32,
        end_utf16: end_u16 as u32,
        kind: kind as u32,
        rgb,
    });
}

fn tokenize_code_slice(line: &str, byte_start: usize, u16_start: usize, lang: CodeLang, out: &mut Vec<TokenSpan>) {
    let bytes = line.as_bytes();
    let mut i = byte_start;
    let mut u16 = u16_start;

    while i < bytes.len() {
        let b = bytes[i];
        // Whitespace
        if b == b' ' || b == b'\t' {
            let s = u16;
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
                u16 += 1;
            }
            push_span(out, s, u16, TokenKind::CodeLine, 0xFFFF_FFFF);
            continue;
        }
        // Line comments
        if (b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/')
            || ((lang == CodeLang::Python || lang == CodeLang::Bash || lang == CodeLang::Css) && b == b'#')
            || (lang == CodeLang::Lua && b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-')
        {
            let s = u16;
            while i < bytes.len() {
                let ch = bytes[i];
                let (sb, su) = if ch < 0x80 { (1, 1) } else if ch < 0xE0 { (2, 1) } else if ch < 0xF0 { (3, 1) } else { (4, 2) };
                i += sb;
                u16 += su;
            }
            push_span(out, s, u16, TokenKind::Comment, 0xFFFF_FFFF);
            continue;
        }
        // Strings
        if b == b'"' || b == b'\'' || b == b'`' {
            let quote = b;
            let s = u16;
            i += 1;
            u16 += 1;
            while i < bytes.len() {
                let ch = bytes[i];
                if ch == b'\\' && i + 1 < bytes.len() {
                    let nx = bytes[i + 1];
                    let (sb, su) = if nx < 0x80 { (1, 1) } else if nx < 0xE0 { (2, 1) } else if nx < 0xF0 { (3, 1) } else { (4, 2) };
                    i += 1 + sb;
                    u16 += 1 + su;
                    continue;
                }
                let (sb, su) = if ch < 0x80 { (1, 1) } else if ch < 0xE0 { (2, 1) } else if ch < 0xF0 { (3, 1) } else { (4, 2) };
                i += sb;
                u16 += su;
                if ch == quote {
                    break;
                }
            }
            push_span(out, s, u16, TokenKind::String, 0xFFFF_FFFF);
            continue;
        }
        // Numbers
        if b.is_ascii_digit() {
            let s = u16;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.' || bytes[i] == b'_') {
                i += 1;
                u16 += 1;
            }
            push_span(out, s, u16, TokenKind::Number, 0xFFFF_FFFF);
            continue;
        }
        // Identifiers / Keywords / Functions / ClassNames
        if is_ident_start(b) {
            let byte_s = i;
            let u16_s = u16;
            while i < bytes.len() && is_ident_cont(bytes[i]) {
                i += 1;
                u16 += 1;
            }
            let word = &line[byte_s..i];
            let mut look = i;
            while look < bytes.len() && bytes[look] == b' ' {
                look += 1;
            }
            let kind = if is_keyword(lang, word) {
                TokenKind::Keyword
            } else if look < bytes.len() && bytes[look] == b'(' {
                TokenKind::Function
            } else if word.as_bytes()[0].is_ascii_uppercase() && word.len() > 1 {
                TokenKind::ClassName
            } else {
                TokenKind::CodeLine
            };
            push_span(out, u16_s, u16, kind, 0xFFFF_FFFF);
            continue;
        }
        // Operators vs Punctuation
        if matches!(b, b'=' | b'+' | b'-' | b'*' | b'/' | b'%' | b'<' | b'>' | b'!' | b'&' | b'|' | b'^' | b'~') {
            push_span(out, u16, u16 + 1, TokenKind::Operator, 0xFFFF_FFFF);
            i += 1;
            u16 += 1;
            continue;
        }
        if matches!(b, b'(' | b')' | b'{' | b'}' | b'[' | b']' | b';' | b',' | b'.' | b':') {
            push_span(out, u16, u16 + 1, TokenKind::Punctuation, 0xFFFF_FFFF);
            i += 1;
            u16 += 1;
            continue;
        }
        let (sb, su) = if b < 0x80 { (1, 1) } else if b < 0xE0 { (2, 1) } else if b < 0xF0 { (3, 1) } else { (4, 2) };
        push_span(out, u16, u16 + su, TokenKind::CodeLine, 0xFFFF_FFFF);
        i += sb;
        u16 += su;
    }
}

pub fn tokenize_visible_line(line: &str, meta: &LineMeta, out: &mut Vec<TokenSpan>) {
    out.clear();
    if line.is_empty() {
        return;
    }

    let (lang, _, mut active_color, mut active_rgb) = unpack_state(meta.start_state);

    if meta.is_code_fence {
        let len_u16 = crate::rope::byte_len_to_utf16(line.as_bytes());
        push_span(out, 0, len_u16, TokenKind::CodeFence, 0xFFFF_FFFF);
        return;
    }

    if lang != CodeLang::None {
        tokenize_code_slice(line, 0, 0, lang, out);
        return;
    }

    let bytes = line.as_bytes();
    let total_u16 = crate::rope::byte_len_to_utf16(bytes);

    if meta.heading_level > 0 && meta.color_macro_count == 0 && !active_color && !meta.has_sketch {
        push_span(out, 0, total_u16, TokenKind::Heading, 0xFFFF_FFFF);
        return;
    }

    let mut i = 0usize;
    let mut u16 = 0usize;

    // Leading blockquote or list prefix (when not inside custom color/heading)
    let ws = bytes.iter().take_while(|&&b| b == b' ' || b == b'\t').count();
    if ws < bytes.len() && meta.heading_level == 0 && !active_color {
        if bytes[ws] == b'>' && meta.color_macro_count == 0 && !meta.has_sketch {
            push_span(out, 0, total_u16, TokenKind::Blockquote, 0xFFFF_FFFF);
            return;
        }
        if (bytes[ws] == b'-' || bytes[ws] == b'*' || bytes[ws] == b'+')
            && ws + 1 < bytes.len()
            && (bytes[ws + 1] == b' ' || bytes[ws + 1] == b'\t')
        {
            push_span(out, 0, ws + 2, TokenKind::List, 0xFFFF_FFFF);
            i = ws + 2;
            u16 = ws + 2;
        } else if bytes[ws].is_ascii_digit() {
            let mut np = ws;
            while np < bytes.len() && bytes[np].is_ascii_digit() {
                np += 1;
            }
            if np + 1 < bytes.len() && bytes[np] == b'.' && (bytes[np + 1] == b' ' || bytes[np + 1] == b'\t') {
                push_span(out, 0, np + 2, TokenKind::List, 0xFFFF_FFFF);
                i = np + 2;
                u16 = np + 2;
            }
        }
    }

    let default_kind = if meta.heading_level > 0 {
        TokenKind::Heading
    } else {
        TokenKind::Plain
    };

    while i < bytes.len() {
        let b = bytes[i];

        // [color=...] / <color=...> (ALWAYS emits interactive ColorSwatchSlot attached to □/■ or space/0-width anchor)
        if is_color_open_at(bytes, i) {
            let close_ch = if b == b'<' { b'>' } else { b']' };
            let eq_end_u16 = u16 + 7;
            let scan = scan_color_tag_interior(bytes, i, u16, close_ch);

            push_span(out, u16, eq_end_u16, TokenKind::ColorTag, 0xFFFF_FFFF);
            if scan.slot_start_u16 > eq_end_u16 {
                push_span(out, eq_end_u16, scan.slot_start_u16, TokenKind::ColorTag, 0xFFFF_FFFF);
            }
            push_span(out, scan.slot_start_u16, scan.slot_end_u16, TokenKind::ColorSwatchSlot, scan.rgb);
            if scan.end_u16 > scan.slot_end_u16 {
                push_span(out, scan.slot_end_u16, scan.end_u16, TokenKind::ColorTag, 0xFFFF_FFFF);
            }
            if scan.closed && scan.has_color {
                active_color = true;
                active_rgb = scan.rgb;
            }
            i = scan.end_byte;
            u16 = scan.end_u16;
            continue;
        }

        // [/color] / </color>
        if is_color_close_at(bytes, i) {
            push_span(out, u16, u16 + 8, TokenKind::ColorTag, 0xFFFF_FFFF);
            active_color = false;
            active_rgb = 0;
            i += 8;
            u16 += 8;
            continue;
        }

        // [sketch...] inline tag (highlights ONLY the tag, preserving surrounding text)
        if b == b'[' {
            if let Some(sk) = parse_sketch_tag_at(line, i) {
                if sk.start_byte == i {
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..sk.end_byte]);
                    push_span(out, u16, end_u, TokenKind::SketchTag, 0xFFFF_FFFF);
                    i = sk.end_byte;
                    u16 = end_u;
                    continue;
                }
            }
        }

        // [[wikilink]]
        if b == b'[' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(rel_end) = line[i + 2..].find("]]") {
                let end_b = i + 2 + rel_end + 2;
                let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                push_span(out, u16, end_u, TokenKind::Wikilink, 0xFFFF_FFFF);
                i = end_b;
                u16 = end_u;
                continue;
            }
        }

        // [size=...], [/size], [u], [/u], [liner], [line], [divider], [img...], [video...], [iframe...]
        if b == b'[' {
            let lower = line[i..].to_ascii_lowercase();
            let is_media_tag = lower.starts_with("[img]")
                || lower.starts_with("[img ")
                || lower.starts_with("[img:")
                || lower.starts_with("[video]")
                || lower.starts_with("[video ")
                || lower.starts_with("[video:")
                || lower.starts_with("[iframe]")
                || lower.starts_with("[iframe ")
                || lower.starts_with("[iframe:");
            if is_media_tag {
                if let Some(rel_end) = line[i..].find(']') {
                    let end_b = i + rel_end + 1;
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                    push_span(out, u16, end_u, TokenKind::SketchTag, 0xFFFF_FFFF);
                    i = end_b;
                    u16 = end_u;
                    continue;
                }
            }
            if lower.starts_with("[size=")
                || lower.starts_with("[/size]")
                || lower.starts_with("[u]")
                || lower.starts_with("[/u]")
                || lower.starts_with("[liner]")
                || lower.starts_with("[line]")
                || lower.starts_with("[divider]")
            {
                if let Some(rel_end) = line[i..].find(']') {
                    let end_b = i + rel_end + 1;
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                    push_span(out, u16, end_u, TokenKind::SizeTag, 0xFFFF_FFFF);
                    i = end_b;
                    u16 = end_u;
                    continue;
                }
            }
        }

        // Inline code `...`
        if b == b'`' {
            if let Some(rel_end) = line[i + 1..].find('`') {
                let end_b = i + 1 + rel_end + 1;
                let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                push_span(out, u16, end_u, TokenKind::InlineCode, 0xFFFF_FFFF);
                i = end_b;
                u16 = end_u;
                continue;
            }
        }

        // Inline math $...$
        if b == b'$' {
            if let Some(rel_end) = line[i + 1..].find('$') {
                if rel_end > 0 {
                    let end_b = i + 1 + rel_end + 1;
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                    push_span(out, u16, end_u, TokenKind::Math, 0xFFFF_FFFF);
                    i = end_b;
                    u16 = end_u;
                    continue;
                }
            }
        }

        // URL https:// or http://
        if (b == b'h' || b == b'H') && (line[i..].starts_with("https://") || line[i..].starts_with("http://")) {
            let mut end_b = i + 7;
            while end_b < bytes.len() && !bytes[end_b].is_ascii_whitespace() && bytes[end_b] != b')' && bytes[end_b] != b']' {
                end_b += 1;
            }
            let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
            push_span(out, u16, end_u, TokenKind::Url, 0xFFFF_FFFF);
            i = end_b;
            u16 = end_u;
            continue;
        }

        // Bold **...**
        if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            if let Some(rel_end) = line[i + 2..].find("**") {
                if rel_end > 0 {
                    let end_b = i + 2 + rel_end + 2;
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                    let kind = if active_color { TokenKind::CustomColorText } else { TokenKind::Bold };
                    let rgb = if active_color { active_rgb } else { 0xFFFF_FFFF };
                    push_span(out, u16, end_u, kind, rgb);
                    i = end_b;
                    u16 = end_u;
                    continue;
                }
            }
        }

        // Italic *...*
        if b == b'*' && (i + 1 >= bytes.len() || bytes[i + 1] != b'*') {
            if let Some(rel_end) = line[i + 1..].find('*') {
                if rel_end > 0 {
                    let end_b = i + 1 + rel_end + 1;
                    let end_u = u16 + crate::rope::byte_len_to_utf16(&bytes[i..end_b]);
                    let kind = if active_color { TokenKind::CustomColorText } else { TokenKind::Italic };
                    let rgb = if active_color { active_rgb } else { 0xFFFF_FFFF };
                    push_span(out, u16, end_u, kind, rgb);
                    i = end_b;
                    u16 = end_u;
                    continue;
                }
            }
        }

        // Plain character (preserving active custom color if inside [color=#...])
        let (sb, su) = if b < 0x80 {
            (1, 1)
        } else if b < 0xE0 {
            (2, 1)
        } else if b < 0xF0 {
            (3, 1)
        } else {
            (4, 2)
        };
        let kind = if active_color { TokenKind::CustomColorText } else { default_kind };
        let rgb = if active_color { active_rgb } else { 0xFFFF_FFFF };
        push_span(out, u16, u16 + su, kind, rgb);
        i += sb;
        u16 += su;
    }
}
