package httpapi

func (r *Router) RegisterDailyReminderRoutes(handler *DailyReminderHandler) {
	routes := r.Engine.Group("/api/v1/notifications")
	routes.Use(r.AuthMiddleware.RequireAuth)
	routes.GET("/daily-reminder", handler.GetDailyReminder)
	routes.PUT("/daily-reminder", handler.UpdateDailyReminder)
	routes.POST("/web-push-subscriptions", handler.RegisterWebPushSubscription)
	routes.DELETE("/web-push-subscriptions", handler.RevokeAllWebPushSubscriptions)
	routes.DELETE("/web-push-subscriptions/:id", handler.RevokeWebPushSubscription)
}
