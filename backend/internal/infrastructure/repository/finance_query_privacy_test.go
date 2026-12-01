package repository

import (
	"reflect"
	"strings"
	"testing"
)

// Advisor answers are built from this view and sent to an AI provider. Transaction
// people, places and reminders are private (design G7) and must not appear in it.
func TestFinanceTransactionViewExcludesPrivateDetails(t *testing.T) {
	view := reflect.TypeFor[financeTransactionView]()
	for i := 0; i < view.NumField(); i++ {
		tag := strings.Split(view.Field(i).Tag.Get("json"), ",")[0]
		switch tag {
		case "with", "with_people", "location_label", "remind_at":
			t.Errorf("advisor view exposes %s", tag)
		}
	}
}
