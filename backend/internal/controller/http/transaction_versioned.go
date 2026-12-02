package httpapi

// Mutation-Contract 2: writes the offline client can safely send again.
// Every request carries an Idempotency-Key; edits and deletes also carry
// expected_version. Requests without the header are handled exactly as before.

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	transactionrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
)

const (
	mutationContractHeader  = "Mutation-Contract"
	mutationContractVersion = "2"

	operationTransactionUpdate = "transaction.update"
	operationTransactionDelete = "transaction.delete"
	operationTransactionTravel = "transaction.travel"
	operationTransferUpdate    = "transfer.update"
	operationTransferDelete    = "transfer.delete"
	operationAdjustmentCreate  = "adjustment.create"
)

var versionedOperations = []string{
	operationTransactionUpdate, operationTransactionDelete, operationTransactionTravel,
	operationTransferUpdate, operationTransferDelete, operationAdjustmentCreate,
}

func usesMutationContract(c *gin.Context) bool {
	return c.GetHeader(mutationContractHeader) == mutationContractVersion
}

type MutationResource struct {
	Type    string `json:"type"`
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

// mutationOutcome is what a receipt stores: the response body and the rows it touched.
type mutationOutcome struct {
	Data      any                `json:"data"`
	Resources []MutationResource `json:"resources"`
}

func transactionOutcome(data any, rows ...entity.Transaction) mutationOutcome {
	outcome := mutationOutcome{Data: data, Resources: make([]MutationResource, 0, len(rows))}
	for _, row := range rows {
		outcome.Resources = append(outcome.Resources, MutationResource{Type: "transaction", ID: row.ID, Version: maxTransactionVersion(row.Version)})
	}
	return outcome
}

type versionedMutation struct {
	repository       transactionrepo.MutationReceiptRepository
	owner, operation string
	key, hash        string
	// firstStatus answers the request that performed the write; a replay is always 200.
	firstStatus int
	failure     func(*gin.Context, error)
}

func (h *TransactionHandler) beginMutation(c *gin.Context, owner, operation, target string, input any) (*versionedMutation, bool) {
	return beginReceipt(c, h.Transactions, owner, operation, target, input, http.StatusOK, versionedFailure)
}

// beginReceipt validates the key and answers a replay immediately. The hash covers the
// operation, the target and the whole typed body, including expected_version.
func beginReceipt(c *gin.Context, writer any, owner, operation, target string, input any, firstStatus int, failure func(*gin.Context, error)) (*versionedMutation, bool) {
	keys := c.Request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !validIdempotencyKey(keys[0]) {
		Fail(c, http.StatusBadRequest, Problem{Code: "INVALID_IDEMPOTENCY_KEY", Title: problemTitleBadRequest, Detail: "Idempotency-Key phải là một giá trị ASCII, dài từ 1 đến 128 byte."})
		return nil, false
	}
	repository, ok := writer.(transactionrepo.MutationReceiptRepository)
	if !ok {
		Fail(c, http.StatusServiceUnavailable, Problem{Code: "mutation_unavailable", Title: problemTitleInternalServer, Detail: "Chưa thể xử lý yêu cầu có khóa chống trùng."})
		return nil, false
	}
	mutation := &versionedMutation{repository: repository, owner: owner, operation: operation, key: keys[0], firstStatus: firstStatus, failure: failure,
		hash: hashMutationInput(map[string]any{"operation": operation, "target": target, "input": input})}
	stored, replayed, err := repository.ReplayReceipt(owner, operation, mutation.key, mutation.hash)
	if err != nil {
		failure(c, err)
		return nil, false
	}
	if replayed {
		mutation.respond(c, stored, true)
		return nil, false
	}
	return mutation, true
}

func (m *versionedMutation) apply(c *gin.Context, write func(transactionrepo.VersionedWriter) (mutationOutcome, error)) {
	stored, replayed, err := m.repository.ApplyWithReceipt(m.owner, m.operation, m.key, m.hash, func(writer transactionrepo.VersionedWriter) (any, error) {
		return write(writer)
	})
	if err != nil {
		m.failure(c, err)
		return
	}
	m.respond(c, stored, replayed)
}

func (m *versionedMutation) respond(c *gin.Context, stored json.RawMessage, replayed bool) {
	var outcome struct {
		Data      json.RawMessage    `json:"data"`
		Resources []MutationResource `json:"resources"`
	}
	if err := json.Unmarshal(stored, &outcome); err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	status := m.firstStatus
	if replayed {
		status = http.StatusOK
	}
	c.JSON(status, Response{Data: outcome.Data, Meta: gin.H{"mutation": gin.H{
		"operation": m.operation, "idempotency_key": m.key, "status": "applied", "replayed": replayed, "resources": outcome.Resources,
	}}})
}

func validIdempotencyKey(key string) bool {
	if strings.TrimSpace(key) == "" || len(key) > 128 {
		return false
	}
	for _, character := range key {
		if character < 32 || character > 126 {
			return false
		}
	}
	return true
}

func versionedFailure(c *gin.Context, err error) {
	if createReceiptFailure(c, err) {
		return
	}
	switch {
	case errors.Is(err, transactionrepo.ErrTransactionVersionConflict):
		Fail(c, http.StatusConflict, Problem{Code: "VERSION_CONFLICT", Title: problemTitleBadRequest, Detail: transactionVersionMessage})
	case errors.Is(err, gorm.ErrRecordNotFound), errors.Is(err, transactionrepo.ErrTransferNotFound):
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
	case errors.Is(err, transactionrepo.ErrCategoryInactive):
		categoryInactive(c)
	case errors.Is(err, transactionrepo.ErrTransactionObligationConflict):
		Fail(c, http.StatusUnprocessableEntity, Problem{Code: "obligation_repayment_conflict", Title: problemTitleBadRequest, Detail: "Giao dịch đang là một lần trả gốc; thay đổi này sẽ làm khoản vay không còn hợp lệ."})
	case errors.Is(err, transactionrepo.ErrTransactionPortfolioConflict):
		Fail(c, http.StatusUnprocessableEntity, Problem{Code: "portfolio_trade_link_conflict", Title: problemTitleBadRequest, Detail: "Giao dịch tiền của danh mục chỉ được thay đổi qua bản sửa giao dịch đầu tư."})
	case errors.Is(err, transactionrepo.ErrTravelNotFound):
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến không tồn tại hoặc không thuộc tài khoản."})
	case errors.Is(err, transactionrepo.ErrTravelTransaction):
		transactionBadRequest(c, "Chuyến không áp dụng cho giao dịch này.")
	case errors.Is(err, transactionrepo.ErrAdjustmentInvalid), errors.Is(err, transactionrepo.ErrAdjustmentWalletInvalid):
		transactionBadRequest(c, "Điều chỉnh số dư không hợp lệ.")
	case errors.Is(err, transactionrepo.ErrTransferInvalid), errors.Is(err, transactionrepo.ErrTransferWalletInvalid):
		transactionBadRequest(c, "Chuyển ví không hợp lệ.")
	case errors.Is(err, transactionrepo.ErrTransferPairInvalid):
		Fail(c, http.StatusUnprocessableEntity, Problem{Code: "transfer_pair_invalid", Title: problemTitleBadRequest, Detail: "Cặp giao dịch chuyển ví không hợp lệ."})
	case isDuplicateID(err):
		clientIDConflict(c)
	default:
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
	}
}

func isDuplicateID(err error) bool {
	return errors.Is(err, transactionrepo.ErrClientIDConflict) || (err != nil && strings.Contains(err.Error(), "SQLSTATE 23505") && strings.Contains(err.Error(), "transactions_pkey"))
}

// The response never says whose row holds the identifier.
func clientIDConflict(c *gin.Context) {
	Fail(c, http.StatusConflict, Problem{Code: "ID_CONFLICT", Title: problemTitleBadRequest, Detail: "Mã định danh đã được sử dụng."})
}

// clientID accepts an optional client generated UUID. It is only honoured on a keyed
// request, where a retry replays the receipt instead of colliding with itself.
func clientID(c *gin.Context, value *string, keyed bool) (string, bool) {
	if value == nil {
		return uuid.NewString(), true
	}
	parsed, err := uuid.Parse(*value)
	if err != nil || parsed.String() != strings.ToLower(*value) || !keyed {
		transactionBadRequest(c, "Mã định danh phải là UUID và đi kèm Idempotency-Key.")
		return "", false
	}
	return parsed.String(), true
}

func requireExpectedVersion(c *gin.Context, version *int64) bool {
	if version != nil && *version > 0 {
		return true
	}
	transactionBadRequest(c, "expected_version dương là bắt buộc.")
	return false
}

// ordinaryMutationGuard explains why a row cannot be changed through the ordinary routes.
func ordinaryMutationGuard(row *entity.Transaction, deleting bool) string {
	switch {
	case row.TransferID != nil:
		return "Giao dịch chuyển ví phải được thay đổi theo cặp."
	case row.CreditKind != nil:
		return transactionCreditWalletMessage
	case row.Type == entity.TransactionTypeAdjustment && !deleting:
		// An adjustment cannot be edited (record a new one instead) but it can be deleted: the balance
		// is derived from the ledger, so deleting it restores the balance it had before.
		return "Điều chỉnh số dư không sửa được; hãy xóa nó hoặc tạo một điều chỉnh mới để bù trừ."
	}
	return ""
}

func (h *TransactionHandler) findOrdinary(c *gin.Context, owner, id string, deleting bool) (*entity.Transaction, bool) {
	existing, err := h.Transactions.Find(owner, id)
	if err != nil {
		versionedFailure(c, gorm.ErrRecordNotFound)
		return nil, false
	}
	if reason := ordinaryMutationGuard(existing, deleting); reason != "" {
		transactionBadRequest(c, reason)
		return nil, false
	}
	return existing, true
}

func (h *TransactionHandler) updateVersioned(c *gin.Context, owner string) {
	var input transactionInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return
	}
	if !requireExpectedVersion(c, input.ExpectedVersion) {
		return
	}
	id := c.Param("id")
	mutation, proceed := h.beginMutation(c, owner, operationTransactionUpdate, id, input)
	if !proceed {
		return
	}
	existing, ok := h.findOrdinary(c, owner, id, false)
	if !ok {
		return
	}
	// A stale edit is a conflict even when its old values would no longer validate.
	if maxTransactionVersion(existing.Version) != *input.ExpectedVersion {
		versionedFailure(c, transactionrepo.ErrTransactionVersionConflict)
		return
	}
	validated, occurredAt, valid := h.validateTransactionInput(c, owner, existing, input)
	if !valid {
		return
	}
	details, valid := bindTransactionDetails(c, validated)
	if !valid {
		return
	}
	updates := transactionUpdates(validated, occurredAt)
	details.applyToUpdates(updates)
	mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
		row, err := writer.UpdateWithVersion(owner, id, *input.ExpectedVersion, updates)
		if err != nil {
			return mutationOutcome{}, err
		}
		return transactionOutcome(row, *row), nil
	})
}

func transactionUpdates(input transactionInput, occurredAt time.Time) map[string]any {
	updates := map[string]any{"wallet_id": input.WalletID, "category_id": input.CategoryID, "jar_id": input.JarID, "type": input.Type, "amount": input.Amount, "occurred_at": occurredAt, "note": normalizeOptional(input.Note)}
	if input.IncludedInReports != nil {
		updates["included_in_reports"] = *input.IncludedInReports
	}
	return updates
}

func (h *TransactionHandler) deleteVersioned(c *gin.Context, owner string) {
	var input transactionDeleteInput
	if err := c.ShouldBindJSON(&input); err != nil || !requireExpectedVersionValue(input.ExpectedVersion) {
		transactionBadRequest(c, "expected_version dương là bắt buộc.")
		return
	}
	id := c.Param("id")
	mutation, proceed := h.beginMutation(c, owner, operationTransactionDelete, id, input)
	if !proceed {
		return
	}
	existing, ok := h.findOrdinary(c, owner, id, true)
	if !ok {
		return
	}
	mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
		if err := writer.DeleteWithVersion(owner, id, *input.ExpectedVersion); err != nil {
			return mutationOutcome{}, err
		}
		return transactionOutcome([]gin.H{{"id": existing.ID}}, *existing), nil
	})
}

func requireExpectedVersionValue(version *int64) bool { return version != nil && *version > 0 }

type travelVersionedInput struct {
	EventID         *string `json:"event_id"`
	ExpectedVersion *int64  `json:"expected_version"`
}

func (h *TransactionHandler) travelVersioned(c *gin.Context, owner string) {
	var input travelVersionedInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return
	}
	if !requireExpectedVersion(c, input.ExpectedVersion) {
		return
	}
	if input.EventID != nil && strings.TrimSpace(*input.EventID) == "" {
		input.EventID = nil
	}
	id := strings.TrimSpace(c.Param("id"))
	mutation, proceed := h.beginMutation(c, owner, operationTransactionTravel, id, input)
	if !proceed {
		return
	}
	mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
		row, err := writer.LinkTravelWithVersion(owner, id, input.EventID, *input.ExpectedVersion)
		if err != nil {
			return mutationOutcome{}, err
		}
		return transactionOutcome(row, *row), nil
	})
}

type transferVersionedInput struct {
	transferUpdateInput
	ExpectedVersion *int64 `json:"expected_version"`
}

func (h *TransactionHandler) updateTransferVersioned(c *gin.Context, owner string) {
	var input transferVersionedInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return
	}
	if !requireExpectedVersion(c, input.ExpectedVersion) {
		return
	}
	if input.Amount <= 0 || input.Amount > entity.MaxSafeMoneyAmount {
		transactionBadRequest(c, transactionAmountMessage)
		return
	}
	parsed, err := time.Parse(time.RFC3339, input.OccurredAt)
	if err != nil || !transactionTimeInRange(parsed) {
		transactionBadRequest(c, transactionDateMessage)
		return
	}
	transferID := strings.TrimSpace(c.Param("transfer_id"))
	mutation, proceed := h.beginMutation(c, owner, operationTransferUpdate, transferID, input)
	if !proceed {
		return
	}
	update := transactionrepo.TransferUpdate{Amount: input.Amount, OccurredAt: parsed.UTC(), Note: normalizeOptional(input.Note)}
	mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
		rows, err := writer.UpdateTransferWithVersion(owner, transferID, *input.ExpectedVersion, update)
		if err != nil {
			return mutationOutcome{}, err
		}
		return transactionOutcome(rows, rows...), nil
	})
}

func (h *TransactionHandler) deleteTransferVersioned(c *gin.Context, owner string) {
	var input transactionDeleteInput
	if err := c.ShouldBindJSON(&input); err != nil || !requireExpectedVersionValue(input.ExpectedVersion) {
		transactionBadRequest(c, "expected_version dương là bắt buộc.")
		return
	}
	transferID := strings.TrimSpace(c.Param("transfer_id"))
	mutation, proceed := h.beginMutation(c, owner, operationTransferDelete, transferID, input)
	if !proceed {
		return
	}
	mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
		rows, err := writer.DeleteTransferWithVersion(owner, transferID, *input.ExpectedVersion)
		if err != nil {
			return mutationOutcome{}, err
		}
		removed := make([]gin.H, 0, len(rows))
		for _, row := range rows {
			removed = append(removed, gin.H{"id": row.ID})
		}
		return transactionOutcome(removed, rows...), nil
	})
}
