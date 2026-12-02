package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/mypocket/backend/internal/entity"
	categoryrepo "github.com/mypocket/backend/internal/repository"
	transactionrepo "github.com/mypocket/backend/internal/repository"
)

type CreditHandler struct {
	Credits    transactionrepo.CreditRepository
	Wallets    categoryrepo.WalletRepository
	Categories categoryrepo.CategoryRepository
}

type creditEntryInput struct {
	Kind       string  `json:"kind"`
	CategoryID *string `json:"category_id"`
	Amount     int64   `json:"amount"`
	OccurredAt string  `json:"occurred_at"`
	Note       *string `json:"note"`
}

type creditPaymentInput struct {
	SourceWalletID string  `json:"source_wallet_id"`
	Amount         int64   `json:"amount"`
	OccurredAt     string  `json:"occurred_at"`
	Note           *string `json:"note"`
}

func (r *Router) RegisterCreditRoutes(h *CreditHandler) {
	g := r.Engine.Group("/api/v1/credit")
	g.Use(r.AuthMiddleware.RequireAuth)
	g.POST("/wallets/:wallet_id/entries", h.CreateEntry)
	g.POST("/wallets/:wallet_id/payments", h.CreatePayment)
	g.GET("/wallets/:wallet_id/statement", h.Statement)
	g.DELETE("/wallets/:wallet_id/entries/:transaction_id", h.DeleteEntry)
}

// CreateCreditEntry godoc
// @Summary Record a purchase, refund, fee, or interest entry on a credit wallet
// @Tags Credit
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param wallet_id path string true "Credit wallet ID"
// @Param entry body creditEntryInput true "Credit entry"
// @Param Idempotency-Key header string false "Reuse the same key and body to retry safely; a replay answers 200"
// @Success 201 {object} entity.Transaction
// @Success 200 {object} entity.Transaction
// @Failure 409 {object} Problem
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/credit/wallets/{wallet_id}/entries [post]
func (h *CreditHandler) CreateEntry(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Credits == nil {
		creditUnavailable(c)
		return
	}
	var input creditEntryInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return
	}
	// Hash what the client sent, and answer a repeat before looking at rows that may have changed.
	mutation, proceed := h.beginCreditReceipt(c, owner, operationCreditEntry, input)
	if !proceed {
		return
	}
	input.Kind = strings.TrimSpace(input.Kind)
	input.CategoryID = normalizeOptional(input.CategoryID)
	if !validCreditEntryKind(input.Kind) || input.Amount <= 0 {
		transactionBadRequest(c, "Loại và số tiền giao dịch tín dụng không hợp lệ.")
		return
	}
	wallet, err := h.Wallets.Find(owner, strings.TrimSpace(c.Param("wallet_id")))
	if err != nil || wallet.Type != entity.WalletTypeCredit {
		creditWalletNotFound(c)
		return
	}
	if input.CategoryID == nil {
		transactionBadRequest(c, transactionCategoryRequiredMessage)
		return
	}
	if category, categoryErr := h.Categories.FindVisible(owner, *input.CategoryID); categoryErr == nil && category != nil && !category.IsActive {
		categoryInactive(c)
		return
	}
	if !h.creditCategoryValid(owner, *input.CategoryID, creditEntryTransactionType(input.Kind), wallet.ID) {
		transactionBadRequest(c, transactionCategoryMessage)
		return
	}
	occurredAt, valid := parseCreditDate(input.OccurredAt)
	if !valid {
		transactionBadRequest(c, transactionDateMessage)
		return
	}
	write := transactionrepo.CreditEntryInput{WalletID: wallet.ID, Kind: input.Kind, CategoryID: input.CategoryID, Amount: input.Amount, OccurredAt: occurredAt, Note: normalizeOptional(input.Note)}
	if mutation != nil {
		mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
			entry, err := writer.CreateCreditEntry(owner, write)
			if err != nil {
				return mutationOutcome{}, err
			}
			return transactionOutcome(entry, *entry), nil
		})
		return
	}
	entry, err := h.Credits.CreateCreditEntry(owner, write)
	if err != nil {
		creditMapError(c, err)
		return
	}
	Created(c, entry)
}

// CreateCreditPayment godoc
// @Summary Record a payment from another wallet to a credit wallet
// @Tags Credit
// @Accept json
// @Produce json
// @Security BearerAuth
// @Param wallet_id path string true "Credit wallet ID"
// @Param payment body creditPaymentInput true "Credit payment"
// @Param Idempotency-Key header string false "Reuse the same key and body to retry safely; a replay answers 200"
// @Success 201 {array} entity.Transaction
// @Success 200 {array} entity.Transaction
// @Failure 409 {object} Problem
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/credit/wallets/{wallet_id}/payments [post]
func (h *CreditHandler) CreatePayment(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Credits == nil {
		creditUnavailable(c)
		return
	}
	var input creditPaymentInput
	if err := c.ShouldBindJSON(&input); err != nil {
		transactionBadRequest(c, problemDetailInvalidJSON)
		return
	}
	mutation, proceed := h.beginCreditReceipt(c, owner, operationCreditPayment, input)
	if !proceed {
		return
	}
	input.SourceWalletID = strings.TrimSpace(input.SourceWalletID)
	if input.SourceWalletID == "" || input.Amount <= 0 {
		transactionBadRequest(c, "Ví nguồn và số tiền thanh toán là bắt buộc.")
		return
	}
	wallet, err := h.Wallets.Find(owner, strings.TrimSpace(c.Param("wallet_id")))
	if err != nil || wallet.Type != entity.WalletTypeCredit {
		creditWalletNotFound(c)
		return
	}
	occurredAt, valid := parseCreditDate(input.OccurredAt)
	if !valid {
		transactionBadRequest(c, transactionDateMessage)
		return
	}
	if mutation != nil {
		mutation.apply(c, func(writer transactionrepo.VersionedWriter) (mutationOutcome, error) {
			rows, err := writer.CreateCreditPayment(owner, wallet.ID, input.SourceWalletID, input.Amount, occurredAt, normalizeOptional(input.Note))
			if err != nil {
				return mutationOutcome{}, err
			}
			return transactionOutcome(rows, rows...), nil
		})
		return
	}
	rows, err := h.Credits.CreateCreditPayment(owner, wallet.ID, input.SourceWalletID, input.Amount, occurredAt, normalizeOptional(input.Note))
	if err != nil {
		creditMapError(c, err)
		return
	}
	Created(c, rows)
}

// CreditStatement godoc
// @Summary Read a credit wallet statement and available credit
// @Tags Credit
// @Produce json
// @Security BearerAuth
// @Param wallet_id path string true "Credit wallet ID"
// @Param from query string false "Inclusive date YYYY-MM-DD"
// @Param to query string false "Exclusive date YYYY-MM-DD"
// @Success 200 {object} entity.CreditStatement
// @Failure 400 {object} Problem
// @Failure 401 {object} Problem
// @Failure 404 {object} Problem
// @Router /api/v1/credit/wallets/{wallet_id}/statement [get]
func (h *CreditHandler) Statement(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Credits == nil {
		creditUnavailable(c)
		return
	}
	from, to, valid := parseCreditRange(c.Query("from"), c.Query("to"))
	if !valid {
		transactionBadRequest(c, "Khoảng ngày phải có định dạng YYYY-MM-DD hợp lệ.")
		return
	}
	statement, err := h.Credits.ListCreditStatement(owner, strings.TrimSpace(c.Param("wallet_id")), from, to)
	if err != nil {
		creditMapError(c, err)
		return
	}
	OK(c, statement)
}

// DeleteCreditEntry godoc
// @Summary Delete a credit entry; a payment is deleted with both of its legs
// @Description Credit entries are not edited in place: delete the entry and record it again.
// @Tags Credit
// @Produce json
// @Security BearerAuth
// @Param wallet_id path string true "Credit wallet ID"
// @Param transaction_id path string true "Credit entry or payment transaction ID"
// @Success 204
// @Failure 404 {object} Problem
// @Router /api/v1/credit/wallets/{wallet_id}/entries/{transaction_id} [delete]
func (h *CreditHandler) DeleteEntry(c *gin.Context) {
	owner, ok := walletOwner(c)
	if !ok {
		transactionUnauthorized(c)
		return
	}
	if h.Credits == nil {
		creditUnavailable(c)
		return
	}
	if _, err := h.Credits.DeleteCreditEntry(owner, strings.TrimSpace(c.Param("wallet_id")), strings.TrimSpace(c.Param("transaction_id"))); err != nil {
		if errors.Is(err, transactionrepo.ErrCreditEntryNotFound) {
			Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionNotFound, Title: problemTitleNotFound, Detail: "Không tìm thấy bút toán tín dụng."})
			return
		}
		creditMapError(c, err)
		return
	}
	NoContent(c)
}

func validCreditEntryKind(kind string) bool {
	return kind == entity.CreditKindPurchase || kind == entity.CreditKindRefund || kind == entity.CreditKindFee || kind == entity.CreditKindInterest
}

func creditEntryTransactionType(kind string) string {
	if kind == entity.CreditKindRefund {
		return entity.TransactionTypeIncome
	}
	return entity.TransactionTypeExpense
}

func (h *CreditHandler) creditCategoryValid(owner, categoryID, transactionType, walletID string) bool {
	if h.Categories == nil {
		return false
	}
	categories, err := h.Categories.ListVisible(owner)
	if err != nil {
		return false
	}
	for _, category := range categories {
		if category.ID != categoryID || category.Kind != transactionType {
			continue
		}
		if !category.IsActive {
			return false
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

func parseCreditDate(raw string) (time.Time, bool) {
	if strings.TrimSpace(raw) == "" {
		return time.Now().UTC(), true
	}
	parsed, err := time.Parse(time.RFC3339, raw)
	return parsed.UTC(), err == nil
}

func parseCreditRange(fromRaw, toRaw string) (*time.Time, *time.Time, bool) {
	var from, to *time.Time
	if strings.TrimSpace(fromRaw) != "" {
		parsed, err := time.Parse("2006-01-02", fromRaw)
		if err != nil {
			return nil, nil, false
		}
		utc := parsed.UTC()
		from = &utc
	}
	if strings.TrimSpace(toRaw) != "" {
		parsed, err := time.Parse("2006-01-02", toRaw)
		if err != nil {
			return nil, nil, false
		}
		utc := parsed.UTC().AddDate(0, 0, 1)
		to = &utc
	}
	if from != nil && to != nil && !from.Before(*to) {
		return nil, nil, false
	}
	return from, to, true
}

const (
	operationCreditEntry   = "credit.entry.create"
	operationCreditPayment = "credit.payment.create"
)

// beginCreditReceipt returns (nil, true) for a request without a key, which keeps the
// legacy behaviour, and (nil, false) when a response has already been written.
func (h *CreditHandler) beginCreditReceipt(c *gin.Context, owner, operation string, input any) (*versionedMutation, bool) {
	if len(c.Request.Header.Values("Idempotency-Key")) == 0 {
		return nil, true
	}
	return beginReceipt(c, h.Credits, owner, operation, strings.TrimSpace(c.Param("wallet_id")), input, http.StatusCreated, creditReceiptFailure)
}

func creditReceiptFailure(c *gin.Context, err error) {
	if !createReceiptFailure(c, err) {
		creditMapError(c, err)
	}
}

func creditMapError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, transactionrepo.ErrCategoryInactive):
		categoryInactive(c)
	case errors.Is(err, transactionrepo.ErrCreditWalletInvalid):
		creditWalletNotFound(c)
	case errors.Is(err, transactionrepo.ErrCreditInvalid), errors.Is(err, transactionrepo.ErrCreditPaymentInvalid):
		transactionBadRequest(c, "Thao tác tín dụng không hợp lệ.")
	default:
		Fail(c, http.StatusInternalServerError, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "Không xử lý được sổ tín dụng."})
	}
}

func creditWalletNotFound(c *gin.Context) {
	Fail(c, http.StatusNotFound, Problem{Code: problemCodeTransactionWalletNotFound, Title: problemTitleNotFound, Detail: transactionWalletMessage})
}

func creditUnavailable(c *gin.Context) {
	Fail(c, http.StatusNotImplemented, Problem{Code: problemCodeTransactionSaveFailed, Title: problemTitleInternalServer, Detail: "Luồng tín dụng chưa được cấu hình."})
}
