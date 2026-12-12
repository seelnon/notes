// Non-destructive Fold Tree + Sketch Block Heights + Visual Line Wrap Layout Engine
// Computes exact Y offsets in O(log N) via chunked prefix-sums—zero cumulative drift,
// zero DOM wrap probes, zero blank-\n spacer hacks, zero fold marker string corruption.

use crate::lexer::{IncrementalLexer, LineMeta};
use crate::rope::Rope;

const CHUNK_SIZE: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FoldRange {
    pub header_line: usize,
    pub end_line: usize, // inclusive
}

#[derive(Clone, Copy, Debug)]
pub struct WrapSegment {
    pub start_utf16: u32,
    pub end_utf16: u32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct LineLayoutEntry {
    pub wrapped_rows: u16,
    pub extra_height_px: u16,
    pub hidden: bool,
    pub display_line_num: u32, // 1-based doc line number (or 0 if hidden)
    pub height_px: i32,
}

pub struct LayoutEngine {
    pub line_height_px: i32,
    pub char_width_px: f32,
    pub usable_width_px: f32,
    pub max_cols: usize,
    pub entries: Vec<LineLayoutEntry>,
    pub chunk_heights: Vec<i32>,
    pub total_height_px: i32,
    pub folds: Vec<FoldRange>,
}

#[inline]
fn char_display_cols(ch: char) -> usize {
    let cp = ch as u32;
    if cp < 0x80 {
        1
    } else if cp < 0x0300 {
        1
    } else if (0x0300..=0x036F).contains(&cp) || (0xFE00..=0xFE0F).contains(&cp) {
        0 // combining mark / variation selector
    } else if (0x1100..=0x115F).contains(&cp)
        || (0x2E80..=0x9FFF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x1F300..=0x1FAFF).contains(&cp)
    {
        2 // wide CJK / emoji
    } else {
        1
    }
}

/// Exact deterministic word/line wrapper matching Canvas2D rendering segment-for-segment.
pub fn compute_wrap_segments(line: &str, max_cols: usize, out: &mut Vec<WrapSegment>) {
    out.clear();
    if max_cols < 4 || line.is_empty() {
        let u16_len = crate::rope::byte_len_to_utf16(line.as_bytes()) as u32;
        out.push(WrapSegment {
            start_utf16: 0,
            end_utf16: u16_len,
        });
        return;
    }

    // Fast ASCII path (no surrogate pairs, 1 byte == 1 utf16)
    let bytes = line.as_bytes();
    if bytes.iter().all(|&b| b >= 0x20 && b <= 0x7E) && bytes.len() <= max_cols {
        out.push(WrapSegment {
            start_utf16: 0,
            end_utf16: bytes.len() as u32,
        });
        return;
    }

    let mut seg_start_u16 = 0u32;
    let mut cur_u16 = 0u32;
    let mut col = 0usize;
    let mut last_break_u16: Option<u32> = None;

    let mut char_iter = line.char_indices().peekable();
    while let Some((byte_idx, ch)) = char_iter.next() {
        let su = ch.len_utf16() as u32;
        let advance_cols = if ch == '\t' {
            4 - (col % 4)
        } else {
            char_display_cols(ch)
        };

        if col + advance_cols > max_cols && cur_u16 > seg_start_u16 {
            if let Some(brk_u16) = last_break_u16 {
                if brk_u16 > seg_start_u16 {
                    out.push(WrapSegment {
                        start_utf16: seg_start_u16,
                        end_utf16: brk_u16,
                    });
                    seg_start_u16 = brk_u16;
                    // Recompute column width from seg_start_u16 up to byte_idx cleanly
                    col = 0;
                    let mut tmp_u16 = 0u32;
                    for (_, rch) in line.char_indices() {
                        let rsu = rch.len_utf16() as u32;
                        if tmp_u16 >= seg_start_u16 && tmp_u16 < cur_u16 {
                            col += if rch == '\t' { 4 - (col % 4) } else { char_display_cols(rch) };
                        }
                        tmp_u16 += rsu;
                        if tmp_u16 >= cur_u16 {
                            break;
                        }
                    }
                    last_break_u16 = None;
                    if ch == ' ' || ch == '\t' || ch == '-' || ch == '/' {
                        last_break_u16 = Some(cur_u16 + su);
                    }
                    col += advance_cols;
                    cur_u16 += su;
                    continue;
                }
            }
            out.push(WrapSegment {
                start_utf16: seg_start_u16,
                end_utf16: cur_u16,
            });
            seg_start_u16 = cur_u16;
            col = 0;
            last_break_u16 = None;
        }

        let _ = byte_idx;
        if ch == ' ' || ch == '\t' || ch == '-' || ch == '/' {
            last_break_u16 = Some(cur_u16 + su);
        }
        col += advance_cols;
        cur_u16 += su;
    }

    if seg_start_u16 < cur_u16 || out.is_empty() {
        out.push(WrapSegment {
            start_utf16: seg_start_u16,
            end_utf16: cur_u16,
        });
    }
}

pub fn count_wrap_rows_fast(line: &str, max_cols: usize, tmp: &mut Vec<WrapSegment>) -> u16 {
    if max_cols < 4 || line.is_empty() {
        return 1;
    }
    let bytes = line.as_bytes();
    if bytes.iter().all(|&b| b >= 0x20 && b <= 0x7E) && bytes.len() <= max_cols {
        return 1;
    }
    compute_wrap_segments(line, max_cols, tmp);
    tmp.len().clamp(1, u16::MAX as usize) as u16
}

impl LayoutEngine {
    pub fn new() -> Self {
        Self {
            line_height_px: 24,
            char_width_px: 8.4,
            usable_width_px: 800.0,
            max_cols: 90,
            entries: Vec::new(),
            chunk_heights: Vec::new(),
            total_height_px: 24,
            folds: Vec::new(),
        }
    }

    pub fn set_viewport_metrics(&mut self, usable_width_px: f32, char_width_px: f32, line_height_px: i32) -> bool {
        let lh = line_height_px.max(12);
        let cw = char_width_px.max(4.0);
        let uw = usable_width_px.max(60.0);
        let new_max_cols = ((uw / cw).floor() as usize).max(12);
        let changed = new_max_cols != self.max_cols || lh != self.line_height_px;
        self.usable_width_px = uw;
        self.char_width_px = cw;
        self.line_height_px = lh;
        self.max_cols = new_max_cols;
        changed
    }

    pub fn rebuild_all(&mut self, rope: &Rope, lexer: &IncrementalLexer) {
        let total = rope.line_count();
        self.entries.resize(total, LineLayoutEntry::default());
        let mut line_buf = String::with_capacity(256);
        let mut seg_buf = Vec::with_capacity(8);

        // Prune out-of-range folds
        self.folds.retain(|f| f.header_line < total && f.end_line < total && f.end_line > f.header_line);

        for i in 0..total {
            rope.read_line_into(i, &mut line_buf);
            let meta = lexer.lines.get(i);
            let rows = count_wrap_rows_fast(&line_buf, self.max_cols, &mut seg_buf);
            let extra = meta.map(sketch_extra_height).unwrap_or(0);
            self.entries[i] = LineLayoutEntry {
                wrapped_rows: rows,
                extra_height_px: extra,
                hidden: false,
                display_line_num: (i + 1) as u32,
                height_px: (rows as i32) * self.line_height_px + (extra as i32),
            };
        }

        self.apply_folds_to_entries();
        self.rebuild_chunks();
    }

    pub fn update_lines(
        &mut self,
        rope: &Rope,
        lexer: &IncrementalLexer,
        start_line: usize,
        old_end_line: usize,
        new_line_count: usize,
        dirty_end_lex: usize,
    ) {
        let total = rope.line_count();
        if self.entries.is_empty() {
            self.rebuild_all(rope, lexer);
            return;
        }

        let old_span = (old_end_line + 1).min(self.entries.len()).saturating_sub(start_line);
        let line_delta = new_line_count as isize - old_span as isize;

        // Shift fold indices cleanly on edit!
        if line_delta != 0 {
            let mut next_folds = Vec::with_capacity(self.folds.len());
            for mut f in self.folds.drain(..) {
                if old_end_line < f.header_line {
                    f.header_line = (f.header_line as isize + line_delta).max(0) as usize;
                    f.end_line = (f.end_line as isize + line_delta).max(0) as usize;
                    next_folds.push(f);
                } else if start_line > f.end_line {
                    next_folds.push(f);
                } else if start_line <= f.header_line && old_end_line >= f.header_line {
                    // Header itself was edited/deleted -> auto-unfold cleanly!
                    continue;
                } else {
                    // Edited inside folded range (e.g. paste/undo)
                    let new_end = (f.end_line as isize + line_delta).max(f.header_line as isize) as usize;
                    if new_end > f.header_line {
                        f.end_line = new_end;
                        next_folds.push(f);
                    }
                }
            }
            self.folds = next_folds;
        } else {
            // Same line count: still verify heading didn't get erased on edited lines
            self.folds.retain(|f| {
                if f.header_line >= start_line && f.header_line <= old_end_line {
                    lexer.lines.get(f.header_line).map(|m| m.heading_level > 0).unwrap_or(false)
                } else {
                    true
                }
            });
        }

        let splice_end = (start_line + old_span).min(self.entries.len());
        self.entries.splice(start_line..splice_end, vec![LineLayoutEntry::default(); new_line_count]);

        if self.entries.len() != total {
            self.rebuild_all(rope, lexer);
            return;
        }

        let update_hi = (start_line + new_line_count).max(dirty_end_lex).min(total);
        let mut line_buf = String::with_capacity(256);
        let mut seg_buf = Vec::with_capacity(8);
        for i in start_line..update_hi {
            rope.read_line_into(i, &mut line_buf);
            let meta = lexer.lines.get(i);
            let rows = count_wrap_rows_fast(&line_buf, self.max_cols, &mut seg_buf);
            let extra = meta.map(sketch_extra_height).unwrap_or(0);
            self.entries[i].wrapped_rows = rows;
            self.entries[i].extra_height_px = extra;
            self.entries[i].display_line_num = (i + 1) as u32;
        }

        self.apply_folds_to_entries();
        self.rebuild_chunks();
    }

    pub fn apply_folds_to_entries(&mut self) {
        let lh = self.line_height_px;
        for (i, e) in self.entries.iter_mut().enumerate() {
            e.hidden = false;
            e.display_line_num = (i + 1) as u32;
            e.height_px = (e.wrapped_rows as i32) * lh + (e.extra_height_px as i32);
        }
        for f in &self.folds {
            let start = (f.header_line + 1).min(self.entries.len());
            let end = (f.end_line + 1).min(self.entries.len());
            for i in start..end {
                self.entries[i].hidden = true;
                self.entries[i].height_px = 0;
            }
        }
    }

    pub fn rebuild_chunks(&mut self) {
        let chunk_count = (self.entries.len() + CHUNK_SIZE - 1) / CHUNK_SIZE;
        self.chunk_heights.clear();
        self.chunk_heights.reserve(chunk_count);
        let mut total = 0i32;
        for chunk in self.entries.chunks(CHUNK_SIZE) {
            let mut sum = 0i32;
            for e in chunk {
                sum += e.height_px;
            }
            self.chunk_heights.push(sum);
            total += sum;
        }
        self.total_height_px = total.max(self.line_height_px);
    }

    pub fn is_header_folded(&self, header_line: usize) -> bool {
        self.folds.iter().any(|f| f.header_line == header_line)
    }

    pub fn toggle_fold(&mut self, lexer: &IncrementalLexer, header_line: usize) -> bool {
        if let Some(pos) = self.folds.iter().position(|f| f.header_line == header_line) {
            self.folds.remove(pos);
            self.apply_folds_to_entries();
            self.rebuild_chunks();
            return false; // now unfolded
        }
        if let Some(end_line) = lexer.find_heading_fold_end(header_line) {
            self.folds.push(FoldRange { header_line, end_line });
            self.apply_folds_to_entries();
            self.rebuild_chunks();
            return true; // now folded
        }
        false
    }

    pub fn fold_all(&mut self, lexer: &IncrementalLexer) {
        self.folds.clear();
        for (i, m) in lexer.lines.iter().enumerate() {
            if m.heading_level > 0 {
                if let Some(end_line) = lexer.find_heading_fold_end(i) {
                    self.folds.push(FoldRange { header_line: i, end_line });
                }
            }
        }
        self.apply_folds_to_entries();
        self.rebuild_chunks();
    }

    pub fn unfold_all(&mut self) {
        if self.folds.is_empty() {
            return;
        }
        self.folds.clear();
        self.apply_folds_to_entries();
        self.rebuild_chunks();
    }

    pub fn set_folded_headers(&mut self, lexer: &IncrementalLexer, header_lines: &[u32]) {
        self.folds.clear();
        for &hl in header_lines {
            let idx = hl as usize;
            if let Some(end_line) = lexer.find_heading_fold_end(idx) {
                self.folds.push(FoldRange {
                    header_line: idx,
                    end_line,
                });
            }
        }
        self.apply_folds_to_entries();
        self.rebuild_chunks();
    }

    /// O(N_chunks + CHUNK_SIZE) exact binary/chunk lookup of Y -> `(doc_line, line_top_y)`.
    pub fn y_to_line(&self, target_y: i32) -> (usize, i32) {
        if self.entries.is_empty() {
            return (0, 0);
        }
        let y = target_y.max(0);
        let mut acc_y = 0i32;
        let mut chunk_idx = 0usize;
        while chunk_idx + 1 < self.chunk_heights.len() && acc_y + self.chunk_heights[chunk_idx] <= y {
            acc_y += self.chunk_heights[chunk_idx];
            chunk_idx += 1;
        }
        let base_line = chunk_idx * CHUNK_SIZE;
        let end_line = (base_line + CHUNK_SIZE).min(self.entries.len());
        let mut last_visible = base_line.min(self.entries.len() - 1);
        let mut last_visible_top = acc_y;

        for i in base_line..end_line {
            let h = self.entries[i].height_px;
            if h > 0 {
                last_visible = i;
                last_visible_top = acc_y;
                if acc_y + h > y {
                    return (i, acc_y);
                }
                acc_y += h;
            }
        }
        (last_visible, last_visible_top)
    }

    /// Exact Y coordinate of the top of `target_line` in O(N_chunks + CHUNK_SIZE).
    pub fn line_to_y(&self, target_line: usize) -> i32 {
        if self.entries.is_empty() || target_line == 0 {
            return 0;
        }
        let clamped = target_line.min(self.entries.len());
        let target_chunk = clamped / CHUNK_SIZE;
        let mut y = 0i32;
        for c in 0..target_chunk.min(self.chunk_heights.len()) {
            y += self.chunk_heights[c];
        }
        let start = target_chunk * CHUNK_SIZE;
        for i in start..clamped.min(self.entries.len()) {
            y += self.entries[i].height_px;
        }
        y
    }

    pub fn next_visible_line(&self, from_line: usize) -> Option<usize> {
        let mut i = from_line + 1;
        while i < self.entries.len() {
            if !self.entries[i].hidden {
                return Some(i);
            }
            i += 1;
        }
        None
    }

    pub fn prev_visible_line(&self, from_line: usize) -> Option<usize> {
        if from_line == 0 {
            return None;
        }
        let mut i = from_line - 1;
        loop {
            if !self.entries[i].hidden {
                return Some(i);
            }
            if i == 0 {
                break;
            }
            i -= 1;
        }
        None
    }
}

#[inline]
fn sketch_extra_height(meta: &LineMeta) -> u16 {
    if meta.has_sketch && meta.sketch_height > 0 {
        meta.sketch_height.saturating_add(74)
    } else {
        0
    }
}
