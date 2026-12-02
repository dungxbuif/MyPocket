package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	categoryrepo "github.com/mypocket/backend/internal/repository"
	transactionrepo "github.com/mypocket/backend/internal/repository"
	walletrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/gorm"
)

const (
	transactionUnauthorizedMessage        = "chưa đăng nhập"
	transactionAmountMessage              = "số tiền phải lớn hơn 0 và không vượt quá 9.007.199.254.740.991"
	transactionTypeMessage                = "loại giao dịch không hợp lệ"
	transactionWalletMessage              = "ví không tồn tại hoặc không thuộc tài khoản"
	transactionCreditWalletMessage        = "ví tín dụng cần luồng giao dịch tín dụng riêng"
	transactionCategoryRequiredMessage    = "hãy chọn nhóm cho giao dịch"
	transactionCategoryMessage            = "nhóm không phù hợp với loại giao dịch"
	transactionDateMessage                = "thời điểm giao dịch không hợp lệ"
	transactionNotFoundMessage            = "không tìm thấy giao dịch"
	transactionLoadMessage                = "không đọc được giao dịch"
	transactionSaveMessage                = "không lưu được giao dịch"
	transactionVersionMessage             = "giao dịch đã thay đổi, hãy tải lại trước khi lưu"
	transactionAdjustmentDirectionMessage = "hướng điều chỉnh số dư không hợp lệ"
	transactionBulkDeleteLimit            = 100
)

type TransactionHandler struct {
	Transactions transactionrepo.TransactionRepository
	Wallets      walletrepo.WalletRepository
	Categories   categoryrepo.CategoryRepository
	Users        categoryrepo.UserRepository
	Jars         categoryrepo.JarRepository
	Transfers    transactionrepo.TransferRepository
	Travel       transactionrepo.TravelRepository
}

type transactionInput struct {
	WalletID          string  `json:"wallet_id"`
	CategoryID        *string `json:"category_id"`
	JarID             *string `json:"jar_id"`
	Type              string  `json:"type"`
	Amount            int64   `json:"amount"`
	OccurredAt        string  `json:"occurred_at"`
	Note              *string `json:"note"`
	IncludedInReports *bool   `json:"included_in_reports"`
	TravelEventID     *string `json:"travel_event_id"`
	ExpectedVersion   *int64  `json:"expected_version,omitempty"`
	// Optional details (S1). Omitted means unchanged on edit; null clears.
	With          json.RawMessage `json:"with,omitempty" swaggertype:"array,string"`
	LocationLabel json.RawMessage `json:"location_label,omitempty" swaggertype:"string"`
	RemindAt      json.RawMessage `json:"remind_at,omitempty" swaggertype:"string" format:"date-time"`
}

type transactionCreateInput struct {
	transactionInput
	// ID lets an offline client reference the row before it syncs; requires Idempotency-Key.
	ID *string `json:"id,omitempty"`
	// False freezes explicit no-trip/selected-trip intent; omitted keeps online defaults.
	AutoLinkTravel *bool `json:"auto_link_travel,omitempty"`
}

func NewTransactionHandler(transactions transactionrepo.TransactionRepository, wallets walletrepo.WalletRepository, categories categoryrepo.CategoryRepository) *TransactionHandler {
	handler := &TransactionHandler{Transactions: transactions, Wallets: wallets, Categories: categories}
	if transfers, ok := transactions.(transactionrepo.TransferRepository); ok {
		handler.Transfers = transfers
	}
	return handler
}

type transferInput struct {
	TransferID          *string `json:"transfer_id,omitempty"`
	SourceID            *string `json:"source_id,omitempty"`
	DestinationID       *string `json:"destination_id,omitempty"`
	SourceWalletID      string  `json:"source_wallet_id"`
	DestinationWalletID string  `json:"destination_wallet_id"`
	Amount              int64   `json:"amount"`
	OccurredAt          string  `json:"occurred_at"`
	Note                *string `json:"note"`
}

type transferUpdateInput struct {
	Amount     int64   `json:"amount"`
	OccurredAt string  `json:"occurred_at"`
	Note       *string `json:"note"`
}

type adjustmentInput struct {
	ID         *string `json:"id,omitempty"`
	WalletID   string  `json:"wallet_id"`
	Amount     int64   `json:"amount"`
	Direction  string  `json:"direction"`
	OccurredAt string  `json:"occurred_at"`
	Note       *string `json:"note"`
}

type bulkDeleteInput struct {
	TransactionIDs []string `json:"transaction_ids"`
}

type transactionDeleteInput struct {
	ExpectedVersion *int64 `json:"expected_version,omitempty"`
}

type travelTransactionInput struct {
	EventID *string `json:"event_id"`
}

// CreateTransfer godoc
// @Summary Create an atomic internal wallet transfer
// @Description Supply a stable Idempotency-Key for durable replay. Missing key is legacy online-only behavior, not safe automatic retry. Replay keeps the original data array and adds meta.mutation.
// @Description Accepts JWT/session or a full-owner user API key. Legacy scope metadata does not restrict access; owner/domain validation still applies.
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param transfer body transferInput true "Internal transfer input"
// @Param Idempotency-Key header string false "One ASCII key, 1-128 bytes, reused with the same typed request"
// @Success 201 {object} CreateTransferResponse
// @Success 200 {object} CreateTransferResponse
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Failure 501 {object} Problem
// @Failure 409 {object} Problem
// @Failure 503 {object} Problem
// @Router /api/v1/transactions/transfer [post]
func (h *TransactionHandler) CreateTransfer(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Transfers == nil {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "luồng chuyển ví chưa được cấu hình"})
		return
	}
	var input transferInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	receipt, handled := h.prepareCreateReceipt(c, owner, "transfer.create", input)
	if handled {
		return
	}
	input.SourceWalletID, input.DestinationWalletID = strings.TrimSpace(input.SourceWalletID), strings.TrimSpace(input.DestinationWalletID)
	if input.Amount <= 0 || input.Amount > entity.MaxSafeMoneyAmount {
		transactionBadRequest(c, transactionAmountMessage)
		return
	}
	if input.SourceWalletID == "" || input.DestinationWalletID == "" || input.SourceWalletID == input.DestinationWalletID {
		transactionBadRequest(c, "Ví chuyển đi và ví nhận phải khác nhau.")
		return
	}
	sourceWallet, sourceErr := h.Wallets.Find(owner, input.SourceWalletID)
	destinationWallet, destinationErr := h.Wallets.Find(owner, input.DestinationWalletID)
	if sourceErr != nil || destinationErr != nil {
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionWalletNotFound, Title: problemTitleNotFound, Detail: transactionWalletMessage})
		return
	}
	if sourceWallet.Type == entity.WalletTypeCredit || destinationWallet.Type == entity.WalletTypeCredit {
		transactionBadRequest(c, transactionCreditWalletMessage)
		return
	}
	occurredAt := time.Now().UTC()
	if strings.TrimSpace(input.OccurredAt) != "" {
		parsed, err := time.Parse(time.RFC3339, input.OccurredAt)
		if err != nil || !transactionTimeInRange(parsed) {
			transactionBadRequest(c, transactionDateMessage)
			return
		}
		occurredAt = parsed.UTC()
	}
	var sourceCategoryID, destinationCategoryID string
	categories, err := h.Categories.ListVisible(owner)
	if err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	for _, category := range categories {
		if category.SystemKey == nil {
			continue
		}
		switch *category.SystemKey {
		case "expense_transfer_out":
			sourceCategoryID = category.ID
		case "income_transfer_in":
			destinationCategoryID = category.ID
		}
	}
	if sourceCategoryID == "" || destinationCategoryID == "" {
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "thiếu nhóm hệ thống cho chuyển ví"})
		return
	}
	transferID, transferOK := clientID(c, input.TransferID, receipt != nil)
	if !transferOK {
		return
	}
	sourceID, sourceOK := clientID(c, input.SourceID, receipt != nil)
	if !sourceOK {
		return
	}
	destinationID, destinationOK := clientID(c, input.DestinationID, receipt != nil)
	if !destinationOK {
		return
	}
	source := &entity.Transaction{ID: sourceID, OwnerID: owner, WalletID: sourceWallet.ID, CategoryID: &sourceCategoryID, Type: entity.TransactionTypeExpense, Amount: input.Amount, OccurredAt: occurredAt, Note: normalizeOptional(input.Note), IncludedInReports: false, TransferID: &transferID}
	destination := &entity.Transaction{ID: destinationID, OwnerID: owner, WalletID: destinationWallet.ID, CategoryID: &destinationCategoryID, Type: entity.TransactionTypeIncome, Amount: input.Amount, OccurredAt: occurredAt, Note: normalizeOptional(input.Note), IncludedInReports: false, TransferID: &transferID}
	var rows []entity.Transaction
	var replayed bool
	var createErr error
	if receipt != nil {
		rows, replayed, createErr = receipt.repository.CreateTransferIdempotent(owner, source, destination, receipt.key, receipt.hash)
	} else {
		createErr = h.Transfers.CreateTransfer(owner, source, destination)
	}
	if err := createErr; err != nil {
		if createReceiptFailure(c, err) {
			return
		}
		if errors.Is(err, transactionrepo.ErrTransferWalletInvalid) || errors.Is(err, transactionrepo.ErrTransferInvalid) {
			transactionBadRequest(c, "Chuyển ví không hợp lệ.")
			return
		}
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	if receipt != nil {
		receipt.respond(c, rows, replayed)
		return
	}
	Created(c, []*entity.Transaction{source, destination})
}

// UpdateTransfer godoc
// @Summary Update both rows of an internal wallet transfer
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param transfer_id path string true "Transfer ID"
// @Param transfer body transferUpdateInput true "Transfer update"
// @Success 200 {array} entity.Transaction
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/transactions/transfer/{transfer_id} [patch]
func (h *TransactionHandler) UpdateTransfer(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if usesMutationContract(c) {
		h.updateTransferVersioned(c, owner)
		return
	}
	if h.Transfers == nil {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "luồng chuyển ví chưa được cấu hình"})
		return
	}
	mutator, ok := h.Transfers.(transactionrepo.TransferMutationRepository)
	if !ok {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "luồng chuyển ví chưa hỗ trợ chống gửi lại"})
		return
	}
	idempotencyKey := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if idempotencyKey == "" {
		transactionBadRequest(c, "Thiếu Idempotency-Key cho thao tác chuyển ví.")
		return
	}
	var input transferUpdateInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	if input.Amount <= 0 || input.Amount > entity.MaxSafeMoneyAmount {
		transactionBadRequest(c, transactionAmountMessage)
		return
	}
	occurredAt := time.Now().UTC()
	if strings.TrimSpace(input.OccurredAt) == "" {
		transactionBadRequest(c, transactionDateMessage)
		return
	}
	parsed, err := time.Parse(time.RFC3339, input.OccurredAt)
	if err != nil || !transactionTimeInRange(parsed) {
		transactionBadRequest(c, transactionDateMessage)
		return
	}
	occurredAt = parsed.UTC()
	update := transactionrepo.TransferUpdate{Amount: input.Amount, OccurredAt: occurredAt, Note: normalizeOptional(input.Note)}
	transferID := strings.TrimSpace(c.Param("transfer_id"))
	requestHash := hashMutationInput(map[string]any{"transfer_id": transferID, "update": update})
	rows, replayed, err := mutator.UpdateTransferIdempotent(owner, transferID, update, idempotencyKey, requestHash)
	if err != nil {
		switch {
		case errors.Is(err, transactionrepo.ErrMutationConflict):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Idempotency-Key đã được dùng cho nội dung khác."})
		case errors.Is(err, transactionrepo.ErrTransferNotFound):
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
		case errors.Is(err, transactionrepo.ErrTransferInvalid), errors.Is(err, transactionrepo.ErrTransferWalletInvalid):
			transactionBadRequest(c, "Chuyển ví không hợp lệ.")
		case errors.Is(err, transactionrepo.ErrTransferPairInvalid):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Cặp giao dịch chuyển ví không hợp lệ hoặc đã thay đổi."})
		default:
			Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		}
		return
	}
	if replayed {
		c.Header("Idempotent-Replayed", "true")
	}
	OK(c, rows)
}

// DeleteTransfer godoc
// @Summary Delete both rows of an internal wallet transfer
// @Tags Transactions
// @Produce json
// @Security BearerAuth
// @Param transfer_id path string true "Transfer ID"
// @Success 204
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/transactions/transfer/{transfer_id} [delete]
func (h *TransactionHandler) DeleteTransfer(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if usesMutationContract(c) {
		h.deleteTransferVersioned(c, owner)
		return
	}
	if h.Transfers == nil {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "luồng chuyển ví chưa được cấu hình"})
		return
	}
	mutator, ok := h.Transfers.(transactionrepo.TransferMutationRepository)
	if !ok {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "luồng chuyển ví chưa hỗ trợ chống gửi lại"})
		return
	}
	idempotencyKey := strings.TrimSpace(c.GetHeader("Idempotency-Key"))
	if idempotencyKey == "" {
		transactionBadRequest(c, "Thiếu Idempotency-Key cho thao tác chuyển ví.")
		return
	}
	transferID := strings.TrimSpace(c.Param("transfer_id"))
	err := error(nil)
	replayed, err := mutator.DeleteTransferIdempotent(owner, transferID, idempotencyKey, hashMutationInput(map[string]string{"transfer_id": transferID}))
	if err != nil {
		switch {
		case errors.Is(err, transactionrepo.ErrMutationConflict):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Idempotency-Key đã được dùng cho nội dung khác."})
		case errors.Is(err, transactionrepo.ErrTransferNotFound):
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
		case errors.Is(err, transactionrepo.ErrTransferInvalid), errors.Is(err, transactionrepo.ErrTransferWalletInvalid):
			transactionBadRequest(c, "Chuyển ví không hợp lệ.")
		case errors.Is(err, transactionrepo.ErrTransferPairInvalid):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Cặp giao dịch chuyển ví không hợp lệ hoặc đã thay đổi."})
		default:
			Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		}
		return
	}
	if replayed {
		c.Header("Idempotent-Replayed", "true")
	}
	NoContent(c)
}

// ListTransactions godoc
// @Summary List transactions
// @Tags Transactions
// @Produce json
// @Security BearerAuth
// @Param jar_id query string false "Jar UUID or unassigned"
// @Success 200 {array} entity.Transaction
// @Failure 401 {object} Problem
// @Param from query string false "Inclusive RFC3339 lower bound"
// @Param to query string false "Exclusive RFC3339 upper bound"
// @Param wallet_id query string false "Wallet filter"
// @Param category_id query string false "Category filter"
// @Param type query string false "income, expense or adjustment"
// @Param limit query int false "Page size 1-500; without paging or filter parameters the whole ledger is returned"
// @Param cursor query string false "meta.next_cursor of the previous page, with the same filters"
// @Router /api/v1/transactions [get]
func (h *TransactionHandler) ListTransactions(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	jarFilter := strings.TrimSpace(c.Query("jar_id"))
	if jarFilter != "" && jarFilter != "unassigned" {
		if _, err := uuid.Parse(jarFilter); err != nil {
			transactionBadRequest(c, "jar_id phải là mã hũ hợp lệ hoặc unassigned")
			return
		}
	}
	page, pageErr := parseTransactionPage(c.Request.URL.Query(), jarFilter)
	if pageErr != nil {
		transactionBadRequest(c, "Bộ lọc, giới hạn hoặc con trỏ trang không hợp lệ.")
		return
	}
	transactions, err := h.Transactions.List(owner)
	if err != nil {
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionLoadFailed, Title: problemTitleInternalServer, Detail: transactionLoadMessage})
		return
	}
	if page == nil {
		OK(c, filterTransactionsByJar(transactions, jarFilter))
		return
	}
	rows, meta := page.apply(filterTransactionsByJar(transactions, jarFilter))
	OKWithMeta(c, rows, meta)
}

// filterTransactionsByJar keeps the list unchanged without a filter. `unassigned` selects ordinary
// expenses with no jar (the "Chưa phân bổ" view); a jar id selects expenses assigned to that jar.
func filterTransactionsByJar(transactions []entity.Transaction, jarFilter string) []entity.Transaction {
	if jarFilter == "" {
		return transactions
	}
	filtered := make([]entity.Transaction, 0, len(transactions))
	for _, row := range transactions {
		if row.Type != entity.TransactionTypeExpense || row.TransferID != nil || row.CreditKind != nil {
			continue
		}
		switch {
		case jarFilter == "unassigned" && row.JarID == nil:
			filtered = append(filtered, row)
		case jarFilter != "unassigned" && row.JarID != nil && *row.JarID == jarFilter:
			filtered = append(filtered, row)
		}
	}
	return filtered
}

// CreateTransaction godoc
// @Summary Create an income or expense transaction
// @Description auto_link_travel=false disables active-trip fallback; explicit travel_event_id remains owner-validated. Omitted/null/true resolves exactly-one active-trip behavior when the server accepts the write. Clients that need a frozen delayed intent may send false.
// @Description Supply a stable Idempotency-Key for durable replay. Missing key is legacy online-only behavior, not safe automatic retry. Replay keeps the original data object and adds meta.mutation.
// @Description Accepts JWT/session or a full-owner user API key. Legacy scope metadata does not restrict access; owner/domain validation still applies.
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param transaction body transactionCreateInput true "Transaction create input"
// @Param Idempotency-Key header string false "One ASCII key, 1-128 bytes, reused with the same typed request"
// @Success 201 {object} CreateTransactionResponse
// @Success 200 {object} CreateTransactionResponse
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Failure 503 {object} Problem
// @Router /api/v1/transactions [post]
func (h *TransactionHandler) CreateTransaction(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	var rawInput transactionCreateInput
	if err := c.ShouldBindJSON(&rawInput); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	receipt, handled := h.prepareCreateReceipt(c, owner, "transaction.create", rawInput)
	if handled {
		return
	}
	input, occurredAt, valid := h.validateTransactionInput(c, owner, nil, rawInput.transactionInput)
	if !valid {
		return
	}
	details, valid := bindTransactionDetails(c, input)
	if !valid {
		return
	}
	included := true
	if input.IncludedInReports != nil {
		included = *input.IncludedInReports
	}
	travelEventID := input.TravelEventID
	autoLinkTravel := rawInput.AutoLinkTravel == nil || *rawInput.AutoLinkTravel
	autoSelectedTravel := false
	if travelEventID == nil && h.Travel != nil && (rawInput.AutoLinkTravel == nil || *rawInput.AutoLinkTravel) {
		active, activeErr := h.Travel.EligibleActive(owner, input.WalletID)
		if activeErr != nil {
			travelFailure(c)
			return
		}
		if len(active) == 1 {
			travelEventID = &active[0].ID
			autoSelectedTravel = true
		}
	}
	transactionID, idOK := clientID(c, rawInput.ID, receipt != nil)
	if !idOK {
		return
	}
	transaction := &entity.Transaction{ID: transactionID, OwnerID: owner, WalletID: input.WalletID, CategoryID: input.CategoryID, JarID: input.JarID, Type: input.Type, Amount: input.Amount, OccurredAt: occurredAt, Note: normalizeOptional(input.Note), IncludedInReports: included, TravelEventID: travelEventID, AutoLinkTravel: &autoLinkTravel, TravelEventAutoSelected: autoSelectedTravel}
	details.applyToNew(transaction)
	var replayed bool
	var createErr error
	if receipt != nil {
		transaction, replayed, createErr = receipt.repository.CreateIdempotent(transaction, receipt.key, receipt.hash)
	} else {
		createErr = h.Transactions.Create(transaction)
	}
	if err := createErr; err != nil {
		if createReceiptFailure(c, err) {
			return
		}
		if isDuplicateID(err) {
			clientIDConflict(c)
			return
		}
		if errors.Is(err, transactionrepo.ErrCategoryInactive) {
			categoryInactive(c)
			return
		}
		if errors.Is(err, transactionrepo.ErrTransactionCategoryRequired) {
			transactionBadRequest(c, transactionCategoryRequiredMessage)
			return
		}
		if errors.Is(err, transactionrepo.ErrTravelNotFound) {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến không tồn tại hoặc không thuộc tài khoản."})
			return
		}
		if errors.Is(err, transactionrepo.ErrTravelTransaction) {
			transactionBadRequest(c, "Chuyến không áp dụng cho ví đã chọn.")
			return
		}
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	if receipt != nil {
		receipt.respond(c, transaction, replayed)
		return
	}
	Created(c, transaction)
}

// CreateAdjustment godoc
// @Summary Record an explicit wallet balance adjustment
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param adjustment body adjustmentInput true "Balance adjustment input"
// @Success 201 {object} entity.Transaction
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/transactions/adjustment [post]
func (h *TransactionHandler) CreateAdjustment(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	var input adjustmentInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	var mutation *versionedMutation
	if usesMutationContract(c) {
		// A repeated request is answered before the wallet is looked up again.
		started, proceed := h.beginMutation(c, owner, operationAdjustmentCreate, "", input)
		if !proceed {
			return
		}
		mutation = started
	}
	input.WalletID, input.Direction = strings.TrimSpace(input.WalletID), strings.TrimSpace(input.Direction)
	if input.Amount <= 0 || input.Amount > entity.MaxSafeMoneyAmount {
		transactionBadRequest(c, transactionAmountMessage)
		return
	}
	if input.Direction != entity.AdjustmentDirectionIncrease && input.Direction != entity.AdjustmentDirectionDecrease {
		transactionBadRequest(c, transactionAdjustmentDirectionMessage)
		return
	}
	wallet, err := h.Wallets.Find(owner, input.WalletID)
	if err != nil {
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionWalletNotFound, Title: problemTitleNotFound, Detail: transactionWalletMessage})
		return
	}
	if wallet.Type == entity.WalletTypeCredit {
		transactionBadRequest(c, transactionCreditWalletMessage)
		return
	}
	occurredAt := time.Now().UTC()
	if strings.TrimSpace(input.OccurredAt) != "" {
		parsed, parseErr := time.Parse(time.RFC3339, input.OccurredAt)
		if parseErr != nil || !transactionTimeInRange(parsed) {
			transactionBadRequest(c, transactionDateMessage)
			return
		}
		occurredAt = parsed.UTC()
	}
	direction := input.Direction
	if !usesMutationContract(c) && input.ID != nil {
		transactionBadRequest(c, "Mã định danh phải là UUID và đi kèm Idempotency-Key.")
		return
	}
	adjustmentID, idOK := clientID(c, input.ID, usesMutationContract(c))
	if !idOK {
		return
	}
	transaction := &entity.Transaction{ID: adjustmentID, OwnerID: owner, WalletID: wallet.ID, Type: entity.TransactionTypeAdjustment, Amount: input.Amount, AdjustmentDirection: &direction, OccurredAt: occurredAt, Note: normalizeOptional(input.Note), IncludedInReports: false}
	if mutation != nil {
		mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
			if err := writer.CreateAdjustment(transaction); err != nil {
				return mutationOutcome{}, err
			}
			return transactionOutcome(transaction, *transaction), nil
		})
		return
	}
	if err := h.Transactions.CreateAdjustment(transaction); err != nil {
		if errors.Is(err, transactionrepo.ErrAdjustmentInvalid) || errors.Is(err, transactionrepo.ErrAdjustmentWalletInvalid) {
			transactionBadRequest(c, "Điều chỉnh số dư không hợp lệ.")
			return
		}
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	Created(c, transaction)
}

// BulkDeleteTransactions godoc
// @Summary Delete multiple ordinary transactions atomically
// @Tags Transactions
// @Accept json
// @Security BearerAuth
// @Param input body bulkDeleteInput true "Transaction IDs"
// @Success 204
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Failure 409 {object} Problem
// @Router /api/v1/transactions/bulk-delete [post]
func (h *TransactionHandler) BulkDeleteTransactions(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	var input bulkDeleteInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	if len(input.TransactionIDs) == 0 || len(input.TransactionIDs) > transactionBulkDeleteLimit {
		transactionBadRequest(c, "Danh sách giao dịch phải có từ 1 đến 100 dòng.")
		return
	}
	ids := make([]string, 0, len(input.TransactionIDs))
	seen := make(map[string]struct{}, len(input.TransactionIDs))
	for _, rawID := range input.TransactionIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			transactionBadRequest(c, "Danh sách giao dịch chứa mã trống.")
			return
		}
		if _, exists := seen[id]; exists {
			transactionBadRequest(c, "Danh sách giao dịch không được trùng mã.")
			return
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	if err := h.Transactions.BulkDelete(owner, ids); err != nil {
		switch {
		case errors.Is(err, transactionrepo.ErrBulkDeleteNotFound):
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
		case errors.Is(err, transactionrepo.ErrBulkDeleteLinked):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Không thể xóa hàng loạt giao dịch chuyển ví; hãy xóa theo cặp."})
		case errors.Is(err, transactionrepo.ErrBulkDeleteAdjustment):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Điều chỉnh số dư là bất biến; hãy tạo điều chỉnh bù trừ."})
		case errors.Is(err, transactionrepo.ErrBulkDeleteCredit):
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: "Giao dịch tín dụng phải được sửa hoặc xóa trong luồng tín dụng riêng."})
		case errors.Is(err, transactionrepo.ErrBulkDeleteInvalid):
			transactionBadRequest(c, "Danh sách giao dịch không hợp lệ.")
		default:
			Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		}
		return
	}
	NoContent(c)
}

// UpdateTransaction godoc
// @Summary Update an income or expense transaction
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Transaction ID"
// @Param transaction body transactionInput true "Transaction input"
// @Success 200 {object} entity.Transaction
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/transactions/{id} [patch]
func (h *TransactionHandler) UpdateTransaction(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if usesMutationContract(c) {
		h.updateVersioned(c, owner)
		return
	}
	existing, err := h.Transactions.Find(owner, c.Param("id"))
	if err != nil {
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
		return
	}
	if existing.TransferID != nil {
		transactionBadRequest(c, "Giao dịch chuyển ví phải được sửa theo cặp.")
		return
	}
	if existing.CreditKind != nil {
		transactionBadRequest(c, transactionCreditWalletMessage)
		return
	}
	if existing.Type == entity.TransactionTypeAdjustment {
		transactionBadRequest(c, "Điều chỉnh số dư là bất biến; hãy tạo một điều chỉnh mới để bù trừ.")
		return
	}
	input, occurredAt, valid := h.bindAndValidate(c, owner, existing)
	if !valid {
		return
	}
	details, valid := bindTransactionDetails(c, input)
	if !valid {
		return
	}
	updates := transactionUpdates(input, occurredAt)
	details.applyToUpdates(updates)
	expectedVersion := maxTransactionVersion(existing.Version)
	if input.ExpectedVersion != nil {
		expectedVersion = *input.ExpectedVersion
	}
	var transaction *entity.Transaction
	if versioned, ok := h.Transactions.(transactionrepo.VersionedTransactionRepository); ok {
		transaction, err = versioned.UpdateWithVersion(owner, c.Param("id"), expectedVersion, updates)
	} else {
		transaction, err = h.Transactions.Update(owner, c.Param("id"), updates)
	}
	if err != nil {
		if errors.Is(err, transactionrepo.ErrCategoryInactive) {
			categoryInactive(c)
			return
		}
		if errors.Is(err, transactionrepo.ErrTransactionVersionConflict) {
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: transactionVersionMessage})
			return
		}
		if errors.Is(err, transactionrepo.ErrTransactionObligationConflict) {
			Fail(c, http.StatusConflict, Problem{Code: "obligation_repayment_conflict", Title: problemTitleBadRequest, Detail: "Giao dịch đang là một lần trả gốc; thay đổi này sẽ làm khoản vay không còn hợp lệ."})
			return
		}
		if errors.Is(err, transactionrepo.ErrTransactionPortfolioConflict) {
			Fail(c, http.StatusConflict, Problem{Code: "portfolio_trade_link_conflict", Title: problemTitleBadRequest, Detail: "Giao dịch tiền của danh mục chỉ được sửa qua bản sửa giao dịch đầu tư."})
			return
		}
		if errors.Is(err, transactionrepo.ErrTravelNotFound) {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến không tồn tại hoặc không thuộc tài khoản."})
			return
		}
		if errors.Is(err, transactionrepo.ErrTravelTransaction) {
			transactionBadRequest(c, "Chuyến không áp dụng cho ví đã chọn.")
			return
		}
		if errors.Is(err, gorm.ErrRecordNotFound) {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
			return
		}
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		return
	}
	OK(c, transaction)
}

// DeleteTransaction godoc
// @Summary Delete a transaction
// @Tags Transactions
// @Security BearerAuth
// @Param id path string true "Transaction ID"
// @Success 204
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/transactions/{id} [delete]
func (h *TransactionHandler) DeleteTransaction(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if usesMutationContract(c) {
		h.deleteVersioned(c, owner)
		return
	}
	if existing, err := h.Transactions.Find(owner, c.Param("id")); err == nil && existing != nil {
		if existing.TransferID != nil {
			transactionBadRequest(c, "Giao dịch chuyển ví phải được xóa theo cặp.")
			return
		}
		if existing.CreditKind != nil {
			transactionBadRequest(c, transactionCreditWalletMessage)
			return
		}
		if existing.Type == entity.TransactionTypeAdjustment {
			transactionBadRequest(c, "Điều chỉnh số dư là bất biến; hãy tạo một điều chỉnh mới để bù trừ.")
			return
		}
	}
	var input transactionDeleteInput
	if c.Request.Body != nil && c.Request.ContentLength != 0 {
		_ = json.NewDecoder(c.Request.Body).Decode(&input)
	}
	expectedVersion := int64(0)
	if existing, err := h.Transactions.Find(owner, c.Param("id")); err == nil && existing != nil {
		expectedVersion = maxTransactionVersion(existing.Version)
	}
	if input.ExpectedVersion != nil {
		expectedVersion = *input.ExpectedVersion
	}
	var deleteErr error
	if versioned, ok := h.Transactions.(transactionrepo.VersionedTransactionRepository); ok && expectedVersion > 0 {
		deleteErr = versioned.DeleteWithVersion(owner, c.Param("id"), expectedVersion)
	} else {
		deleteErr = h.Transactions.Delete(owner, c.Param("id"))
	}
	if deleteErr != nil {
		if errors.Is(deleteErr, transactionrepo.ErrTransactionPortfolioConflict) {
			Fail(c, http.StatusConflict, Problem{Code: "portfolio_trade_link_conflict", Title: problemTitleBadRequest, Detail: "Giao dịch tiền của danh mục chỉ được xóa qua bản sửa giao dịch đầu tư."})
			return
		}
		if errors.Is(deleteErr, transactionrepo.ErrTransactionVersionConflict) {
			Fail(c, http.StatusConflict, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: transactionVersionMessage})
			return
		}
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: transactionNotFoundMessage})
		return
	}
	NoContent(c)
}

func maxTransactionVersion(version int64) int64 {
	if version < 1 {
		return 1
	}
	return version
}

// UpdateTransactionTravel godoc
// @Summary Link or unlink an ordinary transaction to a travel event
// @Tags Transactions
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param id path string true "Transaction ID"
// @Param link body travelTransactionInput true "Travel event link; null clears the link"
// @Success 200 {object} entity.Transaction
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/transactions/{id}/travel [patch]
func (h *TransactionHandler) UpdateTransactionTravel(c *gin.Context) {
	owner, ok := transactionOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if usesMutationContract(c) {
		h.travelVersioned(c, owner)
		return
	}
	if h.Travel == nil {
		Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "Travel Mode chưa được cấu hình."})
		return
	}
	var input travelTransactionInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return
	}
	if input.EventID != nil {
		value := strings.TrimSpace(*input.EventID)
		if value == "" {
			input.EventID = nil
		} else {
			input.EventID = &value
		}
	}
	row, err := h.Travel.LinkTransaction(owner, strings.TrimSpace(c.Param("id")), input.EventID)
	if err != nil {
		switch {
		case errors.Is(err, transactionrepo.ErrTravelNotFound):
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến hoặc giao dịch không tồn tại."})
		case errors.Is(err, transactionrepo.ErrTravelTransaction):
			transactionBadRequest(c, "Chỉ giao dịch thu/chi thường mới có thể gắn chuyến.")
		default:
			Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: transactionSaveMessage})
		}
		return
	}
	OK(c, row)
}

func (h *TransactionHandler) bindAndValidate(c *gin.Context, owner string, existing *entity.Transaction) (transactionInput, time.Time, bool) {
	var input transactionInput
	if err := c.ShouldBindJSON(&input); err != nil {
		Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: problemDetailInvalidJSON})
		return transactionInput{}, time.Time{}, false
	}
	return h.validateTransactionInput(c, owner, existing, input)
}

func (h *TransactionHandler) validateTransactionInput(c *gin.Context, owner string, existing *entity.Transaction, input transactionInput) (transactionInput, time.Time, bool) {
	input.WalletID, input.Type = strings.TrimSpace(input.WalletID), strings.TrimSpace(input.Type)
	if input.Amount <= 0 || input.Amount > entity.MaxSafeMoneyAmount {
		transactionBadRequest(c, transactionAmountMessage)
		return transactionInput{}, time.Time{}, false
	}
	if input.Type != entity.TransactionTypeIncome && input.Type != entity.TransactionTypeExpense {
		transactionBadRequest(c, transactionTypeMessage)
		return transactionInput{}, time.Time{}, false
	}
	wallet, err := h.Wallets.Find(owner, input.WalletID)
	if err != nil {
		Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionWalletNotFound, Title: problemTitleNotFound, Detail: transactionWalletMessage})
		return transactionInput{}, time.Time{}, false
	}
	if wallet.Type == entity.WalletTypeCredit {
		transactionBadRequest(c, transactionCreditWalletMessage)
		return transactionInput{}, time.Time{}, false
	}
	input.CategoryID = normalizeOptional(input.CategoryID)
	if input.CategoryID == nil {
		transactionBadRequest(c, transactionCategoryRequiredMessage)
		return transactionInput{}, time.Time{}, false
	}
	category, categoryErr := h.Categories.FindVisible(owner, *input.CategoryID)
	if categoryErr == nil && category != nil && !category.IsActive {
		keepHistoricalCategory := existing != nil && existing.CategoryID != nil && *existing.CategoryID == category.ID
		if !keepHistoricalCategory {
			categoryInactive(c)
			return transactionInput{}, time.Time{}, false
		}
	}
	if !h.categoryValid(owner, *input.CategoryID, input.Type, input.WalletID, wallet.Type) {
		transactionBadRequest(c, transactionCategoryMessage)
		return transactionInput{}, time.Time{}, false
	}
	input.TravelEventID = normalizeOptional(input.TravelEventID)
	if input.TravelEventID != nil && existing == nil {
		if h.Travel == nil {
			transactionBadRequest(c, "Travel Mode chưa được cấu hình.")
			return transactionInput{}, time.Time{}, false
		}
		travelEvent, travelErr := h.Travel.Find(owner, *input.TravelEventID)
		if travelErr != nil {
			if errors.Is(travelErr, gorm.ErrRecordNotFound) || errors.Is(travelErr, transactionrepo.ErrTravelNotFound) {
				Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến không tồn tại hoặc không thuộc tài khoản."})
			} else {
				travelFailure(c)
			}
			return transactionInput{}, time.Time{}, false
		}
		if travelEvent.WalletID != nil && *travelEvent.WalletID != input.WalletID {
			transactionBadRequest(c, "Chuyến không áp dụng cho ví đã chọn.")
			return transactionInput{}, time.Time{}, false
		}
	}
	if existing != nil && existing.TravelEventID != nil && input.WalletID != existing.WalletID {
		if h.Travel == nil {
			transactionBadRequest(c, "Hãy gỡ chuyến trước khi đổi ví.")
			return transactionInput{}, time.Time{}, false
		}
		travelEvent, travelErr := h.Travel.Find(owner, *existing.TravelEventID)
		if travelErr != nil {
			if errors.Is(travelErr, gorm.ErrRecordNotFound) || errors.Is(travelErr, transactionrepo.ErrTravelNotFound) {
				Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Chuyến không tồn tại hoặc không thuộc tài khoản."})
			} else {
				travelFailure(c)
			}
			return transactionInput{}, time.Time{}, false
		}
		if travelEvent.WalletID != nil && *travelEvent.WalletID != input.WalletID {
			transactionBadRequest(c, "Hãy gỡ hoặc đổi chuyến trước khi đổi ví.")
			return transactionInput{}, time.Time{}, false
		}
	}
	occurredAt := time.Now().UTC()
	if strings.TrimSpace(input.OccurredAt) != "" {
		parsed, err := time.Parse(time.RFC3339, input.OccurredAt)
		if err != nil || !transactionTimeInRange(parsed) {
			transactionBadRequest(c, transactionDateMessage)
			return transactionInput{}, time.Time{}, false
		}
		occurredAt = parsed.UTC()
	}
	input.JarID = normalizeOptional(input.JarID)
	if input.JarID != nil {
		if _, err := uuid.Parse(*input.JarID); err != nil || input.Type != entity.TransactionTypeExpense || h.Users == nil || h.Jars == nil {
			transactionBadRequest(c, "Chỉ có thể gắn một hũ đang dùng cho khoản chi thường.")
			return transactionInput{}, time.Time{}, false
		}
		if input.CategoryID != nil {
			category, categoryErr := h.Categories.FindVisible(owner, *input.CategoryID)
			if categoryErr != nil || (category.SystemKey != nil && *category.SystemKey == "expense_transfer_out") {
				transactionBadRequest(c, "Không thể gắn hũ cho giao dịch chuyển nội bộ.")
				return transactionInput{}, time.Time{}, false
			}
		}
		preserveExistingJar := existing != nil && existing.JarID != nil && *existing.JarID == *input.JarID && existing.OccurredAt.Equal(occurredAt)
		if preserveExistingJar {
			return input, occurredAt, true
		}
		user, userErr := h.Users.FindByID(owner)
		if userErr != nil {
			transactionBadRequest(c, "Không xác định được múi giờ tài khoản.")
			return transactionInput{}, time.Time{}, false
		}
		location, zoneErr := time.LoadLocation(user.Timezone)
		if zoneErr != nil || user.Timezone == "Local" {
			transactionBadRequest(c, "Không xác định được múi giờ tài khoản.")
			return transactionInput{}, time.Time{}, false
		}
		month := occurredAt.In(location).Format("2006-01")
		if _, jarErr := h.Jars.FindMonthConfig(owner, *input.JarID, month, false); jarErr != nil {
			transactionBadRequest(c, "Hũ không có trong cấu hình tháng của giao dịch.")
			return transactionInput{}, time.Time{}, false
		}
	}
	return input, occurredAt, true
}

func (h *TransactionHandler) categoryValid(owner, categoryID, kind, walletID, walletType string) bool {
	categories, err := h.Categories.ListVisible(owner)
	if err != nil {
		return false
	}
	for _, category := range categories {
		if category.ID != categoryID || category.Kind != kind {
			continue
		}
		if walletType == entity.WalletTypeGoal {
			if category.SystemKey == nil {
				return false
			}
			key := *category.SystemKey
			allowed := kind == entity.TransactionTypeIncome && (key == "income_transfer_in" || key == "income_interest") || kind == entity.TransactionTypeExpense && key == "expense_transfer_out"
			if !allowed {
				return false
			}
		}
		if len(category.WalletIDs) == 0 {
			return true
		}
		for _, applicableWalletID := range category.WalletIDs {
			if applicableWalletID == walletID {
				return true
			}
		}
		return false
	}
	return false
}

func transactionOwner(c *gin.Context) (string, bool) { return walletOwner(c) }
func transactionUnauthorized(c *gin.Context) {
	Fail(c, http.StatusUnauthorized, Problem{Code: problemCodeAuthRequired, Title: problemTitleUnauthorized, Detail: transactionUnauthorizedMessage})
}
func transactionBadRequest(c *gin.Context, detail string) {
	Fail(c, http.StatusBadRequest, Problem{Code: problemCodeBadRequest, Title: problemTitleBadRequest, Detail: detail})
}
func normalizeOptional(value *string) *string {
	if value == nil {
		return nil
	}
	normalized := strings.TrimSpace(*value)
	if normalized == "" {
		return nil
	}
	return &normalized
}

func hashMutationInput(value any) string {
	bytes, _ := json.Marshal(value)
	hash := sha256.Sum256(bytes)
	return hex.EncodeToString(hash[:])
}

// transactionTimeInRange rejects obviously wrong dates (typos such as year 2030 or 1900) while
// still allowing planned entries up to one year ahead.
func transactionTimeInRange(t time.Time) bool {
	return t.Year() >= 2000 && !t.After(time.Now().UTC().AddDate(1, 0, 0))
}
