import {
  handleCreateAlert,
  handleDeleteAccountAlertsData,
  handleDeleteAlert,
  handleListAlerts,
  handlePatchAlert,
} from "./alerts.js";
import { verifyAlertsUser } from "./auth.js";
import { handlePreflight, jsonResponse } from "./cors.js";
import { runCronCycle } from "./cron.js";
import {
  handleDeleteTelegramLink,
  handleGetTelegramLink,
  handlePostTelegramLinkStart,
  handleTelegramWebhook,
} from "./telegram-link.js";

export function createWorker(options = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);

      if (request.method === "OPTIONS") {
        return handlePreflight(request, env);
      }

      if (request.method === "GET" && url.pathname === "/health") {
        return jsonResponse(request, env, {
          ok: true,
          service: "estudebitcoin-alerts",
          phase: 4,
        });
      }

      if (request.method === "GET" && url.pathname === "/api/auth/check") {
        const auth = await verifyAlertsUser(request, env, options);
        if (!auth.ok) {
          return jsonResponse(
            request,
            env,
            { error: auth.error, code: auth.code },
            auth.status
          );
        }
        return jsonResponse(request, env, {
          ok: true,
          uid: auth.user.uid,
          email: auth.user.email,
        });
      }

      if (request.method === "GET" && url.pathname === "/api/telegram/link") {
        return handleGetTelegramLink(request, env, options);
      }

      if (request.method === "POST" && url.pathname === "/api/telegram/link-start") {
        return handlePostTelegramLinkStart(request, env, options);
      }

      if (request.method === "DELETE" && url.pathname === "/api/telegram/link") {
        return handleDeleteTelegramLink(request, env, options);
      }

      if (request.method === "POST" && url.pathname === "/api/telegram/webhook") {
        return handleTelegramWebhook(request, env, options);
      }

      if (request.method === "GET" && url.pathname === "/api/alerts") {
        return handleListAlerts(request, env, options);
      }

      if (request.method === "POST" && url.pathname === "/api/alerts") {
        return handleCreateAlert(request, env, options);
      }

      const alertMatch = url.pathname.match(/^\/api\/alerts\/([^/]+)$/);
      if (alertMatch) {
        const alertId = decodeURIComponent(alertMatch[1]);
        if (request.method === "PATCH") {
          return handlePatchAlert(request, env, alertId, options);
        }
        if (request.method === "DELETE") {
          return handleDeleteAlert(request, env, alertId, options);
        }
      }

      if (request.method === "DELETE" && url.pathname === "/api/account/alerts-data") {
        return handleDeleteAccountAlertsData(request, env, options);
      }

      return jsonResponse(request, env, { error: "Rota nao encontrada." }, 404);
    },

    async scheduled(event, env, ctx) {
      const work = runCronCycle(env, options);
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(work);
      }
      return work;
    },
  };
}

export default createWorker();
