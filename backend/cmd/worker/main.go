package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/mypocket/backend/internal/config"
	"github.com/mypocket/backend/internal/entity"
	"github.com/mypocket/backend/internal/infrastructure/ai"
	"github.com/mypocket/backend/internal/infrastructure/cache"
	"github.com/mypocket/backend/internal/infrastructure/db"
	"github.com/mypocket/backend/internal/infrastructure/marketdata"
	"github.com/mypocket/backend/internal/infrastructure/push"
	repo "github.com/mypocket/backend/internal/infrastructure/repository"
	"github.com/mypocket/backend/internal/infrastructure/storage"
	"github.com/mypocket/backend/internal/repository"
	"github.com/mypocket/backend/internal/usecase"
	"gorm.io/gorm"
)

func main() {
	cfg := config.Load()
	database, err := db.NewPostgres(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("worker database connection failed: %v", err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		log.Fatalf("worker database handle failed: %v", err)
	}
	defer sqlDB.Close()

	interval := workerInterval()
	once := workerOnce()
	runner := repo.NewRecurringPostgresRepository(database)
	budgetSeries := repo.NewBudgetSeriesPostgresRepository(database)
	auditOutbox := repo.NewAuditOutboxPostgresRepository(database)
	auditRedis, redisErr := cache.NewRedis(cfg.RedisURL)
	if redisErr != nil {
		log.Printf("worker audit redis unavailable; durable outbox will retry: %v", redisErr)
	}
	defer func() {
		if auditRedis != nil {
			_ = auditRedis.Close()
		}
	}()
	advisorRepository := repo.NewAdvisorPostgresRepository(database)
	entryTaskRepository := repo.NewAdvisorEntryPostgresRepository(database)
	entryRepository := repo.NewAIEntryPostgresRepository(database)
	bankNotificationImports := repo.NewBankNotificationPostgresRepository(database)
	bankNotificationRetention, _ := bankNotificationImports.(repository.BankNotificationRetentionRepository)
	reportAnalysisRepository := repo.NewReportAnalysisPostgresRepository(database)
	reportSnapshotRepository := repo.NewReportSnapshotPostgresRepository(database)
	marketRepository := repo.NewAssetMarketPostgresRepository(database)
	marketPriceService := usecase.NewMarketPriceService(marketRepository, marketdata.DefaultGoldProviders()...)
	var pushDeliveryRepository repository.PushDeliveryRepository
	var pushTokenDeliveryRepository repository.PushTokenDeliveryRepository
	var pushTransport push.Transport
	var dailyReminderDeliveryRepository repository.DailyReminderDeliveryRepository
	var dailyReminderTransport push.WebPushTransport
	var transactionReminderDeliveryRepository repository.TransactionReminderDeliveryRepository
	var transactionReminderTransport push.WebPushOptionsTransport
	dailyReminderEndpoints := usecase.NewWebPushEndpointValidator()
	if cfg.WebPushEnabled {
		webPushConfig := push.WebPushConfig{
			Enabled:         true,
			VAPIDPublicKey:  cfg.WebPushVAPIDPublicKey,
			VAPIDPrivateKey: cfg.WebPushVAPIDPrivateKey,
			Subject:         cfg.WebPushVAPIDSubject,
			TTL:             dailyReminderWebPushTTL,
		}
		if webPushTransport, transportErr := push.NewWebPushTransport(webPushConfig); transportErr != nil {
			log.Fatalf("web push sender configuration invalid; configure WEB_PUSH_VAPID_* secrets")
		} else {
			dailyReminderTransport = webPushTransport
			dailyReminderDeliveryRepository = repo.NewDailyReminderPostgresRepository(database)
			if optionsTransport, ok := webPushTransport.(push.WebPushOptionsTransport); ok {
				transactionReminderTransport = optionsTransport
				transactionReminderDeliveryRepository = repo.NewTransactionReminderDeliveryPostgresRepository(database)
				log.Printf("web push daily and transaction reminder workers active")
			} else {
				log.Printf("web push daily reminder worker active")
			}
		}
	}
	if cfg.APNsEnabled {
		apnsConfig := push.Config{
			Enabled:     true,
			TeamID:      cfg.APNsTeamID,
			KeyID:       cfg.APNsKeyID,
			Topic:       cfg.APNsTopic,
			PrivateKey:  cfg.APNsPrivateKey,
			Environment: cfg.APNsEnvironment,
		}
		if err := apnsConfig.Validate(); err != nil {
			log.Fatalf("APNs transport configuration invalid; configure APNS_* secrets")
		} else if transport, transportErr := push.NewAPNsTransport(apnsConfig, push.APNsTransportOptions{}); transportErr != nil {
			log.Fatalf("APNs transport initialization failed")
		} else {
			pushTransport = transport
			pushDeliveryRepository = repo.NewPushDeliveryPostgresRepository(database)
			pushTokenDeliveryRepository = repo.NewPushTokenPostgresRepository(database)
		}
	}
	reportAnalysisProvider := ai.NewReportAnalysisProvider(ai.NewAdvisorClient(ai.AdvisorClientConfig{BaseURL: cfg.AIBaseURL, APIKey: cfg.AIAPIKey, Model: cfg.AIModel, StoreUsage: cfg.AIStoreUsage}))
	reportAnalysisWorker := usecase.NewReportAnalysisWorker(reportAnalysisRepository, reportSnapshotRepository, reportAnalysisProvider)
	advisorExpiry, _ := advisorRepository.(repository.AdvisorExpiryRepository)
	advisorRuntime, _ := advisorRepository.(repository.AdvisorRuntimeRepository)
	reaperCtx, stopReaper := context.WithCancel(context.Background())
	defer stopReaper()
	stopAdvisorReaper := func() {}
	if cfg.AIAdvisorRunLeasesEnabled {
		stopAdvisorReaper = startAdvisorReaper(reaperCtx, advisorRuntime)
	} else {
		log.Printf("advisor runtime reaper disabled; set AI_ADVISOR_RUN_LEASES_ENABLED=true after migration")
	}
	defer stopAdvisorReaper()
	attachmentCleanup := attachmentCleanupRunner(nil)
	var advisorEntryPass advisorEntryPassRunner
	if privateStorage, storageErr := storage.NewS3(storage.S3Config{
		Endpoint: cfg.S3Endpoint, Region: cfg.S3Region, Bucket: cfg.S3Bucket,
		Prefix: cfg.S3Prefix, Environment: cfg.AppEnv, AccessKeyID: cfg.S3AccessKeyID,
		SecretAccessKey: cfg.S3SecretAccessKey, ForcePathStyle: cfg.S3ForcePathStyle,
	}); storageErr != nil {
		log.Printf("attachment cleanup unavailable; configure private storage to enable scheduled cleanup: %v", storageErr)
	} else {
		attachmentCleanup = &usecase.AIEntryAttachmentCleanup{Entries: entryRepository, Storage: privateStorage}
		entryExtractor := ai.NewClient(ai.Config{BaseURL: cfg.AIBaseURL, APIKey: cfg.AIAPIKey, Model: cfg.AIModel, OCRURL: cfg.OCRAPIURL, OCRKey: cfg.OCRAPIKey, StoreUsage: cfg.AIStoreUsage})
		entryService := &usecase.AIEntryService{
			Entries: entryRepository, Wallets: repo.NewWalletPostgresRepository(database),
			Categories: repo.NewCategoryPostgresRepository(database), Extractor: entryExtractor,
			Storage: privateStorage, Users: repo.NewUserPostgresRepository(database),
		}
		advisorEntryPass = &advisorEntryWorker{Tasks: entryTaskRepository, Service: &usecase.AdvisorEntryService{Tasks: entryTaskRepository, Entries: entryService}}
	}
	for {
		if err := runRecurringPass(database, runner, time.Now().UTC()); err != nil {
			log.Printf("recurring worker pass failed: %v", err)
		}
		if err := runBudgetSeriesPass(database, budgetSeries, time.Now().UTC()); err != nil {
			log.Printf("budget series worker pass failed: %v", err)
		}
		if err := runBudgetNotificationPass(database, time.Now().UTC()); err != nil {
			log.Printf("budget notification worker pass failed: %v", err)
		}
		if pushTransport != nil {
			if processed, err := runPushDeliveryPass(context.Background(), pushDeliveryRepository, pushTokenDeliveryRepository, pushTransport, strings.ToLower(strings.TrimSpace(cfg.APNsEnvironment)), time.Now().UTC()); err != nil {
				log.Printf("push delivery worker pass failed after %d delivery(s): %v", processed, err)
			}
		}
		if dailyReminderTransport != nil {
			now := time.Now().UTC()
			if err := dailyReminderDeliveryRepository.RecordDailyReminderWorkerHeartbeat(context.Background(), now); err != nil {
				log.Printf("daily reminder worker heartbeat failed: %v", err)
			}
			if result, err := runDailyReminderPass(context.Background(), dailyReminderDeliveryRepository, dailyReminderTransport, dailyReminderEndpoints, now); err != nil {
				log.Printf("daily reminder worker pass failed after enqueued=%d sent=%d retried=%d revoked=%d failed=%d: %v", result.Enqueued, result.Sent, result.Retried, result.Revoked, result.Failed, err)
			}
		}
		if transactionReminderTransport != nil && transactionReminderDeliveryRepository != nil {
			if result, err := runTransactionReminderPass(context.Background(), transactionReminderDeliveryRepository, transactionReminderTransport, dailyReminderEndpoints, time.Now); err != nil {
				log.Printf("transaction reminder worker pass failed after expired=%d claimed=%d sent=%d retried=%d revoked=%d failed=%d cancelled=%d: %v", result.Expired, result.Claimed, result.Sent, result.Retried, result.Revoked, result.Failed, result.Cancelled, err)
			}
		}
		if advisorExpiry != nil {
			if _, err := runAdvisorExpiryPass(context.Background(), advisorExpiry, time.Now().UTC()); err != nil {
				log.Printf("advisor expiry worker pass failed: %v", err)
			}
		}
		if processed, err := runAdvisorEntryPass(context.Background(), advisorEntryPass, 100); err != nil {
			log.Printf("advisor entry worker pass failed after %d task(s): %v", processed, err)
		}
		if _, err := entryTaskRepository.ReapExpiredTasks(context.Background(), "", 100); err != nil {
			log.Printf("advisor entry task reaper failed: %v", err)
		}
		if _, err := runReportAnalysisPass(context.Background(), reportAnalysisWorker); err != nil {
			log.Printf("report analysis worker pass failed: %v", err)
		}
		if _, err := runReportRetentionPass(context.Background(), reportAnalysisRepository, reportSnapshotRepository, time.Now().UTC()); err != nil {
			log.Printf("report retention worker pass failed: %v", err)
		}
		if purged, err := runBankNotificationRetentionPass(bankNotificationRetention, time.Now().UTC()); err != nil {
			log.Printf("bank notification retention worker pass failed after %d source(s): %v", purged, err)
		}
		if result, err := runMarketPricePass(context.Background(), marketPriceService, time.Now().UTC()); err != nil {
			log.Printf("market price worker pass failed after %d quote(s): %v", result.QuotesAccepted, err)
		} else if result.Claimed > 0 || result.Skipped > 0 {
			log.Printf("market price worker pass providers=%d claimed=%d skipped=%d accepted=%d rejected=%d failed=%d", result.Providers, result.Claimed, result.Skipped, result.QuotesAccepted, result.QuotesRejected, result.Failed)
		}
		if attachmentCleanup != nil {
			deleted, cleanupErr := runAttachmentCleanupPass(context.Background(), attachmentCleanup)
			if cleanupErr != nil {
				log.Printf("attachment cleanup pass failed after %d deletion(s): %v", deleted, cleanupErr)
			} else if deleted > 0 {
				log.Printf("attachment cleanup pass deleted %d expired unlinked object(s)", deleted)
			}
		}
		if auditRedis == nil {
			if candidate, reconnectErr := cache.NewRedis(cfg.RedisURL); reconnectErr == nil {
				auditRedis = candidate
			} else {
				log.Printf("audit outbox redis reconnect failed: %v", reconnectErr)
			}
		}
		if auditRedis != nil {
			if _, err := runAuditOutboxPass(context.Background(), auditOutbox, auditRedis, time.Now().UTC()); err != nil {
				log.Printf("audit outbox worker pass failed: %v", err)
			}
		}
		if once {
			return
		}
		time.Sleep(interval)
	}
}

type bankNotificationRetentionRunner interface {
	PurgeExpiredBankNotificationSources(time.Time, int) (int64, error)
}

func runBankNotificationRetentionPass(runner bankNotificationRetentionRunner, now time.Time) (int64, error) {
	if runner == nil {
		return 0, nil
	}
	return runner.PurgeExpiredBankNotificationSources(now, 100)
}

type attachmentCleanupRunner interface {
	Run(context.Context, int) (int, error)
}

func runAttachmentCleanupPass(ctx context.Context, runner attachmentCleanupRunner) (int, error) {
	if runner == nil {
		return 0, nil
	}
	return runner.Run(ctx, 100)
}

func runBudgetSeriesPass(database *gorm.DB, runner repository.BudgetSeriesRepository, now time.Time) error {
	var owners []string
	if err := database.Model(&entity.BudgetSeries{}).Where("active = true").Distinct("owner_id").Pluck("owner_id", &owners).Error; err != nil {
		return err
	}
	var first error
	for _, owner := range owners {
		if _, err := runner.Ensure(owner, now); err != nil && first == nil {
			first = fmt.Errorf("one or more owner budget series failed: %w", err)
		}
	}
	return first
}

func runAdvisorExpiryPass(ctx context.Context, runner repository.AdvisorExpiryRepository, now time.Time) (int, error) {
	if runner == nil {
		return 0, nil
	}
	return runner.ExpireIdleBatch(ctx, now, 100)
}

func runRecurringPass(database *gorm.DB, runner interface {
	RunDue(string, time.Time) (int, error)
}, now time.Time) error {
	var owners []string
	if err := database.Model(&entity.RecurringSchedule{}).Where("active = true").Distinct("owner_id").Pluck("owner_id", &owners).Error; err != nil {
		return err
	}
	var firstErr error
	for _, ownerID := range owners {
		if _, err := runner.RunDue(ownerID, now); err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("one or more owner schedules failed: %w", err)
			}
		}
	}
	return firstErr
}

func workerInterval() time.Duration {
	seconds, err := strconv.Atoi(os.Getenv("WORKER_INTERVAL_SECONDS"))
	if err != nil || seconds <= 0 {
		seconds = 60
	}
	return time.Duration(seconds) * time.Second
}

func workerOnce() bool {
	value, err := strconv.ParseBool(os.Getenv("WORKER_ONCE"))
	return err == nil && value
}
