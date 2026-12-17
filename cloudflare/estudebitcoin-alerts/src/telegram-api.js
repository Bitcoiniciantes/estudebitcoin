const TELEGRAM_TIMEOUT_MS = 8000;

/**
 * Envia mensagem de texto via Bot API do Telegram.
 * Nunca registra TELEGRAM_BOT_TOKEN em logs.
 */
export async function sendTelegramMessage(env, chatId, text, options = {}) {
  if (typeof options.telegramSend === "function") {
    const mockPayload = {
      chatId: String(chatId),
      text: String(text),
    };
    if (options.parseMode) {
      mockPayload.parseMode = String(options.parseMode);
    }
    return options.telegramSend(mockPayload);
  }

  const botToken = String(env?.TELEGRAM_BOT_TOKEN || "").trim();
  if (!botToken) {
    throw new Error("TELEGRAM_BOT_TOKEN nao configurado.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: String(chatId),
          text: String(text),
          disable_web_page_preview: true,
          ...(options.parseMode ? { parse_mode: String(options.parseMode) } : {}),
        }),
        signal: controller.signal,
      }
    );

    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    const retryAfter = Number(
      body?.parameters?.retry_after ?? response.headers.get("Retry-After") ?? 0
    );

    return {
      ok: response.ok,
      status: response.status,
      retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0,
      body,
    };
  } finally {
    clearTimeout(timer);
  }
}
