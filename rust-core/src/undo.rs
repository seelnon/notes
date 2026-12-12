// Delta-based Undo / Redo History Engine
// Stores only minimal byte/UTF-16 range replacements instead of 100 full copies of 300k-line documents.

#[derive(Clone, Debug)]
pub struct EditDelta {
    pub pos_utf16: usize,
    pub deleted_text: String,
    pub deleted_utf16: usize,
    pub inserted_text: String,
    pub inserted_utf16: usize,
    pub sel_before_start: usize,
    pub sel_before_end: usize,
    pub sel_after_start: usize,
    pub sel_after_end: usize,
    pub timestamp_ms: f64,
    pub group_sealed: bool,
}

pub struct UndoStack {
    undo: Vec<EditDelta>,
    redo: Vec<EditDelta>,
    max_entries: usize,
}

impl UndoStack {
    pub fn new() -> Self {
        Self {
            undo: Vec::with_capacity(256),
            redo: Vec::with_capacity(64),
            max_entries: 1000,
        }
    }

    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
    }

    pub fn seal_top(&mut self) {
        if let Some(last) = self.undo.last_mut() {
            last.group_sealed = true;
        }
    }

    pub fn record(&mut self, delta: EditDelta) {
        self.redo.clear();

        // Coalesce rapid single-character sequential typing within 400ms
        let can_coalesce_insert = delta.deleted_utf16 == 0
            && delta.inserted_utf16 == 1
            && delta.inserted_text != "\n"
            && delta.inserted_text != " ";

        if can_coalesce_insert {
            if let Some(last) = self.undo.last_mut() {
                if !last.group_sealed
                    && last.deleted_utf16 == 0
                    && delta.timestamp_ms - last.timestamp_ms <= 450.0
                    && delta.pos_utf16 == last.pos_utf16 + last.inserted_utf16
                    && last.inserted_utf16 < 64
                {
                    last.inserted_text.push_str(&delta.inserted_text);
                    last.inserted_utf16 += delta.inserted_utf16;
                    last.sel_after_start = delta.sel_after_start;
                    last.sel_after_end = delta.sel_after_end;
                    last.timestamp_ms = delta.timestamp_ms;
                    return;
                }
            }
        }

        // Coalesce rapid single-character backspace
        let can_coalesce_backspace = delta.inserted_utf16 == 0 && delta.deleted_utf16 == 1;
        if can_coalesce_backspace {
            if let Some(last) = self.undo.last_mut() {
                if !last.group_sealed
                    && last.inserted_utf16 == 0
                    && delta.timestamp_ms - last.timestamp_ms <= 450.0
                    && delta.pos_utf16 + 1 == last.pos_utf16
                    && last.deleted_utf16 < 64
                {
                    let mut combined = delta.deleted_text;
                    combined.push_str(&last.deleted_text);
                    last.deleted_text = combined;
                    last.deleted_utf16 += 1;
                    last.pos_utf16 = delta.pos_utf16;
                    last.sel_after_start = delta.sel_after_start;
                    last.sel_after_end = delta.sel_after_end;
                    last.timestamp_ms = delta.timestamp_ms;
                    return;
                }
            }
        }

        self.undo.push(delta);
        if self.undo.len() > self.max_entries {
            self.undo.remove(0);
        }
    }

    pub fn pop_undo(&mut self) -> Option<EditDelta> {
        let delta = self.undo.pop()?;
        self.redo.push(delta.clone());
        Some(delta)
    }

    pub fn pop_redo(&mut self) -> Option<EditDelta> {
        let delta = self.redo.pop()?;
        self.undo.push(delta.clone());
        Some(delta)
    }
}
