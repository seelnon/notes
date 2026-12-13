pub mod layout;
pub mod lexer;
pub mod rope;
pub mod search;
pub mod spell;
pub mod undo;

use layout::{compute_wrap_segments, LayoutEngine, WrapSegment};
use lexer::{tokenize_visible_line, unpack_state, CodeLang, IncrementalLexer, TokenKind, TokenSpan};
use rope::Rope;
use search::{search_rope, SearchMatch};
use spell::{should_spellcheck_prose_word, SpellChecker};
use undo::{EditDelta, UndoStack};

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct ViewportRow {
    pub doc_line: u32,
    pub line_start_utf16: u32,
    pub line_utf16_len: u32,
    pub line_top_y: i32,
    pub line_height_px: i32,
    pub flags: u32,
    pub seg_offset: u32,
    pub seg_count: u32,
    pub span_offset: u32,
    pub span_count: u32,
    pub text_offset: u32,
    pub text_byte_len: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct SketchAnchor {
    pub doc_line: u32,
    pub line_bottom_y: i32,
    pub width: u32,
    pub height: u32,
    pub text_offset: u32,
    pub text_byte_len: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct EngineStats {
    pub total_lines: u32,
    pub total_words: u32,
    pub total_utf16: u32,
    pub total_height_px: i32,
    pub revision: u32,
    pub folded_count: u32,
}

struct Engine {
    rope: Rope,
    undo: UndoStack,
    lexer: IncrementalLexer,
    layout: LayoutEngine,
    revision: u32,
    word_count_cached: usize,
    words_dirty: bool,

    // Shared linear-memory I/O and viewport buffers
    io_buf: Vec<u8>,
    viewport_rows: Vec<ViewportRow>,
    viewport_segments: Vec<WrapSegment>,
    viewport_spans: Vec<TokenSpan>,
    viewport_text_buf: Vec<u8>,
    sketch_anchors: Vec<SketchAnchor>,
    sketch_text_buf: Vec<u8>,
    search_matches: Vec<SearchMatch>,
    spell: SpellChecker,
    spell_error_spans: Vec<u32>, // packed triples: [doc_line, start_u16, end_u16]
    folded_headers_buf: Vec<u32>,
    out_pair: [i32; 8],
    stats: EngineStats,
}

impl Engine {
    fn new() -> Self {
        let mut eng = Self {
            rope: Rope::new(),
            undo: UndoStack::new(),
            lexer: IncrementalLexer::new(),
            layout: LayoutEngine::new(),
            revision: 1,
            word_count_cached: 0,
            words_dirty: true,
            io_buf: vec![0u8; 64 * 1024],
            viewport_rows: Vec::with_capacity(256),
            viewport_segments: Vec::with_capacity(512),
            viewport_spans: Vec::with_capacity(2048),
            viewport_text_buf: Vec::with_capacity(32 * 1024),
            sketch_anchors: Vec::with_capacity(32),
            sketch_text_buf: Vec::with_capacity(2048),
            search_matches: Vec::with_capacity(1024),
            spell: SpellChecker::new(),
            spell_error_spans: Vec::with_capacity(512),
            folded_headers_buf: Vec::with_capacity(64),
            out_pair: [0; 8],
            stats: EngineStats::default(),
        };
        eng.lexer.rebuild_all(&eng.rope);
        eng.layout.rebuild_all(&eng.rope, &eng.lexer);
        eng.refresh_stats(false);
        eng
    }

    fn refresh_stats(&mut self, compute_words: bool) {
        if compute_words && self.words_dirty {
            self.word_count_cached = self.rope.word_count();
            self.words_dirty = false;
        }
        self.stats = EngineStats {
            total_lines: self.rope.line_count() as u32,
            total_words: self.word_count_cached as u32,
            total_utf16: self.rope.utf16_len() as u32,
            total_height_px: self.layout.total_height_px,
            revision: self.revision,
            folded_count: self.layout.folds.len() as u32,
        };
    }

    fn load_utf8(&mut self, bytes: &[u8]) {
        let raw = String::from_utf8_lossy(bytes);
        let normalized = if raw.contains('\r') {
            raw.replace("\r\n", "\n").replace('\r', "\n")
        } else {
            raw.into_owned()
        };
        self.rope = Rope::from_str(&normalized);
        self.undo.clear();
        self.layout.folds.clear();
        self.lexer.rebuild_all(&self.rope);
        self.layout.rebuild_all(&self.rope, &self.lexer);
        self.revision = self.revision.wrapping_add(1);
        self.words_dirty = true;
        self.refresh_stats(true);
    }

    fn apply_text_change(
        &mut self,
        start_u16: usize,
        end_u16: usize,
        insert_str: &str,
        sel_before_s: usize,
        sel_before_e: usize,
        sel_after_s: usize,
        sel_after_e: usize,
        timestamp_ms: f64,
        record_undo: bool,
    ) {
        let s_u16 = start_u16.min(self.rope.utf16_len());
        let e_u16 = end_u16.min(self.rope.utf16_len()).max(s_u16);

        let deleted_text = if e_u16 > s_u16 && record_undo {
            self.rope.slice_utf16(s_u16, e_u16)
        } else {
            String::new()
        };

        let ins_u16_len = rope::byte_len_to_utf16(insert_str.as_bytes());
        let ins_nl = insert_str.bytes().filter(|&b| b == b'\n').count();
        let new_line_count = ins_nl + 1;

        let (start_line, old_end_line) = self.rope.replace_utf16_range(s_u16, e_u16, insert_str);
        let (_, dirty_end_lex) = self.lexer.update_range(&self.rope, start_line, old_end_line, new_line_count);
        self.layout
            .update_lines(&self.rope, &self.lexer, start_line, old_end_line, new_line_count, dirty_end_lex);

        if record_undo {
            self.undo.record(EditDelta {
                pos_utf16: s_u16,
                deleted_text,
                deleted_utf16: e_u16 - s_u16,
                inserted_text: insert_str.to_string(),
                inserted_utf16: ins_u16_len,
                sel_before_start: sel_before_s,
                sel_before_end: sel_before_e,
                sel_after_start: sel_after_s,
                sel_after_end: sel_after_e,
                timestamp_ms,
                group_sealed: ins_nl > 0 || (e_u16 - s_u16) > 8 || insert_str.len() > 8,
            });
        }

        self.revision = self.revision.wrapping_add(1);
        self.words_dirty = true;
        self.refresh_stats(false);
    }
}

static mut ENGINE: Option<Engine> = None;

#[inline]
#[allow(static_mut_refs)]
fn engine() -> &'static mut Engine {
    unsafe {
        if ENGINE.is_none() {
            ENGINE = Some(Engine::new());
        }
        ENGINE.as_mut().unwrap()
    }
}

fn normalize_newlines(s: &str) -> std::borrow::Cow<'_, str> {
    if s.contains('\r') {
        std::borrow::Cow::Owned(s.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        std::borrow::Cow::Borrowed(s)
    }
}

#[no_mangle]
pub extern "C" fn wasm_alloc_io(size: u32) -> *mut u8 {
    let eng = engine();
    let needed = (size as usize).max(1024);
    if eng.io_buf.len() < needed {
        eng.io_buf.resize(needed, 0);
    }
    eng.io_buf.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_io_ptr() -> *const u8 {
    engine().io_buf.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_pair_ptr() -> *const i32 {
    engine().out_pair.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_stats_ptr() -> *const EngineStats {
    &engine().stats as *const EngineStats
}

#[no_mangle]
pub extern "C" fn wasm_get_viewport_rows_ptr() -> *const ViewportRow {
    engine().viewport_rows.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_viewport_segments_ptr() -> *const WrapSegment {
    engine().viewport_segments.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_viewport_spans_ptr() -> *const TokenSpan {
    engine().viewport_spans.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_viewport_text_ptr() -> *const u8 {
    engine().viewport_text_buf.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_sketch_anchors_ptr() -> *const SketchAnchor {
    engine().sketch_anchors.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_sketch_text_ptr() -> *const u8 {
    engine().sketch_text_buf.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_search_matches_ptr() -> *const SearchMatch {
    engine().search_matches.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_folded_headers_ptr() -> *const u32 {
    engine().folded_headers_buf.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_get_spell_error_spans_ptr() -> *const u32 {
    engine().spell_error_spans.as_ptr()
}

#[no_mangle]
pub extern "C" fn wasm_load_document(byte_len: u32) {
    let eng = engine();
    let len = (byte_len as usize).min(eng.io_buf.len());
    let owned = eng.io_buf[..len].to_vec();
    eng.load_utf8(&owned);
}

#[no_mangle]
pub extern "C" fn wasm_export_document() -> u32 {
    let eng = engine();
    let full = eng.rope.to_string();
    let bytes = full.as_bytes();
    if eng.io_buf.len() < bytes.len() {
        eng.io_buf.resize(bytes.len(), 0);
    }
    eng.io_buf[..bytes.len()].copy_from_slice(bytes);
    bytes.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_slice_utf16_to_io(start_u16: u32, end_u16: u32) -> u32 {
    let eng = engine();
    let slice = eng.rope.slice_utf16(start_u16 as usize, end_u16 as usize);
    let bytes = slice.as_bytes();
    if eng.io_buf.len() < bytes.len() {
        eng.io_buf.resize(bytes.len(), 0);
    }
    eng.io_buf[..bytes.len()].copy_from_slice(bytes);
    bytes.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_apply_edit(
    start_u16: u32,
    end_u16: u32,
    insert_byte_len: u32,
    sel_before_s: u32,
    sel_before_e: u32,
    sel_after_s: u32,
    sel_after_e: u32,
    timestamp_ms: f64,
    record_undo: u32,
) -> u32 {
    let eng = engine();
    let len = (insert_byte_len as usize).min(eng.io_buf.len());
    let raw = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    let normalized = normalize_newlines(&raw).into_owned();
    eng.apply_text_change(
        start_u16 as usize,
        end_u16 as usize,
        &normalized,
        sel_before_s as usize,
        sel_before_e as usize,
        sel_after_s as usize,
        sel_after_e as usize,
        timestamp_ms,
        record_undo != 0,
    );
    eng.revision
}

#[no_mangle]
pub extern "C" fn wasm_seal_undo() {
    engine().undo.seal_top();
}

#[no_mangle]
pub extern "C" fn wasm_undo() -> u32 {
    let eng = engine();
    let Some(delta) = eng.undo.pop_undo() else {
        return 0;
    };
    let end_u16 = delta.pos_utf16 + delta.inserted_utf16;
    eng.apply_text_change(
        delta.pos_utf16,
        end_u16,
        &delta.deleted_text,
        delta.sel_after_start,
        delta.sel_after_end,
        delta.sel_before_start,
        delta.sel_before_end,
        0.0,
        false,
    );
    eng.out_pair[0] = delta.sel_before_start as i32;
    eng.out_pair[1] = delta.sel_before_end as i32;
    1
}

#[no_mangle]
pub extern "C" fn wasm_redo() -> u32 {
    let eng = engine();
    let Some(delta) = eng.undo.pop_redo() else {
        return 0;
    };
    let end_u16 = delta.pos_utf16 + delta.deleted_utf16;
    eng.apply_text_change(
        delta.pos_utf16,
        end_u16,
        &delta.inserted_text,
        delta.sel_before_start,
        delta.sel_before_end,
        delta.sel_after_start,
        delta.sel_after_end,
        0.0,
        false,
    );
    eng.out_pair[0] = delta.sel_after_start as i32;
    eng.out_pair[1] = delta.sel_after_end as i32;
    1
}

#[no_mangle]
pub extern "C" fn wasm_compute_stats() -> *const EngineStats {
    let eng = engine();
    eng.refresh_stats(true);
    &eng.stats as *const EngineStats
}

#[no_mangle]
pub extern "C" fn wasm_set_viewport_metrics(usable_width_px: f32, char_width_px: f32, line_height_px: i32) -> i32 {
    let eng = engine();
    let changed = eng.layout.set_viewport_metrics(usable_width_px, char_width_px, line_height_px);
    if changed {
        eng.layout.rebuild_all(&eng.rope, &eng.lexer);
        eng.refresh_stats(false);
    }
    eng.layout.total_height_px
}

#[no_mangle]
pub extern "C" fn wasm_prepare_viewport(scroll_y: i32, view_height_px: i32, overscan_lines: i32) -> u32 {
    let eng = engine();
    eng.viewport_rows.clear();
    eng.viewport_segments.clear();
    eng.viewport_spans.clear();
    eng.viewport_text_buf.clear();

    let total_lines = eng.rope.line_count();
    if total_lines == 0 {
        return 0;
    }

    let (mut start_line, mut cur_y) = eng.layout.y_to_line(scroll_y.max(0));
    let mut back = overscan_lines.max(0) as usize;
    while back > 0 && start_line > 0 {
        if let Some(prev) = eng.layout.prev_visible_line(start_line) {
            start_line = prev;
            cur_y -= eng.layout.entries[prev].height_px;
            back -= 1;
        } else {
            break;
        }
    }

    let bottom_limit = scroll_y + view_height_px + overscan_lines * eng.layout.line_height_px;
    let mut line_buf = String::with_capacity(256);
    let mut seg_buf = Vec::with_capacity(8);
    let mut span_buf = Vec::with_capacity(32);

    let mut idx = start_line;
    let mut drawn = 0usize;
    let max_draw = 300usize;

    while idx < total_lines && drawn < max_draw {
        let entry = eng.layout.entries[idx];
        if !entry.hidden {
            if cur_y > bottom_limit && drawn > 8 {
                break;
            }
            eng.rope.read_line_into(idx, &mut line_buf);
            let meta = &eng.lexer.lines[idx];
            compute_wrap_segments(&line_buf, eng.layout.max_cols, &mut seg_buf);
            tokenize_visible_line(&line_buf, meta, &mut span_buf);

            let seg_offset = eng.viewport_segments.len() as u32;
            let seg_count = seg_buf.len() as u32;
            eng.viewport_segments.extend_from_slice(&seg_buf);

            let span_offset = eng.viewport_spans.len() as u32;
            let span_count = span_buf.len() as u32;
            eng.viewport_spans.extend_from_slice(&span_buf);

            let text_offset = eng.viewport_text_buf.len() as u32;
            let bytes = line_buf.as_bytes();
            eng.viewport_text_buf.extend_from_slice(bytes);

            let is_folded = eng.layout.is_header_folded(idx);
            let is_foldable = meta.heading_level > 0 && (is_folded || eng.lexer.find_heading_fold_end(idx).is_some());
            let (lang, _, _, _) = unpack_state(meta.start_state);
            let is_code_body = lang != CodeLang::None && !meta.is_code_fence;

            let mut flags = (meta.heading_level as u32) & 0xF;
            if is_foldable {
                flags |= 1 << 4;
            }
            if is_folded {
                flags |= 1 << 5;
            }
            if is_code_body {
                flags |= 1 << 6;
            }
            if meta.has_sketch {
                flags |= 1 << 7;
            }
            if meta.is_code_fence {
                flags |= 1 << 8;
            }

            let line_u16_len = rope::byte_len_to_utf16(bytes) as u32;
            let line_start_u16 = eng.rope.line_to_utf16(idx) as u32;

            eng.viewport_rows.push(ViewportRow {
                doc_line: idx as u32,
                line_start_utf16: line_start_u16,
                line_utf16_len: line_u16_len,
                line_top_y: cur_y,
                line_height_px: entry.height_px,
                flags,
                seg_offset,
                seg_count,
                span_offset,
                span_count,
                text_offset,
                text_byte_len: bytes.len() as u32,
            });

            cur_y += entry.height_px;
            drawn += 1;
        }
        idx += 1;
    }

    eng.viewport_rows.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_collect_sketch_anchors() -> u32 {
    let eng = engine();
    eng.sketch_anchors.clear();
    eng.sketch_text_buf.clear();

    let mut acc_y = 0i32;
    let mut line_buf = String::with_capacity(128);
    for i in 0..eng.layout.entries.len() {
        let entry = eng.layout.entries[i];
        if entry.hidden {
            continue;
        }
        let meta = &eng.lexer.lines[i];
        let text_rows_h = (entry.wrapped_rows as i32) * eng.layout.line_height_px;
        if meta.has_sketch {
            eng.rope.read_line_into(i, &mut line_buf);
            let text_offset = eng.sketch_text_buf.len() as u32;
            let bytes = line_buf.as_bytes();
            eng.sketch_text_buf.extend_from_slice(bytes);
            eng.sketch_anchors.push(SketchAnchor {
                doc_line: i as u32,
                line_bottom_y: acc_y + text_rows_h,
                width: meta.sketch_width as u32,
                height: meta.sketch_height as u32,
                text_offset,
                text_byte_len: bytes.len() as u32,
            });
        }
        acc_y += entry.height_px;
    }

    eng.sketch_anchors.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_utf16_to_line_col(u16_pos: u32) {
    let eng = engine();
    let (line, col) = eng.rope.utf16_to_line_col(u16_pos as usize);
    eng.out_pair[0] = line as i32;
    eng.out_pair[1] = col as i32;
}

#[no_mangle]
pub extern "C" fn wasm_line_col_to_utf16(line_idx: u32, col_u16: u32) -> u32 {
    let eng = engine();
    let total = eng.rope.line_count();
    if total == 0 {
        return 0;
    }
    let idx = (line_idx as usize).min(total - 1);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(idx, &mut line_buf);
    let line_u16 = rope::byte_len_to_utf16(line_buf.as_bytes());
    let start_u16 = eng.rope.line_to_utf16(idx);
    (start_u16 + (col_u16 as usize).min(line_u16)) as u32
}

#[no_mangle]
pub extern "C" fn wasm_xy_to_utf16(rel_x_px: f32, doc_y_px: i32) -> u32 {
    let eng = engine();
    if eng.layout.entries.is_empty() {
        return 0;
    }
    let (doc_line, line_top) = eng.layout.y_to_line(doc_y_px.max(0));
    let lh = eng.layout.line_height_px.max(1);
    let cw = eng.layout.char_width_px.max(1.0);
    let entry = eng.layout.entries[doc_line];

    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(doc_line, &mut line_buf);
    let mut segs = Vec::with_capacity(8);
    compute_wrap_segments(&line_buf, eng.layout.max_cols, &mut segs);

    let local_y = (doc_y_px - line_top).max(0);
    let max_row = (entry.wrapped_rows as i32).max(1) - 1;
    let row_in_line = (local_y / lh).clamp(0, max_row) as usize;
    let seg = segs.get(row_in_line).copied().unwrap_or(WrapSegment { start_utf16: 0, end_utf16: 0 });

    // Compute exact column inside wrapped segment (accounting for tabs + wide chars)
    let col_target = (rel_x_px.max(0.0) / cw).round() as usize;
    let seg_start_b = rope::utf16_to_byte_offset(line_buf.as_bytes(), seg.start_utf16 as usize);
    let seg_end_b = rope::utf16_to_byte_offset(line_buf.as_bytes(), seg.end_utf16 as usize);
    let slice = &line_buf[seg_start_b..seg_end_b];

    let mut cur_col = 0usize;
    let mut u16_in_seg = 0usize;
    for ch in slice.chars() {
        let adv = if ch == '\t' { 4 - (cur_col % 4) } else { 1 };
        if cur_col + adv > col_target {
            if col_target - cur_col >= (adv + 1) / 2 {
                u16_in_seg += ch.len_utf16();
            }
            break;
        }
        cur_col += adv;
        u16_in_seg += ch.len_utf16();
    }

    let line_start_u16 = eng.rope.line_to_utf16(doc_line) as u32;
    eng.out_pair[0] = doc_line as i32;
    eng.out_pair[1] = (seg.start_utf16 as usize + u16_in_seg) as i32;
    line_start_u16 + seg.start_utf16 + u16_in_seg as u32
}

#[no_mangle]
pub extern "C" fn wasm_utf16_to_xy(u16_pos: u32) {
    let eng = engine();
    let clamped = (u16_pos as usize).min(eng.rope.utf16_len());
    let (mut doc_line, mut col_u16) = eng.rope.utf16_to_line_col(clamped);

    // If caret sits inside a folded-hidden line, snap to its visible header end
    if doc_line < eng.layout.entries.len() && eng.layout.entries[doc_line].hidden {
        if let Some(prev) = eng.layout.prev_visible_line(doc_line) {
            doc_line = prev;
            let mut tmp = String::new();
            eng.rope.read_line_into(doc_line, &mut tmp);
            col_u16 = rope::byte_len_to_utf16(tmp.as_bytes());
        }
    }

    let line_top = eng.layout.line_to_y(doc_line);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(doc_line, &mut line_buf);
    let mut segs = Vec::with_capacity(8);
    compute_wrap_segments(&line_buf, eng.layout.max_cols, &mut segs);

    let mut row_in_line = 0usize;
    let mut seg_start_u16 = 0usize;
    for (r_idx, seg) in segs.iter().enumerate() {
        if (col_u16 as u32) <= seg.end_utf16 || r_idx + 1 == segs.len() {
            row_in_line = r_idx;
            seg_start_u16 = seg.start_utf16 as usize;
            break;
        }
    }

    let sb = rope::utf16_to_byte_offset(line_buf.as_bytes(), seg_start_u16);
    let eb = rope::utf16_to_byte_offset(line_buf.as_bytes(), col_u16);
    let prefix = &line_buf[sb..eb];
    let mut visual_cols = 0usize;
    for ch in prefix.chars() {
        visual_cols += if ch == '\t' { 4 - (visual_cols % 4) } else { 1 };
    }

    let x_px = (visual_cols as f32 * eng.layout.char_width_px).round() as i32;
    let y_px = line_top + (row_in_line as i32) * eng.layout.line_height_px;

    eng.out_pair[0] = x_px;
    eng.out_pair[1] = y_px;
    eng.out_pair[2] = doc_line as i32;
    eng.out_pair[3] = row_in_line as i32;
    eng.out_pair[4] = seg_start_u16 as i32;
}

#[no_mangle]
pub extern "C" fn wasm_move_vertical(u16_pos: u32, dir_down: u32, target_x_px: f32) -> u32 {
    let eng = engine();
    let clamped = (u16_pos as usize).min(eng.rope.utf16_len());
    let (mut doc_line, col_u16) = eng.rope.utf16_to_line_col(clamped);

    if doc_line < eng.layout.entries.len() && eng.layout.entries[doc_line].hidden {
        if let Some(prev) = eng.layout.prev_visible_line(doc_line) {
            doc_line = prev;
        }
    }

    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(doc_line, &mut line_buf);
    let mut segs = Vec::with_capacity(8);
    compute_wrap_segments(&line_buf, eng.layout.max_cols, &mut segs);

    let mut row_in_line = 0usize;
    for (r_idx, seg) in segs.iter().enumerate() {
        if (col_u16 as u32) <= seg.end_utf16 || r_idx + 1 == segs.len() {
            row_in_line = r_idx;
            break;
        }
    }

    let cw = eng.layout.char_width_px.max(1.0);
    let target_col = (target_x_px.max(0.0) / cw).round() as usize;

    let (next_line, next_row_idx) = if dir_down != 0 {
        if row_in_line + 1 < segs.len() {
            (doc_line, row_in_line + 1)
        } else if let Some(nl) = eng.layout.next_visible_line(doc_line) {
            (nl, 0)
        } else {
            return eng.rope.utf16_len() as u32;
        }
    } else if row_in_line > 0 {
        (doc_line, row_in_line - 1)
    } else if let Some(pl) = eng.layout.prev_visible_line(doc_line) {
        let mut pbuf = String::with_capacity(128);
        eng.rope.read_line_into(pl, &mut pbuf);
        let mut psegs = Vec::with_capacity(8);
        compute_wrap_segments(&pbuf, eng.layout.max_cols, &mut psegs);
        (pl, psegs.len().saturating_sub(1))
    } else {
        return 0;
    };

    eng.rope.read_line_into(next_line, &mut line_buf);
    compute_wrap_segments(&line_buf, eng.layout.max_cols, &mut segs);
    let seg = segs.get(next_row_idx).copied().unwrap_or(WrapSegment { start_utf16: 0, end_utf16: 0 });
    let sb = rope::utf16_to_byte_offset(line_buf.as_bytes(), seg.start_utf16 as usize);
    let eb = rope::utf16_to_byte_offset(line_buf.as_bytes(), seg.end_utf16 as usize);
    let slice = &line_buf[sb..eb];

    let mut cur_col = 0usize;
    let mut u16_in_seg = 0usize;
    for ch in slice.chars() {
        let adv = if ch == '\t' { 4 - (cur_col % 4) } else { 1 };
        if cur_col + adv > target_col {
            break;
        }
        cur_col += adv;
        u16_in_seg += ch.len_utf16();
    }

    let line_start_u16 = eng.rope.line_to_utf16(next_line) as u32;
    line_start_u16 + seg.start_utf16 + u16_in_seg as u32
}

#[no_mangle]
pub extern "C" fn wasm_toggle_fold(line_idx: u32) -> u32 {
    let eng = engine();
    let collapsed = eng.layout.toggle_fold(&eng.lexer, line_idx as usize);
    eng.refresh_stats(false);
    if collapsed { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn wasm_fold_all() {
    let eng = engine();
    eng.layout.fold_all(&eng.lexer);
    eng.refresh_stats(false);
}

#[no_mangle]
pub extern "C" fn wasm_unfold_all() {
    let eng = engine();
    eng.layout.unfold_all();
    eng.refresh_stats(false);
}

#[no_mangle]
pub extern "C" fn wasm_get_folded_headers() -> u32 {
    let eng = engine();
    eng.folded_headers_buf.clear();
    for f in &eng.layout.folds {
        eng.folded_headers_buf.push(f.header_line as u32);
    }
    eng.folded_headers_buf.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_set_folded_headers(count: u32) {
    let eng = engine();
    let n = (count as usize).min(eng.io_buf.len() / 4);
    let mut headers = Vec::with_capacity(n);
    for i in 0..n {
        let b0 = eng.io_buf[i * 4] as u32;
        let b1 = (eng.io_buf[i * 4 + 1] as u32) << 8;
        let b2 = (eng.io_buf[i * 4 + 2] as u32) << 16;
        let b3 = (eng.io_buf[i * 4 + 3] as u32) << 24;
        headers.push(b0 | b1 | b2 | b3);
    }
    eng.layout.set_folded_headers(&eng.lexer, &headers);
    eng.refresh_stats(false);
}

#[no_mangle]
pub extern "C" fn wasm_line_to_y(line_idx: u32) -> i32 {
    engine().layout.line_to_y(line_idx as usize)
}

#[no_mangle]
pub extern "C" fn wasm_unfold_line_if_hidden(line_idx: u32) -> u32 {
    let eng = engine();
    let idx = line_idx as usize;
    if idx < eng.layout.entries.len() && eng.layout.entries[idx].hidden {
        let before = eng.layout.folds.len();
        eng.layout.folds.retain(|f| !(idx > f.header_line && idx <= f.end_line));
        if eng.layout.folds.len() != before {
            eng.layout.apply_folds_to_entries();
            eng.layout.rebuild_chunks();
            eng.refresh_stats(false);
            return 1;
        }
    }
    0
}

#[no_mangle]
pub extern "C" fn wasm_search_text(query_byte_len: u32, case_sensitive: u32) -> u32 {
    let eng = engine();
    let len = (query_byte_len as usize).min(eng.io_buf.len());
    let query = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    let mut matches = std::mem::take(&mut eng.search_matches);
    search_rope(&eng.rope, &query, case_sensitive != 0, 16384, &mut matches);
    eng.search_matches = matches;
    eng.search_matches.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_word_boundary(u16_pos: u32, dir_right: u32) -> u32 {
    let eng = engine();
    let (line_idx, col_u16) = eng.rope.utf16_to_line_col(u16_pos as usize);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(line_idx, &mut line_buf);
    let line_start = eng.rope.line_to_utf16(line_idx);
    let chars: Vec<(usize, char)> = line_buf.chars().enumerate().collect();
    let mut u16_offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    for (_, ch) in &chars {
        u16_offsets.push(acc);
        acc += ch.len_utf16();
    }
    u16_offsets.push(acc);

    let is_word = |c: char| c.is_alphanumeric() || c == '_';

    if dir_right != 0 {
        let mut ci = u16_offsets.partition_point(|&u| u < col_u16).min(chars.len());
        if ci >= chars.len() {
            return (line_start + acc + 1).min(eng.rope.utf16_len()) as u32;
        }
        while ci < chars.len() && !is_word(chars[ci].1) && !chars[ci].1.is_whitespace() {
            ci += 1;
        }
        while ci < chars.len() && chars[ci].1.is_whitespace() {
            ci += 1;
        }
        while ci < chars.len() && is_word(chars[ci].1) {
            ci += 1;
        }
        (line_start + u16_offsets[ci]) as u32
    } else {
        let mut ci = u16_offsets.partition_point(|&u| u < col_u16).min(chars.len());
        if ci == 0 {
            return line_start.saturating_sub(1) as u32;
        }
        while ci > 0 && chars[ci - 1].1.is_whitespace() {
            ci -= 1;
        }
        if ci > 0 && is_word(chars[ci - 1].1) {
            while ci > 0 && is_word(chars[ci - 1].1) {
                ci -= 1;
            }
        } else if ci > 0 {
            while ci > 0 && !is_word(chars[ci - 1].1) && !chars[ci - 1].1.is_whitespace() {
                ci -= 1;
            }
        }
        (line_start + u16_offsets[ci]) as u32
    }
}

#[no_mangle]
pub extern "C" fn wasm_get_line_utf8(line_idx: u32) -> u32 {
    let eng = engine();
    let mut line_buf = String::with_capacity(256);
    eng.rope.read_line_into(line_idx as usize, &mut line_buf);
    let bytes = line_buf.as_bytes();
    if eng.io_buf.len() < bytes.len() {
        eng.io_buf.resize(bytes.len(), 0);
    }
    eng.io_buf[..bytes.len()].copy_from_slice(bytes);
    bytes.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_select_word_at(u16_pos: u32) {
    let eng = engine();
    let (line_idx, col_u16) = eng.rope.utf16_to_line_col(u16_pos as usize);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(line_idx, &mut line_buf);
    let line_start = eng.rope.line_to_utf16(line_idx);
    let chars: Vec<char> = line_buf.chars().collect();
    let mut u16_offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    for ch in &chars {
        u16_offsets.push(acc);
        acc += ch.len_utf16();
    }
    u16_offsets.push(acc);

    if chars.is_empty() {
        eng.out_pair[0] = line_start as i32;
        eng.out_pair[1] = line_start as i32;
        return;
    }

    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let mut ci = u16_offsets.partition_point(|&u| u < col_u16);
    if ci >= chars.len() {
        ci = chars.len() - 1;
    }
    let target_word = is_word(chars[ci]);
    let target_ws = chars[ci].is_whitespace();
    let mut s = ci;
    let mut e = ci + 1;
    while s > 0 && is_word(chars[s - 1]) == target_word && chars[s - 1].is_whitespace() == target_ws {
        s -= 1;
    }
    while e < chars.len() && is_word(chars[e]) == target_word && chars[e].is_whitespace() == target_ws {
        e += 1;
    }
    eng.out_pair[0] = (line_start + u16_offsets[s]) as i32;
    eng.out_pair[1] = (line_start + u16_offsets[e]) as i32;
}

#[no_mangle]
pub extern "C" fn wasm_select_line_at(u16_pos: u32) {
    let eng = engine();
    let (line_idx, _) = eng.rope.utf16_to_line_col(u16_pos as usize);
    let line_start = eng.rope.line_to_utf16(line_idx);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(line_idx, &mut line_buf);
    let line_len = rope::byte_len_to_utf16(line_buf.as_bytes());
    let end = if line_idx + 1 < eng.rope.line_count() {
        line_start + line_len + 1
    } else {
        line_start + line_len
    };
    eng.out_pair[0] = line_start as i32;
    eng.out_pair[1] = end as i32;
}

#[no_mangle]
pub extern "C" fn wasm_extract_alpha_word_at(u16_pos: u32) -> u32 {
    let eng = engine();
    let total_u16 = eng.rope.utf16_len();
    let clamped = (u16_pos as usize).min(total_u16);
    let (line_idx, col_u16) = eng.rope.utf16_to_line_col(clamped);
    let mut line_buf = String::with_capacity(128);
    eng.rope.read_line_into(line_idx, &mut line_buf);
    let line_start = eng.rope.line_to_utf16(line_idx);
    let chars: Vec<char> = line_buf.chars().collect();
    if chars.is_empty() {
        eng.out_pair[0] = line_start as i32;
        eng.out_pair[1] = line_start as i32;
        return 0;
    }
    let mut u16_offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    for ch in &chars {
        u16_offsets.push(acc);
        acc += ch.len_utf16();
    }
    u16_offsets.push(acc);

    let is_alpha_word = |c: char| c.is_ascii_alphabetic() || c == '\'' || c == '’';
    let mut ci = u16_offsets.partition_point(|&u| u < col_u16);
    if ci >= chars.len() {
        ci = chars.len() - 1;
    }
    if !is_alpha_word(chars[ci]) && ci > 0 && col_u16 == u16_offsets[ci] && is_alpha_word(chars[ci - 1]) {
        ci -= 1;
    }
    if !is_alpha_word(chars[ci]) {
        eng.out_pair[0] = clamped as i32;
        eng.out_pair[1] = clamped as i32;
        return 0;
    }

    let mut s = ci;
    let mut e = ci + 1;
    while s > 0 && is_alpha_word(chars[s - 1]) {
        s -= 1;
    }
    while e < chars.len() && is_alpha_word(chars[e]) {
        e += 1;
    }
    while s < e && (chars[s] == '\'' || chars[s] == '’') {
        s += 1;
    }
    while e > s && (chars[e - 1] == '\'' || chars[e - 1] == '’') {
        e -= 1;
    }
    if e <= s {
        eng.out_pair[0] = clamped as i32;
        eng.out_pair[1] = clamped as i32;
        return 0;
    }

    let mut word = String::new();
    for ch in &chars[s..e] {
        word.push(*ch);
    }
    eng.out_pair[0] = (line_start + u16_offsets[s]) as i32;
    eng.out_pair[1] = (line_start + u16_offsets[e]) as i32;

    let wb = word.as_bytes();
    if eng.io_buf.len() < wb.len() {
        eng.io_buf.resize(wb.len() + 16, 0);
    }
    eng.io_buf[..wb.len()].copy_from_slice(wb);
    wb.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_spell_check_word(byte_len: u32) -> u32 {
    let eng = engine();
    let len = (byte_len as usize).min(eng.io_buf.len());
    let word = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    if eng.spell.is_valid_word(&word) { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn wasm_spell_suggest_word(byte_len: u32, max_suggestions: u32) -> u32 {
    let eng = engine();
    let len = (byte_len as usize).min(eng.io_buf.len());
    let word = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    let suggestions = eng.spell.suggest(&word, max_suggestions as usize);
    let joined = suggestions.join("\n");
    let jb = joined.as_bytes();
    if eng.io_buf.len() < jb.len() {
        eng.io_buf.resize(jb.len() + 16, 0);
    }
    eng.io_buf[..jb.len()].copy_from_slice(jb);
    jb.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_spell_tab_complete(byte_len: u32) -> u32 {
    let eng = engine();
    let len = (byte_len as usize).min(eng.io_buf.len());
    let word = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    let Some(best) = eng.spell.autocomplete_or_fix(&word) else {
        return 0;
    };
    let bb = best.as_bytes();
    if eng.io_buf.len() < bb.len() {
        eng.io_buf.resize(bb.len() + 16, 0);
    }
    eng.io_buf[..bb.len()].copy_from_slice(bb);
    bb.len() as u32
}

#[no_mangle]
pub extern "C" fn wasm_spell_add_custom_word(byte_len: u32) {
    let eng = engine();
    let len = (byte_len as usize).min(eng.io_buf.len());
    let word = String::from_utf8_lossy(&eng.io_buf[..len]).into_owned();
    eng.spell.add_custom_word(&word);
}

#[no_mangle]
pub extern "C" fn wasm_spell_check_viewport_spans() -> u32 {
    let eng = engine();
    eng.spell_error_spans.clear();

    let rows_len = eng.viewport_rows.len();
    for r_idx in 0..rows_len {
        let row = eng.viewport_rows[r_idx];
        let text_off = row.text_offset as usize;
        let text_len = row.text_byte_len as usize;
        if text_len == 0 || text_off + text_len > eng.viewport_text_buf.len() {
            continue;
        }
        let line_bytes = &eng.viewport_text_buf[text_off..text_off + text_len];
        let Ok(line_str) = std::str::from_utf8(line_bytes) else {
            continue;
        };

        let span_start = row.span_offset as usize;
        let span_end = (span_start + row.span_count as usize).min(eng.viewport_spans.len());

        for sp_idx in span_start..span_end {
            let sp = eng.viewport_spans[sp_idx];
            let k = sp.kind;
            // Only spellcheck prose-bearing token spans
            let is_prose_span = k == TokenKind::Plain as u32
                || k == TokenKind::Heading as u32
                || k == TokenKind::List as u32
                || k == TokenKind::Blockquote as u32
                || k == TokenKind::Bold as u32
                || k == TokenKind::Italic as u32
                || k == TokenKind::CustomColorText as u32;
            if !is_prose_span || sp.end_utf16 <= sp.start_utf16 {
                continue;
            }
            let b_start = rope::utf16_to_byte_offset(line_bytes, sp.start_utf16 as usize);
            let b_end = rope::utf16_to_byte_offset(line_bytes, sp.end_utf16 as usize);
            if b_end <= b_start || b_end > line_str.len() {
                continue;
            }
            let slice = &line_str[b_start..b_end];
            let sbytes = slice.as_bytes();
            let mut cur_b = 0usize;
            let mut cur_u16 = sp.start_utf16 as usize;

            while cur_b < sbytes.len() {
                let ch_b = sbytes[cur_b];
                if ch_b.is_ascii_alphabetic() {
                    let w_start_b = cur_b;
                    let w_start_u16 = cur_u16;
                    while cur_b < sbytes.len() && (sbytes[cur_b].is_ascii_alphanumeric() || sbytes[cur_b] == b'\'' || sbytes[cur_b] == b'_') {
                        cur_b += 1;
                        cur_u16 += 1;
                    }
                    // Strip trailing apostrophe
                    let mut w_end_b = cur_b;
                    let mut w_end_u16 = cur_u16;
                    while w_end_b > w_start_b && sbytes[w_end_b - 1] == b'\'' {
                        w_end_b -= 1;
                        w_end_u16 -= 1;
                    }
                    // Skip if attached after '.' or '/' or '=' or '[' (likely syntax/filename)
                    let prev_char = if w_start_b > 0 { sbytes[w_start_b - 1] } else { b' ' };
                    let next_char = if w_end_b < sbytes.len() { sbytes[w_end_b] } else { b' ' };
                    if prev_char == b'.' || prev_char == b'/' || next_char == b'(' || next_char == b'=' {
                        continue;
                    }
                    if w_end_b > w_start_b {
                        let w_str = &slice[w_start_b..w_end_b];
                        if should_spellcheck_prose_word(w_str) && !eng.spell.is_valid_word(w_str) {
                            eng.spell_error_spans.push(row.doc_line);
                            eng.spell_error_spans.push(w_start_u16 as u32);
                            eng.spell_error_spans.push(w_end_u16 as u32);
                        }
                    }
                } else {
                    let (sb, su) = if ch_b < 0x80 {
                        (1, 1)
                    } else if ch_b < 0xE0 {
                        (2, 1)
                    } else if ch_b < 0xF0 {
                        (3, 1)
                    } else {
                        (4, 2)
                    };
                    cur_b += sb;
                    cur_u16 += su;
                }
            }
        }
    }

    (eng.spell_error_spans.len() / 3) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rope_300k_lines_and_undo_and_fold() {
        let mut big = String::with_capacity(8_000_000);
        for i in 0..300_000 {
            if i % 1000 == 0 {
                big.push_str("# Heading ");
                big.push_str(&i.to_string());
                big.push('\n');
            } else {
                big.push_str("sample line of markdown text 12345\n");
            }
        }
        let mut eng = Engine::new();
        eng.load_utf8(big.as_bytes());
        assert_eq!(eng.rope.line_count(), 300_001);

        // Toggle fold at heading 0 -> hides lines 1..999 cleanly without mutating rope!
        assert!(eng.layout.toggle_fold(&eng.lexer, 0));
        assert!(eng.layout.entries[1].hidden);
        assert!(!eng.layout.entries[1000].hidden);
        assert_eq!(eng.rope.line_count(), 300_001);

        // Paste 30k lines at line 150_000
        let pos = eng.rope.line_to_utf16(150_000);
        let paste: String = "pasted rust line\n".repeat(30_000);
        eng.apply_text_change(pos, pos, &paste, pos, pos, pos, pos, 100.0, true);
        assert_eq!(eng.rope.line_count(), 330_001);

        // Undo restores exact 300_001 lines
        let d = eng.undo.pop_undo().unwrap();
        eng.apply_text_change(d.pos_utf16, d.pos_utf16 + d.inserted_utf16, &d.deleted_text, 0, 0, 0, 0, 0.0, false);
        assert_eq!(eng.rope.line_count(), 300_001);
    }

    #[test]
    fn test_utf16_emoji_and_sketch_layout() {
        let mut eng = Engine::new();
        let doc = "hello 🌍 world\n[sketch:sk-1 400 320]\nnext line";
        eng.load_utf8(doc.as_bytes());
        assert_eq!(eng.rope.line_count(), 3);
        let (l, c) = eng.rope.utf16_to_line_col(9);
        assert_eq!((l, c), (0, 9));
        let u16 = eng.rope.line_to_utf16(2);
        assert_eq!(eng.rope.slice_utf16(u16, u16 + 9), "next line");
        assert!(eng.lexer.lines[1].has_sketch);
        assert_eq!(eng.layout.entries[1].extra_height_px, 320 + 74);
    }

    #[test]
    fn test_color_swatch_zero_space_and_line_scoping() {
        let mut eng = Engine::new();
        let doc = "[color=\n[color=#ff0000]only this line\nnot colored\n[color=#00ff00]multi start\nstill green\nend[/color]\nplain after";
        eng.load_utf8(doc.as_bytes());

        // Line 0: "[color=" emits a 0-width ColorSwatchSlot at col 7 with empty sentinel 0xFFFF_FFFF
        let mut spans = Vec::new();
        lexer::tokenize_visible_line("[color=", &eng.lexer.lines[0], &mut spans);
        assert!(spans.iter().any(|s| s.kind == lexer::TokenKind::ColorSwatchSlot as u32 && s.start_utf16 == 7 && s.end_utf16 == 7 && s.rgb == 0xFFFF_FFFF));

        // Line 1: unclosed "[color=#ff0000]only this line" colors line 1, MUST NOT leak to line 2
        let mut line1_spans = Vec::new();
        lexer::tokenize_visible_line("[color=#ff0000]only this line", &eng.lexer.lines[1], &mut line1_spans);
        assert!(line1_spans.iter().any(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0xFF0000));

        let mut line2_spans = Vec::new();
        lexer::tokenize_visible_line("not colored", &eng.lexer.lines[2], &mut line2_spans);
        assert!(line2_spans.iter().all(|s| s.kind == lexer::TokenKind::Plain as u32));

        // Lines 3..=5 have matching [/color] -> line 4 stays colored, line 6 is plain again
        let mut line4_spans = Vec::new();
        lexer::tokenize_visible_line("still green", &eng.lexer.lines[4], &mut line4_spans);
        assert!(line4_spans.iter().all(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0x00FF00));

        let mut line6_spans = Vec::new();
        lexer::tokenize_visible_line("plain after", &eng.lexer.lines[6], &mut line6_spans);
        assert!(line6_spans.iter().all(|s| s.kind == lexer::TokenKind::Plain as u32));

        // Incremental edit: adding [/color] on line 2 retrospectively turns line 2 into unclosed->closed scope or adding it after unclosed propagates!
        let ins_pos = eng.rope.line_to_utf16(2) + "not colored".len();
        eng.apply_text_change(ins_pos, ins_pos, "[/color]", ins_pos, ins_pos, ins_pos, ins_pos, 10.0, true);
        let mut line2_after = Vec::new();
        lexer::tokenize_visible_line("not colored[/color]", &eng.lexer.lines[2], &mut line2_after);
        assert!(line2_after.iter().any(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0xFF0000));

        // Inline sketch tag only highlights tag itself
        let mut sk_spans = Vec::new();
        let sk_meta = lexer::analyze_line_meta("before [sketch:sk-1 300 300] after", 0);
        lexer::tokenize_visible_line("before [sketch:sk-1 300 300] after", &sk_meta, &mut sk_spans);
        assert!(sk_spans.iter().any(|s| s.kind == lexer::TokenKind::Plain as u32 && s.start_utf16 == 0 && s.end_utf16 == 7));
        assert!(sk_spans.iter().any(|s| s.kind == lexer::TokenKind::SketchTag as u32 && s.start_utf16 == 7 && s.end_utf16 == 28));
        assert!(sk_spans.iter().any(|s| s.kind == lexer::TokenKind::Plain as u32 && s.start_utf16 == 28));
    }

    #[test]
    fn test_box_symbol_context_named_colors_and_spellcheck() {
        let mut eng = Engine::new();
        let doc = "Plain box □ stays plain\n[color=□ red]Theme red text[/color]\n[color=□ #d9a441]Hex text[/color]";
        eng.load_utf8(doc.as_bytes());

        // Line 0: □ outside [color=] is TokenKind::Plain
        let mut spans0 = Vec::new();
        lexer::tokenize_visible_line("Plain box □ stays plain", &eng.lexer.lines[0], &mut spans0);
        assert!(spans0.iter().all(|s| s.kind == lexer::TokenKind::Plain as u32));

        // Line 1: □ inside [color=□ red] is ColorSwatchSlot spanning [7..8] with theme-tuned red 0xC9544D
        let mut spans1 = Vec::new();
        lexer::tokenize_visible_line("[color=□ red]Theme red text[/color]", &eng.lexer.lines[1], &mut spans1);
        assert!(spans1.iter().any(|s| s.kind == lexer::TokenKind::ColorSwatchSlot as u32 && s.start_utf16 == 7 && s.end_utf16 == 8 && s.rgb == 0xC9544D));
        assert!(spans1.iter().any(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0xC9544D));

        // Spellcheck checks + typo suggestions
        assert!(eng.spell.is_valid_word("something"));
        assert!(!eng.spell.is_valid_word("somehting"));
        let sugs = eng.spell.suggest("somehting", 5);
        assert_eq!(sugs.first().map(|s| s.as_str()), Some("something"));

        // Preserves capitalization & handles contractions cleanly
        assert!(eng.spell.is_valid_word("don't"));
        assert!(eng.spell.is_valid_word("player's"));
        let sugs_cap = eng.spell.suggest("Somehting", 3);
        assert_eq!(sugs_cap.first().map(|s| s.as_str()), Some("Something"));

        // Tab autocomplete / typo-fix handles "somehthin" and prefix "algorit"
        assert_eq!(eng.spell.autocomplete_or_fix("somehthin").as_deref(), Some("something"));
        assert_eq!(eng.spell.autocomplete_or_fix("Somehthin").as_deref(), Some("Something"));
        assert_eq!(eng.spell.autocomplete_or_fix("algorit").as_deref(), Some("algorithm"));
        assert_eq!(eng.spell.autocomplete_or_fix("someth").as_deref(), Some("something"));
    }

    #[test]
    fn test_incremental_closer_inserted_with_existing_downstream_closer() {
        let mut eng = Engine::new();
        let doc = "[color=□yellow]line0\nline1\n\nline3\nline4\nline5[/color]\nplain6";
        eng.load_utf8(doc.as_bytes());

        // Inserting [/color] at end of line 3 must keep line 3 colored before [/color] and uncolor lines 4..5
        let ins_pos = eng.rope.line_to_utf16(3) + "line3".len();
        eng.apply_text_change(ins_pos, ins_pos, "[/color]", ins_pos, ins_pos, ins_pos, ins_pos, 20.0, true);

        let mut spans3 = Vec::new();
        lexer::tokenize_visible_line("line3[/color]", &eng.lexer.lines[3], &mut spans3);
        assert!(
            spans3.iter().any(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0xD9A441),
            "line 3 text before [/color] must remain colored"
        );

        let mut spans4 = Vec::new();
        lexer::tokenize_visible_line("line4", &eng.lexer.lines[4], &mut spans4);
        assert!(
            spans4.iter().all(|s| s.kind == lexer::TokenKind::Plain as u32),
            "line 4 after new [/color] must become plain"
        );

        // Undoing [/color] restores color on line 4
        let d = eng.undo.pop_undo().unwrap();
        eng.apply_text_change(d.pos_utf16, d.pos_utf16 + d.inserted_utf16, &d.deleted_text, 0, 0, 0, 0, 0.0, false);
        let mut spans4_undo = Vec::new();
        lexer::tokenize_visible_line("line4", &eng.lexer.lines[4], &mut spans4_undo);
        assert!(spans4_undo.iter().all(|s| s.kind == lexer::TokenKind::CustomColorText as u32 && s.rgb == 0xD9A441));
    }
}
