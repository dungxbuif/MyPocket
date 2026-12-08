package config

import (
	"encoding/csv"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	AIBaseURL                        string
	AIAPIKey                         string
	AIModel                          string
	AIStoreUsage                     bool
	AIAdvisorRunLeasesEnabled        bool
	AIAdvisorGroundingEnabled        bool
	FinanceAssistantURL              string
	FinanceAssistantSecret           string
	WebPushEnabled                   bool
	WebPushVAPIDPublicKey            string
	WebPushVAPIDPrivateKey           string
	WebPushVAPIDSubject              string
	OCRAPIURL                        string
	OCRAPIKey                        string
	S3Endpoint                       string
	S3Region                         string
	S3Bucket                         string
	S3Prefix                         string
	S3AccessKeyID                    string
	S3SecretAccessKey                string
	S3ForcePathStyle                 bool
	AppEnv                           string
	HTTPAddr                         string
	DatabaseURL                      string
	RedisURL                         string
	FeedbackAgentToken               string
	APNsEnabled                      bool
	BankNotificationAutomaticEnabled bool
	APNsTeamID                       string
	APNsKeyID                        string
	APNsTopic                        string
	APNsPrivateKey                   string
	APNsEnvironment                  string
	JWTSecret                        string
	JWTTTL                           time.Duration
	RefreshTTL                       time.Duration
	OAuthFixtureMode                 bool
	GoogleClientID                   string
	GoogleClientSecret               string
	GoogleRedirectURL                string
	GoogleMobileClientID             string
	GoogleMobileClientSecret         string
	GoogleMobileRedirectURL          string
	CORSAllowedOrigins               []string
	AllowedLoginEmails               []string
	SeedEmail                        string
	SeedName                         string
	SeedPassword                     string
}

func Load() Config {
	return Config{
		AIBaseURL:                        getenv("AI_BASE_URL", ""),
		AIAPIKey:                         getenv("AI_API_KEY", ""),
		AIModel:                          getenv("AI_MODEL", ""),
		AIStoreUsage:                     getenvBool("AI_STORE_USAGE", true),
		AIAdvisorRunLeasesEnabled:        getenvBool("AI_ADVISOR_RUN_LEASES_ENABLED", false),
		AIAdvisorGroundingEnabled:        getenvBool("AI_ADVISOR_GROUNDING_ENABLED", false),
		FinanceAssistantURL:              getenv("FINANCE_ASSISTANT_URL", ""),
		FinanceAssistantSecret:           getenvOrFile("FINANCE_ASSISTANT_ASSERTION_SECRET", "FINANCE_ASSISTANT_ASSERTION_SECRET_FILE", ""),
		WebPushEnabled:                   getenvBool("WEB_PUSH_ENABLED", false),
		WebPushVAPIDPublicKey:            getenv("WEB_PUSH_VAPID_PUBLIC_KEY", ""),
		WebPushVAPIDPrivateKey:           getenvOrFile("WEB_PUSH_VAPID_PRIVATE_KEY", "WEB_PUSH_VAPID_PRIVATE_KEY_FILE", ""),
		WebPushVAPIDSubject:              getenv("WEB_PUSH_VAPID_SUBJECT", ""),
		OCRAPIURL:                        getenv("OCR_API_URL", "https://ocr.dungxbuif.com"),
		OCRAPIKey:                        getenv("OCR_API_KEY", ""),
		S3Endpoint:                       getenv("S3_ENDPOINT", ""),
		S3Region:                         getenv("S3_REGION", ""),
		S3Bucket:                         getenv("S3_BUCKET", ""),
		S3Prefix:                         getenv("S3_PREFIX", "mypocket/receipts"),
		S3AccessKeyID:                    getenv("S3_ACCESS_KEY_ID", ""),
		S3SecretAccessKey:                getenv("S3_SECRET_ACCESS_KEY", ""),
		S3ForcePathStyle:                 getenvBool("S3_FORCE_PATH_STYLE", true),
		AppEnv:                           getenv("APP_ENV", "development"),
		HTTPAddr:                         getenv("HTTP_ADDR", ":8080"),
		DatabaseURL:                      getenv("DATABASE_URL", "postgres://dev:password@127.0.0.1:5432/postgres?sslmode=disable"),
		RedisURL:                         getenv("REDIS_URL", "redis://127.0.0.1:6379/0"),
		FeedbackAgentToken:               getenv("FEEDBACK_AGENT_TOKEN", ""),
		APNsEnabled:                      getenvBool("APNS_ENABLED", false),
		BankNotificationAutomaticEnabled: getenvBool("BANK_NOTIFICATION_AUTOMATIC_ENABLED", false),
		APNsTeamID:                       getenv("APNS_TEAM_ID", ""),
		APNsKeyID:                        getenv("APNS_KEY_ID", ""),
		APNsTopic:                        getenv("APNS_TOPIC", ""),
		APNsPrivateKey:                   getenv("APNS_PRIVATE_KEY", ""),
		APNsEnvironment:                  getenv("APNS_ENVIRONMENT", "sandbox"),
		JWTSecret:                        getenv("JWT_SECRET", "change-this-development-jwt-secret-32-bytes"),
		JWTTTL:                           getDuration("JWT_TTL_SECONDS", 3600),
		RefreshTTL:                       getDuration("REFRESH_TOKEN_TTL_SECONDS", 30*24*60*60),
		OAuthFixtureMode:                 getenvBool("OAUTH_FIXTURE_MODE", false),
		GoogleClientID:                   getenv("GOOGLE_CLIENT_ID", ""),
		GoogleClientSecret:               getenv("GOOGLE_CLIENT_SECRET", ""),
		GoogleRedirectURL:                getenv("GOOGLE_REDIRECT_URL", ""),
		GoogleMobileClientID:             getenv("GOOGLE_IOS_CLIENT_ID", ""),
		GoogleMobileClientSecret:         getenv("GOOGLE_IOS_CLIENT_SECRET", ""),
		GoogleMobileRedirectURL:          getenv("GOOGLE_IOS_REDIRECT_URL", "mypocket://oauth/callback"),
		CORSAllowedOrigins:               parseCSV(getenv("CORS_ALLOWED_ORIGINS", "http://localhost:4173,http://127.0.0.1:4173")),
		AllowedLoginEmails:               parseCSV(getenv("ALLOWED_LOGIN_EMAILS", "")),
		SeedEmail:                        getenv("SEED_USER_EMAIL", "admin@mypocket.local"),
		SeedName:                         getenv("SEED_USER_NAME", "MyPocket Admin"),
		SeedPassword:                     getenv("SEED_USER_PASSWORD", "12345678"),
	}
}

func getenv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func getenvOrFile(key, fileKey, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	if path := strings.TrimSpace(os.Getenv(fileKey)); path != "" {
		contents, err := os.ReadFile(path)
		if err == nil && strings.TrimSpace(string(contents)) != "" {
			return strings.TrimSpace(string(contents))
		}
	}
	return defaultValue
}

func getDuration(key string, defaultSeconds int64) time.Duration {
	value := os.Getenv(key)
	if value == "" {
		return time.Duration(defaultSeconds) * time.Second
	}
	tokenTTL, err := strconv.ParseInt(value, 10, 64)
	if err != nil || tokenTTL <= 0 {
		return time.Duration(defaultSeconds) * time.Second
	}
	return time.Duration(tokenTTL) * time.Second
}

func getenvBool(key string, defaultValue bool) bool {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return defaultValue
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return defaultValue
	}
	return parsed
}

func parseCSV(value string) []string {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	r := csv.NewReader(strings.NewReader(value))
	items, err := r.Read()
	if err != nil || len(items) == 0 {
		return nil
	}
	result := make([]string, 0, len(items))
	for _, item := range items {
		if normalized := strings.ToLower(strings.TrimSpace(item)); normalized != "" {
			result = append(result, normalized)
		}
	}
	return result
}
