package httpapi

import (
	"fmt"
	"strings"
)

// Operation classes drive MCP annotations. They are hints for hosts, never authorization.
const (
	mcpClassRead     = "read"
	mcpClassCreate   = "create"
	mcpClassUpdate   = "update"
	mcpClassDestroy  = "destroy"
	mcpClassExternal = "external"
)

// Replay describes what the canonical handler does when the same call is repeated.
const (
	mcpReplayNone      = "none"       // no replay protection: read back before repeating
	mcpReplayReceipt   = "receipt"    // the same idempotency_key replays the first result
	mcpReplayVersioned = "versioned"  // receipt plus a required expected_version
	mcpReplayRequestID = "request_id" // the caller's own request identifier in the arguments recovers the result
	mcpReplayRead      = "read"
)

const mcpIdempotencyArgument = "idempotency_key"

// Handlers that only honour a key under Mutation-Contract 2.
var mcpVersionedOperations = map[string][]string{
	"transactions.update":          {"wallet_id", "category_id", "type", "amount", "occurred_at", "note", "jar_id", "expected_version"},
	"transactions.delete":          {"expected_version"},
	"transactions.travel.update":   {"event_id", "expected_version"},
	"transactions.transfer.update": {"amount", "occurred_at", "note", "expected_version"},
	"transactions.transfer.delete": {"expected_version"},
	"transactions.adjustment":      {"wallet_id", "amount", "direction"},
}

var mcpRequiredKeyOperations = []string{
	"budget_series.create", "budget_series.update", "budget_series.stop", "portfolio.trade.correct",
	"advisor.reset", "notification_import.submit", "notification_import.approve",
}

var mcpOptionalKeyOperations = []string{
	"wallets.create", "categories.create", "budgets.create", "jars.create", "transactions.create",
	"transactions.transfer.create", "obligations.create", "credit.entry.create", "credit.payment.create",
	"portfolio.asset.create", "portfolio.trade.create",
}

var mcpRequestIDOperations = map[string]bool{
	"ai_entry.process": true, "advisor.messages": true, "advisor.messages_async": true,
	"advisor.entry.create": true, "reports.analysis.create": true,
}

var mcpExternalOperations = map[string]bool{
	"ai_entry.process": true, "advisor.messages": true, "advisor.messages_async": true,
	"advisor.entry.create": true, "reports.analysis.create": true,
}

func mcpOperationClass(name, method string) string {
	switch {
	case method == "GET" || name == "portfolio.trade.preview_correction":
		return mcpClassRead
	case mcpExternalOperations[name]:
		return mcpClassExternal
	}
	last := name[strings.LastIndex(name, ".")+1:]
	switch last {
	case "delete", "remove", "revoke", "revoke_all", "logout", "reset", "bulk_delete", "archive", "unlink", "reject", "cancel", "stop":
		return mcpClassDestroy
	case "approve", "confirm", "decide", "activate", "deactivate", "read", "replace", "set_resolution":
		return mcpClassUpdate
	}
	if method == "PATCH" || method == "PUT" {
		return mcpClassUpdate
	}
	return mcpClassCreate
}

// applyMCPAgentContract adds the agent-facing metadata to one canonical operation.
func applyMCPAgentContract(op *ExternalOperation) {
	op.Class = mcpOperationClass(op.Name, op.Method)
	properties := op.InputSchema["properties"].(map[string]any)
	var required []string
	if existing, ok := op.InputSchema["required"].([]string); ok {
		required = existing
	}
	switch {
	case op.Class == mcpClassRead:
		op.Replay = mcpReplayRead
	case mcpRequestIDOperations[op.Name]:
		op.Replay = mcpReplayRequestID
	default:
		op.Replay = mcpReplayNone
	}
	if fields, ok := mcpVersionedOperations[op.Name]; ok {
		op.Replay, op.Idempotency, op.MutationContract = mcpReplayVersioned, "required", true
		if op.Name == "transactions.adjustment" {
			op.Replay = mcpReplayReceipt
		}
		required = append(required, fields...)
	}
	for _, name := range mcpRequiredKeyOperations {
		if name == op.Name {
			op.Replay, op.Idempotency = mcpReplayReceipt, "required"
		}
	}
	for _, name := range mcpOptionalKeyOperations {
		if name == op.Name {
			op.Replay, op.Idempotency = mcpReplayReceipt, "optional"
		}
	}
	if op.Idempotency != "none" {
		properties[mcpIdempotencyArgument] = map[string]any{"type": "string", "minLength": 1, "maxLength": 128}
		if op.Idempotency == "required" {
			required = append(required, mcpIdempotencyArgument)
		}
	}
	if len(required) > 0 {
		op.InputSchema["required"] = required
	}
	documentMCPSchema(op.Name, op.InputSchema, "")
	doc := mcpToolDocs[op.Name]
	op.Title = doc.Title
	op.Description = mcpDescription(*op, doc)
}

func mcpDescription(op ExternalOperation, doc mcpToolDoc) string {
	lines := []string{doc.Text}
	switch op.Replay {
	case mcpReplayReceipt:
		if op.Idempotency == "required" {
			lines = append(lines, "Retry: idempotency_key is required; after an unknown result repeat with the same key and arguments.")
		} else {
			lines = append(lines, "Retry: send idempotency_key. Without it a repeated call writes again.")
		}
	case mcpReplayVersioned:
		lines = append(lines, "Retry: requires expected_version and idempotency_key; after an unknown result repeat with the same key and arguments.")
	case mcpReplayRequestID:
		lines = append(lines, "Retry: keep your request identifier and read the result before sending anything new.")
	case mcpReplayNone:
		lines = append(lines, "Retry: NOT replay-safe. After an unknown result read the data back before repeating.")
	}
	if op.Class == mcpClassDestroy {
		lines = append(lines, "Destructive: get the owner's explicit confirmation naming the target.")
	}
	lines = append(lines, "REST: "+op.Method+" "+op.PathTemplate)
	return strings.Join(lines, "\n")
}

// takeMCPIdempotencyArgument moves the argument into the header key, so the REST
// body (and therefore its stored request hash) never contains it.
func takeMCPIdempotencyArgument(arguments map[string]any, metaKey string) (string, error) {
	value, present := arguments[mcpIdempotencyArgument]
	if !present {
		return metaKey, nil
	}
	delete(arguments, mcpIdempotencyArgument)
	key, ok := value.(string)
	if !ok || !validMCPIdempotencyKey(key) {
		return "", fmt.Errorf("invalid idempotency key")
	}
	if metaKey != "" && metaKey != key {
		return "", fmt.Errorf("conflicting idempotency keys")
	}
	return key, nil
}

func validMCPIdempotencyKey(key string) bool {
	if len(key) < 1 || len(key) > 128 || strings.TrimSpace(key) == "" {
		return false
	}
	for _, r := range key {
		if r < 32 || r > 126 {
			return false
		}
	}
	return true
}
