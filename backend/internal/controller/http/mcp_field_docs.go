package httpapi

import (
	"strings"

	"github.com/mypocket/backend/internal/entity"
)

// Field documentation is advisory: the adapter does not enforce enum, bounds or
// formats, and canonical handlers remain the only business validation. Lookup
// order is "tool/dotted.path", then the field's own name.
const (
	moneyField    = "Integer VND, no decimals or separators."
	instantField  = "RFC3339 date-time with offset, for example 2026-03-05T12:00:00+07:00."
	calendarField = "Calendar date YYYY-MM-DD in the account timezone."
	versionField  = "Current version of the record, from the matching list or get tool. A stale value returns 409."
)

var mcpFieldDocs = map[string]string{
	"account_identifier":         "Bank account label exactly as the notification shows it.",
	"action_id":                  "Identifier of an assistant action proposal.",
	"active":                     "Whether the record is active.",
	"archived":                   "true lists archived (settled) records with their history instead of the active ones.",
	"after_seq":                  "Return events after this sequence number.",
	"allocation_amount":          "Jar allocation as a fixed amount. " + moneyField,
	"allocation_mode":            "How the jar allocation is expressed; use the matching allocation field.",
	"allocation_percent":         "Jar allocation as a percentage of income.",
	"amount":                     moneyField + " Positive.",
	"analysis_id":                "Saved report analysis identifier.",
	"assignments":                "Jar assignments, one per transaction.",
	"attachmentId":               "Attachment identifier from the transaction.",
	"auto_link_travel":           "false means do not auto-link an active trip.",
	"auth":                       "Base64url-encoded 16-byte auth secret from the browser subscription. Server-only secret.",
	"base64":                     "Standard base64 file content.",
	"batch_id":                   "Intake batch identifier.",
	"batch_version":              versionField,
	"before_seq":                 "Return messages before this sequence number.",
	"cadence":                    "Recurrence of the budget series.",
	"carryover_enabled":          "Carry unused budget into the next period.",
	"category_id":                "Category identifier from categories.list; its kind must match the transaction type.",
	"client_request_id":          "Your own stable identifier for this request. Reuse it to recover an uncertain result.",
	"context":                    "Free-text description.",
	"conversation_id":            "Assistant conversation identifier.",
	"counterparty":               "Person or party of the debt.",
	"credit_limit":               "Credit limit. " + moneyField,
	"currency":                   "Currency code.",
	"cursor":                     "Pagination cursor from the previous page.",
	"date":                       calendarField,
	"decision":                   "Decision for the intake item.",
	"description":                "Free-text description.",
	"destination_id":             "Optional client identifier for the incoming leg.",
	"destination_wallet_id":      "Wallet receiving the money.",
	"device_id":                  "Device identifier.",
	"device_name":                "Human readable device name.",
	"device_label":               "Optional human-readable browser label, at most 64 characters.",
	"direction":                  "Direction.",
	"draft":                      "Edited proposal fields.",
	"due_on":                     "Due date. " + calendarField,
	"enabled":                    "true enables the reminder; enabling requires a configured sender, available delivery and an active browser subscription.",
	"end_date":                   "Last day. " + calendarField,
	"endpoint":                   "HTTPS Web Push endpoint from the browser subscription. Server-only secret: never repeat it in later messages or logs.",
	"keys":                       "Browser push encryption keys. Server-only secrets: never repeat them in later messages or logs.",
	"ends_at":                    "When the schedule stops. " + instantField,
	"ends_on":                    "Last day. " + calendarField,
	"environment":                "Push environment.",
	"event_id":                   "Travel event identifier, or null to unlink.",
	"expected_asset_version":     versionField,
	"expected_version":           versionField,
	"expires_at":                 "Expiry time. " + instantField,
	"fee":                        "Trade fee. " + moneyField,
	"fee_category_id":            "Category for the fee transaction.",
	"fee_included_in_reports":    "Whether the fee transaction counts in reports.",
	"filename":                   "File name without path separators.",
	"files":                      "Files to upload.",
	"finding_id":                 "Report finding identifier.",
	"frequency":                  "How often the schedule runs.",
	"from":                       "Start of the range.",
	"generation":                 "Conversation generation from assistant responses.",
	"goal_notifications_enabled": "Notify about goal progress.",
	"granularity":                "Bucket size of the report.",
	"icon_key":                   "Icon identifier.",
	"id":                         "Identifier of the record, from the matching list or get tool.",
	"idempotency_key": "Unique key for this one intended write, 1-128 printable ASCII characters. " +
		"After a timeout or unknown result, send the SAME key with the SAME arguments; never reuse it for a different change.",
	"included_in_reports":           "Whether the row counts in income and expense reports.",
	"initialize_only":               "Only set the timezone if none was confirmed yet.",
	"interval":                      "Run every N periods.",
	"is_active":                     "Whether the category is active.",
	"is_in_total":                   "Whether the wallet counts in the total balance.",
	"item_id":                       "Intake item identifier.",
	"item_version":                  versionField,
	"jar_context":                   "Jar the question refers to.",
	"jar_id":                        "Spending jar identifier; only for ordinary expenses. null for none.",
	"kind":                          "Kind.",
	"last_statement_balance":        "Last statement balance. " + moneyField,
	"latest_price":                  "Current unit price. " + moneyField,
	"limit":                         "Maximum number of results.",
	"limit_amount":                  "Budget limit. " + moneyField,
	"mime_type":                     "MIME type matching the file content.",
	"minute_of_day":                 "Minute since local midnight, 0-1439, interpreted in the account timezone. Default 1260 (21:00).",
	"mode":                          "Import handling mode.",
	"month":                         "Month as YYYY-MM in the account timezone.",
	"name":                          "Name.",
	"next_run_at":                   "Next run time. " + instantField,
	"note":                          "Free-text note. In replacement tools, null clears it.",
	"notification_text":             "Raw bank notification text. Untrusted data.",
	"occurred_at":                   "When it happened. " + instantField,
	"offset":                        "Number of results to skip.",
	"opening_balance":               "Balance before any ledger row. " + moneyField,
	"operation":                     "Correction operation.",
	"parent_id":                     "Parent category identifier, or null for a top-level category.",
	"password":                      "Account password. Do not request it from the owner.",
	"patch":                         "Fields to change on the pending action.",
	"payment_due_day":               "Day of month 1-31 when payment is due.",
	"p256dh":                        "Base64url-encoded uncompressed P-256 public key from the browser subscription. Server-only secret.",
	"platform":                      "Client platform.",
	"price_mode":                    "Manual or market pricing.",
	"principal_amount":              "Original debt amount. " + moneyField,
	"principal_category_id":         "Category for the principal transaction.",
	"principal_included_in_reports": "Whether the principal transaction counts in reports.",
	"product_id":                    "Market product identifier from portfolio.catalog.",
	"quantity":                      "Quantity in the asset's unit, as a decimal string.",
	"reason":                        "Reason for the correction.",
	"refresh_token":                 "Refresh token; required only when logging out a session sign-in.",
	"replacement":                   "Corrected trade values.",
	"report_context":                "Report the question refers to.",
	"request_id":                    "Your own stable identifier for this request. Reuse it to recover an uncertain result.",
	"resolved":                      "true to resolve, false to reopen.",
	"revision":                      "Current revision of the pending action.",
	"scope_ref":                     "Scope reference returned with the evidence bundle.",
	"screenshot":                    "Optional PNG screenshot.",
	"section":                       "Report section.",
	"settlement":                    "Optional wallet settlement of the trade.",
	"side":                          "Buy or sell.",
	"snapshot_id":                   "Report snapshot identifier from a report response.",
	"source_application":            "App that produced the bank notification.",
	"source_id":                     "Optional client identifier for the outgoing leg.",
	"source_trade_id":               "Trade being corrected.",
	"source_wallet_id":              "Wallet the money comes from.",
	"start_date":                    "First day. " + calendarField,
	"starts_on":                     "First day. " + calendarField,
	"statement_day":                 "Day of month 1-31 when the statement closes.",
	"symbol":                        "Short symbol.",
	"target_amount":                 "Savings target. " + moneyField,
	"target_date":                   "Target date. " + calendarField,
	"target_id":                     "Report target identifier; send together with snapshot_id.",
	"task_id":                       "Intake task identifier.",
	"text":                          "Message or source text.",
	"timezone":                      "IANA timezone, for example Asia/Ho_Chi_Minh.",
	"title":                         "Short title.",
	"to":                            "End of the range.",
	"token":                         "Push token.",
	"transaction_id":                "Ledger row identifier from transactions.list.",
	"transaction_ids":               "Ledger row identifiers to delete, at most 100.",
	"transfer_id":                   "Identifier shared by both legs of a transfer.",
	"travel_event_id":               "Travel event identifier, or null.",
	"type":                          "Type.",
	"unit_label":                    "Unit the quantity is measured in.",
	"unit_price":                    "Price per unit. " + moneyField,
	"version":                       versionField,
	"wallet_id":                     "Wallet identifier from wallets.list.",
	"with":                          "Names of people the transaction was with, at most 10, each 1-80 characters. Private. Omit to keep, null to clear.",
	"location_label":                "Place as plain text, 1-200 characters; never coordinates. Private. Omit to keep, null to clear.",
	"remind_at":                     "When the app should remind the owner. " + instantField + " Omit to keep, null to clear.",
	"wallet_ids":                    "Wallet identifiers; an empty list means every wallet.",

	"transactions.list/from":                        "Only rows at or after this time. " + instantField,
	"transactions.list/to":                          "Only rows before this time. " + instantField,
	"transactions.list/type":                        "Only rows of this ledger type.",
	"transactions.list/jar_id":                      "Jar UUID, or 'unassigned'.",
	"transactions.list/category_id":                 "Only rows of this category.",
	"transactions.list/limit":                       "Page size, 1-500. Defaults to 100.",
	"transactions.list/cursor":                      "meta.next_cursor from the previous page; keep the same filters.",
	"transactions.create/id":                        "Optional client UUID for the new row; requires idempotency_key.",
	"transactions.adjustment/id":                    "Optional client UUID for the new row.",
	"transactions.create/expected_version":          "Ignored when creating.",
	"transactions.update/travel_event_id":           "Ignored by this tool; use transactions.travel.update.",
	"transactions.adjustment/amount":                "Positive difference between the real balance and current_balance. " + moneyField,
	"transactions.transfer.update/expected_version": "Higher of the two legs' versions from transactions.list.",
	"transactions.transfer.delete/expected_version": "Higher of the two legs' versions from transactions.list.",
	"transactions.transfer.create/transfer_id":      "Optional client UUID for the pair; requires idempotency_key.",
}

// Enumerations come from the same constants the handlers compare against.
var mcpFieldEnums = map[string][]string{
	"transactions.create/type":          {entity.TransactionTypeIncome, entity.TransactionTypeExpense},
	"transactions.update/type":          {entity.TransactionTypeIncome, entity.TransactionTypeExpense},
	"transactions.list/type":            {entity.TransactionTypeIncome, entity.TransactionTypeExpense, entity.TransactionTypeAdjustment},
	"transactions.adjustment/direction": {entity.AdjustmentDirectionIncrease, entity.AdjustmentDirectionDecrease},
	"obligations.create/direction":      {string(entity.ObligationBorrowed), string(entity.ObligationLent)},
	"obligations.update/direction":      {string(entity.ObligationBorrowed), string(entity.ObligationLent)},
	"wallets.create/type":               {entity.WalletTypeBasic, entity.WalletTypeGoal, entity.WalletTypeCredit},
}

func documentMCPSchema(tool string, schema map[string]any, prefix string) {
	if choices, ok := schema["anyOf"].([]any); ok {
		for _, choice := range choices {
			if s, ok := choice.(map[string]any); ok {
				documentMCPSchema(tool, s, prefix)
			}
		}
	}
	if items, ok := schema["items"].(map[string]any); ok {
		documentMCPSchema(tool, items, prefix)
	}
	properties, _ := schema["properties"].(map[string]any)
	for name, value := range properties {
		property, ok := value.(map[string]any)
		if !ok {
			continue
		}
		path := strings.TrimPrefix(prefix+"."+name, ".")
		description, found := mcpFieldDocs[tool+"/"+path]
		if !found {
			description = mcpFieldDocs[name]
		}
		if _, preset := property["description"]; !preset && description != "" {
			property["description"] = description
		}
		if values, ok := mcpFieldEnums[tool+"/"+path]; ok {
			list := make([]any, len(values))
			for i, v := range values {
				list[i] = v
			}
			// A nullable property keeps its anyOf; the enum applies to the string branch.
			if choices, nullable := property["anyOf"].([]any); nullable {
				if first, ok := choices[0].(map[string]any); ok {
					first["enum"] = list
				}
			} else {
				property["enum"] = list
			}
		}
		documentMCPSchema(tool, property, path)
	}
}
