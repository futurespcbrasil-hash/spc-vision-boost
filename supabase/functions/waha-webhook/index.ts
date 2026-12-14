import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getWhatsAppAckMessageIdCandidates, mergeWhatsAppAckStatus, normalizeWhatsAppAck } from "../_shared/whatsappMessageStatus.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" },
});
const str = (v: unknown) => typeof v === "string" ? v : "";
const collapseRepeatedPhoneDigits = (value: unknown): string => {
  // WAHA may include a device identifier in SenderAlt, e.g.
  // 555491814444:48@s.whatsapp.net. Strip that suffix before counting digits.
  const jidUser = String(value || "").split("@")[0].replace(/:\d+$/, "");
  const digits = jidUser.replace(/\D/g, "");
  if (digits.length % 2 === 0) {
    const half = digits.slice(0, digits.length / 2);
    if (half.length >= 10 && half.length <= 13 && half === digits.slice(digits.length / 2)) return half;
  }
  return digits;
};
const normalizeWhatsAppPhone = (value: unknown): string => {
  let digits = collapseRepeatedPhoneDigits(value);
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
  if (digits.length === 11 && digits[2] === "9") digits = digits.slice(0, 2) + digits.slice(3);
  return digits;
};
const whatsappPhoneLookupVariants = (value: unknown): string[] => {
  const digits = collapseRepeatedPhoneDigits(value);
  const local = digits.startsWith("55") && (digits.length === 12 || digits.length === 13) ? digits.slice(2) : digits;
  const canonical = normalizeWhatsAppPhone(local);
  const localVariants = new Set<string>([local, canonical]);
  if (canonical.length === 10) localVariants.add(canonical.slice(0, 2) + "9" + canonical.slice(2));
  if (canonical.length === 11 && canonical[2] === "9") localVariants.add(canonical.slice(0, 2) + canonical.slice(3));
  const variants = new Set<string>([digits, ...localVariants]);
  for (const candidate of localVariants) variants.add("55" + candidate);
  return [...variants].filter(candidate => /^\d{10,13}$/.test(candidate));
};

const cleanWebhookSecret = (value: string | null | undefined) =>
  (value || "").split(/\r?\n/)[0].replace(/\s+Copiar chave.*$/i, "").trim();

const timestamp = (v: unknown) => {
  if (typeof v === "number") return new Date(v < 10_000_000_000 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && v) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return new Date(n < 10_000_000_000 ? n * 1000 : n).toISOString();
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return "1970-01-01T00:00:00.000Z";
};

const logDatabaseFailure = (operation: string, error: { code?: unknown } | null | undefined) => {
  // Keep customer data and provider payloads out of logs; the operation and
  // PostgreSQL error code are enough to identify failing webhook stages.
  const code = typeof error?.code === "string" ? error.code : "unknown";
  console.error("[waha-webhook] database operation failed", { operation, code });
};

const databaseFailure = (operation: string, error: { code?: unknown } | null | undefined, message: string) => {
  logDatabaseFailure(operation, error);
  return json({ error: message }, 500);
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok");
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const secret = cleanWebhookSecret(Deno.env.get("WAHA_WEBHOOK_SECRET"));
  const supplied = cleanWebhookSecret(new URL(req.url).searchParams.get("token") || req.headers.get("X-WAHA-Webhook-Secret"));
  if (!secret || !supplied || supplied !== secret) return json({ error: "Unauthorized" }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "Server not configured" }, 500);
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  let event: any;
  try { event = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const eventName = str(event?.event);
  if (!["message", "message.any", "message.ack", "message.ack.group", "message.revoked", "message.revoke", "message.deleted", "message.delete", "message.edited", "message.edit", "message.reaction", "state.change", "session.status"].includes(eventName)) {
    return json({ accepted: true, ignored: true });
  }

  const session = str(event?.session);
  if (!session) return json({ accepted: true, ignored: true });
  const { data: instance, error: instanceError } = await db.from("whatsapp_instances")
    .select("id,owner_id,provider_instance_name").eq("provider", "waha").eq("provider_instance_name", session).maybeSingle();
  if (instanceError) return databaseFailure("instance_lookup", instanceError, "Database lookup failed");
  if (!instance) return json({ accepted: true, ignored: true });

  const payload = event?.payload || {};
  if (eventName === "state.change" || eventName === "session.status") {
    const state = str(payload?.status || payload?.state || payload?.name).toUpperCase();
    const status = ["WORKING", "CONNECTED", "OPEN"].includes(state) ? "connected"
      : state.includes("QR") ? "qr"
      : ["STARTING", "SCAN_QR_CODE"].includes(state) ? "connecting"
      : ["STOPPED", "FAILED", "DISCONNECTED"].includes(state) ? "disconnected" : null;
    if (status) await db.from("whatsapp_instances").update({
      status, last_status_at: new Date().toISOString(),
    }).eq("id", instance.id);
    return json({ accepted: true });
  }

  if (eventName === "message.ack" || eventName === "message.ack.group") {
    const ackPayload = payload;
    const fromMe = ackPayload?.fromMe === true || ackPayload?.from_me === true || ackPayload?.key?.fromMe === true;
    const ack = normalizeWhatsAppAck(ackPayload?.ack ?? ackPayload?._data?.ack, ackPayload?.ackName ?? ackPayload?._data?.ackName);
    const ids = getWhatsAppAckMessageIdCandidates(
      ackPayload?.id?._serialized || ackPayload?.id || ackPayload?.key?.id ||
      ackPayload?._data?.id?._serialized || ackPayload?._data?.id?.id,
    );
    if (!fromMe || !ack || ids.length === 0) return json({ accepted: true, ignored: true });

    let acknowledgedMessage: any = null;
    // An ACK can arrive while the send endpoint is still persisting its response.
    // Briefly retry this read only; do not resend or otherwise touch the WhatsApp session.
    for (const delay of [0, 100, 250, 500]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      for (const messageId of ids) {
        const { data, error } = await db.from("whatsapp_messages")
          .select("id,from_me,status,text").eq("instance_id", instance.id)
          .eq("wa_message_id", messageId).maybeSingle();
        if (error) return databaseFailure("acknowledged_message_lookup", error, "Message receipt lookup failed");
        if (data?.from_me === true) { acknowledgedMessage = data; break; }
      }
      if (acknowledgedMessage) break;
    }
    if (!acknowledgedMessage) return json({ error: "Mensagem do ACK ainda não encontrada; reentregar." }, 503);
    if (acknowledgedMessage.text === "[crm_deleted]" || acknowledgedMessage.status === "deleted") {
      return json({ accepted: true, ignored: true, deleted: true });
    }

    const nextStatus = mergeWhatsAppAckStatus(acknowledgedMessage.status, ack);
    if (String(acknowledgedMessage.status || "") !== nextStatus) {
      const { error } = await db.from("whatsapp_messages").update({ status: nextStatus })
        .eq("id", acknowledgedMessage.id).eq("instance_id", instance.id).eq("from_me", true);
      if (error) return databaseFailure("acknowledged_message_update", error, "Failed to save message receipt");
    }
    return json({ accepted: true, updated: true, status: nextStatus });
  }

  if (eventName === "message.reaction") {
    const reaction = payload?.reaction || {};
    const targetMessageId = str(reaction.messageId || reaction.message_id);
    const reactionText = str(reaction.text);
    if (!targetMessageId) return json({ accepted: true, ignored: true, reason: "missing target message id" });
    const { data: target, error: targetError } = await db.from("whatsapp_messages")
      .select("id,chat_id").eq("instance_id", instance.id).eq("wa_message_id", targetMessageId).maybeSingle();
    if (targetError) return databaseFailure("reaction_target_lookup", targetError, "Reaction target lookup failed");
    if (!target) return json({ error: "Mensagem alvo da reação ainda não encontrada; reentregar." }, 503);
    const reactionId = str(payload?.id?._serialized || payload?.id || payload?.key?.id);
    const reactionRow = {
      chat_id: target.chat_id, instance_id: instance.id, wa_message_id: reactionId || null,
      from_me: payload?.fromMe === true || payload?.from_me === true,
      sender: str(payload?.participant || payload?.from || payload?.sender) || null,
      message_type: "reaction", text: reactionText, reply_to: targetMessageId,
      timestamp: timestamp(payload?.timestamp ?? payload?.t ?? payload?._data?.t),
      status: "received", raw: payload,
    };
    const { error: reactionError } = await db.from("whatsapp_messages").upsert(
      reactionRow, reactionId ? { onConflict: "instance_id,wa_message_id" } : undefined
    );
    if (reactionError) return databaseFailure("reaction_upsert", reactionError, "Failed to save message reaction");
    return json({ accepted: true, reaction: true });
  }
  if (eventName === "message.edited" || eventName === "message.edit") {
    const editedId = str(payload?.editedMessageId?._serialized || payload?.editedMessageId ||
      payload?.messageId?._serialized || payload?.messageId || payload?.id?._serialized ||
      payload?.id || payload?.key?.id);
    const editedText = str(payload?.body || payload?.text || payload?.editedText || payload?.newText);
    if (!editedId) return json({ accepted: true, ignored: true, reason: "missing message id" });
    const { data: editedRow, error: editedLookupError } = await db.from("whatsapp_messages")
      .select("id,chat_id,text").eq("instance_id", instance.id).eq("wa_message_id", editedId).maybeSingle();
    if (editedLookupError) return databaseFailure("edited_message_lookup", editedLookupError, "Edited message lookup failed");
    if (!editedRow) return json({ error: "Mensagem editada ainda não encontrada; reentregar." }, 503);
    if (editedRow.text === "[crm_deleted]") return json({ accepted: true, ignored: true, deleted: true });
    const { error: editedUpdateError } = await db.from("whatsapp_messages")
      .update({ text: editedText, raw: { crm_edited: true, edited_at: new Date().toISOString(), event: payload } })
      .eq("id", editedRow.id);
    if (editedUpdateError) return databaseFailure("edited_message_update", editedUpdateError, "Failed to save edited message");
    return json({ accepted: true, edited: true });
  }
  // Exclusões/revogações no telefone são refletidas no CRM em tempo real via Realtime.
  if (["message.revoked", "message.revoke", "message.deleted", "message.delete"].includes(eventName)) {
    const revokeId = str(payload?.revokedMessageId?._serialized || payload?.revokedMessageId ||
      payload?.messageId?._serialized || payload?.messageId || payload?.id?._serialized ||
      payload?.id || payload?.key?.id || payload?._data?.id?.id);
    if (!revokeId) return json({ accepted: true, ignored: true, reason: "missing message id" });
    const { data: oldMessage, error: findError } = await db.from("whatsapp_messages")
      .select("id,chat_id,timestamp,wa_message_id").eq("instance_id", instance.id)
      .eq("wa_message_id", revokeId).maybeSingle();
    if (findError) return databaseFailure("revoked_message_lookup", findError, "Deleted message lookup failed");
    if (!oldMessage) return json({ error: "Mensagem revogada ainda não encontrada; reentregar." }, 503);
    const { error: deleteError } = await db.from("whatsapp_messages")
      .update({ text: "[crm_deleted]", status: "deleted", raw: { crm_deleted: true, deleted_at: new Date().toISOString(), event: payload } })
      .eq("id", oldMessage.id);
    if (deleteError) return databaseFailure("revoke_message_update", deleteError, "Failed to delete message from CRM");
    const { data: latestRows } = await db.from("whatsapp_messages").select("text,timestamp")
      .eq("chat_id", oldMessage.chat_id).neq("text", "[crm_deleted]")
      .order("timestamp", { ascending: false }).limit(1);
    const latest = latestRows?.[0];
    await db.from("whatsapp_chats").update({
      last_message: latest ? (latest.text || "") : "",
      last_message_at: latest?.timestamp || oldMessage.timestamp,
      updated_at: new Date().toISOString(),
    }).eq("id", oldMessage.chat_id);
    return json({ accepted: true, deleted: true });
  }

  const fromMe = payload?.fromMe === true || payload?.from_me === true || payload?.key?.fromMe === true;
  // Em alguns eventos message.any de saída, WAHA fornece chatId mas não preenche to.
  const candidateRemote = str(fromMe
    ? payload?.to || payload?.chatId || payload?.chat_id || payload?._data?.id?.remote
    : payload?.from || payload?.chatId || payload?.chat_id);
  // payload.id é o ID DA MENSAGEM, não o ID da conversa.
  const waChatId = str(payload?.chatId || payload?.chat_id || payload?._data?.id?.remote || candidateRemote);
  if (!waChatId || waChatId === "status@broadcast" || waChatId.endsWith("@newsletter") || waChatId.endsWith("@broadcast")) {
    return json({ accepted: true, ignored: true });
  }
  // WAHA pode entregar message e message.any para a mesma mensagem. Deduplicar
  // antes de alterar unread_count/last_message para não contar o mesmo evento duas vezes.
  const messageId = str(payload?.id?._serialized || payload?.id || payload?.key?.id);
  // Sem ID não há como gravar/deduplicar: não mexer em resumo, unread nem automação.
  if (!messageId) return json({ accepted: true, ignored: true, reason: "missing message id" });
  if (messageId) {
    const { data: duplicate, error: duplicateError } = await db.from("whatsapp_messages")
      .select("id").eq("instance_id", instance.id).eq("wa_message_id", messageId).maybeSingle();
    if (duplicateError) return databaseFailure("message_deduplication_lookup", duplicateError, "Message deduplication lookup failed");
    if (duplicate) return json({ accepted: true, duplicate: true });
  }
  // WAHA/WhatsApp may send a private LID as the chat ID. Never treat LID digits as a phone number.
  const info = payload?._data?.Info || payload?._data?.info || {};
  const alternateRemote = str(
    payload?.remoteJidAlt || payload?.key?.remoteJidAlt ||
    payload?._data?.remoteJidAlt || payload?._data?.key?.remoteJidAlt ||
    payload?._data?.id?.remoteJidAlt || payload?._data?.id?._serializedAlt ||
    (!fromMe ? info.SenderAlt || info.senderAlt : info.RecipientAlt || info.recipientAlt)
  );
  const alternatePhoneJid = [alternateRemote, str(payload?.from), str(payload?.to),
    str(payload?._data?.id?.remote), str(payload?.chatId)]
    .find((value) => /@(?:c\.us|s\.whatsapp\.net)$/i.test(value) && !value.endsWith("@lid")) || "";
  const phoneSource = alternatePhoneJid ||
    (candidateRemote && !candidateRemote.endsWith("@lid") ? candidateRemote :
      (!waChatId.endsWith("@lid") ? waChatId : ""));
  const rawContactNumber = phoneSource ? collapseRepeatedPhoneDigits(phoneSource) : "";
  // Não persistir identificadores LID ou valores fora do limite aceito pelo CRM como telefone.
  const contactNumber = rawContactNumber.length >= 10 && rawContactNumber.length <= 13 ? rawContactNumber : "";
  // WAHA WhatsApp Web events place the real contact identity in _data.Info.
  // On outbound messages PushName belongs to our own account, never to the contact.
  const incomingName = !fromMe ? str(
    info.PushName || info.pushName ||
    payload?._data?.notifyName || payload?._data?.pushName ||
    payload?.pushName || payload?.notifyName
  ) : "";
  const body = str(payload?.body || payload?.text);
  const rawType = str(payload?.type).toLowerCase();
  const mediaMime = str(payload?.media?.mimetype || payload?.mimetype).toLowerCase();
  const mediaName = str(payload?.media?.filename || payload?.media?.fileName || payload?.filename).toLowerCase();
  // WAHA pode marcar imagem enviada como documentWithCaption/document; o MIME real prevalece.
  const messageType = mediaMime.startsWith("image/") || rawType.includes("image") || rawType.includes("sticker") || /\.(png|jpe?g|webp|gif|bmp|heic)$/i.test(mediaName)
    ? (rawType.includes("sticker") ? "sticker" : rawType.includes("gif") || mediaMime === "image/gif" ? "gif" : "image")
    : mediaMime.startsWith("audio/") || rawType.includes("audio") || rawType.includes("ptt") ? "audio"
    : mediaMime.startsWith("video/") || rawType.includes("video") ? "video"
    : payload?.hasMedia || rawType.includes("document") || mediaMime ? "document" : "text";
  const sentAt = timestamp(payload?.timestamp ?? payload?.t ?? payload?._data?.t ?? payload?._data?.timestamp);
  const mediaUrl = str(payload?.media?.url || payload?.mediaUrl) || null;
  const avatar = str(payload?._data?.profilePicThumbObj?.eurl || payload?.profilePictureUrl) || null;

  let { data: existingChat } = await db.from("whatsapp_chats").select("id,unread_count,contact_number,contact_name,wa_chat_id,assigned_to,lead_id,funnel_stage,avatar_url,last_message_at,last_message")
    .eq("instance_id", instance.id).eq("wa_chat_id", waChatId).maybeSingle();
  // If WAHA alternates between a phone JID and a LID, match by the alternate phone JID.
  if (contactNumber.length >= 10 && !waChatId.endsWith("@g.us")) {
    // Normalize Brazilian numbers (with/without country code and ninth digit) before
    // matching. If legacy aliases exist, prefer the LID row used by WAHA for history.
    const lookupVariants = whatsappPhoneLookupVariants(contactNumber);
    const candidates = await db.from("whatsapp_chats")
      .select("id,unread_count,contact_number,contact_name,wa_chat_id,assigned_to,avatar_url,last_message_at,last_message")
      .eq("instance_id", instance.id).eq("is_group", false)
      .in("contact_number", lookupVariants).limit(50);
    if (candidates.error) return databaseFailure("chat_deduplication_lookup", candidates.error, "Chat deduplication lookup failed");
    const incomingPhone = normalizeWhatsAppPhone(contactNumber);
    const phoneMatches = (candidates.data || []).filter((row: any) =>
      incomingPhone && normalizeWhatsAppPhone(row.contact_number) === incomingPhone
    );
    let lidMatch = phoneMatches.find((row: any) => str(row.wa_chat_id).endsWith("@lid"));
    // Legacy LID rows may contain a corrupted phone with 1-3 trailing digits
    // (older WAHA payloads exposed an identifier suffix as part of the phone).
    // Recover only when the incoming verified phone is a prefix, the saved
    // contact name matches exactly, and there is exactly one candidate.
    if (!lidMatch && incomingName && !existingChat) {
      const { data: namedLids, error: namedLidsError } = await db.from("whatsapp_chats")
        .select("id,unread_count,contact_number,contact_name,wa_chat_id,assigned_to,avatar_url,last_message_at,last_message")
        .eq("instance_id", instance.id).eq("is_group", false)
        .eq("contact_name", incomingName).like("wa_chat_id", "%@lid").limit(20);
      if (namedLidsError) return databaseFailure("legacy_lid_recovery_lookup", namedLidsError, "Chat identity lookup failed");
      const safeLegacyMatches = (namedLids || []).filter((row: any) => {
        const savedDigits = str(row.contact_number).replace(/\D/g, "");
        return savedDigits.startsWith(contactNumber) &&
          savedDigits.length > contactNumber.length &&
          savedDigits.length - contactNumber.length <= 3;
      });
      if (safeLegacyMatches.length === 1) lidMatch = safeLegacyMatches[0];
    }
    if (lidMatch && (!existingChat || !str(existingChat.wa_chat_id).endsWith("@lid"))) {
      existingChat = lidMatch;
    } else if (!existingChat) {
      existingChat = phoneMatches[0] || null;
    }
  }
  const lidDigits = waChatId.endsWith("@lid") ? waChatId.split("@")[0].replace(/\D/g, "") : "";
  const previousNumber = str(existingChat?.contact_number).replace(/\D/g, "");
  const persistedContactNumber = waChatId.endsWith("@lid")
    ? (contactNumber.length >= 10 ? contactNumber : (previousNumber && previousNumber !== lidDigits ? str(existingChat?.contact_number) : ""))
    : contactNumber;
  const previousName = str(existingChat?.contact_name).trim();
  const savedNameIsUseful = !!previousName &&
    previousName.replace(/\D/g, "") !== previousNumber &&
    !/^salvar contato$/i.test(previousName) &&
    !/^\+?[\d\s().-]+$/.test(previousName);
  // A CRM-saved contact name takes precedence over WhatsApp's profile/push name.
  const contactName = (savedNameIsUseful ? previousName : "") || incomingName || persistedContactNumber || "Contato do WhatsApp";

  // Mantém o catálogo de contatos sincronizado com a identidade da conversa.
  // Nunca grava os dígitos privados de @lid como se fossem telefone.
  if (!waChatId.endsWith("@g.us") && persistedContactNumber.length >= 10 && persistedContactNumber.length <= 13) {
    const { error: contactSyncError } = await db.from("whatsapp_contacts").upsert({
      instance_id: instance.id,
      wa_number: persistedContactNumber,
      name: savedNameIsUseful ? previousName : (incomingName || persistedContactNumber),
      push_name: incomingName || null,
      ...(avatar ? { avatar_url: avatar } : {}),
      is_group: false,
      updated_at: new Date().toISOString(),
    }, { onConflict: "instance_id,wa_number" });
    if (contactSyncError) logDatabaseFailure("contact_identity_upsert", contactSyncError);
  }

  let chatId = existingChat?.id as string | undefined;
  // If WAHA sends the phone JID for a chat already stored under LID, all
  // follow-up automation and session records must keep using the canonical LID.
  let effectiveWaChatId = str(existingChat?.wa_chat_id).endsWith("@lid")
    ? str(existingChat?.wa_chat_id)
    : waChatId;
  const existingSummaryAt = existingChat?.last_message_at ? Date.parse(existingChat.last_message_at) : 0;
  const summaryIsFresh = !existingSummaryAt || Date.parse(sentAt) >= existingSummaryAt;
  if (chatId) {
    const { error: chatUpdateError } = await db.from("whatsapp_chats").update({
      wa_chat_id: effectiveWaChatId,
      contact_number: persistedContactNumber || str(existingChat?.contact_number),
      contact_name: contactName,
      // Payload sem avatar nunca apaga o avatar já salvo.
      avatar_url: avatar || existingChat?.avatar_url || null,
      // Evento atrasado não regride preview nem ordenação da conversa.
      ...(summaryIsFresh ? {
        last_message: body || (messageType !== "text" ? `[${messageType}]` : ""),
        last_message_at: sentAt,
      } : {}),
      unread_count: existingChat?.unread_count || 0,
      is_group: waChatId.endsWith("@g.us"), updated_at: new Date().toISOString(),
    }).eq("id", chatId);
    if (chatUpdateError) logDatabaseFailure("chat_summary_update", chatUpdateError);
  } else {
    const { data: inserted, error } = await db.from("whatsapp_chats").insert({
      instance_id: instance.id, wa_chat_id: effectiveWaChatId, contact_number: persistedContactNumber,
      contact_name: contactName, avatar_url: avatar,
      last_message: body || (messageType !== "text" ? `[${messageType}]` : ""),
      last_message_at: sentAt, unread_count: 0,
      is_group: waChatId.endsWith("@g.us"), archived: false,
    }).select("id").single();
    if (error?.code === "23505") {
      // Dois eventos WAHA simultâneos podem passar pela busca inicial. Reaproveita
      // a conversa que o outro evento acabou de criar, sem descartar esta mensagem.
      const { data: racedChat, error: raceLookupError } = await db.from("whatsapp_chats")
        .select("id").eq("instance_id", instance.id).eq("wa_chat_id", waChatId).maybeSingle();
      if (raceLookupError) return databaseFailure("chat_race_lookup", raceLookupError, "Failed to recover concurrent chat creation");
      if (!racedChat?.id) return databaseFailure("chat_insert", error, "Failed to persist chat");
      chatId = racedChat.id;
    } else if (error) {
      return databaseFailure("chat_insert", error, "Failed to persist chat");
    } else {
      chatId = inserted.id;
    }
  }

  if (messageId) {
    const { data: insertedMessage, error } = await db.from("whatsapp_messages").upsert({
        chat_id: chatId, instance_id: instance.id, wa_message_id: messageId,
        from_me: fromMe, sender: fromMe ? "me" : str(payload?.participant || payload?._data?.id?.participant) || contactNumber,
        message_type: messageType, text: body, media_url: mediaUrl,
        media_mime: str(payload?.media?.mimetype) || null,
        media_filename: str(payload?.media?.filename) || null,
        status: fromMe ? (normalizeWhatsAppAck(payload?.ack, payload?.ackName) || "1") : "received", timestamp: sentAt, raw: payload,
        sent_by: null,
    }, { onConflict: "instance_id,wa_message_id", ignoreDuplicates: true })
      .select("id").maybeSingle();
    if (error) return databaseFailure("message_insert", error, "Failed to persist message");
    if (!insertedMessage) return json({ accepted: true, duplicate: true });
  }
  // Keep the SPC funnel synchronized for every persisted WhatsApp interaction
  // (incoming or outgoing), including legacy chats that were never linked to a lead.
  if (!waChatId.endsWith("@g.us") && chatId) {
    try {
      let leadId = str(existingChat?.lead_id) || "";
      let linkedLead: any = null;
      if (leadId) {
        const { data, error } = await db.from("leads").select("id,status,funnel,phone,whatsapp")
          .eq("id", leadId).maybeSingle();
        if (error) throw error;
        linkedLead = data;
      } else if (contactNumber.length >= 10) {
        const lookupVariants = whatsappPhoneLookupVariants(contactNumber);
        const [phoneLeads, whatsappLeads] = await Promise.all([
          db.from("leads").select("id,status,funnel,phone,whatsapp").in("phone", lookupVariants),
          db.from("leads").select("id,status,funnel,phone,whatsapp").in("whatsapp", lookupVariants),
        ]);
        if (phoneLeads.error) throw phoneLeads.error;
        if (whatsappLeads.error) throw whatsappLeads.error;
        const incomingPhone = normalizeWhatsAppPhone(contactNumber);
        const leads = [...(phoneLeads.data || []), ...(whatsappLeads.data || [])];
        const matches = leads.filter((lead: any) =>
          [lead.phone, lead.whatsapp].filter(Boolean).some((value: string) =>
            normalizeWhatsAppPhone(value) === incomingPhone
          )
        );
        const uniqueMatches = Array.from(new Map<string, any>(matches.map((lead: any) => [lead.id, lead])).values());
        // Only auto-link an unambiguous phone match; never attach the wrong customer.
        if (uniqueMatches.length === 1) {
          linkedLead = uniqueMatches[0];
          leadId = linkedLead.id;
        }
      }
      if (linkedLead && leadId) {
        const nextStatus = linkedLead.funnel === "spc" && linkedLead.status === "lead_novo"
          ? "em_negociacao"
          : linkedLead.status;
        const { error: leadUpdateError } = await db.from("leads").update({
          last_interaction_at: sentAt,
          ...(nextStatus && nextStatus !== linkedLead.status ? { status: nextStatus } : {}),
        }).eq("id", leadId);
        if (leadUpdateError) throw leadUpdateError;
        const { error: chatLinkError } = await db.from("whatsapp_chats").update({
          lead_id: leadId,
          funnel_stage: nextStatus || linkedLead.status,
        }).eq("id", chatId);
        if (chatLinkError) throw chatLinkError;
      }
    } catch (error) {
      logDatabaseFailure("lead_interaction_sync", error as { code?: unknown });
      // Do not reject an otherwise valid WhatsApp message because CRM sync failed.
    }
  }

  // Increment unread only after the message has been accepted by the unique message-ID
  // constraint. This prevents duplicate message/message.any deliveries from inflating the badge.
  if (!fromMe && chatId && summaryIsFresh) {
    const { error: unreadUpdateError } = await db.rpc("increment_whatsapp_chat_unread_count", {
      p_chat_id: chatId,
      p_instance_id: instance.id,
    });
    if (unreadUpdateError) return databaseFailure("unread_counter_increment", unreadUpdateError, "Failed to update unread counter");
  }

  // Ciclos de atendimento: consome a nota da pesquisa antes das automações e
  // inicia novo ciclo quando o cliente volta a falar após um atendimento encerrado.
  let newServiceCycleStarted = false;
  if (!fromMe && !waChatId.endsWith("@g.us") && chatId) {
    try {
      const trimmedReply = body.trim();
      const { data: pendingSurvey, error: surveyLookupError } = await db.from("whatsapp_service_sessions")
        .select("id,survey_status,survey_sent_at,closed_at").eq("chat_id", chatId).eq("status", "closed")
        .in("survey_status", ["sent", "pending"]).order("closed_at", { ascending: false }).limit(1).maybeSingle();
      if (surveyLookupError) throw surveyLookupError;
      const surveyAge = pendingSurvey?.survey_sent_at ? Date.now() - new Date(pendingSurvey.survey_sent_at).getTime() : null;
      const closedAge = pendingSurvey?.closed_at ? Date.now() - new Date(pendingSurvey.closed_at).getTime() : null;
      // Janela da pesquisa: 48h após o envio. Sem survey_sent_at, só aceita na
      // corrida curta logo após o fechamento (10 min) — fora disso, um "2" é
      // escolha de menu, não nota, e não pode ser consumido pela pesquisa.
      const isRatingReply = /^[1-5]$/.test(trimmedReply);
      const surveyWithinWindow = surveyAge !== null
        ? (surveyAge >= -5 * 60 * 1000 && surveyAge <= 48 * 60 * 60 * 1000)
        : (closedAge !== null && closedAge >= 0 && closedAge <= 10 * 60 * 1000);
      if (pendingSurvey && isRatingReply && surveyWithinWindow) {
        const { data: updatedRating, error: ratingError } = await db.from("whatsapp_service_sessions").update({
          rating: Number(trimmedReply), rating_received_at: sentAt, survey_status: "responded", updated_at: new Date().toISOString(),
        }).eq("id", pendingSurvey.id).is("rating", null).select("id").maybeSingle();
        if (ratingError) throw ratingError;
        if (updatedRating) {
          // Confirmação imediata ao cliente após registrar a nota.
          const thankYou = "Obrigado por avaliar o atendimento da Future Soluções! ⭐\n\nSua nota foi registrada. Este atendimento está encerrado. Se precisar de algo mais, é só nos chamar novamente.";
          const configuredUrl = Deno.env.get("WAHA_API_URL") || "";
          const apiUrl = configuredUrl.endsWith("/") ? configuredUrl.slice(0, -1) : configuredUrl;
          const apiKey = Deno.env.get("WAHA_API_KEY");
          if (apiUrl && apiKey) {
            const response = await fetch(`${apiUrl}/api/sendText`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Api-Key": apiKey },
              body: JSON.stringify({ session, chatId: effectiveWaChatId, text: thankYou }),
              signal: AbortSignal.timeout(15_000),
            });
            if (!response.ok) return json({ error: "Nota registrada, mas o agradecimento não foi enviado." }, 502);
          } else {
            console.error("[waha-webhook] WAHA_API_URL/WAHA_API_KEY missing; rating saved but thank-you was not sent.");
          }
          return json({ accepted: true, satisfaction_rating: Number(trimmedReply), thank_you_attempted: true });
        }
      }
      // Não descartar uma pesquisa por uma resposta numérica recebida durante a corrida de gravação.
      if (pendingSurvey && (!isRatingReply || !surveyWithinWindow)) {
        await db.from("whatsapp_service_sessions").update({ survey_status: "skipped", updated_at: new Date().toISOString() }).eq("id", pendingSurvey.id).in("survey_status", ["sent", "pending"]);
      }
      const { data: activeCycle, error: activeCycleError } = await db.from("whatsapp_service_sessions")
        .select("id,started_at").eq("chat_id", chatId).is("closed_at", null).order("started_at", { ascending: false }).limit(1).maybeSingle();
      if (activeCycleError) throw activeCycleError;
      if (activeCycle?.id) {
        await db.from("whatsapp_service_sessions").update({ last_activity_at: sentAt, updated_at: new Date().toISOString() }).eq("id", activeCycle.id);
        // Se a resposta da pesquisa chegou antes do fechamento ser persistido, o "1–5"
        // pode ter criado um ciclo acidental. Reconhece essa corrida pela coincidência
        // dos horários e reinicia o menu na próxima mensagem real do cliente.
        const { data: latestRatedCycle, error: ratedCycleError } = await db.from("whatsapp_service_sessions")
          .select("rating_received_at").eq("chat_id", chatId).eq("status", "closed")
          .eq("survey_status", "responded").not("rating_received_at", "is", null)
          .order("rating_received_at", { ascending: false }).limit(1).maybeSingle();
        if (ratedCycleError) throw ratedCycleError;
        if (latestRatedCycle?.rating_received_at && activeCycle.started_at) {
          const startDelta = Math.abs(new Date(activeCycle.started_at).getTime() - new Date(latestRatedCycle.rating_received_at).getTime());
          if (startDelta <= 2 * 60 * 1000) newServiceCycleStarted = true;
        }
      } else {
        const { data: createdCycle, error: cycleCreateError } = await db.from("whatsapp_service_sessions").insert({
          chat_id: chatId, instance_id: instance.id, assigned_to: str(existingChat?.assigned_to) || null,
          created_by: instance.owner_id, status: "in_progress", started_at: sentAt, last_activity_at: sentAt,
        }).select("id").maybeSingle();
        if (cycleCreateError && !String(cycleCreateError.message || "").includes("idx_whatsapp_service_sessions_one_active_per_chat")) throw cycleCreateError;
        newServiceCycleStarted = !!createdCycle?.id;
      }
    } catch (cycleError) {
      console.error("[waha-webhook] Could not update service cycle:", cycleError);
    }
  }
  // Native CRM automation: only incoming direct text messages; never interrupt a human.
  if (!fromMe && !waChatId.endsWith("@g.us") && body.trim() && chatId) {
    try {
      const { data: flow, error: flowError } = await db.from("whatsapp_flows")
        .select("id,welcome_message,menu_message,fallback_message,options")
        .eq("instance_id", instance.id).eq("is_active", true).maybeSingle();
      if (flowError) throw flowError;
      if (flow) {
        const { data: flowSession, error: sessionError } = await db.from("whatsapp_flow_sessions")
          .select("*").eq("instance_id", instance.id).eq("chat_id", chatId).maybeSingle();
        if (sessionError) throw sessionError;

        let assignedTo = str(existingChat?.assigned_to);
        const menuText = [
          str(flow.welcome_message).trim(), str(flow.menu_message).trim(),
          ...(Array.isArray(flow.options) ? flow.options.map((option: any, index: number) => `${index + 1} — ${str(option?.label).trim()}`) : []),
          "Digite o número da opção desejada.",
        ].filter(Boolean).join("\n\n");

        const sendAutomaticText = async (text: string) => {
          const configuredUrl = Deno.env.get("WAHA_API_URL") || "";
          const apiUrl = configuredUrl.endsWith("/") ? configuredUrl.slice(0, -1) : configuredUrl;
          const apiKey = Deno.env.get("WAHA_API_KEY");
          if (!apiUrl || !apiKey) throw new Error("WAHA_API_URL/WAHA_API_KEY não configurados para automações.");
          const response = await fetch(`${apiUrl}/api/sendText`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Api-Key": apiKey },
            body: JSON.stringify({ session, chatId: effectiveWaChatId, text }),
            signal: AbortSignal.timeout(15_000),
          });
          if (!response.ok) throw new Error(`WAHA sendText HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
          return await response.json().catch(() => ({}));
        };

        // Persistir a sessão ANTES de enviar: se o envio falhar, o estado já está
        // gravado e o erro sobe (500), em vez de menu enviado sem sessão (ou vice-versa).
        const startMenu = async () => {
          const { error: menuSessionError } = await db.from("whatsapp_flow_sessions").upsert({
            flow_id: flow.id, instance_id: instance.id, chat_id: chatId, wa_chat_id: effectiveWaChatId,
            status: "awaiting_choice", selected_option_key: null, target_label: null, assigned_to: null,
            last_inbound_message_id: messageId || null,
            last_interaction_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          }, { onConflict: "instance_id,chat_id" });
          if (menuSessionError) throw menuSessionError;
          await sendAutomaticText(menuText);
        };
        // TTL de inatividade: sessão aguardando/pausada/roteada sem atendente há
        // mais de 30 min não roteia a próxima mensagem sem contexto; recomeça o menu.
        const FLOW_TTL_MS = 30 * 60 * 1000;
        const lastFlowInteractionAt = flowSession?.last_interaction_at
          ? new Date(flowSession.last_interaction_at).getTime() : 0;
        const flowInactive = !!flowSession && lastFlowInteractionAt > 0 &&
          Date.now() - lastFlowInteractionAt > FLOW_TTL_MS;
        if (flowInactive && !assignedTo && flowSession?.status !== "awaiting_choice") {
          await startMenu();
          return json({ accepted: true, flow_session_reset: true, menu_resent: true });
        }
        if (flowInactive && !assignedTo && flowSession?.status === "awaiting_choice") {
          await startMenu();
          return json({ accepted: true, flow_session_expired: true, menu_resent: true });
        }

        // Atendimento novo após encerramento: reinicia o menu, mesmo que a sessão
        // anterior tenha sido roteada para um atendente. A nova escolha volta a
        // determinar o destino, sem alterar a avaliação do ciclo encerrado.
        if (newServiceCycleStarted && flowSession?.status !== "awaiting_choice") {
          await db.from("whatsapp_service_sessions").update({ assigned_to: null, updated_at: new Date().toISOString() })
            .eq("chat_id", chatId).is("closed_at", null);
          if (assignedTo) {
            await db.from("whatsapp_chats").update({ assigned_to: null, updated_at: new Date().toISOString() }).eq("id", chatId);
            await db.from("whatsapp_chat_assignment_history").insert({
              chat_id: chatId, previous_assignee: assignedTo, new_assignee: null, changed_by: instance.owner_id,
            });
            assignedTo = "";
          }
          await db.from("whatsapp_flow_sessions").upsert({
            flow_id: flow.id, instance_id: instance.id, chat_id: chatId, wa_chat_id: effectiveWaChatId,
            status: "awaiting_choice", selected_option_key: null, target_label: null, assigned_to: null,
            last_inbound_message_id: messageId || null,
            last_interaction_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          }, { onConflict: "instance_id,chat_id" });
          await sendAutomaticText(menuText);
          return json({ accepted: true, new_service_cycle: true, menu_resent: true });
        }


        if (flowSession?.status === "awaiting_choice" && assignedTo) {
          await db.from("whatsapp_flow_sessions").update({
            flow_id: flow.id, status: "paused", updated_at: new Date().toISOString(),
            last_interaction_at: new Date().toISOString(),
          }).eq("id", flowSession.id);
        } else if (!flowSession && !assignedTo) {
          await startMenu();
        } else if (flowSession?.status === "awaiting_choice" && !assignedTo) {
          const normalized = body.trim().toLocaleLowerCase("pt-BR");
          const options = Array.isArray(flow.options) ? flow.options : [];
          const option = options.find((item: any, index: number) => {
            const key = str(item?.key) || String(index + 1);
            const label = str(item?.label).trim().toLocaleLowerCase("pt-BR");
            return normalized === key.toLocaleLowerCase("pt-BR") || normalized === label
              || normalized === `${key}.` || normalized === `${key}-` || normalized === `${key} —`;
          });
          if (!option) {
            // Contador de inválidas guardado em selected_option_key ("invalid:N")
            // enquanto aguarda escolha; teto de 3 com handoff para humano, para
            // auto-reply do outro lado não receber menu para sempre.
            const now = new Date();
            const previousInvalid = /^invalid:(\d+)$/.exec(str(flowSession.selected_option_key));
            const invalidCount = (previousInvalid ? Number(previousInvalid[1]) : 0) + 1;
            const lastInteractionMs = flowSession.last_interaction_at
              ? new Date(flowSession.last_interaction_at).getTime() : 0;
            const shouldResendMenu = !lastInteractionMs || now.getTime() - lastInteractionMs >= 30_000;
            if (invalidCount >= 3) {
              const { error: handoffError } = await db.from("whatsapp_flow_sessions").update({
                flow_id: flow.id, status: "paused", selected_option_key: null,
                last_inbound_message_id: messageId || null,
                last_interaction_at: now.toISOString(), updated_at: now.toISOString(),
              }).eq("id", flowSession.id);
              if (handoffError) throw handoffError;
              const handoffText = str(flow.fallback_message).trim() ||
                "Não consegui identificar a opção. Vou te passar para um atendente, aguarde um momento. 🙏";
              await sendAutomaticText(handoffText);
              return json({ accepted: true, flow_handoff: true, invalid_count: invalidCount });
            }
            const { error: invalidUpdateError } = await db.from("whatsapp_flow_sessions").update({
              flow_id: flow.id,
              selected_option_key: `invalid:${invalidCount}`,
              last_inbound_message_id: messageId || null,
              last_interaction_at: now.toISOString(),
              updated_at: now.toISOString(),
            }).eq("id", flowSession.id);
            if (invalidUpdateError) throw invalidUpdateError;
            if (shouldResendMenu) await sendAutomaticText(menuText);
          } else {
            const targetUserId = str(option?.target_user_id) || null;
            const targetLabel = str(option?.target_label).trim() || str(option?.label).trim();
            const reply = str(option?.reply_message).trim() || `Certo! Seu atendimento será direcionado para ${targetLabel}.`;
            const { error: routedError } = await db.from("whatsapp_flow_sessions").update({
              flow_id: flow.id, status: "routed", selected_option_key: str(option?.key),
              target_label: targetLabel, assigned_to: targetUserId,
              last_inbound_message_id: messageId || null,
              last_interaction_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            }).eq("id", flowSession.id);
            if (routedError) throw routedError;
            if (targetUserId) {
              await db.from("whatsapp_chats").update({ assigned_to: targetUserId, updated_at: new Date().toISOString() }).eq("id", chatId);
              await db.from("whatsapp_chat_assignment_history").insert({
                chat_id: chatId, previous_assignee: assignedTo || null,
                new_assignee: targetUserId, changed_by: instance.owner_id,
              });
              await db.from("whatsapp_notifications").insert({
                user_id: targetUserId, title: `Novo atendimento · ${targetLabel}`,
                body: `Uma conversa foi direcionada pelo menu automático: ${contactName || persistedContactNumber}.`,
                chat_id: chatId, created_by: instance.owner_id,
              });
            }
            await sendAutomaticText(reply);
          }
        }
      }
    } catch (automationError) {
      console.error("[waha-webhook] WhatsApp flow automation failed", automationError);
      return json({ error: "Falha na automação do fluxo de atendimento." }, 500);
    }
  }
  return json({ accepted: true });
});
