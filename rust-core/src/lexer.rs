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
    pub first_swatch_col_utf16: u16,
    pub first_swatch_rgb: u32, // 0xFFFFFFFF = empty
    pub first_swatch_valid: bool,
}

#[derive(Clone, Debug)]
pub struct SketchTagInfo {
    pub id: Option<String>,
    pub width: u16,
    pub height: u16,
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

pub fn parse_sketch_tag(line: &str) -> Option<SketchTagInfo> {
    let lower_bytes = line.as_bytes();
    // Case-insensitive search for "[sketch"
    let mut start_idx = None;
    if lower_bytes.len() >= 7 {
        for i in 0..=(lower_bytes.len() - 7) {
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
    })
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

    // Check sketch tag (even outside code fences)
    if lang == CodeLang::None && !meta.is_code_fence {
        if let Some(sk) = parse_sketch_tag(line) {
            meta.has_sketch = true;
            meta.sketch_width = sk.width;
            meta.sketch_height = sk.height;
        }
    }

    // Scan color tags on line so multi-line [color=#...] ... [/color] and swatches stay accurate
    let bytes = line.as_bytes();
    let mut i = 0usize;
    let mut u16_col = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if (b == b'[' || b == b'<') && i + 7 <= bytes.len() && line[i + 1..].to_ascii_lowercase().starts_with("color=") {
            let open_ch = b;
            let close_ch = if open_ch == b'<' { b'>' } else { b']' };
            let mut pos = i + 7;
            while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
                pos += 1;
            }
            let swatch_u16 = u16_col + (pos - i);
            let mut parsed_rgb: u32 = 0;
            let mut hex_digits = 0usize;
            if pos < bytes.len() && bytes[pos] == b'#' {
                pos += 1;
                while pos < bytes.len() {
                    let d = parse_hex_digit(bytes[pos]);
                    if d >= 0 {
                        if hex_digits < 6 {
                            parsed_rgb = (parsed_rgb << 4) | (d as u32);
                        }
                        hex_digits += 1;
                        pos += 1;
                    } else {
                        break;
                    }
                }
            }
            if hex_digits == 3 {
                let r = (parsed_rgb >> 8) & 0xF;
                let g = (parsed_rgb >> 4) & 0xF;
                let b_c = parsed_rgb & 0xF;
                parsed_rgb = (r * 17) << 16 | (g * 17) << 8 | (b_c * 17);
            }
            if !meta.first_swatch_valid {
                meta.first_swatch_valid = true;
                meta.first_swatch_col_utf16 = (u16_col + 7) as u16;
                meta.first_swatch_rgb = if hex_digits >= 3 { parsed_rgb } else { 0xFFFF_FFFF };
            }
            meta.color_macro_count = meta.color_macro_count.saturating_add(1);
            if pos < bytes.len() && bytes[pos] == close_ch && hex_digits >= 3 {
                has_color = true;
                color_rgb = parsed_rgb;
            }
            let advance = (pos - i).max(1);
            for k in 0..advance {
                let ch = bytes[i + k];
                if (ch & 0xC0) != 0x80 {
                    u16_col += if ch >= 0xF0 { 2 } else { 1 };
                }
            }
            let _ = swatch_u16;
            i += advance;
            continue;
        }
        if (b == b'[' || b == b'<')
            && i + 8 <= bytes.len()
            && (line[i..].to_ascii_lowercase().starts_with("[/color]")
                || line[i..].to_ascii_lowercase().starts_with("</color>"))
        {
            has_color = false;
            color_rgb = 0;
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

    meta.end_state = pack_state(lang, tilde_fence, has_color, color_rgb);
    meta
}

pub struct IncrementalLexer {
    pub lines: Vec<LineMeta>,
}

impl IncrementalLexer {
    pub fn new() -> Self {
        Self { lines: Vec::new() }
    }

    pub fn rebuild_all(&mut self, rope: &Rope) {
        let count = rope.line_count();
        self.lines.clear();
        self.lines.reserve(count);
        let mut line_buf = String::with_capacity(256);
        let mut state = 0u32;
        for i in 0..count {
            rope.read_line_into(i, &mut line_buf);
            let meta = analyze_line_meta(&line_buf, state);
            state = meta.end_state;
            self.lines.push(meta);
        }
    }

    /// Incrementally updates `lines` when `[start_line ..= old_end_line]` was replaced with `new_line_count` lines.
    /// Re-scans forward ONLY until `end_state` converges to existing cached `start_state`!
    pub fn update_range(&mut self, rope: &Rope, start_line: usize, old_end_line: usize, new_line_count: usize) -> (usize, usize) {
        let total = rope.line_count();
        if self.lines.is_empty() || total != self.lines.len().saturating_sub(old_end_line - start_line + 1) + new_line_count {
            // Fallback safe sync if lengths got out of sync
            if self.lines.is_empty() {
                self.rebuild_all(rope);
                return (0, total);
            }
        }

        let old_span = (old_end_line + 1).min(self.lines.len()).saturating_sub(start_line);
        let new_items = vec![LineMeta::default(); new_line_count];
        let splice_end = (start_line + old_span).min(self.lines.len());
        self.lines.splice(start_line..splice_end, new_items);

        let mut state = if start_line > 0 && start_line - 1 < self.lines.len() {
            self.lines[start_line - 1].end_state
        } else {
            0u32
        };

        let mut line_buf = String::with_capacity(256);
        let mut dirty_end = start_line + new_line_count;
        let mut i = start_line;
        while i < self.lines.len() {
            let old_start = self.lines[i].start_state;
            let old_end = self.lines[i].end_state;
            let must_scan = i < start_line + new_line_count || old_start != state;
            if !must_scan {
                break;
            }
            rope.read_line_into(i, &mut line_buf);
            let meta = analyze_line_meta(&line_buf, state);
            state = meta.end_state;
            self.lines[i] = meta;
            dirty_end = i + 1;
            if i >= start_line + new_line_count && state == old_end {
                // Next line's start_state will match `state`—converged!
                break;
            }
            i += 1;
        }
        (start_line, dirty_end)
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
    if end_u16 <= start_u16 {
        return;
    }
    if let Some(last) = out.last_mut() {
        if last.kind == kind as u32 && last.rgb == rgb && last.end_utf16 == start_u16 as u32 {
            last.end_utf16 = end_u16 as u32;
            return;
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

    if meta.has_sketch {
        push_span(out, 0, total_u16, TokenKind::SketchTag, 0xFFFF_FFFF);
        return;
    }

    if meta.heading_level > 0 {
        // Still allow color macros inside headings, otherwise Heading token
        if !line.contains("[color=") && !line.contains("<color=") {
            push_span(out, 0, total_u16, TokenKind::Heading, 0xFFFF_FFFF);
            return;
        }
    }

    let mut i = 0usize;
    let mut u16 = 0usize;

    // Leading blockquote or list prefix
    let ws = bytes.iter().take_while(|&&b| b == b' ' || b == b'\t').count();
    if ws < bytes.len() && meta.heading_level == 0 {
        if bytes[ws] == b'>' {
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

        // [color=...] / <color=...>
        if (b == b'[' || b == b'<') && i + 7 <= bytes.len() && line[i + 1..].to_ascii_lowercase().starts_with("color=") {
            let close_ch = if b == b'<' { b'>' } else { b']' };
            let tag_start_u16 = u16;
            let eq_end_u16 = u16 + 7; // "[color="
            push_span(out, tag_start_u16, eq_end_u16, TokenKind::ColorTag, 0xFFFF_FFFF);

            let mut pos = i + 7;
            let mut cur_u16 = eq_end_u16;
            let ws_start = pos;
            while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
                pos += 1;
                cur_u16 += 1;
            }

            let mut parsed_rgb = 0u32;
            let mut hex_digits = 0usize;
            let hex_scan_start = pos;
            if pos < bytes.len() && bytes[pos] == b'#' {
                pos += 1;
                cur_u16 += 1;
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
            }
            if hex_digits == 3 {
                let r = (parsed_rgb >> 8) & 0xF;
                let g = (parsed_rgb >> 4) & 0xF;
                let b_c = parsed_rgb & 0xF;
                parsed_rgb = (r * 17) << 16 | (g * 17) << 8 | (b_c * 17);
            }
            let swatch_rgb = if hex_digits >= 3 { parsed_rgb } else { 0xFFFF_FFFF };

            // Put swatch indicator directly in the space slot right after '=' (or 1-col slot)
            if pos - ws_start >= 1 {
                push_span(out, eq_end_u16, eq_end_u16 + 1, TokenKind::ColorSwatchSlot, swatch_rgb);
                if pos - ws_start > 1 {
                    push_span(out, eq_end_u16 + 1, eq_end_u16 + (pos - ws_start), TokenKind::ColorTag, 0xFFFF_FFFF);
                }
            }
            let hex_start_u16 = eq_end_u16 + (hex_scan_start - ws_start);
            if pos < bytes.len() && bytes[pos] == close_ch {
                pos += 1;
                cur_u16 += 1;
            }
            push_span(out, hex_start_u16, cur_u16, TokenKind::ColorTag, 0xFFFF_FFFF);
            if hex_digits >= 3 {
                active_color = true;
                active_rgb = parsed_rgb;
            }
            i = pos;
            u16 = cur_u16;
            continue;
        }

        // [/color] / </color>
        if (b == b'[' || b == b'<')
            && i + 8 <= bytes.len()
            && (line[i..].to_ascii_lowercase().starts_with("[/color]")
                || line[i..].to_ascii_lowercase().starts_with("</color>"))
        {
            push_span(out, u16, u16 + 8, TokenKind::ColorTag, 0xFFFF_FFFF);
            active_color = false;
            active_rgb = 0;
            i += 8;
            u16 += 8;
            continue;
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

        // [size=...] or [/size] or [liner] or [line] or [divider]
        if b == b'[' {
            let lower = line[i..].to_ascii_lowercase();
            if lower.starts_with("[size=") || lower.starts_with("[/size]") || lower.starts_with("[liner]") || lower.starts_with("[line]") || lower.starts_with("[divider]") {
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
