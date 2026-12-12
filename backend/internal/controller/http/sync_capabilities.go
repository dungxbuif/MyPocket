package httpapi

import (
	"github.com/gin-gonic/gin"
	transactionrepo "github.com/mypocket/backend/internal/repository"
)

type SyncCapabilitiesResponse struct {
	ContractVersion                  int      `json:"contract_version"`
	Enabled                          bool     `json:"enabled"`
	Operations                       []string `json:"operations"`
	ReceiptMetadata                  string   `json:"receipt_metadata"`
	IdempotencyKeyRequiredForOffline bool     `json:"idempotency_key_required_for_offline"`
	LegacyUnkeyedOnline              bool     `json:"legacy_unkeyed_online"`
	TransactionCreateContext         string   `json:"transaction_create_context"`
	// ClientIDs: transaction creates honour client generated identifiers.
	ClientIDs bool `json:"client_ids"`
	// VersionedWrites: Mutation-Contract 2 edits and deletes are replay-safe and version checked.
	VersionedWrites bool `json:"versioned_writes"`
	// Features lists optional server capabilities; clients show matching UI only when listed.
	Features []string `json:"features"`
}

// SyncCapabilities godoc
// @Summary Inspect durable offline-create contract support
// @Description JWT/session or full-owner API key required. This read-only endpoint advertises configured implementation, not database health. Old-server404/disabled/unsupported version must block outbox sends. No-header online creates remain legacy and unsafe to retry.
// @Tags Transactions
// @Produce json
// @Security BearerAuth
// @Success 200 {object} Response{data=SyncCapabilitiesResponse}
// @Failure 401 {object} Problem
// @Router /api/v1/sync/capabilities [get]
func (h *TransactionHandler) SyncCapabilities(c *gin.Context) {
	// Capability state is deployment-sensitive: caching a previous enabled
	// response could authorize an offline drain after the server has rolled the
	// contract back. Keep this read fresh at every foreground sync attempt.
	c.Header("Cache-Control", "no-store")
	response := SyncCapabilitiesResponse{
		ContractVersion: 1, Operations: []string{}, ReceiptMetadata: "/meta/mutation",
		IdempotencyKeyRequiredForOffline: true, LegacyUnkeyedOnline: true,
		Features: []string{"transaction_details_v1"},
	}
	if h != nil && h.Transactions != nil && h.Transfers != nil {
		if _, ok := h.Transactions.(transactionrepo.TransactionCreateMutationRepository); ok {
			response.Enabled = true
			response.TransactionCreateContext = "explicit_travel_v1"
			response.Operations = []string{"transaction.create", "transfer.create"}
			response.ClientIDs = true
			if _, versioned := h.Transactions.(transactionrepo.MutationReceiptRepository); versioned {
				response.VersionedWrites = true
				response.Operations = append(response.Operations, versionedOperations...)
				response.Features = append(response.Features, "transaction_reminders_v1")
			}
		}
	}
	if response.Enabled && h.Travel != nil {
		// Travel writes are replay-safe without row versions: creates carry the client id and
		// every other write sets an absolute state.
		response.Operations = append(response.Operations, travelOperations...)
		response.Features = append(response.Features, "travel_offline_v1")
	}
	OK(c, response)
}

// travelOperations are the outbox operations for travel events (feature travel_offline_v1).
var travelOperations = []string{"travel.create", "travel.update", "travel.delete", "travel.activate", "travel.deactivate", "travel.complete", "travel.reopen"}
