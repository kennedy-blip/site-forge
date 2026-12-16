// SITE-FORGE parity CLI (Go).
//
// Usage:
//
//	go run ./cmd/parity-cli [path/to/golden_vectors.json] [--self-check]
//
// Prints the same compact deterministic JSON document as the Rust CLI
// (backend/rust/src/bin/parity-cli.rs):
//
//	{"breakpoints":[{"id":"w0","result":{"ok":true,"breakpoint":"mobile"}},...],
//	 "slugs":[{"input":"about","result":true},...],
//	 "urls":[{"input":"/","result":true},...],
//	 "sites":[{"id":"valid_site","findings":[...]},...]}
//
// scripts/compare-parity.mjs compares this output byte-for-byte against the
// Rust CLI and the JS mirror.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"

	audit "siteforge/audit"
)

func fieldNumber(v any, key string) (float64, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return 0, false
	}
	n, ok := m[key].(float64)
	return n, ok
}

func fieldStr(v any, key string) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	s, _ := m[key].(string)
	return s
}

func fieldArray(v any, key string) []any {
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	arr, _ := m[key].([]any)
	return arr
}

func encodeString(s string) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return string(bytes.TrimRight(buf.Bytes(), "\n"))
}

func encodeFindings(findings []audit.Finding) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(findings)
	return string(bytes.TrimRight(buf.Bytes(), "\n"))
}

func main() {
	path := "backend/golden_vectors.json"
	selfCheck := false
	for _, arg := range os.Args[1:] {
		if arg == "--self-check" {
			selfCheck = true
		} else {
			path = arg
		}
	}

	data, err := os.ReadFile(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "cannot read golden vectors '%s': %v\n", path, err)
		os.Exit(2)
	}
	parsed, err := audit.ParseJSON(data)
	if err != nil {
		fmt.Fprintf(os.Stderr, "cannot parse golden vectors '%s': %v\n", path, err)
		os.Exit(2)
	}

	breakpoints, _ := parsed.(map[string]any)["breakpoints"].(map[string]any)
	bounds, _ := breakpoints["bounds"].(map[string]any)
	mobileMax, _ := bounds["mobileMaxPx"].(float64)
	tabletMax, _ := bounds["tabletMaxPx"].(float64)

	var out bytes.Buffer
	out.WriteString(`{"breakpoints":[`)
	first := true
	for _, group := range []string{"cases", "invalidBoundCases"} {
		for _, rawCase := range fieldArray(breakpoints, group) {
			id := fieldStr(rawCase, "id")
			width := -1.0
			if v, ok := fieldNumber(rawCase, "widthPx"); ok {
				width = v
			}
			mm := mobileMax
			if v, ok := fieldNumber(rawCase, "mobileMaxPx"); ok {
				mm = v
			}
			tm := tabletMax
			if v, ok := fieldNumber(rawCase, "tabletMaxPx"); ok {
				tm = v
			}
			if !first {
				out.WriteString(",")
			}
			first = false
			out.WriteString(`{"id":` + encodeString(id) + `,"result":`)
			bp, code := audit.ResolveBreakpoint(width, mm, tm)
			if code == "" {
				out.WriteString(`{"ok":true,"breakpoint":` + encodeString(bp) + `}`)
			} else {
				out.WriteString(`{"ok":false,"error":` + encodeString(code) + `}`)
			}
			out.WriteString("}")
		}
	}

	out.WriteString(`],"slugs":[`)
	for i, rawCase := range fieldArray(parsed, "slugs") {
		if i > 0 {
			out.WriteString(",")
		}
		slug := fieldStr(rawCase, "slug")
		out.WriteString(`{"input":` + encodeString(slug) + `,"result":`)
		if audit.IsValidSlug(slug) {
			out.WriteString("true")
		} else {
			out.WriteString("false")
		}
		out.WriteString("}")
	}

	out.WriteString(`],"urls":[`)
	for i, rawCase := range fieldArray(parsed, "urls") {
		if i > 0 {
			out.WriteString(",")
		}
		u := fieldStr(rawCase, "url")
		out.WriteString(`{"input":` + encodeString(u) + `,"result":`)
		if audit.IsSafeURL(u) {
			out.WriteString("true")
		} else {
			out.WriteString("false")
		}
		out.WriteString("}")
	}

	out.WriteString(`],"sites":[`)
	mismatch := false
	for i, rawSite := range fieldArray(parsed, "sites") {
		if i > 0 {
			out.WriteString(",")
		}
		id := fieldStr(rawSite, "id")
		projection := any(nil)
		if m, ok := rawSite.(map[string]any); ok {
			projection = m["projection"]
		}
		findings := audit.AuditSiteProjection(projection)
		out.WriteString(`{"id":` + encodeString(id) + `,"findings":`)
		out.WriteString(encodeFindings(findings))
		out.WriteString("}")
		if selfCheck {
			expectArr := fieldArray(rawSite, "expect")
			same := len(expectArr) == len(findings)
			if same {
				for j, rawExpect := range expectArr {
					f := findings[j]
					if fieldStr(rawExpect, "rule_id") != f.RuleID ||
						fieldStr(rawExpect, "subject_id") != f.SubjectID ||
						fieldStr(rawExpect, "related_id") != f.RelatedID ||
						fieldStr(rawExpect, "severity") != f.Severity ||
						fieldStr(rawExpect, "message") != f.Message {
						same = false
						break
					}
				}
			}
			if !same {
				mismatch = true
				fmt.Fprintf(os.Stderr, "SELF-CHECK MISMATCH for site %s\n", id)
			}
		}
	}
	out.WriteString("]}")

	fmt.Println(out.String())
	if selfCheck && mismatch {
		os.Exit(1)
	}
}
