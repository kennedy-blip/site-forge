//! SITE-FORGE parity CLI (Rust).
//!
//! Usage:
//!   parity-cli [path/to/golden_vectors.json] [--self-check]
//!
//! Prints a compact, deterministic JSON document describing the mirror's
//! results for every golden vector:
//!
//!   {"breakpoints":[{"id":"w0","result":{"ok":true,"breakpoint":"mobile"}},...],
//!    "slugs":[{"input":"about","result":true},...],
//!    "urls":[{"input":"/","result":true},...],
//!    "sites":[{"id":"valid_site","findings":[...]},...]}
//!
//! `scripts/compare-parity.mjs` runs this binary, the Go CLI and the JS mirror
//! and fails on any byte-level divergence.

use siteforge_audit::{
    audit_site_projection, field_array, field_str, findings_to_json, is_safe_url, is_valid_slug,
    json_quote, parse_json, resolve_breakpoint, Json,
};
use std::collections::BTreeMap;

fn number(value: &Json, key: &str) -> Option<f64> {
    match value.get(key) {
        Some(Json::Number(n)) => Some(*n),
        _ => None,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut path = String::from("backend/golden_vectors.json");
    let mut self_check = false;
    for arg in &args {
        if arg == "--self-check" {
            self_check = true;
        } else {
            path = arg.clone();
        }
    }

    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(err) => {
            eprintln!("cannot read golden vectors '{}': {}", path, err);
            std::process::exit(2);
        }
    };
    let golden = match parse_json(&text) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("cannot parse golden vectors '{}': {}", path, err);
            std::process::exit(2);
        }
    };

    let breakpoints = golden.get("breakpoints").expect("breakpoints section");
    let bounds = breakpoints.get("bounds").expect("bounds");
    let mobile_max = number(bounds, "mobileMaxPx").expect("mobileMaxPx");
    let tablet_max = number(bounds, "tabletMaxPx").expect("tabletMaxPx");

    let mut out = String::new();
    out.push_str("{\"breakpoints\":[");

    let mut first = true;
    for group in ["cases", "invalidBoundCases"] {
        for case in field_array(breakpoints, group) {
            let id = field_str(case, "id");
            let width = number(case, "widthPx").unwrap_or(-1.0);
            let mm = number(case, "mobileMaxPx").unwrap_or(mobile_max);
            let tm = number(case, "tabletMaxPx").unwrap_or(tablet_max);
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str("{\"id\":");
            out.push_str(&json_quote(id));
            out.push_str(",\"result\":");
            match resolve_breakpoint(width, mm, tm) {
                Ok(bp) => {
                    out.push_str("{\"ok\":true,\"breakpoint\":");
                    out.push_str(&json_quote(bp.as_str()));
                    out.push('}');
                }
                Err(code) => {
                    out.push_str("{\"ok\":false,\"error\":");
                    out.push_str(&json_quote(code));
                    out.push('}');
                }
            }
            out.push('}');
        }
    }

    out.push_str("],\"slugs\":[");
    for (i, case) in field_array(&golden, "slugs").iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"input\":");
        out.push_str(&json_quote(field_str(case, "slug")));
        out.push_str(",\"result\":");
        out.push_str(if is_valid_slug(field_str(case, "slug")) {
            "true"
        } else {
            "false"
        });
        out.push('}');
    }

    out.push_str("],\"urls\":[");
    for (i, case) in field_array(&golden, "urls").iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"input\":");
        out.push_str(&json_quote(field_str(case, "url")));
        out.push_str(",\"result\":");
        out.push_str(if is_safe_url(field_str(case, "url")) {
            "true"
        } else {
            "false"
        });
        out.push('}');
    }

    out.push_str("],\"sites\":[");
    let mut mismatch = false;
    for (i, site) in field_array(&golden, "sites").iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let id = field_str(site, "id");
        let projection = site.get("projection").expect("projection");
        let findings = audit_site_projection(projection);
        out.push_str("{\"id\":");
        out.push_str(&json_quote(id));
        out.push_str(",\"findings\":");
        out.push_str(&findings_to_json(&findings));
        out.push('}');
        if self_check {
            let mut expect: Vec<BTreeMap<String, String>> = Vec::new();
            for f in field_array(site, "expect") {
                let mut m = BTreeMap::new();
                for key in ["rule_id", "subject_id", "related_id", "severity", "message"] {
                    m.insert(key.to_string(), field_str(f, key).to_string());
                }
                expect.push(m);
            }
            let got_parsed = parse_json(&findings_to_json(&findings)).expect("findings JSON");
            let got_arr = got_parsed.as_array().expect("findings array");
            let same = got_arr.len() == expect.len()
                && got_arr.iter().zip(expect.iter()).all(|(g, e)| {
                    ["rule_id", "subject_id", "related_id", "severity", "message"]
                        .iter()
                        .all(|k| field_str(g, k) == e.get(*k).map(|s| s.as_str()).unwrap_or(""))
                });
            if !same {
                mismatch = true;
                eprintln!("SELF-CHECK MISMATCH for site {}", id);
            }
        }
    }
    out.push_str("]}");

    println!("{}", out);

    if self_check && mismatch {
        std::process::exit(1);
    }
}
