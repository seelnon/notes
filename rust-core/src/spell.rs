// Compact Embedded English Dictionary + O(1) Validator & Damerau-Levenshtein Suggester
// Uses the front-coded en_us_fc.bin dictionary (128k+ words, ~433KB) compiled into WASM.

use std::collections::HashSet;

static DICT_FC: &[u8] = include_bytes!("en_us_fc.bin");

#[inline]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    if h == 0 { 1 } else { h }
}

#[inline]
fn char_mask(bytes: &[u8]) -> u32 {
    let mut m = 0u32;
    for &b in bytes {
        if b.is_ascii_lowercase() {
            m |= 1u32 << (b - b'a');
        }
    }
    m
}

/// Optimal String Alignment (Damerau-Levenshtein) distance capped at `max_dist` (1 or 2).
/// Zero heap allocations — operates on stack arrays up to length 32.
fn osa_distance_capped(a: &[u8], b: &[u8], max_dist: usize) -> usize {
    let n = a.len();
    let m = b.len();
    if n.abs_diff(m) > max_dist {
        return max_dist + 1;
    }
    if n == 0 {
        return m;
    }
    if m == 0 {
        return n;
    }
    if n > 30 || m > 30 {
        return max_dist + 1;
    }

    let mut prev2 = [0u8; 32];
    let mut prev = [0u8; 32];
    let mut cur = [0u8; 32];

    for j in 0..=m {
        prev[j] = j as u8;
    }

    for i in 1..=n {
        cur[0] = i as u8;
        let mut row_min = cur[0] as usize;
        for j in 1..=m {
            let cost = if a[i - 1] == b[j - 1] { 0u8 } else { 1u8 };
            let mut v = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(prev2[j - 2] + 1);
            }
            cur[j] = v;
            if (v as usize) < row_min {
                row_min = v as usize;
            }
        }
        if row_min > max_dist {
            return max_dist + 1;
        }
        prev2[..=m].copy_from_slice(&prev[..=m]);
        prev[..=m].copy_from_slice(&cur[..=m]);
    }
    prev[m] as usize
}

pub struct SpellChecker {
    table: Vec<u64>,
    mask: usize,
    initialized: bool,
    custom_hashes: HashSet<u64>,
    custom_words: Vec<String>,
}

impl SpellChecker {
    pub fn new() -> Self {
        Self {
            table: Vec::new(),
            mask: 0,
            initialized: false,
            custom_hashes: HashSet::new(),
            custom_words: Vec::new(),
        }
    }

    fn ensure_init(&mut self) {
        if self.initialized {
            return;
        }
        // 128k words -> 262_144 slots (< 50% load factor, 2 MB)
        let cap = 1usize << 18;
        self.table = vec![0u64; cap];
        self.mask = cap - 1;

        let mut cur = [0u8; 32];
        let mut idx = 0usize;
        let data = DICT_FC;
        while idx < data.len() {
            let hdr = data[idx];
            idx += 1;
            let (p, s) = if hdr == 0xFF {
                if idx + 2 > data.len() {
                    break;
                }
                let pv = data[idx] as usize;
                let sv = data[idx + 1] as usize;
                idx += 2;
                (pv, sv)
            } else {
                ((hdr >> 4) as usize, (hdr & 0x0F) as usize)
            };
            if idx + s > data.len() || p + s > 32 {
                break;
            }
            cur[p..p + s].copy_from_slice(&data[idx..idx + s]);
            idx += s;
            let wlen = p + s;
            self.insert_hash(fnv1a_64(&cur[..wlen]));
        }

        // Common English contractions (clean lowercase ASCII)
        const CONTRACTIONS: &[&str] = &[
            "aren't", "can't", "couldn't", "didn't", "doesn't", "don't",
            "hadn't", "hasn't", "haven't", "he'd", "he'll", "he's",
            "here's", "how's", "i'd", "i'll", "i'm", "i've", "isn't",
            "it'd", "it'll", "it's", "let's", "mightn't", "mustn't",
            "shan't", "she'd", "she'll", "she's", "shouldn't", "that's",
            "there's", "they'd", "they'll", "they're", "they've", "wasn't",
            "we'd", "we'll", "we're", "we've", "weren't", "what's",
            "where's", "who's", "won't", "wouldn't", "you'd", "you'll",
            "you're", "you've", "o'clock",
        ];
        for c in CONTRACTIONS {
            self.insert_hash(fnv1a_64(c.as_bytes()));
        }

        self.initialized = true;
    }

    #[inline]
    fn insert_hash(&mut self, h: u64) {
        let mut slot = (h as usize) & self.mask;
        while self.table[slot] != 0 {
            if self.table[slot] == h {
                return;
            }
            slot = (slot + 1) & self.mask;
        }
        self.table[slot] = h;
    }

    #[inline]
    fn contains_hash(&self, h: u64) -> bool {
        if self.custom_hashes.contains(&h) {
            return true;
        }
        let mut slot = (h as usize) & self.mask;
        loop {
            let v = self.table[slot];
            if v == 0 {
                return false;
            }
            if v == h {
                return true;
            }
            slot = (slot + 1) & self.mask;
        }
    }

    pub fn add_custom_word(&mut self, word: &str) {
        let trimmed = word.trim();
        if trimmed.is_empty() || trimmed.len() > 32 {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.is_ascii() {
            let h = fnv1a_64(lower.as_bytes());
            if self.custom_hashes.insert(h) {
                self.custom_words.push(lower);
            }
        }
    }

    /// Returns true if word (normalized) exists in dictionary or contractions or custom list.
    pub fn is_valid_word(&mut self, word: &str) -> bool {
        if word.len() <= 1 {
            return true;
        }
        if word.len() > 30 || !word.is_ascii() {
            return true;
        }
        self.ensure_init();

        let mut buf = [0u8; 32];
        let mut len = 0usize;
        for &b in word.as_bytes() {
            let normalized = if b == 0x27 { b'\'' } else { b.to_ascii_lowercase() };
            if len < buf.len() {
                buf[len] = normalized;
                len += 1;
            }
        }
        let slice = &buf[..len];
        if self.contains_hash(fnv1a_64(slice)) {
            return true;
        }
        // Possessive 's or plural s'
        if len > 2 && slice[len - 2] == b'\'' && slice[len - 1] == b's' {
            if self.contains_hash(fnv1a_64(&slice[..len - 2])) {
                return true;
            }
        }
        if len > 2 && slice[len - 1] == b'\'' && slice[len - 2] == b's' {
            if self.contains_hash(fnv1a_64(&slice[..len - 1])) {
                return true;
            }
        }
        // Hyphenated words: valid if every sub-part > 0 is valid
        if slice.contains(&b'-') {
            let mut all_ok = true;
            let mut any_part = false;
            for part in slice.split(|&b| b == b'-') {
                if part.is_empty() {
                    continue;
                }
                any_part = true;
                if part.len() > 1 && !self.contains_hash(fnv1a_64(part)) {
                    all_ok = false;
                    break;
                }
            }
            if any_part && all_ok {
                return true;
            }
        }
        false
    }

    pub fn suggest(&mut self, raw_word: &str, max_suggestions: usize) -> Vec<String> {
        let max_s = max_suggestions.clamp(1, 12);
        if raw_word.is_empty() || raw_word.len() > 28 || !raw_word.is_ascii() {
            return Vec::new();
        }
        self.ensure_init();

        let lower = raw_word.to_ascii_lowercase();
        let target = lower.as_bytes();
        let tlen = target.len();
        let tmask = char_mask(target);
        let max_dist = if tlen <= 3 { 1 } else { 2 };

        // Score tuple: (dist, first_mismatch, len_diff, last_mismatch, length, word)
        let mut candidates: Vec<(usize, u8, usize, u8, usize, String)> = Vec::new();

        // Check custom words first
        for cw in &self.custom_words {
            let cb = cw.as_bytes();
            let d = osa_distance_capped(target, cb, max_dist);
            if d <= max_dist && d > 0 {
                let fm = if cb[0] != target[0] { 1 } else { 0 };
                let lm = if cb[cb.len() - 1] != target[tlen - 1] { 1 } else { 0 };
                candidates.push((d, fm, cb.len().abs_diff(tlen), lm, cb.len(), cw.clone()));
            }
        }

        let mut cur = [0u8; 32];
        let mut idx = 0usize;
        let data = DICT_FC;
        while idx < data.len() {
            let hdr = data[idx];
            idx += 1;
            let (p, s) = if hdr == 0xFF {
                if idx + 2 > data.len() {
                    break;
                }
                let pv = data[idx] as usize;
                let sv = data[idx + 1] as usize;
                idx += 2;
                (pv, sv)
            } else {
                ((hdr >> 4) as usize, (hdr & 0x0F) as usize)
            };
            if idx + s > data.len() || p + s > 32 {
                break;
            }
            cur[p..p + s].copy_from_slice(&data[idx..idx + s]);
            idx += s;
            let wlen = p + s;

            if wlen.abs_diff(tlen) > max_dist {
                continue;
            }
            let cand = &cur[..wlen];
            let cmask = char_mask(cand);
            if (cmask ^ tmask).count_ones() > 4 {
                continue;
            }
            let d = osa_distance_capped(target, cand, max_dist);
            if d > 0 && d <= max_dist {
                let fm = if cand[0] != target[0] { 1 } else { 0 };
                let lm = if cand[wlen - 1] != target[tlen - 1] { 1 } else { 0 };
                if let Ok(word_str) = std::str::from_utf8(cand) {
                    candidates.push((d, fm, wlen.abs_diff(tlen), lm, wlen, word_str.to_string()));
                }
            }
        }

        candidates.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.1.cmp(&b.1))
                .then(a.2.cmp(&b.2))
                .then(a.3.cmp(&b.3))
                .then(a.4.cmp(&b.4))
                .then(a.5.cmp(&b.5))
        });

        let first_upper = raw_word.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false);
        let all_upper = raw_word.len() > 1 && raw_word.chars().all(|c| !c.is_ascii_alphabetic() || c.is_ascii_uppercase());

        let mut out = Vec::with_capacity(max_s);
        for (_, _, _, _, _, w) in candidates.into_iter().take(max_s) {
            if all_upper {
                out.push(w.to_ascii_uppercase());
            } else if first_upper {
                let mut chs = w.chars();
                if let Some(first) = chs.next() {
                    let mut titled = String::with_capacity(w.len());
                    titled.push(first.to_ascii_uppercase());
                    titled.push_str(chs.as_str());
                    out.push(titled);
                }
            } else {
                out.push(w);
            }
        }
        out
    }

    /// Returns the single best correction or prefix completion when typing an incomplete/misspelled word.
    /// Ranks: (1) distance-1 typos or same/longer-length typos with matching prefix,
    /// (2) shortest natural dictionary prefix completion (`target.len() >= 3`),
    /// (3) any remaining distance-2 typo correction.
    pub fn autocomplete_or_fix(&mut self, raw_word: &str) -> Option<String> {
        if raw_word.len() < 2 || raw_word.len() > 28 || !raw_word.is_ascii() {
            return None;
        }
        self.ensure_init();

        let lower = raw_word.to_ascii_lowercase();
        let target = lower.as_bytes();
        let tlen = target.len();
        let tmask = char_mask(target);
        let max_dist = if tlen <= 3 { 1 } else { 2 };

        let mut best_typo: Option<(usize, u8, usize, u8, usize, String)> = None;
        let mut best_prefix: Option<(usize, String)> = None;

        let mut consider_typo = |w_str: &str, d: usize, wb: &[u8]| {
            let fm = if wb[0] != target[0] { 1 } else { 0 };
            let lm = if wb[wb.len() - 1] != target[tlen - 1] { 1 } else { 0 };
            let cand = (d, fm, wb.len().abs_diff(tlen), lm, wb.len(), w_str.to_string());
            let replace = match &best_typo {
                None => true,
                Some(cur) => (cand.0, cand.1, cand.2, cand.3, cand.4, &cand.5)
                    < (cur.0, cur.1, cur.2, cur.3, cur.4, &cur.5),
            };
            if replace {
                best_typo = Some(cand);
            }
        };

        let mut consider_prefix = |w_str: &str, wb: &[u8]| {
            if tlen < 3 || wb.len() <= tlen || wb.len() > tlen + 12 || !wb.starts_with(target) {
                return;
            }
            let cand = (wb.len(), w_str.to_string());
            let replace = match &best_prefix {
                None => true,
                Some(cur) => (cand.0, &cand.1) < (cur.0, &cur.1),
            };
            if replace {
                best_prefix = Some(cand);
            }
        };

        for cw in &self.custom_words {
            let cb = cw.as_bytes();
            let d = osa_distance_capped(target, cb, max_dist);
            if d > 0 && d <= max_dist {
                consider_typo(cw, d, cb);
            }
            consider_prefix(cw, cb);
        }

        let mut cur = [0u8; 32];
        let mut idx = 0usize;
        let data = DICT_FC;
        while idx < data.len() {
            let hdr = data[idx];
            idx += 1;
            let (p, s) = if hdr == 0xFF {
                if idx + 2 > data.len() {
                    break;
                }
                let pv = data[idx] as usize;
                let sv = data[idx + 1] as usize;
                idx += 2;
                (pv, sv)
            } else {
                ((hdr >> 4) as usize, (hdr & 0x0F) as usize)
            };
            if idx + s > data.len() || p + s > 32 {
                break;
            }
            cur[p..p + s].copy_from_slice(&data[idx..idx + s]);
            idx += s;
            let wlen = p + s;
            let cand = &cur[..wlen];

            if tlen >= 3 && wlen > tlen && wlen <= tlen + 12 && cand.starts_with(target) {
                if let Ok(word_str) = std::str::from_utf8(cand) {
                    consider_prefix(word_str, cand);
                }
            }

            if wlen.abs_diff(tlen) <= max_dist {
                let cmask = char_mask(cand);
                if (cmask ^ tmask).count_ones() <= 4 {
                    let d = osa_distance_capped(target, cand, max_dist);
                    if d > 0 && d <= max_dist {
                        if let Ok(word_str) = std::str::from_utf8(cand) {
                            consider_typo(word_str, d, cand);
                        }
                    }
                }
            }
        }

        // Decision:
        // 1. Distance-1 typo (1 transposition/sub/insertion/deletion, e.g. "somehting" -> "something", "defin" -> "define")
        // 2. Dictionary prefix completion (e.g. "algorit" -> "algorithm", "someth" -> "something")
        // 3. Distance-2 typo correction (e.g. "somehthin" -> "something")
        let picked = match (best_typo, best_prefix) {
            (Some(t), Some(p)) => {
                if t.0 <= 1 {
                    t.5
                } else {
                    p.1
                }
            }
            (Some(t), None) => t.5,
            (None, Some(p)) => p.1,
            (None, None) => return None,
        };

        let first_upper = raw_word.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false);
        let all_upper = raw_word.len() > 1 && raw_word.chars().all(|c| !c.is_ascii_alphabetic() || c.is_ascii_uppercase());

        if all_upper {
            Some(picked.to_ascii_uppercase())
        } else if first_upper {
            let mut chs = picked.chars();
            if let Some(first) = chs.next() {
                let mut titled = String::with_capacity(picked.len());
                titled.push(first.to_ascii_uppercase());
                titled.push_str(chs.as_str());
                Some(titled)
            } else {
                Some(picked)
            }
        } else {
            Some(picked)
        }
    }
}

/// Decides if a raw word extracted from prose should be spellchecked.
/// Skips camelCase (`ToolDepth`, `breakLoop`), ALL_CAPS (`WASM`, `HP`),
/// single letters, numbers, or snake_case tokens so technical docs stay clean.
pub fn should_spellcheck_prose_word(word: &str) -> bool {
    if word.len() < 2 || word.len() > 28 || !word.is_ascii() {
        return false;
    }
    let bytes = word.as_bytes();
    let mut upper_count = 0usize;
    let mut lower_count = 0usize;
    for &b in bytes {
        if b.is_ascii_digit() || b == b'_' {
            return false;
        }
        if b.is_ascii_uppercase() {
            upper_count += 1;
        } else if b.is_ascii_lowercase() {
            lower_count += 1;
        }
    }
    if lower_count == 0 {
        return false; // ALL_CAPS acronyms like PDF, IDE, FPS
    }
    if upper_count > 1 {
        return false; // CamelCase / PascalCase identifiers like ToolDepth, NavierStokes
    }
    if upper_count == 1 && !bytes[0].is_ascii_uppercase() {
        return false; // camelCase like breakLoop, setCustomVariable
    }
    true
}
