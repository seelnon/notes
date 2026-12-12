// Fast Rope-native substring search returning UTF-16 match ranges `(start_u16, end_u16, line_idx)`
// Works across 300k+ lines without full-document JS string allocations.

use crate::rope::{byte_len_to_utf16, Rope};

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct SearchMatch {
    pub start_utf16: u32,
    pub end_utf16: u32,
    pub line_idx: u32,
}

pub fn search_rope(rope: &Rope, query: &str, case_sensitive: bool, max_matches: usize, out: &mut Vec<SearchMatch>) {
    out.clear();
    if query.is_empty() || rope.byte_len() < query.len() {
        return;
    }

    let query_u16_len = byte_len_to_utf16(query.as_bytes()) as u32;
    let q_bytes = query.as_bytes();
    let q_lower: Vec<u8> = if case_sensitive {
        q_bytes.to_vec()
    } else {
        q_bytes.iter().map(|b| b.to_ascii_lowercase()).collect()
    };

    let q_len = q_lower.len();
    let first_byte = q_lower[0];
    let first_upper = first_byte.to_ascii_uppercase();

    // Stream line-by-line or chunked sliding window across the Rope with zero full-file clone
    let total_lines = rope.line_count();
    let mut line_buf = String::with_capacity(256);

    // If query contains newline, fall back to full string slice once (rare multi-line find)
    if q_bytes.contains(&b'\n') {
        let full = rope.to_string();
        let hay = full.as_bytes();
        let mut i = 0usize;
        while i + q_len <= hay.len() {
            let matched = if case_sensitive {
                &hay[i..i + q_len] == q_bytes
            } else {
                hay[i..i + q_len]
                    .iter()
                    .zip(q_lower.iter())
                    .all(|(a, b)| a.to_ascii_lowercase() == *b)
            };
            if matched {
                let s_u16 = rope.byte_to_utf16(i) as u32;
                let (line_idx, _) = rope.utf16_to_line_col(s_u16 as usize);
                out.push(SearchMatch {
                    start_utf16: s_u16,
                    end_utf16: s_u16 + query_u16_len,
                    line_idx: line_idx as u32,
                });
                if out.len() >= max_matches {
                    break;
                }
                i += q_len;
            } else {
                i += 1;
            }
        }
        return;
    }

    let mut running_u16 = 0u32;
    for line_idx in 0..total_lines {
        rope.read_line_into(line_idx, &mut line_buf);
        let hay = line_buf.as_bytes();
        if hay.len() >= q_len {
            let mut i = 0usize;
            while i + q_len <= hay.len() {
                let b = hay[i];
                let hit_first = if case_sensitive {
                    b == first_byte
                } else {
                    b == first_byte || b == first_upper
                };
                if hit_first {
                    let matched = if case_sensitive {
                        &hay[i..i + q_len] == q_bytes
                    } else {
                        hay[i..i + q_len]
                            .iter()
                            .zip(q_lower.iter())
                            .all(|(a, qb)| a.to_ascii_lowercase() == *qb)
                    };
                    if matched {
                        let col_u16 = byte_len_to_utf16(&hay[..i]) as u32;
                        let start_u16 = running_u16 + col_u16;
                        out.push(SearchMatch {
                            start_utf16: start_u16,
                            end_utf16: start_u16 + query_u16_len,
                            line_idx: line_idx as u32,
                        });
                        if out.len() >= max_matches {
                            return;
                        }
                        i += q_len;
                        continue;
                    }
                }
                i += 1;
            }
        }
        // Account for line UTF-16 length + 1 for '\n'
        running_u16 += byte_len_to_utf16(hay) as u32 + 1;
    }
}
