import React from "react";
import { createRoot } from "react-dom/client";

import { RouterProvider } from "@tanstack/react-router";
import { router } from "./router";
import { installDailyReminderSessionBoundary } from "./services/dailyReminder";
import "./styles.css";

if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

// Logout/owner switch must always fence the device-scoped push subscription,
// even if Settings was never opened in this page lifetime.
installDailyReminderSessionBoundary();

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
