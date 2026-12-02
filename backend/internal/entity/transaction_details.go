package entity

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
)

// Transaction detail limits (parity S1). Names and labels are private data: they
// are never logged, audited or sent to an AI provider.
const (
	MaxTransactionPeople       = 10
	MaxTransactionPersonRunes  = 80
	MaxTransactionLocationRune = 200
)

// PeopleNames is the "Với" list of a ledger row. It is always stored as a JSON
// array, so rows written by code that never sets it still satisfy the column check.
type PeopleNames []string

func (p PeopleNames) Value() (driver.Value, error) {
	if p == nil {
		return "[]", nil
	}
	data, err := json.Marshal([]string(p))
	return string(data), err
}

func (p *PeopleNames) Scan(value any) error {
	var data []byte
	switch v := value.(type) {
	case nil:
		*p = nil
		return nil
	case []byte:
		data = v
	case string:
		data = []byte(v)
	default:
		return errors.New("unsupported people names value")
	}
	var names []string
	if err := json.Unmarshal(data, &names); err != nil {
		return err
	}
	if len(names) == 0 {
		names = nil
	}
	*p = names
	return nil
}
