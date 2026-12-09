package repository

import "testing"

func TestAdvisorTransactionCategoryPatchRequiresUUID(t *testing.T) {
	categoryID := "22222222-2222-4222-8222-222222222222"
	for _, action := range []string{"create_transaction", "update_transaction", "recategorize_transaction"} {
		for _, value := range []any{nil, "", "not-a-uuid", 12} {
			if err := validateAdvisorActionPatch(action, map[string]any{"category_id": value}); err == nil {
				t.Errorf("%s accepted invalid category patch %#v", action, value)
			}
		}
		if err := validateAdvisorActionPatch(action, map[string]any{"category_id": categoryID}); err != nil {
			t.Errorf("%s rejected valid category patch: %v", action, err)
		}
	}
	if err := validateAdvisorActionPatch("create_budget", map[string]any{"category_id": nil}); err != nil {
		t.Errorf("budget category must remain nullable: %v", err)
	}
}
