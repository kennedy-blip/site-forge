//! SITE-FORGE offline reference auditor (Rust).
//!
//! This crate is a byte-for-byte parity mirror of
//! `src/services/SiteIntegrityMirror.js` and `backend/go/audit.go`.
//! It intentionally has **zero external dependencies** (std only, including a
//! small JSON reader) so CI can build and test it without a crate registry.
//!
//! Parity constraints:
//!   - ASCII byte ordering only (never locale-sensitive sorting).
//!   - No timestamps, randomness, platform path functions or floating point
//!     arithmetic in any finding.
//!   - Findings sorted by (rule_id, subject_id, related_id, message).

use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------------------
// Minimal JSON value / parser / serializer (std only)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    Array(Vec<Json>),
    Object(BTreeMap<String, Json>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Object(map) => map.get(key),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    pub fn as_array(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Array(a) => Some(a),
            _ => None,
        }
    }
    pub fn as_object(&self) -> Option<&BTreeMap<String, Json>> {
        match self {
            Json::Object(o) => Some(o),
            _ => None,
        }
    }
    pub fn is_object(&self) -> bool {
        matches!(self, Json::Object(_))
    }
}

/// Read a JSON string value from an object field; non-strings and missing
/// fields become the empty string (mirrors `asString` in the JS mirror).
pub fn field_str<'a>(value: &'a Json, key: &str) -> &'a str {
    value.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

/// Read an array field; non-arrays and missing fields become empty lists.
pub fn field_array<'a>(value: &'a Json, key: &str) -> &'a [Json] {
    match value.get(key).and_then(|v| v.as_array()) {
        Some(arr) => arr.as_slice(),
        None => &[],
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(text: &'a str) -> Self {
        Parser {
            bytes: text.as_bytes(),
            pos: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<Json, String> {
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(),
            Some(b'[') => self.parse_array(),
            Some(b'"') => Ok(Json::Str(self.parse_string()?)),
            Some(b't') => {
                self.expect_literal("true")?;
                Ok(Json::Bool(true))
            }
            Some(b'f') => {
                self.expect_literal("false")?;
                Ok(Json::Bool(false))
            }
            Some(b'n') => {
                self.expect_literal("null")?;
                Ok(Json::Null)
            }
            Some(_) => self.parse_number(),
            None => Err("unexpected end of JSON input".to_string()),
        }
    }

    fn expect_literal(&mut self, literal: &str) -> Result<(), String> {
        let end = self.pos + literal.len();
        if end <= self.bytes.len() && &self.bytes[self.pos..end] == literal.as_bytes() {
            self.pos = end;
            Ok(())
        } else {
            Err(format!("invalid JSON literal at byte {}", self.pos))
        }
    }

    fn parse_number(&mut self) -> Result<Json, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(c) = self.peek() {
            match c {
                b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-' => self.pos += 1,
                _ => break,
            }
        }
        let slice = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid UTF-8 in number".to_string())?;
        slice
            .parse::<f64>()
            .map(Json::Number)
            .map_err(|_| format!("invalid JSON number '{}' at byte {}", slice, start))
    }

    fn parse_hex4(&mut self) -> Result<u32, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("truncated \\u escape".to_string());
        }
        let mut value: u32 = 0;
        for _ in 0..4 {
            let c = self.bytes[self.pos];
            self.pos += 1;
            let digit = match c {
                b'0'..=b'9' => (c - b'0') as u32,
                b'a'..=b'f' => (c - b'a' + 10) as u32,
                b'A'..=b'F' => (c - b'A' + 10) as u32,
                _ => return Err("invalid hex digit in \\u escape".to_string()),
            };
            value = value * 16 + digit;
        }
        Ok(value)
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err("expected string".to_string());
        }
        self.pos += 1;
        let mut out = String::new();
        loop {
            let c = self
                .peek()
                .ok_or_else(|| "unterminated JSON string".to_string())?;
            self.pos += 1;
            match c {
                b'"' => return Ok(out),
                b'\\' => {
                    let esc = self
                        .peek()
                        .ok_or_else(|| "unterminated escape".to_string())?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let first = self.parse_hex4()?;
                            if (0xD800..=0xDBFF).contains(&first) {
                                // high surrogate: expect a following \uXXXX low surrogate
                                if self.peek() == Some(b'\\') {
                                    self.pos += 1;
                                    if self.peek() == Some(b'u') {
                                        self.pos += 1;
                                        let second = self.parse_hex4()?;
                                        if (0xDC00..=0xDFFF).contains(&second) {
                                            let combined = 0x10000
                                                + ((first - 0xD800) << 10)
                                                + (second - 0xDC00);
                                            out.push(
                                                char::from_u32(combined)
                                                    .ok_or_else(|| "invalid surrogate pair".to_string())?,
                                            );
                                        } else {
                                            return Err("invalid low surrogate".to_string());
                                        }
                                    } else {
                                        return Err("invalid escape after surrogate".to_string());
                                    }
                                } else {
                                    return Err("unpaired high surrogate".to_string());
                                }
                            } else {
                                out.push(
                                    char::from_u32(first)
                                        .ok_or_else(|| "invalid \\u codepoint".to_string())?,
                                );
                            }
                        }
                        _ => return Err(format!("invalid escape \\{}", esc as char)),
                    }
                }
                _ => {
                    // Copy raw UTF-8 bytes for this code point.
                    let start = self.pos - 1;
                    let len = utf8_len(c);
                    if len == 0 || start + len > self.bytes.len() {
                        return Err("invalid UTF-8 in JSON string".to_string());
                    }
                    self.pos = start + len;
                    let s = std::str::from_utf8(&self.bytes[start..start + len])
                        .map_err(|_| "invalid UTF-8 in JSON string".to_string())?;
                    out.push_str(s);
                }
            }
        }
    }

    fn parse_array(&mut self) -> Result<Json, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Json::Array(items));
        }
        loop {
            let value = self.parse_value()?;
            items.push(value);
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Json::Array(items));
                }
                _ => return Err(format!("expected ',' or ']' at byte {}", self.pos)),
            }
        }
    }

    fn parse_object(&mut self) -> Result<Json, String> {
        self.pos += 1; // '{'
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Json::Object(map));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("expected ':' at byte {}", self.pos));
            }
            self.pos += 1;
            let value = self.parse_value()?;
            map.insert(key, value);
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Json::Object(map));
                }
                _ => return Err(format!("expected ',' or '}}' at byte {}", self.pos)),
            }
        }
    }
}

fn utf8_len(first: u8) -> usize {
    if first < 0x80 {
        1
    } else if first >> 5 == 0b110 {
        2
    } else if first >> 4 == 0b1110 {
        3
    } else if first >> 3 == 0b11110 {
        4
    } else {
        0
    }
}

pub fn parse_json(text: &str) -> Result<Json, String> {
    let mut parser = Parser::new(text);
    let value = parser.parse_value()?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(format!("trailing JSON content at byte {}", parser.pos));
    }
    Ok(value)
}

/// Serialize a JSON string with the same escaping rules as `JSON.stringify`.
pub fn json_quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// ---------------------------------------------------------------------------
// Parity rules
// ---------------------------------------------------------------------------

pub const PARITY_RULES: [&str; 16] = [
    "MISSING_HOME_PAGE",
    "INVALID_PAGE_SLUG",
    "DANGLING_PAGE_PARENT",
    "DUPLICATE_SIBLING_SLUG",
    "PAGE_PARENT_CYCLE",
    "DANGLING_COMPONENT_REF",
    "COMPONENT_CYCLE",
    "DANGLING_COLLECTION_REF",
    "INVALID_COLLECTION_SLUG",
    "DUPLICATE_COLLECTION_SLUG",
    "INVALID_ENTRY_SLUG",
    "DUPLICATE_ENTRY_SLUG",
    "UNKNOWN_CMS_FIELD",
    "MISSING_REQUIRED_CMS_FIELD",
    "INVALID_CMS_FIELD_TYPE",
    "MISSING_IMAGE_ASSET",
];

pub const CMS_FIELD_TYPES: [&str; 7] = [
    "text", "richText", "number", "boolean", "date", "url", "image",
];

const SAFE_URL_SCHEMES: [&str; 4] = ["https", "http", "mailto", "tel"];

const RICHTEXT_NODE_TYPES: [&str; 3] = ["paragraph", "heading", "list-item"];

// Messages — must match the JS mirror and Go implementation exactly.
const M_HOME_MISSING: &str = "Site home page is missing.";
const M_INVALID_PAGE_SLUG: &str = "Page slug is not a valid lowercase ASCII path segment.";
const M_PARENT_NULL: &str = "Non-home static page has no parent page.";
const M_PARENT_MISSING: &str = "Page parent does not exist.";
const M_DUP_SIBLING: &str = "Sibling pages share the same slug.";
const M_PARENT_CYCLE: &str = "Page parent chain contains a cycle.";
const M_DANGLING_COMP_PAGE: &str = "Page references a component that does not exist.";
const M_DANGLING_COMP_COMP: &str = "Component references a component that does not exist.";
const M_COMP_CYCLE: &str = "Component dependency cycle detected.";
const M_DANGLING_COLL: &str = "Page references a collection that does not exist.";
const M_INVALID_COLL_SLUG: &str = "Collection slug is not a valid lowercase ASCII path segment.";
const M_DUP_COLL_SLUG: &str = "Collections share the same slug.";
const M_INVALID_ENTRY_SLUG: &str = "Entry slug is not a valid lowercase ASCII path segment.";
const M_DUP_ENTRY_SLUG: &str = "Entries in the same collection share the same slug.";
const M_UNKNOWN_FIELD: &str = "Entry sets a field that is not defined in the collection.";
const M_MISSING_REQUIRED: &str = "Required collection field is missing.";
const M_INVALID_FIELD_DEF_TYPE: &str = "Collection field uses an unsupported type.";
const M_INVALID_FIELD_VALUE_TYPE: &str = "Entry value does not match the field type.";
const M_MISSING_IMAGE: &str = "Image field references an asset that does not exist.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub rule_id: String,
    pub subject_id: String,
    pub related_id: String,
    pub severity: String,
    pub message: String,
}

impl Finding {
    fn new(rule_id: &str, subject_id: &str, related_id: &str, message: &str) -> Self {
        Finding {
            rule_id: rule_id.to_string(),
            subject_id: subject_id.to_string(),
            related_id: related_id.to_string(),
            severity: "ERROR".to_string(),
            message: message.to_string(),
        }
    }
}

/// Breakpoint resolution result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Breakpoint {
    Mobile,
    Tablet,
    Desktop,
}

impl Breakpoint {
    pub fn as_str(&self) -> &'static str {
        match self {
            Breakpoint::Mobile => "mobile",
            Breakpoint::Tablet => "tablet",
            Breakpoint::Desktop => "desktop",
        }
    }
}

fn is_non_negative_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0 && value >= 0.0
}

/// Mirrors `resolveBreakpoint(widthPx, mobileMaxPx, tabletMaxPx)`.
/// Returns `Ok(Breakpoint)` or `Err("INVALID_WIDTH" | "INVALID_BOUNDS")`.
pub fn resolve_breakpoint(
    width_px: f64,
    mobile_max_px: f64,
    tablet_max_px: f64,
) -> Result<Breakpoint, &'static str> {
    if !is_non_negative_integer(width_px) {
        return Err("INVALID_WIDTH");
    }
    if !is_non_negative_integer(mobile_max_px)
        || !is_non_negative_integer(tablet_max_px)
        || mobile_max_px >= tablet_max_px
    {
        return Err("INVALID_BOUNDS");
    }
    if width_px <= mobile_max_px {
        Ok(Breakpoint::Mobile)
    } else if width_px <= tablet_max_px {
        Ok(Breakpoint::Tablet)
    } else {
        Ok(Breakpoint::Desktop)
    }
}

/// Mirrors `isValidSlug(slug)`.
pub fn is_valid_slug(slug: &str) -> bool {
    if slug.is_empty() {
        return false;
    }
    let mut prev_hyphen = true; // leading hyphen invalid
    for &b in slug.as_bytes() {
        if b.is_ascii_lowercase() || b.is_ascii_digit() {
            prev_hyphen = false;
        } else if b == b'-' {
            if prev_hyphen {
                return false;
            }
            prev_hyphen = true;
        } else {
            return false;
        }
    }
    !prev_hyphen
}

fn is_js_space(ch: char) -> bool {
    matches!(
        ch,
        ' ' | '\t'
            | '\n'
            | '\r'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// Mirrors `isSafeUrl(value)`.
pub fn is_safe_url(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    for ch in value.chars() {
        let code = ch as u32;
        if code < 0x20 || code == 0x7f {
            return false;
        }
    }
    if value.chars().next().map(is_js_space).unwrap_or(false)
        || value.chars().last().map(is_js_space).unwrap_or(false)
    {
        return false;
    }
    if value.chars().any(is_js_space) {
        return false;
    }
    // Defense in depth: reject markup/quote characters (see JS mirror).
    if value
        .chars()
        .any(|c| matches!(c, '"' | '\'' | '<' | '>' | '`' | '\\'))
    {
        return false;
    }
    if let Some(rest) = value.strip_prefix('#') {
        return !rest.is_empty();
    }
    if value.starts_with("//") {
        return false;
    }
    if value.starts_with('/') {
        return true;
    }
    // scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":" non-empty rest
    let bytes = value.as_bytes();
    if !(bytes[0] as char).is_ascii_alphabetic() {
        return false;
    }
    let mut idx = 1;
    while idx < bytes.len() {
        let b = bytes[idx];
        if b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.' {
            idx += 1;
        } else {
            break;
        }
    }
    if idx >= bytes.len() || bytes[idx] != b':' {
        return false;
    }
    let scheme = value[..idx].to_ascii_lowercase();
    if !SAFE_URL_SCHEMES.contains(&scheme.as_str()) {
        return false;
    }
    value.len() > idx + 1
}

/// Mirrors `isValidIsoDate(value)` — YYYY-MM-DD with real calendar bounds.
pub fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        if i == 4 || i == 7 {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_digit() {
            return false;
        }
    }
    let year = value[0..4].parse::<u32>().unwrap_or(0);
    let month = value[5..7].parse::<u32>().unwrap_or(0);
    let day = value[8..10].parse::<u32>().unwrap_or(0);
    if !(1..=12).contains(&month) {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let max = days[(month - 1) as usize];
    day >= 1 && day <= max
}

fn is_rich_text_value(value: &Json) -> bool {
    match value {
        Json::Str(_) => true,
        Json::Array(items) => {
            for item in items {
                let obj = match item.as_object() {
                    Some(o) => o,
                    None => return false,
                };
                match obj.get("text") {
                    Some(Json::Str(_)) => {}
                    _ => return false,
                }
                if let Some(t) = obj.get("type") {
                    match t {
                        Json::Null => {}
                        Json::Str(s) => {
                            if !RICHTEXT_NODE_TYPES.contains(&s.as_str()) {
                                return false;
                            }
                        }
                        _ => return false,
                    }
                }
            }
            true
        }
        _ => false,
    }
}

fn is_known_field_type(t: &str) -> bool {
    CMS_FIELD_TYPES.contains(&t)
}

fn object_items<'a>(value: &'a Json, key: &str) -> Vec<&'a Json> {
    field_array(value, key)
        .iter()
        .filter(|v| v.is_object())
        .collect()
}

fn string_list(value: &Json, key: &str) -> Vec<String> {
    field_array(value, key)
        .iter()
        .filter_map(|v| v.as_str().map(|s| s.to_string()))
        .collect()
}

fn push_duplicate_groups(findings: &mut Vec<Finding>, groups: &BTreeMap<String, Vec<String>>, rule: &str, message: &str) {
    for ids in groups.values() {
        if ids.len() < 2 {
            continue;
        }
        let mut sorted = ids.clone();
        sorted.sort();
        let first = sorted[0].clone();
        for id in sorted.iter().skip(1) {
            findings.push(Finding::new(rule, id, &first, message));
        }
    }
}

/// Mirrors `auditSiteProjection(projection)`.
pub fn audit_site_projection(projection: &Json) -> Vec<Finding> {
    let empty = Json::Object(BTreeMap::new());
    let proj = if projection.is_object() { projection } else { &empty };

    let mut findings: Vec<Finding> = Vec::new();

    let home_page_id = field_str(proj, "homePageId").to_string();
    let asset_ids: BTreeSet<String> = string_list(proj, "assetIds").into_iter().collect();

    let pages = object_items(proj, "pages");
    let components = object_items(proj, "components");
    let collections = object_items(proj, "collections");

    let mut page_by_id: BTreeMap<String, &Json> = BTreeMap::new();
    for page in &pages {
        let id = field_str(page, "id");
        if !id.is_empty() {
            page_by_id.insert(id.to_string(), page);
        }
    }
    let mut component_ids: BTreeSet<String> = BTreeSet::new();
    for comp in &components {
        let id = field_str(comp, "id");
        if !id.is_empty() {
            component_ids.insert(id.to_string());
        }
    }
    let mut collection_ids: BTreeSet<String> = BTreeSet::new();
    for coll in &collections {
        let id = field_str(coll, "id");
        if !id.is_empty() {
            collection_ids.insert(id.to_string());
        }
    }

    // ------------------------------------------------------------- pages
    if home_page_id.is_empty() || !page_by_id.contains_key(&home_page_id) {
        findings.push(Finding::new(
            "MISSING_HOME_PAGE",
            &home_page_id,
            "",
            M_HOME_MISSING,
        ));
    }

    for page in &pages {
        let id = field_str(page, "id");
        let kind = match page.get("kind") {
            Some(Json::Str(s)) => s.as_str(),
            _ => "static",
        };
        if kind != "static" {
            continue;
        }
        let slug = match page.get("slug") {
            Some(Json::Str(s)) => s.as_str(),
            _ => "",
        };
        // parent is Option<&Json>; missing or null => None
        let parent: Option<&Json> = match page.get("parentPageId") {
            None | Some(Json::Null) => None,
            Some(v) => Some(v),
        };
        if id == home_page_id {
            if !slug.is_empty() {
                findings.push(Finding::new("INVALID_PAGE_SLUG", id, "", M_INVALID_PAGE_SLUG));
            }
            if let Some(parent_value) = parent {
                let parent_id = json_id_string(parent_value);
                if !page_by_id.contains_key(&parent_id) {
                    findings.push(Finding::new(
                        "DANGLING_PAGE_PARENT",
                        id,
                        &parent_id,
                        M_PARENT_MISSING,
                    ));
                }
            }
        } else {
            if !is_valid_slug(slug) {
                findings.push(Finding::new("INVALID_PAGE_SLUG", id, "", M_INVALID_PAGE_SLUG));
            }
            match parent {
                None => {
                    findings.push(Finding::new("DANGLING_PAGE_PARENT", id, "", M_PARENT_NULL));
                }
                Some(parent_value) => {
                    let parent_id = json_id_string(parent_value);
                    if !page_by_id.contains_key(&parent_id) {
                        findings.push(Finding::new(
                            "DANGLING_PAGE_PARENT",
                            id,
                            &parent_id,
                            M_PARENT_MISSING,
                        ));
                    }
                }
            }
        }
    }

    // -------------------------------------- duplicate sibling page slugs
    {
        let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for page in &pages {
            let id = field_str(page, "id");
            let kind = match page.get("kind") {
                Some(Json::Str(s)) => s.as_str(),
                _ => "static",
            };
            if kind != "static" || id == home_page_id {
                continue;
            }
            let slug = match page.get("slug") {
                Some(Json::Str(s)) => s.as_str(),
                _ => "",
            };
            if slug.is_empty() {
                continue;
            }
            let parent_key = match page.get("parentPageId") {
                Some(Json::Str(s)) if !s.is_empty() => s.as_str(),
                _ => "",
            };
            let key = format!("{}\u{0}{}", parent_key, slug);
            groups.entry(key).or_default().push(id.to_string());
        }
        push_duplicate_groups(&mut findings, &groups, "DUPLICATE_SIBLING_SLUG", M_DUP_SIBLING);
    }

    // ------------------------------------------------ page parent cycles
    {
        let mut ids: BTreeSet<String> = BTreeSet::new();
        for page in &pages {
            let id = field_str(page, "id");
            if !id.is_empty() {
                ids.insert(id.to_string());
            }
        }
        let mut state: BTreeMap<String, u8> = BTreeMap::new();
        for id in &ids {
            if state.get(id).copied().unwrap_or(0) == 0 {
                visit_page(id, &page_by_id, &mut state, &mut findings);
            }
        }
    }

    // ------------------------------------------------ component references
    for page in &pages {
        let id = field_str(page, "id");
        for r in string_list(page, "componentRefs") {
            if !component_ids.contains(&r) {
                findings.push(Finding::new(
                    "DANGLING_COMPONENT_REF",
                    id,
                    &r,
                    M_DANGLING_COMP_PAGE,
                ));
            }
        }
    }
    for comp in &components {
        let id = field_str(comp, "id");
        for r in string_list(comp, "componentRefs") {
            if !component_ids.contains(&r) {
                findings.push(Finding::new(
                    "DANGLING_COMPONENT_REF",
                    id,
                    &r,
                    M_DANGLING_COMP_COMP,
                ));
            }
        }
    }

    // ---------------------------------------------------- component cycles
    {
        let mut neighbors: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for comp in &components {
            let id = field_str(comp, "id");
            let mut refs: BTreeSet<String> = BTreeSet::new();
            for r in string_list(comp, "componentRefs") {
                if component_ids.contains(&r) {
                    refs.insert(r);
                }
            }
            neighbors.insert(id.to_string(), refs.into_iter().collect());
        }
        let mut state: BTreeMap<String, u8> = BTreeMap::new();
        for id in &component_ids {
            if state.get(id).copied().unwrap_or(0) == 0 {
                visit_component(id, &neighbors, &mut state, &mut findings);
            }
        }
    }

    // ----------------------------------------------- collection references
    for page in &pages {
        let id = field_str(page, "id");
        for r in string_list(page, "collectionRefs") {
            if !collection_ids.contains(&r) {
                findings.push(Finding::new(
                    "DANGLING_COLLECTION_REF",
                    id,
                    &r,
                    M_DANGLING_COLL,
                ));
            }
        }
    }

    // ------------------------------------------------------- collections
    for coll in &collections {
        let coll_id = field_str(coll, "id");
        let coll_slug = match coll.get("slug") {
            Some(Json::Str(s)) => s.as_str(),
            _ => "",
        };
        if !is_valid_slug(coll_slug) {
            findings.push(Finding::new(
                "INVALID_COLLECTION_SLUG",
                coll_id,
                "",
                M_INVALID_COLL_SLUG,
            ));
        }

        let fields = object_items(coll, "fields");
        let mut field_by_id: BTreeMap<String, &Json> = BTreeMap::new();
        for field in &fields {
            let fid = field_str(field, "id");
            if !fid.is_empty() {
                field_by_id.entry(fid.to_string()).or_insert(field);
            }
        }
        for field in &fields {
            let fid = field_str(field, "id");
            let ftype = match field.get("type") {
                Some(Json::Str(s)) => s.as_str(),
                _ => "",
            };
            if !is_known_field_type(ftype) {
                findings.push(Finding::new(
                    "INVALID_CMS_FIELD_TYPE",
                    coll_id,
                    fid,
                    M_INVALID_FIELD_DEF_TYPE,
                ));
            }
        }

        let entries = object_items(coll, "entries");

        for entry in &entries {
            let entry_id = field_str(entry, "id");
            let entry_slug = match entry.get("slug") {
                Some(Json::Str(s)) => s.as_str(),
                _ => "",
            };
            if !is_valid_slug(entry_slug) {
                findings.push(Finding::new(
                    "INVALID_ENTRY_SLUG",
                    entry_id,
                    coll_id,
                    M_INVALID_ENTRY_SLUG,
                ));
            }
        }

        {
            let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
            for entry in &entries {
                let entry_id = field_str(entry, "id");
                let entry_slug = match entry.get("slug") {
                    Some(Json::Str(s)) => s.as_str(),
                    _ => "",
                };
                if entry_slug.is_empty() {
                    continue;
                }
                groups
                    .entry(entry_slug.to_string())
                    .or_default()
                    .push(entry_id.to_string());
            }
            push_duplicate_groups(&mut findings, &groups, "DUPLICATE_ENTRY_SLUG", M_DUP_ENTRY_SLUG);
        }

        for entry in &entries {
            let entry_id = field_str(entry, "id");
            let empty_values = BTreeMap::new();
            let values: &BTreeMap<String, Json> = entry
                .get("values")
                .and_then(|v| v.as_object())
                .unwrap_or(&empty_values);

            for key in values.keys() {
                if !field_by_id.contains_key(key) {
                    findings.push(Finding::new(
                        "UNKNOWN_CMS_FIELD",
                        entry_id,
                        key,
                        M_UNKNOWN_FIELD,
                    ));
                }
            }

            for field in &fields {
                let fid = field_str(field, "id");
                let ftype = match field.get("type") {
                    Some(Json::Str(s)) => s.as_str(),
                    _ => "",
                };
                if !is_known_field_type(ftype) {
                    continue;
                }
                let required = matches!(field.get("required"), Some(Json::Bool(true)));
                let value_opt: Option<&Json> = match values.get(fid) {
                    None | Some(Json::Null) => None,
                    Some(v) => Some(v),
                };
                let value = match value_opt {
                    None => {
                        if required {
                            findings.push(Finding::new(
                                "MISSING_REQUIRED_CMS_FIELD",
                                entry_id,
                                fid,
                                M_MISSING_REQUIRED,
                            ));
                        }
                        continue;
                    }
                    Some(v) => v,
                };
                if let Json::Str(s) = value {
                    if s.is_empty() {
                        if required {
                            findings.push(Finding::new(
                                "MISSING_REQUIRED_CMS_FIELD",
                                entry_id,
                                fid,
                                M_MISSING_REQUIRED,
                            ));
                        }
                        continue;
                    }
                }
                let mut ok = true;
                match ftype {
                    "text" => {
                        ok = matches!(value, Json::Str(_));
                    }
                    "richText" => {
                        ok = is_rich_text_value(value);
                    }
                    "number" => {
                        ok = matches!(value, Json::Number(_));
                    }
                    "boolean" => {
                        ok = matches!(value, Json::Bool(_));
                    }
                    "date" => {
                        ok = match value {
                            Json::Str(s) => is_valid_iso_date(s),
                            _ => false,
                        };
                    }
                    "url" => {
                        ok = match value {
                            Json::Str(s) => is_safe_url(s),
                            _ => false,
                        };
                    }
                    "image" => match value {
                        Json::Str(s) => {
                            if !asset_ids.contains(s) {
                                findings.push(Finding::new(
                                    "MISSING_IMAGE_ASSET",
                                    entry_id,
                                    s,
                                    M_MISSING_IMAGE,
                                ));
                            }
                        }
                        _ => {
                            ok = false;
                        }
                    },
                    _ => {}
                }
                if !ok {
                    findings.push(Finding::new(
                        "INVALID_CMS_FIELD_TYPE",
                        entry_id,
                        fid,
                        M_INVALID_FIELD_VALUE_TYPE,
                    ));
                }
            }
        }
    }

    // --------------------------------------- duplicate collection slugs
    {
        let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for coll in &collections {
            let coll_id = field_str(coll, "id");
            let coll_slug = match coll.get("slug") {
                Some(Json::Str(s)) => s.as_str(),
                _ => "",
            };
            if coll_slug.is_empty() {
                continue;
            }
            groups
                .entry(coll_slug.to_string())
                .or_default()
                .push(coll_id.to_string());
        }
        push_duplicate_groups(
            &mut findings,
            &groups,
            "DUPLICATE_COLLECTION_SLUG",
            M_DUP_COLL_SLUG,
        );
    }

    findings.sort_by(|a, b| {
        a.rule_id
            .cmp(&b.rule_id)
            .then(a.subject_id.cmp(&b.subject_id))
            .then(a.related_id.cmp(&b.related_id))
            .then(a.message.cmp(&b.message))
    });
    findings
}

/// Convert a `parentPageId` JSON value into its lookup string.
/// Strings are used verbatim; integral numbers use their decimal form;
/// everything else becomes the empty string.
fn json_id_string(value: &Json) -> String {
    match value {
        Json::Str(s) => s.clone(),
        Json::Number(n) if n.is_finite() && n.fract() == 0.0 && *n >= 0.0 && *n <= 9_007_199_254_740_991.0 => {
            format!("{}", *n as i64)
        }
        _ => String::new(),
    }
}

fn visit_page(
    id: &str,
    page_by_id: &BTreeMap<String, &Json>,
    state: &mut BTreeMap<String, u8>,
    findings: &mut Vec<Finding>,
) {
    state.insert(id.to_string(), 1);
    let mut parent: Option<String> = None;
    if let Some(page) = page_by_id.get(id) {
        if let Some(parent_value) = page.get("parentPageId") {
            if !matches!(parent_value, Json::Null) {
                let parent_id = json_id_string(parent_value);
                if page_by_id.contains_key(&parent_id) {
                    parent = Some(parent_id);
                }
            }
        }
    }
    if let Some(parent_id) = parent {
        let st = state.get(&parent_id).copied().unwrap_or(0);
        if st == 0 {
            visit_page(&parent_id, page_by_id, state, findings);
        } else if st == 1 {
            findings.push(Finding::new(
                "PAGE_PARENT_CYCLE",
                id,
                &parent_id,
                M_PARENT_CYCLE,
            ));
        }
    }
    state.insert(id.to_string(), 2);
}

fn visit_component(
    id: &str,
    neighbors: &BTreeMap<String, Vec<String>>,
    state: &mut BTreeMap<String, u8>,
    findings: &mut Vec<Finding>,
) {
    state.insert(id.to_string(), 1);
    if let Some(next) = neighbors.get(id) {
        for neighbor in next {
            let st = state.get(neighbor).copied().unwrap_or(0);
            if st == 0 {
                visit_component(neighbor, neighbors, state, findings);
            } else if st == 1 {
                findings.push(Finding::new("COMPONENT_CYCLE", id, neighbor, M_COMP_CYCLE));
            }
        }
    }
    state.insert(id.to_string(), 2);
}

/// Serialize findings as a compact JSON array with fixed key order.
pub fn findings_to_json(findings: &[Finding]) -> String {
    let mut out = String::from("[");
    for (i, f) in findings.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"rule_id\":");
        out.push_str(&json_quote(&f.rule_id));
        out.push_str(",\"subject_id\":");
        out.push_str(&json_quote(&f.subject_id));
        out.push_str(",\"related_id\":");
        out.push_str(&json_quote(&f.related_id));
        out.push_str(",\"severity\":");
        out.push_str(&json_quote(&f.severity));
        out.push_str(",\"message\":");
        out.push_str(&json_quote(&f.message));
        out.push('}');
    }
    out.push(']');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> Json {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../golden_vectors.json");
        let text = std::fs::read_to_string(path).expect("golden vectors readable");
        parse_json(&text).expect("golden vectors parse")
    }

    #[test]
    fn breakpoint_resolution_matches_golden() {
        let g = golden();
        let bp = g.get("breakpoints").expect("breakpoints");
        let bounds = bp.get("bounds").expect("bounds");
        let mobile_max = match bounds.get("mobileMaxPx") {
            Some(Json::Number(n)) => *n,
            _ => panic!("mobileMaxPx"),
        };
        let tablet_max = match bounds.get("tabletMaxPx") {
            Some(Json::Number(n)) => *n,
            _ => panic!("tabletMaxPx"),
        };
        let expect = bp.get("expect").expect("expect map");
        for group in ["cases", "invalidBoundCases"] {
            for case in bp.get(group).and_then(|v| v.as_array()).expect("cases") {
                let id = field_str(case, "id");
                let width = num(case, "widthPx");
                let mm = case
                    .get("mobileMaxPx")
                    .map(|v| match v {
                        Json::Number(n) => *n,
                        _ => 0.0,
                    })
                    .unwrap_or(mobile_max);
                let tm = case
                    .get("tabletMaxPx")
                    .map(|v| match v {
                        Json::Number(n) => *n,
                        _ => 0.0,
                    })
                    .unwrap_or(tablet_max);
                let expected = expect.get(id).expect("expectation for case");
                match resolve_breakpoint(width, mm, tm) {
                    Ok(bp_value) => {
                        assert_eq!(
                            field_bool(expected, "ok"),
                            true,
                            "case {} should succeed",
                            id
                        );
                        assert_eq!(field_str(expected, "breakpoint"), bp_value.as_str());
                    }
                    Err(code) => {
                        assert_eq!(
                            field_bool(expected, "ok"),
                            false,
                            "case {} should fail",
                            id
                        );
                        assert_eq!(field_str(expected, "error"), code);
                    }
                }
            }
        }
    }

    #[test]
    fn slug_and_url_rules_match_golden() {
        let g = golden();
        for case in g.get("slugs").and_then(|v| v.as_array()).expect("slugs") {
            assert_eq!(
                is_valid_slug(field_str(case, "slug")),
                field_bool(case, "expect"),
                "slug {:?}",
                field_str(case, "slug")
            );
        }
        for case in g.get("urls").and_then(|v| v.as_array()).expect("urls") {
            assert_eq!(
                is_safe_url(field_str(case, "url")),
                field_bool(case, "expect"),
                "url {:?}",
                field_str(case, "url")
            );
        }
    }

    #[test]
    fn site_audits_match_golden() {
        let g = golden();
        let sites = g.get("sites").and_then(|v| v.as_array()).expect("sites");
        for site in sites {
            let id = field_str(site, "id");
            let projection = site.get("projection").expect("projection");
            let got = findings_to_json(&audit_site_projection(projection));
            let expected = findings_to_json(&expect_findings(site));
            assert_eq!(got, expected, "site {}", id);
        }
    }

    fn num(value: &Json, key: &str) -> f64 {
        match value.get(key) {
            Some(Json::Number(n)) => *n,
            _ => panic!("missing number {}", key),
        }
    }

    fn field_bool(value: &Json, key: &str) -> bool {
        matches!(value.get(key), Some(Json::Bool(true)))
    }

    fn expect_findings(site: &Json) -> Vec<Finding> {
        let mut out = Vec::new();
        for f in field_array(site, "expect") {
            out.push(Finding {
                rule_id: field_str(f, "rule_id").to_string(),
                subject_id: field_str(f, "subject_id").to_string(),
                related_id: field_str(f, "related_id").to_string(),
                severity: field_str(f, "severity").to_string(),
                message: field_str(f, "message").to_string(),
            });
        }
        out
    }
}
