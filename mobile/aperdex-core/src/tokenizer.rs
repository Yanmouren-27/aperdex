use std::collections::HashMap;
use std::fs;
use std::path::Path;

use crate::types::MAX_TEXT_LEN;

/// Pure-Rust BERT WordPiece tokenizer compatible with Chinese-CLIP `tokenizer.json`.
#[derive(Debug, Clone)]
pub struct WordPieceTokenizer {
    vocab: HashMap<String, i64>,
    cls_id: i64,
    sep_id: i64,
    unk_id: i64,
    pad_id: i64,
}

impl WordPieceTokenizer {
    pub fn from_file(path: &Path) -> Result<Self, String> {
        let text = fs::read_to_string(path).map_err(|e| format!("read tokenizer: {e}"))?;
        Self::from_json_str(&text)
    }

    pub fn from_json_str(json_str: &str) -> Result<Self, String> {
        let v: serde_json::Value =
            serde_json::from_str(json_str).map_err(|e| format!("parse tokenizer json: {e}"))?;
        let obj = v
            .get("model")
            .and_then(|m| m.get("vocab"))
            .and_then(|m| m.as_object())
            .ok_or_else(|| "missing model.vocab in tokenizer.json".to_string())?;
        let mut vocab = HashMap::with_capacity(obj.len());
        for (k, val) in obj {
            if let Some(id) = val.as_i64() {
                vocab.insert(k.clone(), id);
            }
        }
        let cls_id = *vocab.get("[CLS]").unwrap_or(&101);
        let sep_id = *vocab.get("[SEP]").unwrap_or(&102);
        let unk_id = *vocab.get("[UNK]").unwrap_or(&100);
        let pad_id = *vocab.get("[PAD]").unwrap_or(&0);
        Ok(Self {
            vocab,
            cls_id,
            sep_id,
            unk_id,
            pad_id,
        })
    }

    pub fn vocab_size(&self) -> usize {
        self.vocab.len()
    }

    /// Encode text into fixed-length `[i64; MAX_TEXT_LEN]` `(input_ids, attention_mask)`.
    pub fn encode(&self, text: &str) -> ([i64; MAX_TEXT_LEN], [i64; MAX_TEXT_LEN]) {
        let mut ids = [self.pad_id; MAX_TEXT_LEN];
        let mut mask = [0i64; MAX_TEXT_LEN];
        let mut pos = 0usize;
        ids[pos] = self.cls_id;
        mask[pos] = 1;
        pos += 1;

        for basic in basic_tokenize(text) {
            if pos >= MAX_TEXT_LEN - 1 {
                break;
            }
            for sub_id in self.wordpiece_ids(&basic) {
                if pos >= MAX_TEXT_LEN - 1 {
                    break;
                }
                ids[pos] = sub_id;
                mask[pos] = 1;
                pos += 1;
            }
        }

        ids[pos] = self.sep_id;
        mask[pos] = 1;
        (ids, mask)
    }

    fn wordpiece_ids(&self, token: &str) -> Vec<i64> {
        if let Some(&id) = self.vocab.get(token) {
            return vec![id];
        }
        let chars: Vec<char> = token.chars().collect();
        if chars.len() > 64 {
            return vec![self.unk_id];
        }
        let mut out = Vec::new();
        let mut start = 0usize;
        while start < chars.len() {
            let mut end = chars.len();
            let mut found = None;
            while start < end {
                let mut piece: String = chars[start..end].iter().collect();
                if start > 0 {
                    piece = format!("##{piece}");
                }
                if let Some(&id) = self.vocab.get(&piece) {
                    found = Some(id);
                    break;
                }
                end -= 1;
            }
            match found {
                Some(id) => {
                    out.push(id);
                    start = end;
                }
                None => return vec![self.unk_id],
            }
        }
        out
    }
}

fn is_cjk(c: char) -> bool {
    let cp = c as u32;
    (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x20000..=0x2A6DF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x3040..=0x30FF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
}

fn is_punct(c: char) -> bool {
    let cp = c as u32;
    (33..=47).contains(&cp)
        || (58..=64).contains(&cp)
        || (91..=96).contains(&cp)
        || (123..=126).contains(&cp)
        || matches!(
            c,
            '，' | '。' | '！' | '？' | '、' | '；' | '：' | '（' | '）' | '【' | '】' | '《' | '》'
        )
}

fn basic_tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in text.to_lowercase().chars() {
        if ch.is_whitespace() || ch.is_control() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
        } else if is_cjk(ch) || is_punct(ch) {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            tokens.push(ch.to_string());
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}
