package migrations_test

import (
	"embed"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// Keep this test next to the SQL so a release cannot silently omit a newly
// added migration from the image or reorder the forward history.
//
//go:embed *.sql
var migrationFiles embed.FS

var migrationNamePattern = regexp.MustCompile(`^(\d{6})_[a-z0-9_]+\.(up|down)\.sql$`)

func TestMigrationHistoryIsOrderedAndHasCurrentRolloutFiles(t *testing.T) {
	entries, err := migrationFiles.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}

	versions := make(map[int]string)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		match := migrationNamePattern.FindStringSubmatch(entry.Name())
		if match == nil || match[2] != "up" {
			continue
		}
		version, parseErr := strconv.Atoi(match[1])
		if parseErr != nil {
			t.Fatalf("parse migration %q: %v", entry.Name(), parseErr)
		}
		if previous, exists := versions[version]; exists {
			t.Fatalf("duplicate migration version %06d: %s and %s", version, previous, entry.Name())
		}
		versions[version] = entry.Name()
	}

	ordered := make([]int, 0, len(versions))
	for version := range versions {
		ordered = append(ordered, version)
	}
	sort.Ints(ordered)
	for index := 1; index < len(ordered); index++ {
		if ordered[index] <= ordered[index-1] {
			t.Fatalf("migration versions are not strictly increasing: %v", ordered)
		}
	}

	for _, version := range []int{35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63} {
		if _, ok := versions[version]; !ok {
			t.Fatalf("current release migration %06d is missing", version)
		}
	}
	if got := ordered[len(ordered)-1]; got != 63 {
		t.Fatalf("latest migration=%06d, want 000063", got)
	}

	for _, version := range []int{36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63} {
		name := fmt.Sprintf("%06d_", version)
		foundDown := false
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), name) && strings.HasSuffix(entry.Name(), ".down.sql") {
				foundDown = true
				break
			}
		}
		if !foundDown {
			t.Fatalf("migration %06d has no disposable-fixture down file", version)
		}
	}
}

func TestAdvisorRuntimeMigrationAddsDeadlineAndDuplicateGuard(t *testing.T) {
	contents, err := migrationFiles.ReadFile("000041_advisor_runtime.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := strings.ToUpper(string(contents))
	for _, required := range []string{
		"ADD COLUMN DEADLINE_AT TIMESTAMPTZ",
		"DEADLINE_AT = CREATED_AT + INTERVAL '240 SECONDS'",
		"ADVISOR_RUN_RUNTIME_REAPER_IDX",
		"HAVING COUNT(*) > 1",
		"ADVISOR_ASSISTANT_COMPLETION_UNIQUE",
	} {
		if !strings.Contains(sql, strings.ToUpper(required)) {
			t.Errorf("000041_advisor_runtime.up.sql missing runtime safety contract %q", required)
		}
	}
}

func TestTravelWalletScopeMigrationPreservesHistoryAndGuardsRollback(t *testing.T) {
	up, err := migrationFiles.ReadFile("000056_travel_wallet_scope.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := migrationFiles.ReadFile("000056_travel_wallet_scope.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	upSQL, downSQL := strings.ToUpper(string(up)), strings.ToUpper(string(down))
	for _, required := range []string{"ADD COLUMN IF NOT EXISTS WALLET_ID TEXT", "ON DELETE SET NULL", "TRAVEL_EVENTS_OWNER_ACTIVE_WALLET_IDX"} {
		if !strings.Contains(upSQL, required) {
			t.Errorf("000056 up migration missing %q", required)
		}
	}
	for _, required := range []string{"HAVING COUNT(*) > 1", "CANNOT ROLL BACK TRAVEL WALLET SCOPE"} {
		if !strings.Contains(downSQL, required) {
			t.Errorf("000056 down migration missing rollback guard %q", required)
		}
	}
}

func TestAdvisorEntryMigrationBindsTasksEventsAndAttachmentsToOwner(t *testing.T) {
	contents, err := migrationFiles.ReadFile("000042_advisor_entry_tasks.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := strings.ToUpper(string(contents))
	for _, required := range []string{
		"CREATE TABLE advisor_entry_tasks", "CREATE TABLE advisor_entry_events", "CREATE TABLE advisor_entry_attachment_bindings",
		"UNIQUE (owner_id, conversation_id, generation, client_request_id)",
		"FOREIGN KEY (conversation_id, owner_id) REFERENCES advisor_conversations(id, owner_id)",
		"FOREIGN KEY (session_id, owner_id) REFERENCES ai_entry_sessions(id, owner_id)",
		"FOREIGN KEY (attachment_id, owner_id) REFERENCES transaction_attachments(id, owner_id)",
		"CHECK (length(trim(payload_hash)) > 0)", "CHECK (batch_version > 0)",
		"CHECK (status IN ('accepted', 'processing', 'review_ready', 'failed', 'cancelled'))",
		"PRIMARY KEY (task_id, seq)", "lease_until", "deadline_at",
	} {
		if !strings.Contains(sql, strings.ToUpper(required)) {
			t.Errorf("migration 42 missing %q", required)
		}
	}
}

func TestCurrentRolloutMigrationsAreAdditiveAndOwnerSafe(t *testing.T) {
	for _, file := range []string{"000036_push_tokens.up.sql", "000037_audit_outbox.up.sql", "000039_push_deliveries.up.sql"} {
		contents, err := migrationFiles.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		sql := strings.ToUpper(string(contents))
		for _, forbidden := range []string{"DROP TABLE", "DROP DATABASE", "TRUNCATE", "ALTER TABLE \"USER\""} {
			if strings.Contains(sql, forbidden) {
				t.Fatalf("%s contains destructive or owner-schema rewrite %q", file, forbidden)
			}
		}
	}

	push, _ := migrationFiles.ReadFile("000036_push_tokens.up.sql")
	for _, required := range []string{
		"REFERENCES \"user\"(id) ON DELETE CASCADE",
		"UNIQUE INDEX push_tokens_owner_device_idx",
		"UNIQUE INDEX push_tokens_provider_address_idx",
		"CHECK (platform = 'ios')",
	} {
		if !strings.Contains(strings.ToUpper(string(push)), strings.ToUpper(required)) {
			t.Errorf("000036_push_tokens.up.sql missing safety contract %q", required)
		}
	}

	outbox, _ := migrationFiles.ReadFile("000037_audit_outbox.up.sql")
	for _, required := range []string{
		"UNIQUE(stream,event_id)",
		"WHERE delivered_at IS NULL",
		"CHECK (attempts >= 0)",
	} {
		if !strings.Contains(strings.ToUpper(string(outbox)), strings.ToUpper(required)) {
			t.Errorf("000037_audit_outbox.up.sql missing delivery contract %q", required)
		}
	}

	deliveries, _ := migrationFiles.ReadFile("000039_push_deliveries.up.sql")
	for _, required := range []string{
		"REFERENCES \"user\"(id) ON DELETE CASCADE",
		"UNIQUE INDEX push_deliveries_dedupe_idx",
		"CHECK (attempts >= 0)",
		"CHECK (status IN ('pending', 'retry', 'sent', 'revoked', 'failed'))",
	} {
		if !strings.Contains(strings.ToUpper(string(deliveries)), strings.ToUpper(required)) {
			t.Errorf("000039_push_deliveries.up.sql missing safety contract %q", required)
		}
	}
}

func TestAssistantDelegationMigrationUsesAuthoritativeOwnerKey(t *testing.T) {
	contents, err := migrationFiles.ReadFile("000054_assistant_delegations.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := strings.ToUpper(string(contents))
	for _, required := range []string{
		`OWNER_ID TEXT NOT NULL REFERENCES "USER"(ID) ON DELETE CASCADE`,
		`LOOKUP_ID TEXT NOT NULL UNIQUE`,
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("000054_assistant_delegations.up.sql missing owner contract %q", required)
		}
	}
	for _, forbidden := range []string{
		"OWNER_ID UUID",
		"REFERENCES USERS(ID)",
	} {
		if strings.Contains(sql, forbidden) {
			t.Errorf("000054_assistant_delegations.up.sql contains invalid owner contract %q", forbidden)
		}
	}
}

func TestWebDailyReminderMigrationIsOwnerScopedAndSecretSafe(t *testing.T) {
	up, err := migrationFiles.ReadFile("000062_web_daily_reminder.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := migrationFiles.ReadFile("000062_web_daily_reminder.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql, downSQL := strings.ToUpper(string(up)), strings.ToUpper(string(down))
	for _, required := range []string{
		`OWNER_ID TEXT PRIMARY KEY REFERENCES "USER"(ID) ON DELETE CASCADE`,
		"CHECK (MINUTE_OF_DAY BETWEEN 0 AND 1439)",
		`OWNER_ID TEXT NOT NULL REFERENCES "USER"(ID) ON DELETE CASCADE`,
		"UNIQUE INDEX IF NOT EXISTS WEB_PUSH_SUBSCRIPTIONS_ACTIVE_ENDPOINT_UNIQUE",
		"ON WEB_PUSH_SUBSCRIPTIONS(ENDPOINT)",
		"WHERE REVOKED_AT IS NULL",
		"CHECK (ENDPOINT LIKE 'HTTPS://%'",
		"PRIMARY KEY (OWNER_ID, LOCAL_DATE)",
		"WEB_PUSH_SUBSCRIPTIONS_OWNER_ACTIVE_IDX",
		"WEB_PUSH_SUBSCRIPTIONS_OWNER_ENDPOINT_IDX",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("000062_web_daily_reminder.up.sql missing owner/secret contract %q", required)
		}
	}
	if strings.Contains(sql, "UNIQUE (OWNER_ID, ENDPOINT)") {
		t.Error("000062_web_daily_reminder.up.sql must not allow the same active endpoint for two owners")
	}
	for _, table := range []string{"DAILY_REMINDER_CLAIMS", "WEB_PUSH_SUBSCRIPTIONS", "DAILY_REMINDER_PREFERENCES"} {
		if !strings.Contains(downSQL, "DROP TABLE IF EXISTS "+table) {
			t.Errorf("000062 down migration does not drop %s", table)
		}
	}
}

func TestWebPushDeliveryQueueMigrationIsOwnerScopedAndLeasable(t *testing.T) {
	up, err := migrationFiles.ReadFile("000063_web_daily_reminder_delivery.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := migrationFiles.ReadFile("000063_web_daily_reminder_delivery.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql, downSQL := strings.ToUpper(string(up)), strings.ToUpper(string(down))
	for _, required := range []string{
		`OWNER_ID TEXT NOT NULL REFERENCES "USER"(ID) ON DELETE CASCADE`,
		"SUBSCRIPTION_ID TEXT NOT NULL REFERENCES WEB_PUSH_SUBSCRIPTIONS(ID) ON DELETE CASCADE",
		"LOCAL_DATE DATE NOT NULL",
		"STATE IN ('PENDING', 'PROCESSING', 'RETRY', 'SENT', 'FAILED', 'EXPIRED', 'CANCELLED')",
		"PRIMARY KEY (OWNER_ID, LOCAL_DATE, SUBSCRIPTION_ID)",
		"DAILY_REMINDER_DELIVERY_TARGETS_READY_IDX",
		"WHERE STATE IN ('PENDING', 'RETRY')",
		"LEASE_UNTIL TIMESTAMPTZ",
		"ATTEMPTS INTEGER NOT NULL DEFAULT 0",
		"DAILY_REMINDER_WORKER_HEARTBEATS",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("000063_web_daily_reminder_delivery.up.sql missing queue contract %q", required)
		}
	}
	for _, table := range []string{"DAILY_REMINDER_WORKER_HEARTBEATS", "DAILY_REMINDER_DELIVERY_TARGETS"} {
		if !strings.Contains(downSQL, "DROP TABLE IF EXISTS "+table) {
			t.Errorf("000063 down migration does not drop %s", table)
		}
	}
}

func TestRowVersionMigrationPreservesCASInvariant(t *testing.T) {
	contents, err := migrationFiles.ReadFile("000040_row_versions.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	sql := strings.ToUpper(string(contents))
	for _, table := range []string{"TRANSACTIONS", "CATEGORIES"} {
		if !strings.Contains(sql, "ALTER TABLE "+table) {
			t.Fatalf("000040_row_versions.up.sql does not alter %s", strings.ToLower(table))
		}
	}
	for _, required := range []string{
		"ADD COLUMN VERSION BIGINT NOT NULL DEFAULT 1",
		"ADD CONSTRAINT TRANSACTIONS_VERSION_CHECK CHECK (VERSION >= 1)",
		"ADD CONSTRAINT CATEGORIES_VERSION_CHECK CHECK (VERSION >= 1)",
	} {
		if !strings.Contains(sql, required) {
			t.Errorf("000040_row_versions.up.sql missing CAS invariant %q", required)
		}
	}
}
