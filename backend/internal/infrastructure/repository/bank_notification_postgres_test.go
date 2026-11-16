package repository

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/mypocket/backend/internal/entity"
	bankrepo "github.com/mypocket/backend/internal/repository"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestBankNotificationImportIsOwnerScopedReplaySafeAndRetainsOnlyHashAfterExpiry(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated local TEST_DATABASE_URL")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	ownerID, otherOwnerID := uuid.NewString(), uuid.NewString()
	for _, id := range []string{ownerID, otherOwnerID} {
		if err := db.Create(&entity.User{ID: id, Email: id + "@bank-import.test", GoogleSubject: id, Timezone: "Asia/Ho_Chi_Minh"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	wallet := entity.Wallet{ID: uuid.NewString(), OwnerID: ownerID, Name: "BIDV", Type: entity.WalletTypeBasic, Currency: entity.WalletCurrencyVND, IsInTotal: true}
	category := entity.Category{ID: uuid.NewString(), OwnerID: &ownerID, Kind: entity.TransactionTypeExpense, Name: "Ăn uống", IconKey: "food", IsActive: true}
	if err := db.Create(&wallet).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&category).Error; err != nil {
		t.Fatal(err)
	}
	repository := NewBankNotificationPostgresRepository(db)
	if _, err := repository.UpsertBankNotificationMapping(ownerID, entity.BankNotificationMapping{
		SourceApplication: "BIDV", AccountIdentifier: "03****37", WalletID: wallet.ID, CategoryID: category.ID,
		Mode: entity.BankImportModeAutomatic, IncludedInReports: true,
	}); err != nil {
		t.Fatal(err)
	}
	text := "- 65.000 đ Tài khoản: 03****37 Thanh toán cho đơn hàng"
	input := bankrepo.BankNotificationImportInput{RequestID: "request-1", SourceApplication: "BIDV", NotificationText: text, Mode: entity.BankImportModeAutomatic}
	first, replayed, err := repository.SubmitBankNotification(ownerID, input, "idempotency-1", "")
	if err != nil || replayed || first.Status != entity.BankImportCommitted || first.TransactionID == nil {
		t.Fatalf("first import = %#v replayed=%v err=%v", first, replayed, err)
	}
	replay, replayed, err := repository.SubmitBankNotification(ownerID, input, "idempotency-1", entity.BankNotificationSourceHash("BIDV", "03****37", text))
	if err != nil || !replayed || replay.ID != first.ID {
		t.Fatalf("replay = %#v replayed=%v err=%v", replay, replayed, err)
	}
	input.NotificationText = "- 66.000 đ Tài khoản: 03****37 Thanh toán cho đơn hàng"
	if _, _, err := repository.SubmitBankNotification(ownerID, input, "idempotency-1", ""); !errors.Is(err, bankrepo.ErrBankImportConflict) {
		t.Fatalf("changed request must conflict, got %v", err)
	}
	duplicate, replayed, err := repository.SubmitBankNotification(ownerID, bankrepo.BankNotificationImportInput{
		RequestID: "request-duplicate", SourceApplication: "BIDV", AccountIdentifier: "03****37", NotificationText: text, Mode: entity.BankImportModeAutomatic,
	}, "idempotency-duplicate", "")
	if err != nil || replayed || duplicate.Status != entity.BankImportDuplicate || duplicate.TransactionID == nil {
		t.Fatalf("new request for committed source = %#v replayed=%v err=%v", duplicate, replayed, err)
	}
	if rows, err := repository.ListBankNotificationImports(otherOwnerID, 10); err != nil || len(rows) != 0 {
		t.Fatalf("foreign owner leaked imports: rows=%+v err=%v", rows, err)
	}
	explicitWallet, explicitCategory := wallet.ID, category.ID
	pending, _, err := repository.SubmitBankNotification(ownerID, bankrepo.BankNotificationImportInput{
		RequestID: "request-2", SourceApplication: "OtherBank", AccountIdentifier: "99****99",
		NotificationText: text, Mode: entity.BankImportModeAutomatic, WalletID: &explicitWallet, CategoryID: &explicitCategory,
	}, "idempotency-2", "")
	if err != nil || pending.Status != entity.BankImportPendingReview || pending.ReviewReason != "automatic_mapping_required" {
		t.Fatalf("automatic import without automatic mapping = %#v err=%v", pending, err)
	}
	expired := time.Now().UTC().Add(-time.Minute)
	if err := db.Model(&entity.BankNotificationImport{}).Where("id = ?", first.ID).Updates(map[string]any{"expires_at": expired}).Error; err != nil {
		t.Fatal(err)
	}
	cleared, err := repository.(bankrepo.BankNotificationRetentionRepository).PurgeExpiredBankNotificationSources(time.Now().UTC(), 10)
	if err != nil || cleared != 1 {
		t.Fatalf("purge = %d err=%v", cleared, err)
	}
	var persisted entity.BankNotificationImport
	if err := db.Where("id = ?", first.ID).First(&persisted).Error; err != nil {
		t.Fatal(err)
	}
	if persisted.SourceText != "" || persisted.SourceHash == "" {
		t.Fatalf("expiry must clear raw text but retain hash: text=%q hash=%q", persisted.SourceText, persisted.SourceHash)
	}
	t.Cleanup(func() {
		db.Where("owner_id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.TransactionMutation{})
		db.Where("owner_id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.BankNotificationImport{})
		db.Where("owner_id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.BankNotificationMapping{})
		db.Where("owner_id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.Transaction{})
		db.Where("owner_id = ?", ownerID).Delete(&entity.Category{})
		db.Where("owner_id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.Wallet{})
		db.Where("id IN ?", []string{ownerID, otherOwnerID}).Delete(&entity.User{})
	})
}
