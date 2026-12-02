package httpapi

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/mypocket/backend/internal/entity"
)

const transactionDetailsMessage = "Thông tin Với, địa điểm hoặc nhắc nhở không hợp lệ."

// transactionDetails are the optional S1 fields. An absent field leaves the stored
// value unchanged on edit (design G2); null clears it.
type transactionDetails struct {
	setWith, setLocation, setRemind bool
	with                            entity.PeopleNames
	location                        *string
	remind                          *time.Time
}

func isJSONNull(raw json.RawMessage) bool { return bytes.Equal(bytes.TrimSpace(raw), []byte("null")) }

func parseTransactionDetails(input transactionInput) (transactionDetails, bool) {
	var details transactionDetails
	if len(input.With) > 0 {
		details.setWith = true
		if !isJSONNull(input.With) {
			var names []string
			if json.Unmarshal(input.With, &names) != nil || len(names) > entity.MaxTransactionPeople {
				return details, false
			}
			seen := map[string]bool{}
			for _, name := range names {
				name = strings.Join(strings.Fields(name), " ")
				if name == "" || utf8.RuneCountInString(name) > entity.MaxTransactionPersonRunes {
					return details, false
				}
				if folded := strings.ToLower(name); !seen[folded] {
					seen[folded] = true
					details.with = append(details.with, name)
				}
			}
		}
	}
	if len(input.LocationLabel) > 0 {
		details.setLocation = true
		if !isJSONNull(input.LocationLabel) {
			var label string
			if json.Unmarshal(input.LocationLabel, &label) != nil {
				return details, false
			}
			details.location = normalizeOptional(&label)
			if details.location != nil && utf8.RuneCountInString(*details.location) > entity.MaxTransactionLocationRune {
				return details, false
			}
		}
	}
	if len(input.RemindAt) > 0 {
		details.setRemind = true
		if !isJSONNull(input.RemindAt) {
			var raw string
			if json.Unmarshal(input.RemindAt, &raw) != nil {
				return details, false
			}
			// An empty string clears, like the place label.
			if raw = strings.TrimSpace(raw); raw != "" {
				parsed, err := time.Parse(time.RFC3339, raw)
				if err != nil || !transactionTimeInRange(parsed) {
					return details, false
				}
				parsed = parsed.UTC()
				details.remind = &parsed
			}
		}
	}
	return details, true
}

func bindTransactionDetails(c *gin.Context, input transactionInput) (transactionDetails, bool) {
	details, ok := parseTransactionDetails(input)
	if !ok {
		transactionBadRequest(c, transactionDetailsMessage)
	}
	return details, ok
}

func (d transactionDetails) applyToNew(row *entity.Transaction) {
	row.With, row.LocationLabel, row.RemindAt = d.with, d.location, d.remind
}

func (d transactionDetails) applyToUpdates(updates map[string]any) {
	if d.setWith {
		// A nil slice reaches the driver as SQL NULL; the column needs an empty array.
		with := d.with
		if with == nil {
			with = entity.PeopleNames{}
		}
		updates["with_people"] = with
	}
	if d.setLocation {
		updates["location_label"] = d.location
	}
	if d.setRemind {
		updates["remind_at"] = d.remind
	}
}
