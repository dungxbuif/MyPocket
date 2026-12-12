package usecase

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/mypocket/backend/internal/entity"
)

func TestAdvisorToolRegistryContainsOnlyReadTools(t *testing.T) {
	reader := &financeReaderStub{bundle: entity.FactBundle{Results: []entity.FinanceResult{{QueryKey: "q1"}}}}
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(reader))
	for _, name := range []string{"search_transactions", "get_transaction", "get_finance_summary", "compare_spending_periods", "get_wallet_balances", "get_budget_progress", "get_goal_progress", "get_jar_progress", "list_categories", "get_category", "get_product_help", "propose_create_wallet", "propose_create_jar", "propose_update_jar", "propose_create_budget", "propose_update_budget"} {
		if _, ok := registry.Lookup(name); !ok {
			t.Fatalf("missing read tool %s", name)
		}
	}
	for _, forbidden := range []string{"execute_sql", "create_transaction", "create_wallet", "confirm_action"} {
		if _, ok := registry.Lookup(forbidden); ok {
			t.Fatalf("write/escape tool registered: %s", forbidden)
		}
	}
	for _, name := range []string{"propose_create_transaction", "propose_update_transaction", "propose_delete_transaction", "propose_transfer_wallet", "propose_create_category", "propose_update_category", "propose_recategorize_transaction"} {
		if _, ok := registry.Lookup(name); !ok {
			t.Fatalf("missing bounded proposal tool %s", name)
		}
	}
}

func TestAdvisorToolDefinitionsExposeModelParameters(t *testing.T) {
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{}))
	expected := map[string][]string{
		"get_finance_summary":              {"range", "wallet_ids", "category_ids", "include_children"},
		"search_transactions":              {"range", "wallet_ids", "category_ids", "include_children", "type", "report_scope", "note_contains", "min_amount", "max_amount", "limit", "cursor"},
		"compare_spending_periods":         {"current", "previous", "wallet_ids", "category_ids", "include_children"},
		"get_wallet_balances":              {"wallet_ids"},
		"get_budget_progress":              {"budget_ids", "budget_id", "query", "active_on", "month"},
		"get_goal_progress":                {"wallet_ids"},
		"get_jar_progress":                 {"month", "jar_ids"},
		"get_transaction":                  {"transaction_id"},
		"list_categories":                  {"kind", "wallet_ids", "include_archived", "limit", "cursor"},
		"get_category":                     {"category_id"},
		"propose_create_wallet":            {"name", "type", "opening_balance", "is_in_total", "description", "target_amount", "target_date", "credit_limit", "last_statement_balance", "statement_day", "payment_due_day"},
		"propose_create_jar":               {"month", "name", "allocation_mode", "allocation_amount", "allocation_percent"},
		"propose_update_jar":               {"jar_id", "month", "name", "allocation_mode", "allocation_amount", "allocation_percent"},
		"propose_create_budget":            {"name", "limit_amount", "wallet_id", "category_id", "start_date", "end_date"},
		"propose_update_budget":            {"budget_id", "name", "limit_amount", "wallet_id", "category_id", "start_date", "end_date"},
		"get_product_help":                 {"query", "max_results"},
		"propose_create_transaction":       {"wallet_id", "category_id", "type", "amount", "occurred_at", "note", "included_in_reports"},
		"propose_update_transaction":       {"transaction_id", "wallet_id", "category_id", "type", "amount", "occurred_at", "note", "included_in_reports", "expected_version"},
		"propose_delete_transaction":       {"transaction_id", "expected_version"},
		"propose_transfer_wallet":          {"source_wallet_id", "destination_wallet_id", "amount", "occurred_at", "note"},
		"propose_create_category":          {"name", "kind", "parent_id", "wallet_ids", "icon_key"},
		"propose_update_category":          {"category_id", "name", "kind", "parent_id", "wallet_ids", "icon_key"},
		"propose_recategorize_transaction": {"transaction_id", "category_id", "expected_version"},
	}
	for name, properties := range expected {
		tool, ok := registry.Lookup(name)
		if !ok {
			t.Fatalf("missing tool %s", name)
		}
		definition := tool.Definition()
		actual, ok := definition.Parameters["properties"].(map[string]any)
		if !ok {
			t.Fatalf("%s schema must expose properties, got %#v", name, definition.Parameters)
		}
		for _, property := range properties {
			if _, ok := actual[property]; !ok {
				t.Errorf("%s schema missing property %s", name, property)
			}
		}
		if name == "propose_update_transaction" || name == "propose_delete_transaction" || name == "propose_recategorize_transaction" || name == "propose_update_category" {
			required, ok := definition.Parameters["required"].([]string)
			if !ok {
				t.Fatalf("%s schema must expose required fields, got %#v", name, definition.Parameters["required"])
			}
			found := false
			for _, field := range required {
				if field == "expected_version" {
					found = true
					break
				}
			}
			if !found {
				t.Errorf("%s must require expected_version", name)
			}
		}
		if name == "propose_create_transaction" || name == "propose_update_transaction" {
			required, ok := definition.Parameters["required"].([]string)
			if !ok {
				t.Fatalf("%s schema must expose required fields, got %#v", name, definition.Parameters["required"])
			}
			// The canonical transaction handler rejects a create/update
			// without a category with HTTP 400, so the advertised schema
			// must require the same field.
			mandatory := []string{"wallet_id", "category_id", "type", "amount"}
			if name == "propose_update_transaction" {
				mandatory = append([]string{"transaction_id", "expected_version"}, mandatory...)
			}
			for _, field := range mandatory {
				found := false
				for _, item := range required {
					if item == field {
						found = true
						break
					}
				}
				if !found {
					t.Errorf("%s must require %s: the canonical handler cannot confirm a proposal without it", name, field)
				}
			}
			for _, field := range required {
				if field == "occurred_at" {
					t.Errorf("%s must keep occurred_at optional (the handler defaults it to now)", name)
				}
			}
		}
	}
}

func TestAdvisorWriteProposalsValidateWithoutMutation(t *testing.T) {
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{}))
	cases := []struct {
		name    string
		valid   string
		view    string
		invalid []string
	}{
		{"propose_create_transaction", `{"wallet_id":"11111111-1111-4111-8111-111111111111","category_id":"22222222-2222-4222-8222-222222222222","type":"expense","amount":35000}`, "transaction_creation_proposal", []string{`{"wallet_id":"other","type":"expense","amount":1}`, `{"wallet_id":"11111111-1111-4111-8111-111111111111","type":"adjustment","amount":1}`, `{"wallet_id":"11111111-1111-4111-8111-111111111111","type":"expense","amount":1}`, `{"wallet_id":"11111111-1111-4111-8111-111111111111","category_id":"food","type":"expense","amount":1}`}},
		{"propose_update_transaction", `{"transaction_id":"33333333-3333-4333-8333-333333333333","wallet_id":"11111111-1111-4111-8111-111111111111","category_id":"22222222-2222-4222-8222-222222222222","type":"income","amount":100,"expected_version":1}`, "transaction_update_proposal", []string{`{"transaction_id":"bad","wallet_id":"11111111-1111-4111-8111-111111111111","category_id":"22222222-2222-4222-8222-222222222222","type":"income","amount":100,"expected_version":1}`, `{"transaction_id":"33333333-3333-4333-8333-333333333333","wallet_id":"11111111-1111-4111-8111-111111111111","type":"income","amount":100}`, `{"transaction_id":"33333333-3333-4333-8333-333333333333","wallet_id":"11111111-1111-4111-8111-111111111111","category_id":"food","type":"income","amount":100,"expected_version":1}`}},
		{"propose_delete_transaction", `{"transaction_id":"33333333-3333-4333-8333-333333333333","expected_version":1}`, "transaction_delete_proposal", []string{`{"transaction_id":"bad","expected_version":1}`, `{"transaction_id":"33333333-3333-4333-8333-333333333333"}`}},
		{"propose_transfer_wallet", `{"source_wallet_id":"11111111-1111-4111-8111-111111111111","destination_wallet_id":"22222222-2222-4222-8222-222222222222","amount":100}`, "wallet_transfer_proposal", []string{`{"source_wallet_id":"11111111-1111-4111-8111-111111111111","destination_wallet_id":"11111111-1111-4111-8111-111111111111","amount":100}`}},
		{"propose_create_category", `{"name":"Cà phê","kind":"expense","wallet_ids":[]}`, "category_creation_proposal", []string{`{"name":"","kind":"expense"}`, `{"name":"Bad","kind":"unknown"}`}},
		{"propose_update_category", `{"category_id":"44444444-4444-4444-8444-444444444444","name":"Cà phê","kind":"expense","expected_version":1}`, "category_update_proposal", []string{`{"category_id":"bad","name":"Cà phê","kind":"expense","expected_version":1}`, `{"category_id":"44444444-4444-4444-8444-444444444444","name":"Cà phê","kind":"expense"}`}},
		{"propose_recategorize_transaction", `{"transaction_id":"33333333-3333-4333-8333-333333333333","category_id":"44444444-4444-4444-8444-444444444444","expected_version":1}`, "transaction_recategorize_proposal", []string{`{"transaction_id":"bad","category_id":"44444444-4444-4444-8444-444444444444","expected_version":1}`, `{"transaction_id":"33333333-3333-4333-8333-333333333333","category_id":"44444444-4444-4444-8444-444444444444"}`}},
	}
	for _, tc := range cases {
		tool, ok := registry.Lookup(tc.name)
		if !ok {
			t.Fatalf("missing %s", tc.name)
		}
		result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(tc.valid))
		if err != nil || result.Status != "proposed" || result.ViewKind != tc.view {
			t.Fatalf("%s valid proposal: result=%+v err=%v", tc.name, result, err)
		}
		var envelope map[string]any
		if json.Unmarshal(result.View, &envelope) != nil || envelope["action_id"] == "" {
			t.Fatalf("%s proposal has no durable action id", tc.name)
		}
		for _, raw := range tc.invalid {
			if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
				t.Fatalf("%s accepted invalid input %s", tc.name, raw)
			}
		}
	}
}

// Regression for the cross-layer contract defect found before real-API
// acceptance: TransactionHandler.validateTransactionInput returns HTTP 400
// when category_id is absent, so the create/update proposal tools must refuse
// the same shape instead of persisting a card the canonical handler cannot
// execute. occurred_at stays optional because the handler defaults an omitted
// instant to now.
func TestAdvisorTransactionProposalsRequireCategoryUUID(t *testing.T) {
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{}))
	create, ok := registry.Lookup("propose_create_transaction")
	if !ok {
		t.Fatal("propose_create_transaction missing")
	}
	update, ok := registry.Lookup("propose_update_transaction")
	if !ok {
		t.Fatal("propose_update_transaction missing")
	}
	walletID := "11111111-1111-4111-8111-111111111111"
	categoryID := "22222222-2222-4222-8222-222222222222"
	transactionID := "33333333-3333-4333-8333-333333333333"
	for _, raw := range []string{
		`{"wallet_id":"` + walletID + `","type":"expense","amount":35000}`,
		`{"wallet_id":"` + walletID + `","category_id":null,"type":"expense","amount":35000}`,
		`{"wallet_id":"` + walletID + `","category_id":"","type":"expense","amount":35000}`,
		`{"wallet_id":"` + walletID + `","category_id":"food","type":"expense","amount":35000}`,
	} {
		if _, err := create.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("a create proposal without a real category UUID must be rejected: %s", raw)
		}
	}
	for _, raw := range []string{
		`{"transaction_id":"` + transactionID + `","wallet_id":"` + walletID + `","type":"income","amount":100,"expected_version":1}`,
		`{"transaction_id":"` + transactionID + `","wallet_id":"` + walletID + `","category_id":null,"type":"income","amount":100,"expected_version":1}`,
		`{"transaction_id":"` + transactionID + `","wallet_id":"` + walletID + `","category_id":"food","type":"income","amount":100,"expected_version":1}`,
	} {
		if _, err := update.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("an update proposal without a real category UUID must be rejected: %s", raw)
		}
	}
	// The now-required category never makes the instant required: a proposal
	// with a category and no occurred_at stays valid and persists the
	// proposed category on the card the web confirm later dispatches.
	for _, tc := range []struct {
		tool AdvisorTool
		raw  string
		view string
	}{
		{tool: create, raw: `{"wallet_id":"` + walletID + `","category_id":"` + categoryID + `","type":"expense","amount":35000}`, view: "transaction_creation_proposal"},
		{tool: update, raw: `{"transaction_id":"` + transactionID + `","wallet_id":"` + walletID + `","category_id":"` + categoryID + `","type":"expense","amount":50000,"expected_version":1}`, view: "transaction_update_proposal"},
	} {
		result, err := tc.tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(tc.raw))
		if err != nil || result.Status != "proposed" || result.ViewKind != tc.view {
			t.Fatalf("a category-bearing proposal without occurred_at must stay valid: result=%+v err=%v", result, err)
		}
		var view struct {
			CategoryID *string `json:"category_id"`
		}
		if json.Unmarshal(result.View, &view) != nil || view.CategoryID == nil || *view.CategoryID != categoryID {
			t.Fatalf("the persisted proposal must carry the proposed category: %s", result.View)
		}
	}
}

func TestAdvisorUpdateProposalsDistinguishOmissionFromExplicitClear(t *testing.T) {
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{}))
	walletID := "11111111-1111-4111-8111-111111111111"
	categoryID := "22222222-2222-4222-8222-222222222222"
	parentID := "44444444-4444-4444-8444-444444444444"
	transactionID := "33333333-3333-4333-8333-333333333333"

	txnTool, _ := registry.Lookup("propose_update_transaction")
	omittedTxn, err := txnTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"transaction_id":"`+transactionID+`","wallet_id":"`+walletID+`","category_id":"`+categoryID+`","type":"expense","amount":50000,"expected_version":1}`))
	if err != nil {
		t.Fatalf("omitted transaction update rejected: %v", err)
	}
	var omittedTxnView map[string]any
	if err := json.Unmarshal(omittedTxn.View, &omittedTxnView); err != nil {
		t.Fatal(err)
	}
	for _, omittedKey := range []string{"occurred_at", "note", "included_in_reports"} {
		if _, present := omittedTxnView[omittedKey]; present {
			t.Fatalf("omitted %s must not be persisted into update_transaction view: %s", omittedKey, omittedTxn.View)
		}
	}

	clearNoteTxn, err := txnTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"transaction_id":"`+transactionID+`","wallet_id":"`+walletID+`","category_id":"`+categoryID+`","type":"expense","amount":50000,"note":"","included_in_reports":false,"expected_version":1}`))
	if err != nil {
		t.Fatalf("explicit clear note rejected: %v", err)
	}
	var clearNoteView map[string]any
	if err := json.Unmarshal(clearNoteTxn.View, &clearNoteView); err != nil {
		t.Fatal(err)
	}
	if note, ok := clearNoteView["note"].(string); !ok || note != "" {
		t.Fatalf("explicit clear note must persist as empty string: %s", clearNoteTxn.View)
	}
	if flag, ok := clearNoteView["included_in_reports"].(bool); !ok || flag {
		t.Fatalf("explicit included_in_reports=false must persist: %s", clearNoteTxn.View)
	}

	catTool, _ := registry.Lookup("propose_update_category")
	omittedCat, err := catTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"category_id":"`+categoryID+`","name":"Cà phê mới","kind":"expense","expected_version":1}`))
	if err != nil {
		t.Fatalf("omitted category update rejected: %v", err)
	}
	var omittedCatView map[string]any
	if err := json.Unmarshal(omittedCat.View, &omittedCatView); err != nil {
		t.Fatal(err)
	}
	for _, omittedKey := range []string{"parent_id", "wallet_ids", "icon_key"} {
		if _, present := omittedCatView[omittedKey]; present {
			t.Fatalf("omitted %s must not be persisted into update_category view: %s", omittedKey, omittedCat.View)
		}
	}

	clearCat, err := catTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"category_id":"`+categoryID+`","name":"Cà phê mới","kind":"expense","parent_id":"","wallet_ids":[],"icon_key":"tag","expected_version":1}`))
	if err != nil {
		t.Fatalf("explicit category clears rejected: %v", err)
	}
	var clearCatView map[string]any
	if err := json.Unmarshal(clearCat.View, &clearCatView); err != nil {
		t.Fatal(err)
	}
	if parent, ok := clearCatView["parent_id"].(string); !ok || parent != "" {
		t.Fatalf("explicit clear parent_id must persist as empty string: %s", clearCat.View)
	}
	if wallets, ok := clearCatView["wallet_ids"].([]any); !ok || len(wallets) != 0 {
		t.Fatalf("explicit clear wallet_ids must persist as empty array: %s", clearCat.View)
	}
	if icon, ok := clearCatView["icon_key"].(string); !ok || icon != "tag" {
		t.Fatalf("explicit icon_key must persist: %s", clearCat.View)
	}
	// Non-empty invalid parent_id is still rejected, while a valid UUID is accepted.
	if _, err := catTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"category_id":"`+categoryID+`","name":"Cà phê mới","kind":"expense","parent_id":"not-a-uuid","expected_version":1}`)); err == nil {
		t.Fatal("invalid non-empty parent_id must be rejected")
	}
	if _, err := catTool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"category_id":"`+categoryID+`","name":"Cà phê mới","kind":"expense","parent_id":"`+parentID+`","wallet_ids":["`+walletID+`"],"expected_version":1}`)); err != nil {
		t.Fatalf("valid explicit parent_id/wallet_ids rejected: %v", err)
	}
}

func TestAdvisorToolRejectsOwnerOverrideAndUnknownFields(t *testing.T) {
	reader := &financeReaderStub{bundle: entity.FactBundle{Results: []entity.FinanceResult{{QueryKey: "q1"}}}}
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(reader))
	tool, ok := registry.Lookup("get_finance_summary")
	if !ok {
		t.Fatal("summary tool missing")
	}
	_, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1", Timezone: "Asia/Ho_Chi_Minh"}, json.RawMessage(`{"range":{"from":"2026-09-01","to":"2026-09-30"},"owner_id":"other"}`))
	if err == nil {
		t.Fatal("model must not supply owner_id")
	}
}

func TestAdvisorGetTransactionUsesExactOwnerScopedID(t *testing.T) {
	reader := &financeReaderStub{bundle: entity.FactBundle{Results: []entity.FinanceResult{{QueryKey: "q1", ViewKind: "transaction_detail"}}}}
	registry := NewAdvisorToolRegistry(NewFinanceQueryService(reader))
	tool, ok := registry.Lookup("get_transaction")
	if !ok {
		t.Fatal("get_transaction tool missing")
	}
	_, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1", Timezone: "Asia/Ho_Chi_Minh"}, json.RawMessage(`{"transaction_id":"tx-1"}`))
	if err != nil {
		t.Fatal(err)
	}
	if reader.owner != "owner-1" || len(reader.queries) != 1 {
		t.Fatalf("unexpected query delegation: owner=%q queries=%+v", reader.owner, reader.queries)
	}
	query := reader.queries[0]
	if query.Kind != "get_transaction" || len(query.ObjectIDs) != 1 || query.ObjectIDs[0] != "tx-1" {
		t.Fatalf("unexpected transaction query: %+v", query)
	}
}

func TestAdvisorGetTransactionRequiresOneID(t *testing.T) {
	reader := &financeReaderStub{bundle: entity.FactBundle{Results: []entity.FinanceResult{{QueryKey: "q1"}}}}
	tool, _ := NewAdvisorToolRegistry(NewFinanceQueryService(reader)).Lookup("get_transaction")
	if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1", Timezone: "Asia/Ho_Chi_Minh"}, json.RawMessage(`{"transaction_id":""}`)); err == nil {
		t.Fatal("empty transaction id must be rejected")
	}
}

func TestAdvisorCategoryCatalogScopesOwnerAndBoundedFilters(t *testing.T) {
	reader := &financeReaderStub{bundle: entity.FactBundle{Results: []entity.FinanceResult{{QueryKey: "q1", ViewKind: "category_catalog"}}}}
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(reader)).Lookup("list_categories")
	if !ok {
		t.Fatal("list_categories tool missing")
	}
	walletID := "11111111-1111-4111-8111-111111111111"
	request := map[string]any{"kind": "expense", "wallet_ids": []string{walletID}, "limit": 100, "include_archived": true}
	if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, mustJSON(request)); err != nil {
		t.Fatal(err)
	}
	if reader.owner != "owner-1" || len(reader.queries) != 1 || reader.queries[0].CategoryFilter == nil {
		t.Fatalf("unexpected category query: owner=%q queries=%+v", reader.owner, reader.queries)
	}
	filter := reader.queries[0].CategoryFilter
	if filter.Kind != CategoryKindExpense || len(filter.WalletIDs) != 1 || filter.Limit != 100 || !filter.IncludeArchived {
		t.Fatalf("unexpected category filter: %+v", filter)
	}
	tooMany := make([]string, 21)
	for i := range tooMany {
		tooMany[i] = walletID
	}
	if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, mustJSON(map[string]any{"wallet_ids": tooMany})); err == nil {
		t.Fatal("catalog must reject more than 20 wallet filters")
	}
}

func TestAdvisorCategoryDetailRequiresUUID(t *testing.T) {
	tool, _ := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("get_category")
	if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage("{\"category_id\":\"not-a-uuid\"}")); err == nil {
		t.Fatal("category detail must reject malformed UUID")
	}
}

func mustJSON(value any) json.RawMessage {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return raw
}

func TestAdvisorWalletProposalValidatesAndDoesNotWrite(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("propose_create_wallet")
	if !ok {
		t.Fatal("wallet proposal tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage([]byte("{\"name\":\"Tiền mặt\",\"type\":\"basic\",\"opening_balance\":250000}")))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "proposed" || result.ViewKind != "wallet_creation_proposal" || !strings.Contains(string(result.View), "create_wallet") {
		t.Fatalf("unexpected wallet proposal: %+v", result)
	}
	var proposal struct {
		ActionID string `json:"action_id"`
	}
	if err := json.Unmarshal(result.View, &proposal); err != nil {
		t.Fatal(err)
	}
	if proposal.ActionID == "" {
		t.Fatal("wallet proposal must carry a durable action_id for replay-safe confirmation")
	}
	for _, raw := range []string{
		"{\"name\":\"Goal\",\"type\":\"goal\"}",
		"{\"name\":\"Card\",\"type\":\"credit\"}",
		"{\"name\":\"Cash\",\"type\":\"basic\",\"owner_id\":\"other\"}",
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage([]byte(raw))); err == nil {
			t.Fatalf("invalid wallet proposal must be rejected: %s", raw)
		}
	}
}

func TestAdvisorJarProposalValidatesAndDoesNotWrite(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("propose_create_jar")
	if !ok {
		t.Fatal("jar proposal tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"month":"2026-09","name":"Highlands","allocation_mode":"fixed","allocation_amount":800000}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "proposed" || result.ViewKind != "jar_creation_proposal" || !strings.Contains(string(result.View), "create_jar") {
		t.Fatalf("unexpected jar proposal: %+v", result)
	}
	var proposal struct {
		ActionID string `json:"action_id"`
		Month    string `json:"month"`
	}
	if err := json.Unmarshal(result.View, &proposal); err != nil {
		t.Fatal(err)
	}
	if proposal.ActionID == "" || proposal.Month != "2026-09" {
		t.Fatalf("jar proposal must carry action and month: %+v", proposal)
	}
	for _, raw := range []string{
		`{"month":"2026-09","name":"Bad","allocation_mode":"fixed"}`,
		`{"month":"2026-09","name":"Bad","allocation_mode":"percent","allocation_percent":101}`,
		`{"month":"2026-09","name":"Bad","allocation_mode":"none","allocation_amount":1}`,
		`{"month":"2026-09","name":"Bad","allocation_mode":"fixed","owner_id":"other"}`,
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid jar proposal must be rejected: %s", raw)
		}
	}
}

func TestAdvisorJarUpdateProposalValidatesAndDoesNotWrite(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("propose_update_jar")
	if !ok {
		t.Fatal("jar update proposal tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"jar_id":"11111111-1111-4111-8111-111111111111","month":"2026-09","name":"Highlands","allocation_mode":"percent","allocation_percent":20}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "proposed" || result.ViewKind != "jar_update_proposal" || !strings.Contains(string(result.View), "update_jar") {
		t.Fatalf("unexpected jar update proposal: %+v", result)
	}
	var proposal struct {
		ActionID string `json:"action_id"`
		JarID    string `json:"jar_id"`
		Month    string `json:"month"`
	}
	if err := json.Unmarshal(result.View, &proposal); err != nil {
		t.Fatal(err)
	}
	if proposal.ActionID == "" || proposal.JarID != "11111111-1111-4111-8111-111111111111" || proposal.Month != "2026-09" {
		t.Fatalf("jar update proposal must carry action, jar and month: %+v", proposal)
	}
	for _, raw := range []string{
		`{"jar_id":"","month":"2026-09","name":"Bad","allocation_mode":"none"}`,
		`{"jar_id":"11111111-1111-4111-8111-111111111111","month":"2026-09","name":"Bad","allocation_mode":"fixed"}`,
		`{"jar_id":"11111111-1111-4111-8111-111111111111","month":"2026-09","name":"Bad","allocation_mode":"percent","allocation_percent":101}`,
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid jar update proposal must be rejected: %s", raw)
		}
	}
}

func TestAdvisorBudgetProposalValidatesAndDoesNotWrite(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("propose_create_budget")
	if !ok {
		t.Fatal("budget proposal tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"name":"Ăn uống","limit_amount":4000000,"start_date":"2026-09-01","end_date":"2026-09-30"}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "proposed" || result.ViewKind != "budget_creation_proposal" || !strings.Contains(string(result.View), "create_budget") {
		t.Fatalf("unexpected budget proposal: %+v", result)
	}
	for _, raw := range []string{
		`{"name":"Bad","limit_amount":0,"start_date":"2026-09-01","end_date":"2026-09-30"}`,
		`{"name":"Bad","limit_amount":1,"start_date":"2026-09-30","end_date":"2026-09-01"}`,
		`{"name":"Bad","limit_amount":1,"start_date":"2026-09-01","end_date":"2026-09-30","wallet_id":"not-a-uuid"}`,
		`{"name":"Bad","limit_amount":1,"start_date":"2026-09-01","end_date":"2026-09-30","owner_id":"other"}`,
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid budget proposal must be rejected: %s", raw)
		}
	}
}

func TestAdvisorBudgetUpdateProposalValidatesAndDoesNotWrite(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("propose_update_budget")
	if !ok {
		t.Fatal("budget update proposal tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"budget_id":"11111111-1111-4111-8111-111111111111","name":"Ăn uống","limit_amount":5000000,"start_date":"2026-09-01","end_date":"2026-09-30"}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "proposed" || result.ViewKind != "budget_update_proposal" || !strings.Contains(string(result.View), "update_budget") {
		t.Fatalf("unexpected budget update proposal: %+v", result)
	}
	for _, raw := range []string{
		`{"budget_id":"bad","name":"Bad","limit_amount":1,"start_date":"2026-09-01","end_date":"2026-09-30"}`,
		`{"budget_id":"11111111-1111-4111-8111-111111111111","name":"Bad","limit_amount":1,"start_date":"2026-09-30","end_date":"2026-09-01"}`,
		`{"budget_id":"11111111-1111-4111-8111-111111111111","name":"Bad","limit_amount":1,"start_date":"2026-09-01","end_date":"2026-09-30","owner_id":"other"}`,
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid budget update proposal must be rejected: %s", raw)
		}
	}
}

func TestAdvisorProductHelpIsVersionedAndSourceIdentifiable(t *testing.T) {
	tool, ok := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("get_product_help")
	if !ok {
		t.Fatal("product help tool missing")
	}
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"query":"làm sao tạo ngân sách","max_results":2}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "ok" || result.ViewKind != "product_help" {
		t.Fatalf("unexpected product help result: %+v", result)
	}
	var view struct {
		Version string `json:"version"`
		Sources []struct {
			ID      string `json:"id"`
			Title   string `json:"title"`
			Excerpt string `json:"excerpt"`
		} `json:"sources"`
	}
	if err := json.Unmarshal(result.View, &view); err != nil {
		t.Fatal(err)
	}
	if view.Version == "" || len(view.Sources) == 0 || view.Sources[0].ID == "" || view.Sources[0].Title == "" || view.Sources[0].Excerpt == "" {
		t.Fatalf("product help must include versioned sources: %+v", view)
	}
	if len(view.Sources) > 2 {
		t.Fatalf("max_results was not applied: %d", len(view.Sources))
	}
}

func TestAdvisorProductHelpNoMatchDoesNotDumpHandbook(t *testing.T) {
	tool, _ := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("get_product_help")
	result, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(`{"query":"tính năng không tồn tại xyz"}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "not_found" || len(result.View) == 0 || strings.Contains(string(result.View), "handbook") {
		t.Fatalf("no-match must be explicit and bounded: %+v", result)
	}
}

func TestAdvisorProductHelpRejectsBoundsAndUnknownFields(t *testing.T) {
	tool, _ := NewAdvisorToolRegistry(NewFinanceQueryService(&financeReaderStub{})).Lookup("get_product_help")
	for _, raw := range []string{
		`{"query":""}`,
		`{"query":"x","max_results":0}`,
		`{"query":"x","max_results":6}`,
		"{\"query\":\"x\",\"owner_id\":\"other\"}",
	} {
		if _, err := tool.Execute(context.Background(), Principal{OwnerID: "owner-1"}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid product-help input accepted: %s", raw)
		}
	}
}
