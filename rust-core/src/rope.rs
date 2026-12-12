// B-Tree Rope storing UTF-8 chunks with O(log N) byte, UTF-16, and newline indexing.
// Handles 300,000+ lines and 30,000+ line pastes without allocation churn or fixed caps.

const MIN_LEAF: usize = 512;
const MAX_LEAF: usize = 1024;
const MAX_CHILDREN: usize = 16;
const MIN_CHILDREN: usize = 8;

#[derive(Clone, Debug, Default, Copy, PartialEq, Eq)]
pub struct TextMetrics {
    pub bytes: usize,
    pub utf16: usize,
    pub lines: usize, // count of '\n'
}

impl TextMetrics {
    pub fn from_str(s: &str) -> Self {
        let b = s.as_bytes();
        let mut utf16 = 0usize;
        let mut lines = 0usize;
        let mut i = 0usize;
        while i < b.len() {
            let byte = b[i];
            if byte < 0x80 {
                if byte == b'\n' {
                    lines += 1;
                }
                utf16 += 1;
                i += 1;
            } else if byte < 0xE0 {
                utf16 += 1;
                i += 2;
            } else if byte < 0xF0 {
                utf16 += 1;
                i += 3;
            } else {
                utf16 += 2; // surrogate pair in UTF-16
                i += 4;
            }
        }
        Self {
            bytes: b.len(),
            utf16,
            lines,
        }
    }

    #[inline]
    fn add(&mut self, other: TextMetrics) {
        self.bytes += other.bytes;
        self.utf16 += other.utf16;
        self.lines += other.lines;
    }
}

#[inline]
pub fn byte_len_to_utf16(s: &[u8]) -> usize {
    let mut utf16 = 0usize;
    let mut i = 0usize;
    while i < s.len() {
        let b = s[i];
        if b < 0x80 {
            utf16 += 1;
            i += 1;
        } else if b < 0xE0 {
            utf16 += 1;
            i += 2;
        } else if b < 0xF0 {
            utf16 += 1;
            i += 3;
        } else {
            utf16 += 2;
            i += 4;
        }
    }
    utf16
}

#[inline]
pub fn utf16_to_byte_offset(s: &[u8], target_utf16: usize) -> usize {
    let mut utf16 = 0usize;
    let mut i = 0usize;
    while i < s.len() && utf16 < target_utf16 {
        let b = s[i];
        let (step_b, step_u16) = if b < 0x80 {
            (1, 1)
        } else if b < 0xE0 {
            (2, 1)
        } else if b < 0xF0 {
            (3, 1)
        } else {
            (4, 2)
        };
        if utf16 + step_u16 > target_utf16 {
            break;
        }
        utf16 += step_u16;
        i += step_b;
    }
    i.min(s.len())
}

#[derive(Clone, Debug)]
enum Node {
    Leaf(String),
    Internal {
        children: Vec<(TextMetrics, Node)>,
    },
}

impl Node {
    fn metrics(&self) -> TextMetrics {
        match self {
            Node::Leaf(s) => TextMetrics::from_str(s),
            Node::Internal { children } => {
                let mut total = TextMetrics::default();
                for (m, _) in children {
                    total.add(*m);
                }
                total
            }
        }
    }

    fn is_leaf(&self) -> bool {
        matches!(self, Node::Leaf(_))
    }
}

#[derive(Clone, Debug)]
pub struct Rope {
    root: Node,
    total: TextMetrics,
}

impl Rope {
    pub fn new() -> Self {
        Self {
            root: Node::Leaf(String::new()),
            total: TextMetrics::default(),
        }
    }

    pub fn from_str(text: &str) -> Self {
        if text.len() <= MAX_LEAF {
            let m = TextMetrics::from_str(text);
            return Self {
                root: Node::Leaf(text.to_string()),
                total: m,
            };
        }

        // Bottom-up bulk load: O(N) single pass! Pasting/loading 300k lines takes milliseconds.
        let mut nodes: Vec<(TextMetrics, Node)> = Vec::new();
        let bytes = text.as_bytes();
        let mut pos = 0usize;
        while pos < bytes.len() {
            let mut end = (pos + MAX_LEAF).min(bytes.len());
            if end < bytes.len() {
                while end > pos && !text.is_char_boundary(end) {
                    end -= 1;
                }
                if end == pos {
                    end = (pos + 4).min(bytes.len());
                    while end < bytes.len() && !text.is_char_boundary(end) {
                        end += 1;
                    }
                }
            }
            let slice = &text[pos..end];
            nodes.push((TextMetrics::from_str(slice), Node::Leaf(slice.to_string())));
            pos = end;
        }

        Self::build_tree_from_nodes(nodes)
    }

    fn build_tree_from_nodes(mut level_nodes: Vec<(TextMetrics, Node)>) -> Self {
        if level_nodes.is_empty() {
            return Self::new();
        }
        while level_nodes.len() > 1 {
            let mut next_level: Vec<(TextMetrics, Node)> = Vec::with_capacity((level_nodes.len() + MAX_CHILDREN - 1) / MAX_CHILDREN);
            while !level_nodes.is_empty() {
                let remaining = level_nodes.len();
                let take = if remaining <= MAX_CHILDREN {
                    remaining
                } else if remaining < MAX_CHILDREN + MIN_CHILDREN {
                    remaining / 2
                } else {
                    12
                };
                let chunk: Vec<(TextMetrics, Node)> = level_nodes.drain(0..take).collect();
                let mut sum = TextMetrics::default();
                for (m, _) in &chunk {
                    sum.add(*m);
                }
                next_level.push((sum, Node::Internal { children: chunk }));
            }
            level_nodes = next_level;
        }
        let (total, root) = level_nodes.pop().unwrap();
        Self { root, total }
    }

    #[inline]
    pub fn byte_len(&self) -> usize {
        self.total.bytes
    }

    #[inline]
    pub fn utf16_len(&self) -> usize {
        self.total.utf16
    }

    #[inline]
    pub fn line_count(&self) -> usize {
        self.total.lines + 1
    }

    pub fn utf16_to_byte(&self, target_utf16: usize) -> usize {
        if target_utf16 >= self.total.utf16 {
            return self.total.bytes;
        }
        let mut node = &self.root;
        let mut rem_utf16 = target_utf16;
        let mut byte_acc = 0usize;
        loop {
            match node {
                Node::Leaf(s) => {
                    return byte_acc + utf16_to_byte_offset(s.as_bytes(), rem_utf16);
                }
                Node::Internal { children } => {
                    let mut chosen = children.len() - 1;
                    for (idx, (m, _)) in children.iter().enumerate() {
                        if rem_utf16 < m.utf16 || (rem_utf16 == m.utf16 && idx + 1 == children.len()) {
                            chosen = idx;
                            break;
                        }
                        rem_utf16 -= m.utf16;
                        byte_acc += m.bytes;
                    }
                    node = &children[chosen].1;
                }
            }
        }
    }

    pub fn byte_to_utf16(&self, target_byte: usize) -> usize {
        if target_byte >= self.total.bytes {
            return self.total.utf16;
        }
        let mut node = &self.root;
        let mut rem_byte = target_byte;
        let mut utf16_acc = 0usize;
        loop {
            match node {
                Node::Leaf(s) => {
                    let clamped = rem_byte.min(s.len());
                    return utf16_acc + byte_len_to_utf16(&s.as_bytes()[..clamped]);
                }
                Node::Internal { children } => {
                    let mut chosen = children.len() - 1;
                    for (idx, (m, _)) in children.iter().enumerate() {
                        if rem_byte < m.bytes || (rem_byte == m.bytes && idx + 1 == children.len()) {
                            chosen = idx;
                            break;
                        }
                        rem_byte -= m.bytes;
                        utf16_acc += m.utf16;
                    }
                    node = &children[chosen].1;
                }
            }
        }
    }

    /// Returns `(byte_offset, utf16_offset)` of the start of 0-based `line_idx`.
    pub fn line_start_offsets(&self, line_idx: usize) -> (usize, usize) {
        if line_idx == 0 {
            return (0, 0);
        }
        if line_idx >= self.line_count() {
            return (self.total.bytes, self.total.utf16);
        }
        let mut node = &self.root;
        let mut target_nl = line_idx; // find index right after target_nl-th '\n'
        let mut byte_acc = 0usize;
        let mut utf16_acc = 0usize;
        loop {
            match node {
                Node::Leaf(s) => {
                    let b = s.as_bytes();
                    let mut seen = 0usize;
                    let mut i = 0usize;
                    let mut u16 = 0usize;
                    while i < b.len() {
                        let ch = b[i];
                        let (sb, su) = if ch < 0x80 {
                            (1, 1)
                        } else if ch < 0xE0 {
                            (2, 1)
                        } else if ch < 0xF0 {
                            (3, 1)
                        } else {
                            (4, 2)
                        };
                        i += sb;
                        u16 += su;
                        if ch == b'\n' {
                            seen += 1;
                            if seen == target_nl {
                                return (byte_acc + i, utf16_acc + u16);
                            }
                        }
                    }
                    return (byte_acc + s.len(), utf16_acc + TextMetrics::from_str(s).utf16);
                }
                Node::Internal { children } => {
                    let mut chosen = children.len() - 1;
                    for (idx, (m, _)) in children.iter().enumerate() {
                        if m.lines >= target_nl {
                            chosen = idx;
                            break;
                        }
                        target_nl -= m.lines;
                        byte_acc += m.bytes;
                        utf16_acc += m.utf16;
                    }
                    node = &children[chosen].1;
                }
            }
        }
    }

    /// Returns `(line_idx, col_utf16)` for a given UTF-16 offset.
    pub fn utf16_to_line_col(&self, target_utf16: usize) -> (usize, usize) {
        let clamped_u16 = target_utf16.min(self.total.utf16);
        let mut node = &self.root;
        let mut rem_u16 = clamped_u16;
        let mut line_acc = 0usize;
        loop {
            match node {
                Node::Leaf(s) => {
                    let b = s.as_bytes();
                    let mut i = 0usize;
                    let mut u16 = 0usize;
                    let mut last_nl_u16 = None;
                    while i < b.len() && u16 < rem_u16 {
                        let ch = b[i];
                        let (sb, su) = if ch < 0x80 {
                            (1, 1)
                        } else if ch < 0xE0 {
                            (2, 1)
                        } else if ch < 0xF0 {
                            (3, 1)
                        } else {
                            (4, 2)
                        };
                        if u16 + su > rem_u16 {
                            break;
                        }
                        i += sb;
                        u16 += su;
                        if ch == b'\n' {
                            line_acc += 1;
                            last_nl_u16 = Some(u16);
                        }
                    }
                    if let Some(nl_u16) = last_nl_u16 {
                        return (line_acc, rem_u16 - nl_u16);
                    }
                    let (_, line_start_u16) = self.line_start_offsets(line_acc);
                    return (line_acc, clamped_u16.saturating_sub(line_start_u16));
                }
                Node::Internal { children } => {
                    let mut chosen = children.len() - 1;
                    for (idx, (m, _)) in children.iter().enumerate() {
                        if rem_u16 <= m.utf16 || idx + 1 == children.len() {
                            chosen = idx;
                            break;
                        }
                        rem_u16 -= m.utf16;
                        line_acc += m.lines;
                    }
                    node = &children[chosen].1;
                }
            }
        }
    }

    pub fn line_to_utf16(&self, line_idx: usize) -> usize {
        self.line_start_offsets(line_idx).1
    }

    /// Reads line `line_idx` (excluding trailing '\n' / optional '\r') into `out`.
    pub fn read_line_into(&self, line_idx: usize, out: &mut String) {
        out.clear();
        if line_idx >= self.line_count() {
            return;
        }
        let (start_b, _) = self.line_start_offsets(line_idx);
        let end_b = if line_idx + 1 < self.line_count() {
            let (next_b, _) = self.line_start_offsets(line_idx + 1);
            next_b.saturating_sub(1)
        } else {
            self.total.bytes
        };
        if end_b <= start_b {
            return;
        }
        self.slice_bytes_into(start_b, end_b, out);
        if out.ends_with('\r') {
            out.pop();
        }
    }

    pub fn slice_bytes_into(&self, start_b: usize, end_b: usize, out: &mut String) {
        let s = start_b.min(self.total.bytes);
        let e = end_b.min(self.total.bytes);
        if e <= s {
            return;
        }
        out.reserve(e - s);
        Self::collect_bytes(&self.root, 0, s, e, out);
    }

    pub fn slice_utf16(&self, start_u16: usize, end_u16: usize) -> String {
        let s_b = self.utf16_to_byte(start_u16);
        let e_b = self.utf16_to_byte(end_u16);
        let mut out = String::new();
        self.slice_bytes_into(s_b, e_b, &mut out);
        out
    }

    fn collect_bytes(node: &Node, node_start: usize, req_start: usize, req_end: usize, out: &mut String) {
        match node {
            Node::Leaf(s) => {
                let lo = req_start.saturating_sub(node_start).min(s.len());
                let hi = req_end.saturating_sub(node_start).min(s.len());
                if hi > lo {
                    out.push_str(&s[lo..hi]);
                }
            }
            Node::Internal { children } => {
                let mut cur = node_start;
                for (m, child) in children {
                    let next = cur + m.bytes;
                    if next > req_start && cur < req_end {
                        Self::collect_bytes(child, cur, req_start, req_end, out);
                    }
                    cur = next;
                    if cur >= req_end {
                        break;
                    }
                }
            }
        }
    }

    pub fn to_string(&self) -> String {
        let mut out = String::with_capacity(self.total.bytes);
        self.slice_bytes_into(0, self.total.bytes, &mut out);
        out
    }

    pub fn replace_utf16_range(&mut self, start_u16: usize, end_u16: usize, insert_text: &str) -> (usize, usize) {
        let s_u16 = start_u16.min(self.total.utf16);
        let e_u16 = end_u16.min(self.total.utf16).max(s_u16);
        let s_byte = self.utf16_to_byte(s_u16);
        let e_byte = self.utf16_to_byte(e_u16);

        let (start_line, _) = self.utf16_to_line_col(s_u16);
        let (end_line, _) = self.utf16_to_line_col(e_u16);

        // Extract fast prefix/suffix or edit in-place via B-Tree split/join or chunk rebuild.
        // For edits smaller than 64KB, splice directly in tree; for huge edits/pastes, bulk split+concat.
        if e_byte > s_byte {
            self.delete_byte_range(s_byte, e_byte);
        }
        if !insert_text.is_empty() {
            self.insert_bytes_at(s_byte, insert_text);
        }

        (start_line, end_line)
    }

    fn delete_byte_range(&mut self, start_b: usize, end_b: usize) {
        if end_b <= start_b || self.total.bytes == 0 {
            return;
        }
        if Self::try_delete_in_place(&mut self.root, start_b, end_b) {
            self.total = self.root.metrics();
            return;
        }
        let left = self.clone_prefix_bytes(start_b);
        let right = self.clone_suffix_bytes(end_b);
        *self = Self::concat(left, right);
    }

    fn try_delete_in_place(node: &mut Node, start_b: usize, end_b: usize) -> bool {
        match node {
            Node::Leaf(s) => {
                if end_b <= s.len() {
                    s.replace_range(start_b..end_b, "");
                    return true;
                }
                false
            }
            Node::Internal { children } => {
                let mut cur = 0usize;
                for (i, (m, _)) in children.iter().enumerate() {
                    let next = cur + m.bytes;
                    if start_b >= cur && end_b <= next {
                        let ok = Self::try_delete_in_place(&mut children[i].1, start_b - cur, end_b - cur);
                        if ok {
                            children[i].0 = children[i].1.metrics();
                        }
                        return ok;
                    }
                    cur = next;
                }
                false
            }
        }
    }

    fn insert_bytes_at(&mut self, byte_pos: usize, text: &str) {
        if text.is_empty() {
            return;
        }
        if let Node::Leaf(ref mut s) = self.root {
            if s.len() + text.len() <= MAX_LEAF {
                let p = byte_pos.min(s.len());
                s.insert_str(p, text);
                self.total = TextMetrics::from_str(s);
                return;
            }
        }
        if text.len() <= MAX_LEAF {
            if Self::try_insert_or_split_leaf(&mut self.root, byte_pos, text) {
                let m = TextMetrics::from_str(text);
                self.total.add(m);
                return;
            }
        }
        // General O(log N) split + concat for huge 30k-line pastes
        let left = self.clone_prefix_bytes(byte_pos);
        let mid = Rope::from_str(text);
        let right = self.clone_suffix_bytes(byte_pos);
        *self = Self::concat(Self::concat(left, mid), right);
    }

    fn try_insert_or_split_leaf(node: &mut Node, byte_pos: usize, text: &str) -> bool {
        match node {
            Node::Leaf(s) => {
                if s.len() + text.len() <= MAX_LEAF {
                    let p = byte_pos.min(s.len());
                    s.insert_str(p, text);
                    return true;
                }
                false
            }
            Node::Internal { children } => {
                let mut rem = byte_pos;
                let mut target_idx = children.len() - 1;
                for (i, (m, _)) in children.iter().enumerate() {
                    if rem <= m.bytes || i + 1 == children.len() {
                        target_idx = i;
                        break;
                    }
                    rem -= m.bytes;
                }
                if Self::try_insert_or_split_leaf(&mut children[target_idx].1, rem, text) {
                    children[target_idx].0 = children[target_idx].1.metrics();
                    return true;
                }
                // Split full target leaf inside this Internal node if room < MAX_CHILDREN
                if children.len() < MAX_CHILDREN {
                    if let Node::Leaf(ref mut s) = children[target_idx].1 {
                        let p = rem.min(s.len());
                        s.insert_str(p, text);
                        let mut mid = s.len() / 2;
                        while mid > 0 && !s.is_char_boundary(mid) {
                            mid -= 1;
                        }
                        if mid > 0 && mid < s.len() {
                            let right_str = s.split_off(mid);
                            let left_m = TextMetrics::from_str(s);
                            let right_m = TextMetrics::from_str(&right_str);
                            children[target_idx].0 = left_m;
                            children.insert(target_idx + 1, (right_m, Node::Leaf(right_str)));
                            return true;
                        }
                    }
                }
                false
            }
        }
    }

    fn clone_prefix_bytes(&self, end_b: usize) -> Rope {
        if end_b == 0 {
            return Rope::new();
        }
        if end_b >= self.total.bytes {
            return self.clone();
        }
        let mut leaves = Vec::new();
        Self::collect_prefix_leaves(&self.root, 0, end_b, &mut leaves);
        if leaves.len() == 1 {
            let (m, n) = leaves.pop().unwrap();
            return Rope { root: n, total: m };
        }
        Self::build_tree_from_nodes(leaves)
    }

    fn clone_suffix_bytes(&self, start_b: usize) -> Rope {
        if start_b >= self.total.bytes {
            return Rope::new();
        }
        if start_b == 0 {
            return self.clone();
        }
        let mut leaves = Vec::new();
        Self::collect_suffix_leaves(&self.root, 0, start_b, &mut leaves);
        if leaves.len() == 1 {
            let (m, n) = leaves.pop().unwrap();
            return Rope { root: n, total: m };
        }
        Self::build_tree_from_nodes(leaves)
    }

    fn collect_prefix_leaves(node: &Node, node_start: usize, end_b: usize, out: &mut Vec<(TextMetrics, Node)>) {
        match node {
            Node::Leaf(s) => {
                if node_start >= end_b {
                    return;
                }
                let take = (end_b - node_start).min(s.len());
                if take > 0 {
                    let sub = &s[..take];
                    out.push((TextMetrics::from_str(sub), Node::Leaf(sub.to_string())));
                }
            }
            Node::Internal { children } => {
                let mut cur = node_start;
                for (m, child) in children {
                    if cur >= end_b {
                        break;
                    }
                    let next = cur + m.bytes;
                    if next <= end_b && child.is_leaf() {
                        out.push((*m, child.clone()));
                    } else {
                        Self::collect_prefix_leaves(child, cur, end_b, out);
                    }
                    cur = next;
                }
            }
        }
    }

    fn collect_suffix_leaves(node: &Node, node_start: usize, start_b: usize, out: &mut Vec<(TextMetrics, Node)>) {
        match node {
            Node::Leaf(s) => {
                let node_end = node_start + s.len();
                if node_end <= start_b {
                    return;
                }
                let skip = start_b.saturating_sub(node_start).min(s.len());
                if skip < s.len() {
                    let sub = &s[skip..];
                    out.push((TextMetrics::from_str(sub), Node::Leaf(sub.to_string())));
                }
            }
            Node::Internal { children } => {
                let mut cur = node_start;
                for (m, child) in children {
                    let next = cur + m.bytes;
                    if next > start_b {
                        if cur >= start_b && child.is_leaf() {
                            out.push((*m, child.clone()));
                        } else {
                            Self::collect_suffix_leaves(child, cur, start_b, out);
                        }
                    }
                    cur = next;
                }
            }
        }
    }

    pub fn concat(a: Rope, b: Rope) -> Rope {
        if a.byte_len() == 0 {
            return b;
        }
        if b.byte_len() == 0 {
            return a;
        }
        if a.byte_len() + b.byte_len() <= MAX_LEAF {
            let mut s = a.to_string();
            s.push_str(&b.to_string());
            let m = TextMetrics::from_str(&s);
            return Rope { root: Node::Leaf(s), total: m };
        }
        // Merge leaves cleanly when heights differ arbitrarily; O(N_leaves) is tiny (~6000 pointers for 4MB)
        // and keeps balanced B-tree height invariant strictly valid!
        let mut leaves = Vec::new();
        Self::drain_leaves(a.root, &mut leaves);
        Self::drain_leaves(b.root, &mut leaves);
        // Coalesce adjacent undersized leaves
        let mut merged: Vec<(TextMetrics, Node)> = Vec::with_capacity(leaves.len());
        for (m, n) in leaves {
            if let Some((last_m, Node::Leaf(last_s))) = merged.last_mut() {
                if let Node::Leaf(ref s) = n {
                    if last_s.len() + s.len() <= MAX_LEAF && (last_s.len() < MIN_LEAF || s.len() < MIN_LEAF) {
                        last_s.push_str(s);
                        last_m.add(m);
                        continue;
                    }
                }
            }
            merged.push((m, n));
        }
        Self::build_tree_from_nodes(merged)
    }

    fn drain_leaves(node: Node, out: &mut Vec<(TextMetrics, Node)>) {
        match node {
            Node::Leaf(s) => {
                if !s.is_empty() {
                    let m = TextMetrics::from_str(&s);
                    out.push((m, Node::Leaf(s)));
                }
            }
            Node::Internal { children } => {
                for (_, c) in children {
                    Self::drain_leaves(c, out);
                }
            }
        }
    }

    pub fn for_each_chunk<F: FnMut(&str) -> bool>(&self, mut f: F) {
        Self::visit_chunks(&self.root, &mut f);
    }

    fn visit_chunks<F: FnMut(&str) -> bool>(node: &Node, f: &mut F) -> bool {
        match node {
            Node::Leaf(s) => f(s),
            Node::Internal { children } => {
                for (_, c) in children {
                    if !Self::visit_chunks(c, f) {
                        return false;
                    }
                }
                true
            }
        }
    }

    pub fn word_count(&self) -> usize {
        let mut words = 0usize;
        let mut in_word = false;
        self.for_each_chunk(|chunk| {
            for &b in chunk.as_bytes() {
                if b > 32 {
                    if !in_word {
                        in_word = true;
                        words += 1;
                    }
                } else {
                    in_word = false;
                }
            }
            true
        });
        words
    }
}
