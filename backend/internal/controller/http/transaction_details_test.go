package httpapi

import (
	"encoding/json"
	"strings"
	"testing"
)

func detailsFrom(t *testing.T, payload string) (transactionDetails, bool) {
	t.Helper()
	var input transactionInput
	if err := json.Unmarshal([]byte(payload), &input); err != nil {
		t.Fatal(err)
	}
	return parseTransactionDetails(input)
}

func TestTransactionDetailsAbsentNullAndValues(t *testing.T) {
	absent, ok := detailsFrom(t, `{}`)
	if !ok || absent.setWith || absent.setLocation || absent.setRemind {
		t.Fatalf("absent fields must not be set: %+v", absent)
	}
	cleared, ok := detailsFrom(t, `{"with":null,"location_label":null,"remind_at":null}`)
	if !ok || !cleared.setWith || !cleared.setLocation || !cleared.setRemind || cleared.with != nil || cleared.location != nil || cleared.remind != nil {
		t.Fatalf("null must clear: %+v", cleared)
	}
	set, ok := detailsFrom(t, `{"with":["  An  Nguyễn ","an nguyễn","Bình"],"location_label":"  Quán cà phê ","remind_at":"2026-10-20T10:00:00+07:00"}`)
	if !ok || strings.Join(set.with, "|") != "An Nguyễn|Bình" || *set.location != "Quán cà phê" || set.remind.Format("2006-01-02T15:04Z07:00") != "2026-10-20T03:00Z" {
		t.Fatalf("values not normalised: %+v", set)
	}
	blankRemind, ok := detailsFrom(t, `{"remind_at":""}`)
	if !ok || !blankRemind.setRemind || blankRemind.remind != nil {
		t.Fatalf("blank reminder clears: %+v", blankRemind)
	}
	empty, ok := detailsFrom(t, `{"location_label":"   ","with":[]}`)
	if !ok || empty.location != nil || empty.with != nil || !empty.setLocation {
		t.Fatalf("blank label clears: %+v", empty)
	}
	updates := map[string]any{}
	absent.applyToUpdates(updates)
	if len(updates) != 0 {
		t.Fatalf("absent fields changed columns: %v", updates)
	}
	cleared.applyToUpdates(updates)
	if len(updates) != 3 {
		t.Fatalf("null must write all three columns: %v", updates)
	}
}

func TestTransactionDetailsRejectInvalidValues(t *testing.T) {
	eleven := `["a","b","c","d","e","f","g","h","i","j","k"]`
	for name, payload := range map[string]string{
		"too many people": `{"with":` + eleven + `}`,
		"empty name":      `{"with":["  "]}`,
		"long name":       `{"with":["` + strings.Repeat("ệ", 81) + `"]}`,
		"not an array":    `{"with":"An"}`,
		"long label":      `{"location_label":"` + strings.Repeat("a", 201) + `"}`,
		"label number":    `{"location_label":12}`,
		"bad time":        `{"remind_at":"tomorrow"}`,
		"far future":      `{"remind_at":"2099-01-01T00:00:00Z"}`,
		"too old":         `{"remind_at":"1999-12-31T00:00:00Z"}`,
	} {
		if _, ok := detailsFrom(t, payload); ok {
			t.Errorf("%s accepted", name)
		}
	}
	// Exactly at the limits is accepted; duplicates collapse before counting the result.
	ten := `["a","b","c","d","e","f","g","h","i","j"]`
	if _, ok := detailsFrom(t, `{"with":`+ten+`,"location_label":"`+strings.Repeat("ạ", 200)+`"}`); !ok {
		t.Error("limits rejected")
	}
}

func TestTransactionDetailsMCPSchemaAllowsNull(t *testing.T) {
	catalog := DefaultExternalOperationCatalog()
	for _, tool := range []string{"transactions.create", "transactions.update"} {
		op, _ := catalog.Lookup(tool)
		properties := op.InputSchema["properties"].(map[string]any)
		with, _ := json.Marshal(properties["with"])
		remind, _ := json.Marshal(properties["remind_at"])
		if !strings.Contains(string(with), `"items":{"type":"string"}`) || !strings.Contains(string(with), `"null"`) ||
			!strings.Contains(string(remind), `"format":"date-time"`) || !strings.Contains(string(remind), `"null"`) {
			t.Errorf("%s schema with=%s remind_at=%s", tool, with, remind)
		}
		required, _ := op.InputSchema["required"].([]string)
		for _, name := range required {
			if name == "with" || name == "location_label" || name == "remind_at" {
				t.Errorf("%s must keep %s optional so omitting it preserves the value", tool, name)
			}
		}
	}
}
