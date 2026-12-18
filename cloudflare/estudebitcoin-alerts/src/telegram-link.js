import { verifyAlertsUser } from "./auth.js";
import { jsonResponse } from "./cors.js";
import { createLogger } from "./logger.js";
import { sendTelegramMessage } from "./telegram-api.js";

const LINK_TOKEN_TTL_MS = 10 * 60 * 1000;

function getNow(options) {
  return typeof options?.now === "function" ? options.now() : Date.now();
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function generateLinkToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(value) {
  const data = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function constantTimeEqual(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  const maxLen = Math.max(strA.length, strB.length);
  let diff = strA.length ^ strB.length;
  for (let i = 0; i < maxLen; i += 1) {
    const codeA = i < strA.length ? strA.charCodeAt(i) : 0;
    const codeB = i < strB.length ? strB.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0 && strA.length > 0;
}

function parseTelegramCommand(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith("/")) return null;
  const parts = trimmed.split(/\s+/);
  const rawCmd = parts[0].split("@")[0].toLowerCase();
  const arg = parts.slice(1).join(" ").trim();
  return { command: rawCmd, arg };
}

async function requireAuth(request, env, options) {
  const auth = await verifyAlertsUser(request, env, options);
  if (!auth.ok) {
    return {
      ok: false,
      response: jsonResponse(
        request,
        env,
        { error: auth.error, code: auth.code },
        auth.status
      ),
    };
  }
  return auth;
}

async function recordProcessedUpdate(env, updateId, now) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO telegram_processed_updates (update_id, processed_at) VALUES (?, ?)"
  )
    .bind(updateId, now)
    .run();
}

async function safeSendTelegram(env, chatId, text, options, logger) {
  try {
    return await sendTelegramMessage(env, chatId, text, options);
  } catch (err) {
    logger.error("telegram_send_failed", { chatId: String(chatId), err });
    return { ok: false, status: 0 };
  }
}

export async function handleGetTelegramLink(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const row = await env.DB.prepare(
    "SELECT telegram_username, status, linked_at FROM telegram_links WHERE user_id = ?"
  )
    .bind(auth.user.uid)
    .first();

  if (!row) {
    return jsonResponse(request, env, {
      linked: false,
      status: null,
      username: null,
      linkedAt: null,
    });
  }

  return jsonResponse(request, env, {
    linked: row.status === "active",
    status: row.status,
    username: row.telegram_username || null,
    linkedAt: row.linked_at,
  });
}

export async function handlePostTelegramLinkStart(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const botUsername = String(env?.TELEGRAM_BOT_USERNAME || "")
    .trim()
    .replace(/^@/, "");
  if (!botUsername) {
    return jsonResponse(
      request,
      env,
      {
        error: "TELEGRAM_BOT_USERNAME nao configurado no servidor.",
        code: "TELEGRAM_BOT_NOT_CONFIGURED",
      },
      500
    );
  }

  const now = getNow(options);
  const pendingRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM telegram_link_tokens WHERE user_id = ? AND used_at IS NULL AND expires_at >= ?"
  )
    .bind(auth.user.uid, now)
    .first();
  if (Number(pendingRow?.total || 0) >= 3) {
    return jsonResponse(
      request,
      env,
      {
        error: "Muitos links de vínculo pendentes. Use um link já gerado ou aguarde alguns minutos.",
        code: "TOO_MANY_PENDING_LINK_TOKENS",
      },
      429
    );
  }

  const expiresAt = now + LINK_TOKEN_TTL_MS;
  const token = generateLinkToken();
  const tokenHash = await sha256Hex(token);

  await env.DB.prepare(
    "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES (?, ?, ?, NULL)"
  )
    .bind(tokenHash, auth.user.uid, expiresAt)
    .run();

  return jsonResponse(request, env, {
    deepLink: `https://t.me/${botUsername}?start=${token}`,
    expiresAt,
  });
}

export async function handleDeleteTelegramLink(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const now = getNow(options);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM telegram_links WHERE user_id = ?").bind(
      auth.user.uid
    ),
    env.DB.prepare("DELETE FROM telegram_link_tokens WHERE user_id = ?").bind(
      auth.user.uid
    ),
    env.DB.prepare(
      "UPDATE price_alerts SET status = 'paused_no_telegram', lease_expires_at = NULL, updated_at = ? WHERE user_id = ? AND status IN ('active', 'sending')"
    ).bind(now, auth.user.uid),
  ]);

  return jsonResponse(request, env, { ok: true, linked: false });
}

async function handleStartCommand({ env, options, logger, updateId, chatId, username, token, now }) {
  if (!token) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Para vincular sua conta do EstudeBitcoin, acesse o site, faça login e clique em 'Conectar Telegram'.",
      options,
      logger
    );
    return { ok: true, action: "start_missing_token" };
  }

  const tokenHash = await sha256Hex(token);
  const tokenRow = await env.DB.prepare(
    "SELECT token_hash, user_id, expires_at, used_at FROM telegram_link_tokens WHERE token_hash = ?"
  )
    .bind(tokenHash)
    .first();

  if (!tokenRow) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Link de vínculo inválido. Gere um novo link no EstudeBitcoin e tente novamente.",
      options,
      logger
    );
    return { ok: true, action: "start_invalid_token" };
  }

  if (tokenRow.used_at !== null && tokenRow.used_at !== undefined) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Este link já foi utilizado. Gere um novo link no EstudeBitcoin para vincular novamente.",
      options,
      logger
    );
    return { ok: true, action: "start_used_token" };
  }

  if (tokenRow.expires_at < now) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Este link expirou (validade de 10 minutos). Gere um novo link no EstudeBitcoin.",
      options,
      logger
    );
    return { ok: true, action: "start_expired_token" };
  }

  const existingChatOwner = await env.DB.prepare(
    "SELECT user_id FROM telegram_links WHERE telegram_chat_id = ?"
  )
    .bind(chatId)
    .first();

  if (existingChatOwner && existingChatOwner.user_id !== tokenRow.user_id) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Este chat do Telegram já está vinculado a outra conta do EstudeBitcoin. Envie /desvincular aqui antes de conectar uma nova conta.",
      options,
      logger
    );
    return { ok: true, action: "start_chat_collision" };
  }

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO telegram_processed_updates (update_id, processed_at) VALUES (?, ?)"
    ).bind(updateId, now),
    env.DB.prepare(
      "UPDATE telegram_link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL"
    ).bind(now, tokenHash),
    env.DB.prepare(
      `INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         telegram_chat_id = excluded.telegram_chat_id,
         telegram_username = excluded.telegram_username,
         status = 'active',
         updated_at = excluded.updated_at`
    ).bind(tokenRow.user_id, chatId, username, now, now),
  ]);

  await safeSendTelegram(
    env,
    chatId,
    "Conta EstudeBitcoin vinculada com sucesso! Seus alertas de preço-alvo 24/7 serão enviados por aqui.\n\nComandos úteis:\n/status - ver status e alertas ativos\n/desvincular - desconectar este Telegram",
    options,
    logger
  );

  return { ok: true, action: "linked" };
}

async function handleStatusCommand({ env, options, logger, updateId, chatId, now }) {
  await recordProcessedUpdate(env, updateId, now);

  const link = await env.DB.prepare(
    "SELECT user_id, status FROM telegram_links WHERE telegram_chat_id = ?"
  )
    .bind(chatId)
    .first();

  if (!link) {
    await safeSendTelegram(
      env,
      chatId,
      "Este chat não está vinculado a nenhuma conta do EstudeBitcoin. Acesse o site para conectar.",
      options,
      logger
    );
    return { ok: true, action: "status_unlinked" };
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS active_count FROM price_alerts WHERE user_id = ? AND status = 'active'"
  )
    .bind(link.user_id)
    .first();

  const activeCount = Number(countRow?.active_count || 0);
  await safeSendTelegram(
    env,
    chatId,
    `Status do vínculo: ${link.status === "active" ? "ativo" : link.status}.\nAlertas ativos no momento: ${activeCount}.`,
    options,
    logger
  );

  return { ok: true, action: "status" };
}

async function handleUnlinkCommand({ env, options, logger, updateId, chatId, now }) {
  const link = await env.DB.prepare(
    "SELECT user_id FROM telegram_links WHERE telegram_chat_id = ?"
  )
    .bind(chatId)
    .first();

  if (!link) {
    await recordProcessedUpdate(env, updateId, now);
    await safeSendTelegram(
      env,
      chatId,
      "Este chat não possui vínculo ativo com o EstudeBitcoin.",
      options,
      logger
    );
    return { ok: true, action: "unlink_not_linked" };
  }

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO telegram_processed_updates (update_id, processed_at) VALUES (?, ?)"
    ).bind(updateId, now),
    env.DB.prepare("DELETE FROM telegram_links WHERE user_id = ?").bind(
      link.user_id
    ),
    env.DB.prepare("DELETE FROM telegram_link_tokens WHERE user_id = ?").bind(
      link.user_id
    ),
    env.DB.prepare(
      "UPDATE price_alerts SET status = 'paused_no_telegram', lease_expires_at = NULL, updated_at = ? WHERE user_id = ? AND status IN ('active', 'sending')"
    ).bind(now, link.user_id),
  ]);

  await safeSendTelegram(
    env,
    chatId,
    "Telegram desvinculado com sucesso. Seus alertas ativos foram pausados até você reconectar pelo EstudeBitcoin.",
    options,
    logger
  );

  return { ok: true, action: "unlinked" };
}

export async function handleTelegramWebhook(request, env, options = {}) {
  const logger = createLogger(env);
  const expectedSecret = String(env?.TELEGRAM_WEBHOOK_SECRET || "");
  const receivedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";

  if (!expectedSecret || !constantTimeEqual(receivedSecret, expectedSecret)) {
    logger.warn("telegram_webhook_forbidden", {});
    return jsonResponse(
      request,
      env,
      { error: "Webhook secret invalido.", code: "WEBHOOK_FORBIDDEN" },
      403
    );
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return jsonResponse(request, env, { error: "Payload JSON invalido." }, 400);
  }

  const updateId = update?.update_id;
  if (!Number.isInteger(updateId)) {
    return jsonResponse(request, env, { error: "update_id invalido." }, 400);
  }

  const alreadyProcessed = await env.DB.prepare(
    "SELECT update_id FROM telegram_processed_updates WHERE update_id = ?"
  )
    .bind(updateId)
    .first();

  if (alreadyProcessed) {
    return jsonResponse(request, env, { ok: true, duplicate: true });
  }

  const now = getNow(options);
  const message = update?.message || update?.edited_message;
  if (!message || !message.chat || message.chat.id === undefined || message.chat.id === null) {
    await recordProcessedUpdate(env, updateId, now);
    return jsonResponse(request, env, { ok: true, ignored: true });
  }

  if (message.chat.type !== "private") {
    await recordProcessedUpdate(env, updateId, now);
    return jsonResponse(request, env, {
      ok: true,
      ignored: true,
      reason: "non_private_chat",
    });
  }

  const chatId = String(message.chat.id);
  const username =
    typeof message.from?.username === "string" && message.from.username.trim()
      ? message.from.username.trim()
      : null;

  const parsed = parseTelegramCommand(message.text);
  if (!parsed) {
    await recordProcessedUpdate(env, updateId, now);
    return jsonResponse(request, env, { ok: true, action: "ignored_text" });
  }

  if (parsed.command === "/start") {
    const result = await handleStartCommand({
      env,
      options,
      logger,
      updateId,
      chatId,
      username,
      token: parsed.arg,
      now,
    });
    return jsonResponse(request, env, result);
  }

  if (parsed.command === "/status") {
    const result = await handleStatusCommand({
      env,
      options,
      logger,
      updateId,
      chatId,
      now,
    });
    return jsonResponse(request, env, result);
  }

  if (parsed.command === "/desvincular") {
    const result = await handleUnlinkCommand({
      env,
      options,
      logger,
      updateId,
      chatId,
      now,
    });
    return jsonResponse(request, env, result);
  }

  await recordProcessedUpdate(env, updateId, now);
  return jsonResponse(request, env, { ok: true, action: "ignored_command" });
}
