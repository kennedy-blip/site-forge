// Package audit is the SITE-FORGE offline reference auditor (Go).
//
// It is a byte-for-byte parity mirror of src/services/SiteIntegrityMirror.js
// and backend/rust/src/lib.rs. Standard library only, no third-party modules.
//
// Parity constraints:
//   - ASCII / byte ordering only (never locale-sensitive sorting).
//   - No timestamps, randomness, platform path functions or floating-point
//     arithmetic in any finding.
//   - Findings sorted by (rule_id, subject_id, related_id, message).
package audit

import (
	"encoding/json"
	"math"
	"sort"
	"strings"
)

// Finding is one deterministic audit result.
type Finding struct {
	RuleID    string `json:"rule_id"`
	SubjectID string `json:"subject_id"`
	RelatedID string `json:"related_id"`
	Severity  string `json:"severity"`
	Message   string `json:"message"`
}

// ParityRules enumerates every rule the auditor can emit.
var ParityRules = []string{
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
}

// CMSFieldTypes lists the supported collection field types.
var CMSFieldTypes = []string{"text", "richText", "number", "boolean", "date", "url", "image"}

var safeURLSchemes = []string{"https", "http", "mailto", "tel"}

var richTextNodeTypes = []string{"paragraph", "heading", "list-item"}

const (
	msgHomeMissing           = "Site home page is missing."
	msgInvalidPageSlug       = "Page slug is not a valid lowercase ASCII path segment."
	msgParentNull            = "Non-home static page has no parent page."
	msgParentMissing         = "Page parent does not exist."
	msgDupSibling            = "Sibling pages share the same slug."
	msgParentCycle           = "Page parent chain contains a cycle."
	msgDanglingCompPage      = "Page references a component that does not exist."
	msgDanglingCompComponent = "Component references a component that does not exist."
	msgComponentCycle        = "Component dependency cycle detected."
	msgDanglingCollection    = "Page references a collection that does not exist."
	msgInvalidCollectionSlug = "Collection slug is not a valid lowercase ASCII path segment."
	msgDupCollectionSlug     = "Collections share the same slug."
	msgInvalidEntrySlug      = "Entry slug is not a valid lowercase ASCII path segment."
	msgDupEntrySlug          = "Entries in the same collection share the same slug."
	msgUnknownField          = "Entry sets a field that is not defined in the collection."
	msgMissingRequired       = "Required collection field is missing."
	msgInvalidFieldDefType   = "Collection field uses an unsupported type."
	msgInvalidFieldValueType = "Entry value does not match the field type."
	msgMissingImage          = "Image field references an asset that does not exist."
)

func newFinding(ruleID, subjectID, relatedID, message string) Finding {
	return Finding{
		RuleID:    ruleID,
		SubjectID: subjectID,
		RelatedID: relatedID,
		Severity:  "ERROR",
		Message:   message,
	}
}

func isNonNegativeInteger(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && math.Trunc(v) == v && v >= 0
}

// ResolveBreakpoint mirrors resolveBreakpoint(widthPx, mobileMaxPx, tabletMaxPx).
// It returns ("mobile"|"tablet"|"desktop", "") on success or ("", "INVALID_WIDTH"|"INVALID_BOUNDS").
func ResolveBreakpoint(widthPx, mobileMaxPx, tabletMaxPx float64) (string, string) {
	if !isNonNegativeInteger(widthPx) {
		return "", "INVALID_WIDTH"
	}
	if !isNonNegativeInteger(mobileMaxPx) || !isNonNegativeInteger(tabletMaxPx) || mobileMaxPx >= tabletMaxPx {
		return "", "INVALID_BOUNDS"
	}
	if widthPx <= mobileMaxPx {
		return "mobile", ""
	}
	if widthPx <= tabletMaxPx {
		return "tablet", ""
	}
	return "desktop", ""
}

// IsValidSlug mirrors isValidSlug(slug).
func IsValidSlug(slug string) bool {
	if len(slug) == 0 {
		return false
	}
	prevHyphen := true // leading hyphen invalid
	for i := 0; i < len(slug); i++ {
		b := slug[i]
		if (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') {
			prevHyphen = false
		} else if b == '-' {
			if prevHyphen {
				return false
			}
			prevHyphen = true
		} else {
			return false
		}
	}
	return !prevHyphen
}

// jsSpace reports whether r is JavaScript whitespace (\s / String.prototype.trim).
func jsSpace(r rune) bool {
	switch r {
	case ' ', '\t', '\n', '\v', '\f', '\r', 0x00A0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// IsSafeURL mirrors isSafeUrl(value).
func IsSafeURL(value string) bool {
	if len(value) == 0 {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	runes := []rune(value)
	if jsSpace(runes[0]) || jsSpace(runes[len(runes)-1]) {
		return false
	}
	for _, r := range runes {
		if jsSpace(r) {
			return false
		}
	}
	// Defense in depth: reject markup/quote characters (see JS mirror).
	if strings.ContainsAny(value, "\"'<>`\\") {
		return false
	}
	if strings.HasPrefix(value, "#") {
		return len(value) > 1
	}
	if strings.HasPrefix(value, "//") {
		return false
	}
	if strings.HasPrefix(value, "/") {
		return true
	}
	// scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":" non-empty rest
	b0 := value[0]
	if !((b0 >= 'a' && b0 <= 'z') || (b0 >= 'A' && b0 <= 'Z')) {
		return false
	}
	idx := 1
	for idx < len(value) {
		b := value[idx]
		if (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '+' || b == '-' || b == '.' {
			idx++
		} else {
			break
		}
	}
	if idx >= len(value) || value[idx] != ':' {
		return false
	}
	scheme := strings.ToLower(value[:idx])
	allowed := false
	for _, s := range safeURLSchemes {
		if s == scheme {
			allowed = true
			break
		}
	}
	if !allowed {
		return false
	}
	return len(value) > idx+1
}

// IsValidIsoDate mirrors isValidIsoDate(value): YYYY-MM-DD with real calendar bounds.
func IsValidIsoDate(value string) bool {
	if len(value) != 10 {
		return false
	}
	for i := 0; i < 10; i++ {
		b := value[i]
		if i == 4 || i == 7 {
			if b != '-' {
				return false
			}
		} else if b < '0' || b > '9' {
			return false
		}
	}
	year := int(value[0]-'0')*1000 + int(value[1]-'0')*100 + int(value[2]-'0')*10 + int(value[3]-'0')
	month := int(value[5]-'0')*10 + int(value[6]-'0')
	day := int(value[8]-'0')*10 + int(value[9]-'0')
	if month < 1 || month > 12 {
		return false
	}
	leap := (year%4 == 0 && year%100 != 0) || year%400 == 0
	days := [12]int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}
	if leap {
		days[1] = 29
	}
	return day >= 1 && day <= days[month-1]
}

// ---------- loosely-typed JSON helpers (mirror the JS `isPlainObject` checks) ----------

func asObject(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

func fieldStr(v any, key string) string {
	m, ok := asObject(v)
	if !ok {
		return ""
	}
	s, _ := m[key].(string)
	return s
}

func fieldArray(v any, key string) []any {
	m, ok := asObject(v)
	if !ok {
		return nil
	}
	arr, _ := m[key].([]any)
	return arr
}

func fieldObjectItems(v any, key string) []map[string]any {
	arr := fieldArray(v, key)
	items := make([]map[string]any, 0, len(arr))
	for _, item := range arr {
		if m, ok := asObject(item); ok {
			items = append(items, m)
		}
	}
	return items
}

func stringList(v any, key string) []string {
	arr := fieldArray(v, key)
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func jsonIDString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		if !math.IsNaN(t) && !math.IsInf(t, 0) && math.Trunc(t) == t && t >= 0 && t <= 9007199254740991 {
			// integer decimal form, matching JS String(integer)
			return strings.TrimSuffix(strings.TrimSuffix(jsonNumber(t), ".0"), ".")
		}
	}
	return ""
}

func jsonNumber(v float64) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return string(b)
}

func isRichTextValue(v any) bool {
	switch t := v.(type) {
	case string:
		return true
	case []any:
		for _, item := range t {
			m, ok := asObject(item)
			if !ok {
				return false
			}
			if _, ok := m["text"].(string); !ok {
				return false
			}
			if rawType, present := m["type"]; present && rawType != nil {
				s, ok := rawType.(string)
				if !ok || !containsString(richTextNodeTypes, s) {
					return false
				}
			}
		}
		return true
	}
	return false
}

func pushDuplicateGroups(findings []Finding, groups map[string][]string, ruleID, message string) []Finding {
	keys := make([]string, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		ids := append([]string(nil), groups[k]...)
		if len(ids) < 2 {
			continue
		}
		sort.Strings(ids)
		first := ids[0]
		for _, id := range ids[1:] {
			findings = append(findings, newFinding(ruleID, id, first, message))
		}
	}
	return findings
}

// AuditSiteProjection mirrors auditSiteProjection(projection) from the JS mirror.
func AuditSiteProjection(projection any) []Finding {
	findings := make([]Finding, 0)
	proj, _ := asObject(projection)
	if proj == nil {
		proj = map[string]any{}
	}

	homePageID := fieldStr(proj, "homePageId")
	assetIDs := stringList(proj, "assetIds")

	pages := fieldObjectItems(proj, "pages")
	components := fieldObjectItems(proj, "components")
	collections := fieldObjectItems(proj, "collections")

	pageByID := map[string]map[string]any{}
	for _, page := range pages {
		if id := fieldStr(page, "id"); id != "" {
			pageByID[id] = page
		}
	}
	componentIDs := map[string]bool{}
	for _, comp := range components {
		if id := fieldStr(comp, "id"); id != "" {
			componentIDs[id] = true
		}
	}
	collectionIDs := map[string]bool{}
	for _, coll := range collections {
		if id := fieldStr(coll, "id"); id != "" {
			collectionIDs[id] = true
		}
	}

	// ---------------------------------------------------------------- pages
	if homePageID == "" {
		findings = append(findings, newFinding("MISSING_HOME_PAGE", homePageID, "", msgHomeMissing))
	} else if _, ok := pageByID[homePageID]; !ok {
		findings = append(findings, newFinding("MISSING_HOME_PAGE", homePageID, "", msgHomeMissing))
	}

	for _, page := range pages {
		id := fieldStr(page, "id")
		kind, _ := page["kind"].(string)
		if kind == "" {
			kind = "static"
		}
		if kind != "static" {
			continue
		}
		slug, _ := page["slug"].(string)
		parentRaw, hasParentKey := page["parentPageId"]
		hasParent := hasParentKey && parentRaw != nil

		if id == homePageID {
			if slug != "" {
				findings = append(findings, newFinding("INVALID_PAGE_SLUG", id, "", msgInvalidPageSlug))
			}
			if hasParent {
				parentID := jsonIDString(parentRaw)
				if _, ok := pageByID[parentID]; !ok {
					findings = append(findings, newFinding("DANGLING_PAGE_PARENT", id, parentID, msgParentMissing))
				}
			}
		} else {
			if !IsValidSlug(slug) {
				findings = append(findings, newFinding("INVALID_PAGE_SLUG", id, "", msgInvalidPageSlug))
			}
			if !hasParent {
				findings = append(findings, newFinding("DANGLING_PAGE_PARENT", id, "", msgParentNull))
			} else {
				parentID := jsonIDString(parentRaw)
				if _, ok := pageByID[parentID]; !ok {
					findings = append(findings, newFinding("DANGLING_PAGE_PARENT", id, parentID, msgParentMissing))
				}
			}
		}
	}

	// ------------------------------------------- duplicate sibling page slugs
	{
		groups := map[string][]string{}
		for _, page := range pages {
			id := fieldStr(page, "id")
			kind, _ := page["kind"].(string)
			if kind == "" {
				kind = "static"
			}
			if kind != "static" || id == homePageID {
				continue
			}
			slug, _ := page["slug"].(string)
			if slug == "" {
				continue
			}
			parentKey, _ := page["parentPageId"].(string)
			key := parentKey + "\x00" + slug
			groups[key] = append(groups[key], id)
		}
		findings = pushDuplicateGroups(findings, groups, "DUPLICATE_SIBLING_SLUG", msgDupSibling)
	}

	// ------------------------------------------------------ page parent cycle
	{
		idSet := map[string]bool{}
		for _, page := range pages {
			if id := fieldStr(page, "id"); id != "" {
				idSet[id] = true
			}
		}
		ids := sortedKeys(idSet)
		state := map[string]int{}
		var visit func(id string)
		visit = func(id string) {
			state[id] = 1
			parent := ""
			if page, ok := pageByID[id]; ok {
				if parentRaw, present := page["parentPageId"]; present && parentRaw != nil {
					parentID := jsonIDString(parentRaw)
					if _, exists := pageByID[parentID]; exists {
						parent = parentID
					}
				}
			}
			if parent != "" {
				switch state[parent] {
				case 0:
					visit(parent)
				case 1:
					findings = append(findings, newFinding("PAGE_PARENT_CYCLE", id, parent, msgParentCycle))
				}
			}
			state[id] = 2
		}
		for _, id := range ids {
			if state[id] == 0 {
				visit(id)
			}
		}
	}

	// ---------------------------------------------------- component references
	for _, page := range pages {
		id := fieldStr(page, "id")
		for _, ref := range stringList(page, "componentRefs") {
			if !componentIDs[ref] {
				findings = append(findings, newFinding("DANGLING_COMPONENT_REF", id, ref, msgDanglingCompPage))
			}
		}
	}
	for _, comp := range components {
		id := fieldStr(comp, "id")
		for _, ref := range stringList(comp, "componentRefs") {
			if !componentIDs[ref] {
				findings = append(findings, newFinding("DANGLING_COMPONENT_REF", id, ref, msgDanglingCompComponent))
			}
		}
	}

	// -------------------------------------------------------- component cycles
	{
		neighbors := map[string][]string{}
		compIDList := sortedKeys(componentIDs)
		for _, comp := range components {
			id := fieldStr(comp, "id")
			seen := map[string]bool{}
			refs := []string{}
			for _, ref := range stringList(comp, "componentRefs") {
				if componentIDs[ref] && !seen[ref] {
					seen[ref] = true
					refs = append(refs, ref)
				}
			}
			sort.Strings(refs)
			neighbors[id] = refs
		}
		state := map[string]int{}
		var visit func(id string)
		visit = func(id string) {
			state[id] = 1
			for _, neighbor := range neighbors[id] {
				switch state[neighbor] {
				case 0:
					visit(neighbor)
				case 1:
					findings = append(findings, newFinding("COMPONENT_CYCLE", id, neighbor, msgComponentCycle))
				}
			}
			state[id] = 2
		}
		for _, id := range compIDList {
			if state[id] == 0 {
				visit(id)
			}
		}
	}

	// --------------------------------------------------- collection references
	for _, page := range pages {
		id := fieldStr(page, "id")
		for _, ref := range stringList(page, "collectionRefs") {
			if !collectionIDs[ref] {
				findings = append(findings, newFinding("DANGLING_COLLECTION_REF", id, ref, msgDanglingCollection))
			}
		}
	}

	// ------------------------------------------------------------- collections
	for _, coll := range collections {
		collID := fieldStr(coll, "id")
		collSlug, _ := coll["slug"].(string)
		if !IsValidSlug(collSlug) {
			findings = append(findings, newFinding("INVALID_COLLECTION_SLUG", collID, "", msgInvalidCollectionSlug))
		}

		fields := fieldObjectItems(coll, "fields")
		fieldByID := map[string]map[string]any{}
		for _, field := range fields {
			fid := fieldStr(field, "id")
			if fid != "" {
				if _, exists := fieldByID[fid]; !exists {
					fieldByID[fid] = field
				}
			}
		}
		for _, field := range fields {
			fid := fieldStr(field, "id")
			ftype, _ := field["type"].(string)
			if !containsString(CMSFieldTypes, ftype) {
				findings = append(findings, newFinding("INVALID_CMS_FIELD_TYPE", collID, fid, msgInvalidFieldDefType))
			}
		}

		entries := fieldObjectItems(coll, "entries")

		for _, entry := range entries {
			entryID := fieldStr(entry, "id")
			entrySlug, _ := entry["slug"].(string)
			if !IsValidSlug(entrySlug) {
				findings = append(findings, newFinding("INVALID_ENTRY_SLUG", entryID, collID, msgInvalidEntrySlug))
			}
		}

		{
			groups := map[string][]string{}
			for _, entry := range entries {
				entryID := fieldStr(entry, "id")
				entrySlug, _ := entry["slug"].(string)
				if entrySlug == "" {
					continue
				}
				groups[entrySlug] = append(groups[entrySlug], entryID)
			}
			findings = pushDuplicateGroups(findings, groups, "DUPLICATE_ENTRY_SLUG", msgDupEntrySlug)
		}

		for _, entry := range entries {
			entryID := fieldStr(entry, "id")
			values, ok := asObject(entry["values"])
			if !ok {
				values = map[string]any{}
			}

			valueKeys := make([]string, 0, len(values))
			for k := range values {
				valueKeys = append(valueKeys, k)
			}
			sort.Strings(valueKeys)
			for _, key := range valueKeys {
				if _, exists := fieldByID[key]; !exists {
					findings = append(findings, newFinding("UNKNOWN_CMS_FIELD", entryID, key, msgUnknownField))
				}
			}

			for _, field := range fields {
				fid := fieldStr(field, "id")
				ftype, _ := field["type"].(string)
				if !containsString(CMSFieldTypes, ftype) {
					continue
				}
				required, _ := field["required"].(bool)
				rawValue, present := values[fid]
				if !present || rawValue == nil {
					if required {
						findings = append(findings, newFinding("MISSING_REQUIRED_CMS_FIELD", entryID, fid, msgMissingRequired))
					}
					continue
				}
				if s, isStr := rawValue.(string); isStr && s == "" {
					if required {
						findings = append(findings, newFinding("MISSING_REQUIRED_CMS_FIELD", entryID, fid, msgMissingRequired))
					}
					continue
				}

				valid := true
				switch ftype {
				case "text":
					_, valid = rawValue.(string)
				case "richText":
					valid = isRichTextValue(rawValue)
				case "number":
					n, isNum := rawValue.(float64)
					valid = isNum && !math.IsNaN(n) && !math.IsInf(n, 0)
				case "boolean":
					_, valid = rawValue.(bool)
				case "date":
					s, isStr := rawValue.(string)
					valid = isStr && IsValidIsoDate(s)
				case "url":
					s, isStr := rawValue.(string)
					valid = isStr && IsSafeURL(s)
				case "image":
					if s, isStr := rawValue.(string); isStr {
						if !containsString(assetIDs, s) {
							findings = append(findings, newFinding("MISSING_IMAGE_ASSET", entryID, s, msgMissingImage))
						}
					} else {
						valid = false
					}
				}
				if !valid {
					findings = append(findings, newFinding("INVALID_CMS_FIELD_TYPE", entryID, fid, msgInvalidFieldValueType))
				}
			}
		}
	}

	// ------------------------------------------- duplicate collection slugs
	{
		groups := map[string][]string{}
		for _, coll := range collections {
			collID := fieldStr(coll, "id")
			collSlug, _ := coll["slug"].(string)
			if collSlug == "" {
				continue
			}
			groups[collSlug] = append(groups[collSlug], collID)
		}
		findings = pushDuplicateGroups(findings, groups, "DUPLICATE_COLLECTION_SLUG", msgDupCollectionSlug)
	}

	sort.SliceStable(findings, func(i, j int) bool {
		a, b := findings[i], findings[j]
		if a.RuleID != b.RuleID {
			return a.RuleID < b.RuleID
		}
		if a.SubjectID != b.SubjectID {
			return a.SubjectID < b.SubjectID
		}
		if a.RelatedID != b.RelatedID {
			return a.RelatedID < b.RelatedID
		}
		return a.Message < b.Message
	})

	return findings
}

func sortedKeys(m map[string]bool) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ParseJSON decodes a JSON document with json.Number preserved as float64 (default), matching JS numbers.
func ParseJSON(data []byte) (any, error) {
	var v any
	err := json.Unmarshal(data, &v)
	return v, err
}
