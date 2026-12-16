package audit

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func loadGolden(t *testing.T) map[string]any {
	t.Helper()
	path := filepath.Join("..", "golden_vectors.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("golden vectors unreadable: %v", err)
	}
	parsed, err := ParseJSON(data)
	if err != nil {
		t.Fatalf("golden vectors unparseable: %v", err)
	}
	root, ok := parsed.(map[string]any)
	if !ok {
		t.Fatalf("golden vectors root is not an object")
	}
	return root
}

func TestBreakpointResolutionMatchesGolden(t *testing.T) {
	root := loadGolden(t)
	breakpoints, _ := root["breakpoints"].(map[string]any)
	bounds, _ := breakpoints["bounds"].(map[string]any)
	mobileMax, _ := bounds["mobileMaxPx"].(float64)
	tabletMax, _ := bounds["tabletMaxPx"].(float64)
	expect, _ := breakpoints["expect"].(map[string]any)

	for _, group := range []string{"cases", "invalidBoundCases"} {
		for _, rawCase := range fieldArray(breakpoints, group) {
			id := fieldStr(rawCase, "id")
			width, _ := fieldNumber(rawCase, "widthPx")
			mm := mobileMax
			if v, ok := fieldNumber(rawCase, "mobileMaxPx"); ok {
				mm = v
			}
			tm := tabletMax
			if v, ok := fieldNumber(rawCase, "tabletMaxPx"); ok {
				tm = v
			}
			expMap, _ := expect[id].(map[string]any)
			expOK, _ := expMap["ok"].(bool)
			bp, code := ResolveBreakpoint(width, mm, tm)
			if expOK {
				if code != "" {
					t.Errorf("case %s: expected success, got error %s", id, code)
				}
				if bp != fieldStr(expMap, "breakpoint") {
					t.Errorf("case %s: expected %q, got %q", id, fieldStr(expMap, "breakpoint"), bp)
				}
			} else {
				if code != fieldStr(expMap, "error") {
					t.Errorf("case %s: expected error %q, got %q", id, fieldStr(expMap, "error"), code)
				}
			}
		}
	}
}

func TestSlugAndURLRulesMatchGolden(t *testing.T) {
	root := loadGolden(t)
	for _, rawCase := range fieldArray(root, "slugs") {
		slug := fieldStr(rawCase, "slug")
		exp, _ := rawCase.(map[string]any)["expect"].(bool)
		if got := IsValidSlug(slug); got != exp {
			t.Errorf("slug %q: expected %v, got %v", slug, exp, got)
		}
	}
	for _, rawCase := range fieldArray(root, "urls") {
		u := fieldStr(rawCase, "url")
		exp, _ := rawCase.(map[string]any)["expect"].(bool)
		if got := IsSafeURL(u); got != exp {
			t.Errorf("url %q: expected %v, got %v", u, exp, got)
		}
	}
}

func TestSiteAuditsMatchGolden(t *testing.T) {
	root := loadGolden(t)
	for _, rawSite := range fieldArray(root, "sites") {
		site, _ := rawSite.(map[string]any)
		id := fieldStr(site, "id")
		got := AuditSiteProjection(site["projection"])
		expectArr := fieldArray(site, "expect")
		expected := make([]Finding, 0, len(expectArr))
		for _, rawExpect := range expectArr {
			expected = append(expected, Finding{
				RuleID:    fieldStr(rawExpect, "rule_id"),
				SubjectID: fieldStr(rawExpect, "subject_id"),
				RelatedID: fieldStr(rawExpect, "related_id"),
				Severity:  fieldStr(rawExpect, "severity"),
				Message:   fieldStr(rawExpect, "message"),
			})
		}
		if !reflect.DeepEqual(got, expected) {
			t.Errorf("site %s mismatch:\n got: %+v\nwant: %+v", id, got, expected)
		}
	}
}

func fieldNumber(v any, key string) (float64, bool) {
	m, ok := asObject(v)
	if !ok {
		return 0, false
	}
	n, ok := m[key].(float64)
	return n, ok
}
