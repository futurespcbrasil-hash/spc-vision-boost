import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { mergeWhatsAppAckStatus, normalizeWhatsAppAck } from "../_shared/whatsappMessageStatus.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const cleanWebhookSecret = (value: string | null | undefined) =>
  (value || "").split(/\r?\n/)[0].replace(/\s+Copiar chave.*$/i, "").trim();

// Whitelist de campos de instância que podem sair do servidor. token_instance
// (credencial) e qr_code (quem tem o QR vincula o próprio aparelho) nunca são
// devolvidos em listagens/respostas; o QR só vai na resposta direta do connect.
const publicInstance = (row: any) => row ? {
  id: row.id, name: row.name, status: row.status, phone: row.phone ?? null,
  owner_id: row.owner_id, provider: row.provider ?? null,
  ryze_instance_id: row.ryze_instance_id ?? null,
  last_status_at: row.last_status_at ?? null,
  created_at: row.created_at ?? null, updated_at: row.updated_at ?? null,
} : row;

const WAHA_WEBHOOK_EVENTS = [
  "message", "message.any", "message.ack", "message.ack.group",
  "message.reaction", "message.revoked", "message.edited",
  "state.change", "session.status",
];

// Normalize WAHA session states to the status values consumed by the CRM.
const normalizeStatus = (value: string): string => {
  const status = String(value || "").trim().toUpperCase();
  if (["WORKING", "CONNECTED", "AUTHENTICATED", "ONLINE"].includes(status)) return "connected";
  if (["SCAN_QR_CODE", "QR", "QR_CODE"].includes(status)) return "qr";
  if (["STARTING", "STARTED", "INITIALIZING", "PAIRING"].includes(status)) return "connecting";
  if (["STOPPED", "DISCONNECTED", "OFFLINE"].includes(status)) return "disconnected";
  if (["FAILED", "ERROR"].includes(status)) return "error";
  if (!status || status === "UNKNOWN") return "unknown";
  return status.toLowerCase();
};

// Corrige números legados concatenados duas vezes, preservando números legítimos.
const collapseRepeatedPhoneDigits = (value: unknown): string => {
  const digits = String(value || "").split("@")[0].replace(/\D/g, "");
  if (digits.length % 2 === 0) {
    const half = digits.slice(0, digits.length / 2);
    if (half.length >= 10 && half.length <= 13 && half === digits.slice(digits.length / 2)) return half;
  }
  return digits;
};
// Canonicaliza números brasileiros sem confundir dígitos de identificadores @lid com telefone.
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const wahaUrl = Deno.env.get("WAHA_API_URL")?.replace(/\/+$/, "");
  const wahaKey = Deno.env.get("WAHA_API_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "Supabase não está configurado no servidor." }, 500);
  if (!wahaUrl || !wahaKey) return json({ error: "WAHA ainda não configurada. Defina WAHA_API_URL e WAHA_API_KEY nos secrets do Supabase." }, 503);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ error: "Autenticação necessária." }, 401);
  const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
  const { data: userData, error: userError } = await authClient.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return json({ error: "Sessão inválida." }, 401);

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "JSON inválido." }, 400); }
  const action = String(body.action || "");
  const instanceId = typeof body.instance_id === "string" ? body.instance_id : "";
  const number = typeof body.number === "string" ? body.number : "";
  const sessionFromBody = typeof body.session === "string" ? body.session : "";

  const callWaha = async (path: string, method = "GET", payload?: unknown, timeoutMs = 25_000) => {
    // Sem timeout, uma requisição travada ao provedor pode manter a ação pendente
    // indefinidamente e bloquear a interface. Não repetimos automaticamente envios:
    // em timeout de POST, o resultado remoto pode ser incerto e retry poderia duplicar.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${wahaUrl}${path}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Api-Key": wahaKey },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: controller.signal,
      });
      const raw = await response.text();
      let data: any;
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw }; }
      if (!response.ok) {
        // Preserva status e detalhe do provedor para diagnosticar 4xx/5xx.
        // Nunca devolve links assinados ou credenciais que possam aparecer no corpo.
        let detail = String(data?.message || data?.error || data?.detail || raw || "").trim();
        if (typeof payload === "object" && payload !== null) {
          const file = (payload as Record<string, any>).file;
          if (typeof file?.url === "string" && file.url) detail = detail.split(file.url).join("[URL DO ARQUIVO REDIGIDA]");
        }
        detail = detail.slice(0, 900);
        throw new Error(`WAHA HTTP ${response.status}${detail ? ": " + detail : ""}`);
      }
      return data;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("Tempo limite de 25 segundos ao comunicar com a WAHA. Verifique o estado da conversa antes de repetir um envio, pois o WhatsApp pode já ter recebido a mensagem.");
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  };

  // Webhook nasce configurado com a sessão: não depende do front registrar
  // depois do polling do QR (fechar a aba antes disso perdia todas as mensagens).
  const buildWebhookConfig = () => {
    const hookUrl = Deno.env.get("WAHA_WEBHOOK_URL");
    const hookSecret = cleanWebhookSecret(Deno.env.get("WAHA_WEBHOOK_SECRET"));
    if (!hookUrl || !hookSecret) {
      console.warn("[WAHA] WAHA_WEBHOOK_URL/WAHA_WEBHOOK_SECRET ausentes: sessão criada sem webhook.");
      return [];
    }
    const target = new URL(hookUrl);
    target.searchParams.delete("token");
    return [{
      url: target.toString(),
      events: WAHA_WEBHOOK_EVENTS,
      customHeaders: [{ name: "X-WAHA-Webhook-Secret", value: hookSecret }],
    }];
  };
  const ensureWebhook = async (providerInstanceName: string) => {
    const webhooks = buildWebhookConfig();
    if (!webhooks.length) return;
    await callWaha(`/api/sessions/${encodeURIComponent(providerInstanceName)}`, "PUT", { config: { webhooks } });
  };

  const getOwnedInstance = async (access?: {
    chatDbId?: string; waChatId?: string; recipient?: string; messageDbId?: string; allowAnyAssigned?: boolean; allowMigration?: boolean;
  }) => {
    if (!instanceId) throw new Error("instance_id é obrigatório.");
    const { data: owned, error: ownerError } = await db.from("whatsapp_instances")
      .select("*").eq("id", instanceId).eq("owner_id", user.id).maybeSingle();
    if (ownerError) throw ownerError;
    if (owned) {
      if (owned.provider === "waha" && owned.provider_instance_name) return owned;
      // Migração Ryze->WAHA só em ação explícita de conectar. Leituras (status,
      // listagens) e envios não criam sessão nem sobrescrevem o provider.
      if (!access?.allowMigration) {
        throw new Error("Esta instância ainda não está conectada via WAHA. Use a ação de conectar para migrar e vincular o número.");
      }
      const safeName = String(owned.name || "whatsapp").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "whatsapp";
      const newSession = "u" + user.id.replaceAll("-", "").slice(0, 8) + "-" + safeName + "-" + crypto.randomUUID().slice(0, 6);
      await callWaha("/api/sessions", "POST", { name: newSession, start: false, config: { webhooks: buildWebhookConfig() } });
      const { data: migrated, error: migrationError } = await db.from("whatsapp_instances")
        .update({ provider: "waha", provider_instance_name: newSession, status: "created", qr_code: null })
        .eq("id", owned.id).eq("owner_id", user.id).select("*").single();
      if (migrationError) {
        await callWaha("/api/sessions/" + encodeURIComponent(newSession), "DELETE").catch(() => null);
        throw migrationError;
      }
      return migrated;
    }
    if (!access) throw new Error("Instância não encontrada ou sem permissão.");
    const { data: sharedInstance, error: sharedError } = await db.from("whatsapp_instances")
      .select("*").eq("id", instanceId).maybeSingle();
    if (sharedError) throw sharedError;
    if (!sharedInstance || sharedInstance.provider !== "waha" || !sharedInstance.provider_instance_name) {
      throw new Error("Instância não encontrada ou sem permissão.");
    }
    let requestedChatId = access.chatDbId || "";
    if (access.messageDbId) {
      const { data: messageRow, error: messageLookupError } = await db.from("whatsapp_messages")
        .select("chat_id").eq("id", access.messageDbId).eq("instance_id", instanceId).maybeSingle();
      if (messageLookupError) throw messageLookupError;
      if (!messageRow?.chat_id) throw new Error("Mensagem não encontrada ou sem permissão.");
      requestedChatId = messageRow.chat_id;
    }
    let assignedQuery = db.from("whatsapp_chats").select("id,wa_chat_id,contact_number")
      .eq("instance_id", instanceId).eq("assigned_to", user.id);
    if (requestedChatId) assignedQuery = assignedQuery.eq("id", requestedChatId);
    if (access.waChatId) assignedQuery = assignedQuery.eq("wa_chat_id", access.waChatId);
    if (access.allowAnyAssigned) assignedQuery = assignedQuery.limit(1);
    const { data: assignedChats, error: assignedError } = await assignedQuery;
    if (assignedError) throw assignedError;
    let permitted = assignedChats || [];
    if (access.recipient) {
      const recipient = String(access.recipient).trim();
      const digits = recipient.replace(/[^0-9]/g, "");
      permitted = permitted.filter((chat: any) => chat.wa_chat_id === recipient
        || String(chat.contact_number || "").replace(/[^0-9]/g, "") === digits
        || chat.wa_chat_id.split("@")[0].replace(/[^0-9]/g, "") === digits);
    }
    if (!permitted.length) throw new Error("Você só pode acessar conversas atribuídas a você.");
    return sharedInstance;
  };
  // Resolve telefones novos pelo endpoint oficial da WAHA. No Brasil, o WhatsApp
  // pode exigir um LID em vez do JID baseado no telefone; enviar diretamente para
  // @c.us pode gerar "no LID found".
  const resolveChatId = async (session: string, recipient: string) => {
    const value = String(recipient || "").trim();
    if (!value) throw new Error("Informe o número ou identificador da conversa.");
    if (value.endsWith("@g.us") || value.endsWith("@lid")) return value;
    let phone = value;
    if (value.endsWith("@c.us")) phone = value.slice(0, -5);
    phone = collapseRepeatedPhoneDigits(phone);
    if (!phone) throw new Error("O número informado é inválido.");
    if ((phone.length === 10 || phone.length === 11) && !phone.startsWith("55")) phone = "55" + phone;
    if (phone.length < 10 || phone.length > 15) throw new Error("Número inválido. Informe país + DDD + telefone.");
    const params = new URLSearchParams({ session, phone });
    const checked = await callWaha("/api/contacts/check-exists?" + params.toString());
    if (checked?.numberExists === false) throw new Error("O número " + phone + " não está registrado no WhatsApp.");
    const chatId = typeof checked?.chatId === "string" ? checked.chatId : "";
    if (!chatId) throw new Error("A WAHA não retornou o identificador correto deste contato. Confira o número e tente novamente.");
    return chatId;
  };

  const persistOutbound = async (inst: any, chatId: string, text: string, messageType: string, result: any, recipient: string, replyTo?: string, media?: { url: string; mime: string; filename: string; storagePath?: string }, clientMessageId?: string) => {
    const now = new Date().toISOString();
    let digits = collapseRepeatedPhoneDigits(String(recipient || chatId));
    let { data: existing } = await db.from("whatsapp_chats")
      .select("id,unread_count,contact_name,contact_number,wa_chat_id")
      .eq("instance_id", inst.id).eq("wa_chat_id", chatId).maybeSingle();
    if (!existing && digits.length >= 10 && !chatId.endsWith("@g.us")) {
      const lookupVariants = whatsappPhoneLookupVariants(digits);
      const lookup = await db.from("whatsapp_chats")
        .select("id,unread_count,contact_name,contact_number,wa_chat_id")
        .eq("instance_id", inst.id).eq("is_group", false)
        .in("contact_number", lookupVariants).limit(50);
      if (lookup.error) throw lookup.error;
      const targetPhone = normalizeWhatsAppPhone(digits);
      const matches = (lookup.data || []).filter((row: any) =>
        targetPhone && normalizeWhatsAppPhone(row.contact_number) === targetPhone
      );
      existing = matches.find((row: any) => String(row.wa_chat_id || "").endsWith("@lid")) || matches[0] || null;
    }
    if ((String(recipient || "").endsWith("@lid") || String(chatId || "").endsWith("@lid")) && existing?.contact_number) {
      digits = String(existing.contact_number).replace(/\D/g, "");
    }
    let chatIdDb = existing?.id as string | undefined;
    const previousName = String(existing?.contact_name || "").trim();
    const previousNumber = String(existing?.contact_number || "").replace(/\D/g, "");
    const hasPreviousName = !!previousName && previousName.replace(/\D/g, "") !== previousNumber;
    const chatRecord = {
      instance_id: inst.id, wa_chat_id: chatId, contact_number: digits,
      contact_name: hasPreviousName ? previousName : (digits || chatId), last_message: text || (messageType !== "text" ? "[" + messageType + "]" : ""),
      last_message_at: now, is_group: chatId.endsWith("@g.us"), updated_at: now,
    };
    if (chatIdDb) {
      const { error } = await db.from("whatsapp_chats").update(chatRecord).eq("id", chatIdDb);
      if (error) throw new Error("Mensagem enviada, mas falhou atualizar a conversa no CRM: " + error.message);
    } else {
      const { data: inserted, error } = await db.from("whatsapp_chats").insert({ ...chatRecord, unread_count: 0, archived: false }).select("id").single();
      if (error) throw new Error("Mensagem enviada, mas falhou criar a conversa no CRM: " + error.message);
      chatIdDb = inserted.id;
    }
    const rawId = result?.id?._serialized || result?.id || result?.messageId || result?.key?.id || null;
    let messageDbId: string | null = null;
    if (chatIdDb) {
      let duplicate: any = null;
      if (typeof rawId === "string" && rawId) {
        const { data } = await db.from("whatsapp_messages").select("id,sent_by").eq("instance_id", inst.id).eq("wa_message_id", rawId).maybeSingle();
        duplicate = data;
      }
      if (duplicate) {
        messageDbId = duplicate.id;
        // Webhook pode ter gravado antes sem autoria; quem enviou pelo CRM é o usuário atual.
        if (!duplicate.sent_by) await db.from("whatsapp_messages").update({ sent_by: user.id }).eq("id", duplicate.id);
      } else {
        const { data: insertedMessage, error } = await db.from("whatsapp_messages").insert({
          chat_id: chatIdDb, instance_id: inst.id, wa_message_id: typeof rawId === "string" ? rawId : null,
          from_me: true, sender: "me", message_type: messageType, text: text || null,
          media_url: media?.url || null, media_mime: media?.mime || null, media_filename: media?.filename || null,
          status: "sent", timestamp: now,
          raw: { ...(result && typeof result === "object" ? result : {}),
            ...(media?.storagePath ? { crm_media_storage_path: media.storagePath } : {}),
            ...(clientMessageId ? { crm_client_message_id: clientMessageId } : {}),
            // Sem ID remoto a bolha fica marcada para reconciliação, nunca órfã silenciosa.
            ...(typeof rawId === "string" && rawId ? {} : { crm_pending_reconciliation: true }) },
          sent_by: user.id, reply_to: replyTo || null,
        }).select("id").single();
        if (error) throw new Error("Mensagem enviada, mas falhou gravar o histórico no CRM: " + error.message);
        messageDbId = insertedMessage?.id || null;
      }
    }
    return messageDbId;
  };

  // Dedupe de envio: repetição com o mesmo client_message_id devolve a mensagem
  // já gravada sem reenviar à WAHA (duplo clique/retry não duplicam no WhatsApp).
  const findByClientMessageId = async (inst: any, clientMessageId: string) => {
    if (!clientMessageId) return null;
    const { data, error } = await db.from("whatsapp_messages")
      .select("id,wa_message_id,chat_id,status")
      .eq("instance_id", inst.id).eq("raw->>crm_client_message_id", clientMessageId)
      .order("timestamp", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    return data;
  };
  const clientMessageIdFromBody = () =>
    typeof body.client_message_id === "string" ? body.client_message_id.trim().slice(0, 128) : "";

  const updateLeadInteractionForNumber = async (inst: any, numberValue: string, chatId: string, messageText: string) => {
    const chatLookup = await db.from("whatsapp_chats").select("contact_number,contact_name")
      .eq("instance_id", inst.id).eq("wa_chat_id", chatId).maybeSingle();
    if (chatLookup.error) {
      console.error("[WAHA] Não foi possível localizar a conversa para registrar interação:", chatLookup.error.message);
      return false;
    }
    const targets = [...new Set([
      chatLookup.data?.contact_number,
      numberValue.endsWith("@lid") ? "" : numberValue,
      chatId.endsWith("@lid") ? "" : chatId,
    ].map(normalizeWhatsAppPhone).filter(value => value.length >= 10))];
    if (!targets.length) return false;
    const lookupVariants = [...new Set(targets.flatMap(whatsappPhoneLookupVariants))];
    const [phoneLeads, whatsappLeads] = await Promise.all([
      db.from("leads").select("id,phone,whatsapp").in("phone", lookupVariants),
      db.from("leads").select("id,phone,whatsapp").in("whatsapp", lookupVariants),
    ]);
    if (phoneLeads.error || whatsappLeads.error) {
      console.error("[WAHA] Falha ao consultar leads pelo telefone:", phoneLeads.error?.message || whatsappLeads.error?.message);
      return false;
    }
    const targetSet = new Set(targets);
    const leadRows = [...(phoneLeads.data || []), ...(whatsappLeads.data || [])];
    const uniqueRows = Array.from(new Map<string, any>(leadRows.map((row: any) => [String(row.id), row])).values());
    const exactMatches = uniqueRows.filter((row: any) =>
      [row.whatsapp, row.phone].some((value: unknown) => targetSet.has(normalizeWhatsAppPhone(value)))
    );
    const lead = exactMatches.length === 1 ? exactMatches[0] : null;
    if (!lead) {
      console.warn("[WAHA] Não foi possível identificar um único lead para o telefone:", targets[0].slice(-4), "matches:", exactMatches.length);
      return false;
    }

    const { data: leadDetails, error: detailsError } = await db.from("leads")
      .select("interactions").eq("id", lead.id).maybeSingle();
    if (detailsError) {
      console.error("[WAHA] Falha ao carregar interações do lead:", detailsError.message);
      return false;
    }
    const now = new Date().toISOString();
    const existingInteractions = Array.isArray(leadDetails?.interactions) ? leadDetails.interactions : [];
    const interaction = {
      id: `whatsapp-${crypto.randomUUID()}`,
      date: now,
      type: "whatsapp",
      content: `Mensagem enviada pelo WhatsApp: ${messageText.trim().slice(0, 500)}`,
    };
    const { error: interactionError } = await db.from("leads").update({
      last_interaction_at: now,
      interactions: [...existingInteractions, interaction],
    }).eq("id", lead.id);
    if (interactionError) {
      console.error("[WAHA] Falha ao atualizar interação do lead:", interactionError.message);
      return false;
    }
    console.info("[WAHA] Interação registrada no lead:", lead.id);
    return true;
  };
  try {
    switch (action) {
      case "sync_instances": {
        const { data, error } = await db.from("whatsapp_instances").select("*").eq("owner_id", user.id).order("created_at", { ascending: false });
        if (error) throw error;
        return json({ instances: (data || []).map(publicInstance) });
      }
      case "create_instance": {
        const name = String(body.name || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28);
        if (!name) return json({ error: "Informe um nome válido para a instância." }, 400);
        const session = `u${user.id.replaceAll("-", "").slice(0, 8)}-${name}-${crypto.randomUUID().slice(0, 6)}`;
        await callWaha("/api/sessions", "POST", { name: session, start: false, config: { webhooks: buildWebhookConfig() } });
        const { data, error } = await db.from("whatsapp_instances").insert({
          owner_id: user.id, name: String(body.name).trim(), provider: "waha",
          provider_instance_name: session, ryze_instance_id: session, status: "created",
        }).select("*").single();
        if (error) {
          await callWaha(`/api/sessions/${encodeURIComponent(session)}`, "DELETE").catch(() => null);
          throw error;
        }
        return json({ instance: publicInstance(data) });
      }
      case "connect": {
        const inst = await getOwnedInstance({ allowMigration: true });
        // Sessão pode não existir numa VPS nova: webhook é (re)registrado após o
        // start abaixo; falha aqui não pode impedir a conexão/QR.
        await ensureWebhook(inst.provider_instance_name).catch((e) =>
          console.warn("[WAHA] webhook ainda não registrado no connect:", e instanceof Error ? e.message.slice(0, 180) : "erro"));
        const session = encodeURIComponent(inst.provider_instance_name);
        let status = await callWaha(`/api/sessions/${session}`).catch(() => null);
        if (!status || ["STOPPED", "FAILED"].includes(String(status.status))) {
          await callWaha(`/api/sessions/${session}/start`, "POST", {});
          status = await callWaha(`/api/sessions/${session}`).catch(() => status);
        }
        // Busca a imagem diretamente da WAHA para não enviar o código de pareamento a serviços de terceiros.
        let qrResponse: Response | null = null;
        // A sessão pode levar alguns segundos para gerar o QR; tenta novamente antes de responder.
        for (let attempt = 0; attempt < 8; attempt++) {
          qrResponse = await fetch(`${wahaUrl}/api/${session}/auth/qr?format=image`, {
            headers: { "X-Api-Key": wahaKey },
            signal: AbortSignal.timeout(5_000),
          }).catch(() => null);
          if (qrResponse?.ok) break;
          await qrResponse?.body?.cancel().catch(() => null);
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
        let qrValue: string | null = null;
        if (qrResponse?.ok) {
          const contentType = qrResponse.headers.get("content-type") || "";
          if (contentType.startsWith("image/")) {
            const bytes = new Uint8Array(await qrResponse.arrayBuffer());
            let binary = "";
            for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
            qrValue = `data:${contentType};base64,${btoa(binary)}`;
          } else {
            const qrData = await qrResponse.json().catch(() => null);
            qrValue = qrData?.data || qrData?.value || qrData?.qr || null;
          }
        }
        await ensureWebhook(inst.provider_instance_name).catch((e) =>
          console.warn("[WAHA] falha ao registrar webhook após start:", e instanceof Error ? e.message.slice(0, 180) : "erro"));
        const normalized = normalizeStatus(String(status?.status || "STARTING"));
        await db.from("whatsapp_instances").update({ status: normalized, qr_code: null }).eq("id", inst.id).eq("owner_id", user.id);
        return json({ status: normalized, qr: qrValue, raw: status, already_connected: normalized === "connected", instance: publicInstance(inst) });
      }
      case "status": {
        const inst = await getOwnedInstance();
        const session = encodeURIComponent(inst.provider_instance_name);
        const status = await callWaha(`/api/sessions/${session}`);
        const normalized = normalizeStatus(String(status?.status || "unknown"));
        const phone = status?.me?.id?.split("@")[0] || status?.me?.id || inst.phone || null;
        await db.from("whatsapp_instances").update({ status: normalized, phone, qr_code: null, last_status_at: new Date().toISOString() }).eq("id", inst.id).eq("owner_id", user.id);
        return json({ status: normalized, phone, raw: status });
      }
      case "disconnect": {
        const inst = await getOwnedInstance();
        await callWaha(`/api/sessions/${encodeURIComponent(inst.provider_instance_name)}/stop`, "POST", {});
        await db.from("whatsapp_instances").update({ status: "disconnected", qr_code: null }).eq("id", inst.id).eq("owner_id", user.id);
        return json({ success: true, status: "disconnected" });
      }
      case "delete_instance": {
        const inst = await getOwnedInstance();
        await callWaha(`/api/sessions/${encodeURIComponent(inst.provider_instance_name)}`, "DELETE").catch((e) => {
          if (!String(e.message).includes("404")) throw e;
        });
        const { error } = await db.from("whatsapp_instances").delete().eq("id", inst.id).eq("owner_id", user.id);
        if (error) throw error;
        return json({ success: true });
      }
      case "register_webhook": {
        const inst = await getOwnedInstance();
        if (!buildWebhookConfig().length) return json({ error: "Defina WAHA_WEBHOOK_URL e WAHA_WEBHOOK_SECRET nos secrets do Supabase." }, 503);
        await ensureWebhook(inst.provider_instance_name);
        return json({ success: true });
      }
      case "check_number": {
        const inst = await getOwnedInstance();
        const digits = number.replace(/\D/g, "");
        if (digits.length < 10 || digits.length > 15) return json({ error: "Informe um número válido com DDD." }, 400);
        const normalized = digits.startsWith("55") ? digits : `55${digits}`;
        const params = new URLSearchParams({ phone: normalized, session: inst.provider_instance_name });
        const result = await callWaha("/api/contacts/check-exists?" + params.toString());
        return json({
          number: normalized,
          exists: result?.numberExists === true || result?.exists === true || result?.number_exists === true,
          chat_id: typeof result?.chatId === "string" ? result.chatId : null,
          result,
        });
      }
      case "send_text": {
        const inst = await getOwnedInstance({ recipient: number });
        if (!number || typeof body.text !== "string" || !body.text.trim()) return json({ error: "Número e texto são obrigatórios." }, 400);
        const clientMessageId = clientMessageIdFromBody();
        const alreadySent = await findByClientMessageId(inst, clientMessageId);
        if (alreadySent) return json({ success: true, duplicate: true, id: alreadySent.wa_message_id, message_id: alreadySent.id, client_message_id: clientMessageId });
        const chatId = await resolveChatId(inst.provider_instance_name, number);
        const replyTo = typeof body.reply_to === "string" && body.reply_to.trim() ? body.reply_to.trim() : undefined;
        const payload: Record<string, unknown> = { session: inst.provider_instance_name, chatId, text: body.text };
        if (replyTo) payload.reply_to = replyTo;
        const result = await callWaha("/api/sendText", "POST", payload);
        const sentMessageDbId = await persistOutbound(inst, chatId, String(body.text).trim(), "text", result, number, replyTo, undefined, clientMessageId || undefined);
        const leadInteractionUpdated = await updateLeadInteractionForNumber(inst, number, chatId, String(body.text));
        return json({ ...result, message_id: sentMessageDbId, client_message_id: clientMessageId || undefined, lead_interaction_updated: leadInteractionUpdated });
      }
      case "send_media": {
        const inst = await getOwnedInstance({ recipient: number });
        if (!number || typeof body.media_url !== "string" || !body.media_url) return json({ error: "Número e URL da mídia são obrigatórios." }, 400);
        const clientMessageId = clientMessageIdFromBody();
        const alreadySentMedia = await findByClientMessageId(inst, clientMessageId);
        if (alreadySentMedia) return json({ success: true, duplicate: true, id: alreadySentMedia.wa_message_id, message_id: alreadySentMedia.id, client_message_id: clientMessageId });
        const chatId = await resolveChatId(inst.provider_instance_name, number);
        const mediaType = String(body.media_type || "document").toLowerCase();
        const mimetype = typeof body.media_mime === "string" ? body.media_mime : "application/octet-stream";
        const filename = typeof body.filename === "string" && body.filename.trim() ? body.filename.trim().slice(0, 180) : "arquivo";
        // Baixa o conteúdo no servidor e envia BASE64 à WAHA. Isso evita que o WhatsApp receba
        // uma URL como mensagem/anexo e garante que a WAHA envie os bytes reais do arquivo.
        let source: Response;
        let parsedMediaUrl: URL;
        try { parsedMediaUrl = new URL(body.media_url); } catch { return json({ error: "URL de mídia inválida." }, 400); }

        const maxMediaBytes = 50 * 1024 * 1024;
        const supabaseOrigin = new URL(supabaseUrl).origin;
        const wahaOrigin = new URL(wahaUrl).origin;
        const localWahaFile = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsedMediaUrl.hostname)
          && parsedMediaUrl.pathname.startsWith("/api/files/");
        const wahaFileMatch = parsedMediaUrl.pathname.match(/^\/api\/files\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
        const isSupabaseChatMedia = parsedMediaUrl.origin === supabaseOrigin
          && (parsedMediaUrl.pathname.startsWith("/storage/v1/object/sign/chat-media/")
            || parsedMediaUrl.pathname.startsWith("/storage/v1/object/public/chat-media/"));
        // Aceita PDFs no bucket privado "boletos" somente quando a URL é assinada
        // e o caminho pertence ao usuário autenticado.
        const boletoMarker = "/storage/v1/object/sign/boletos/";
        const boletoMarkerIndex = parsedMediaUrl.pathname.indexOf(boletoMarker);
        let boletoStoragePath = "";
        try {
          if (boletoMarkerIndex >= 0) boletoStoragePath = decodeURIComponent(parsedMediaUrl.pathname.slice(boletoMarkerIndex + boletoMarker.length));
        } catch { boletoStoragePath = ""; }
        const isSupabaseBoletoMedia = parsedMediaUrl.origin === supabaseOrigin
          && boletoMarkerIndex >= 0
          && parsedMediaUrl.searchParams.has("token")
          && boletoStoragePath.startsWith(`${user.id}/`)
          && !boletoStoragePath.split("/").includes("..");
        const isWahaMedia = parsedMediaUrl.origin === wahaOrigin
          && !!wahaFileMatch
          && wahaFileMatch[1] === inst.provider_instance_name;

        if (localWahaFile) {
          if (!wahaFileMatch || wahaFileMatch[1] !== inst.provider_instance_name) {
            return json({ error: "Caminho da mídia inválido para esta instância." }, 403);
          }
          source = await fetch(`${wahaUrl}${parsedMediaUrl.pathname}`, { headers: { "X-Api-Key": wahaKey }, signal: AbortSignal.timeout(60_000) });
        } else if (isSupabaseChatMedia || isSupabaseBoletoMedia) {
          source = await fetch(body.media_url, { signal: AbortSignal.timeout(60_000) });
        } else if (isWahaMedia) {
          source = await fetch(body.media_url, { headers: { "X-Api-Key": wahaKey }, signal: AbortSignal.timeout(60_000) });
        } else {
          return json({ error: "A mídia precisa estar no armazenamento chat-media autorizado ou nos arquivos da sessão WAHA atual." }, 403);
        }

        if (!source.ok) return json({ error: `Não foi possível obter o arquivo para envio (HTTP ${source.status}).` }, 502);
        const declaredSize = Number(source.headers.get("content-length") || 0);
        if (Number.isFinite(declaredSize) && declaredSize > maxMediaBytes) {
          await source.body?.cancel().catch(() => null);
          return json({ error: "O arquivo excede o limite de 50 MB." }, 413);
        }

        // Enforce the limit while streaming; checking Blob.size after blob() would
        // already have buffered an arbitrarily large response in Edge Function memory.
        const reader = source.body?.getReader();
        if (!reader) return json({ error: "O arquivo está vazio ou não possui conteúdo." }, 400);
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxMediaBytes) {
              await reader.cancel().catch(() => null);
              return json({ error: "O arquivo excede o limite de 50 MB." }, 413);
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        if (!totalBytes) return json({ error: "O arquivo está vazio." }, 400);
        const fileBlob = new Blob(chunks, { type: source.headers.get("content-type") || "" });
        const actualMime = (!mimetype || mimetype === "application/octet-stream")
          ? (source.headers.get("content-type") || fileBlob.type || mimetype)
          : mimetype;
        const bytes = new Uint8Array(await fileBlob.arrayBuffer());
        let binary = "";
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
        }
        const data = btoa(binary);
        const file = { mimetype: actualMime, filename, data };
        const payload: Record<string, unknown> = { session: inst.provider_instance_name, chatId, file };
        if (typeof body.caption === "string" && body.caption) payload.caption = body.caption;
        const endpoint = ["image", "photo", "sticker", "gif"].includes(mediaType) || actualMime.startsWith("image/")
          ? "/api/sendImage"
          : mediaType === "video" || actualMime.startsWith("video/")
            ? "/api/sendVideo"
            : "/api/sendFile";
        const result = await callWaha(endpoint, "POST", payload);
        let storagePath: string | undefined;
        try {
          const mediaUrl = new URL(body.media_url);
          const marker = "/storage/v1/object/sign/chat-media/";
          const markerIndex = mediaUrl.pathname.indexOf(marker);
          if (markerIndex >= 0) {
            const candidate = decodeURIComponent(mediaUrl.pathname.slice(markerIndex + marker.length));
            if (candidate.startsWith(`${user.id}/`) && !candidate.includes("..")) storagePath = candidate;
          }
        } catch { /* URL externa: não associar caminho de armazenamento */ }
        const sentMediaDbId = await persistOutbound(inst, chatId, typeof body.caption === "string" ? body.caption : "", mediaType, result, number, undefined, {
          url: body.media_url, mime: actualMime, filename, storagePath,
        }, clientMessageId || undefined);
        return json({ ...result, message_id: sentMediaDbId, client_message_id: clientMessageId || undefined, media_type: mediaType });
      }
      case "resolve_media": {
        const messageId = typeof body.message_id === "string" ? body.message_id : "";
        if (!messageId) return json({ error: "message_id é obrigatório." }, 400);
        const inst = await getOwnedInstance({ messageDbId: messageId });
        if (!messageId) return json({ error: "message_id é obrigatório." }, 400);
        const { data: message, error: messageError } = await db.from("whatsapp_messages")
          .select("id,instance_id,media_url,media_mime,media_filename,raw,message_type,text,status")
          .eq("id", messageId).eq("instance_id", inst.id).maybeSingle();
        if (messageError) throw messageError;
        if (!message || !message.media_url) return json({ error: "Mensagem ou mídia não encontrada." }, 404);
        if (message.text === "[crm_deleted]" || message.status === "deleted") {
          return json({ error: "Esta mensagem foi apagada e a mídia não está mais disponível." }, 410);
        }
        const raw = message.raw && typeof message.raw === "object" && !Array.isArray(message.raw) ? message.raw as Record<string, unknown> : {};
        if (raw.crm_media_too_large === true) {
          return json({ error: "A mídia excede o limite de 50 MB para recuperação. O histórico foi preservado, mas este arquivo não pode ser carregado no CRM." }, 413);
        }
        const existingPath = typeof raw.crm_media_storage_path === "string" &&
          (raw.crm_media_storage_path.startsWith(`archive/${inst.id}/`) || raw.crm_media_storage_path.startsWith(`${user.id}/`))
          ? raw.crm_media_storage_path : "";
        let storagePath = existingPath;
        if (!storagePath) {
          let parsed: URL;
          try { parsed = new URL(message.media_url); } catch { return json({ error: "URL da mídia inválida." }, 400); }
          const storageMarker = "/storage/v1/object/sign/chat-media/";
          const storageIndex = parsed.pathname.indexOf(storageMarker);
          if (storageIndex >= 0) {
            const candidate = decodeURIComponent(parsed.pathname.slice(storageIndex + storageMarker.length));
            if ((candidate.startsWith(`${user.id}/`) || candidate.startsWith(`archive/${inst.id}/`)) && !candidate.includes("..")) {
              storagePath = candidate;
              const { error: rawError } = await db.from("whatsapp_messages").update({
                raw: { ...raw, crm_media_storage_path: storagePath, crm_media_archived_at: new Date().toISOString() },
              }).eq("id", message.id).eq("instance_id", inst.id);
              if (rawError) throw rawError;
            }
          }
          if (!storagePath && (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) || !parsed.pathname.startsWith("/api/files/"))) {
            return json({ url: message.media_url, stored: false });
          }
          if (!storagePath) {
          const relative = parsed.pathname;
          const safePath = relative.match(/^\/api\/files\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
          if (!safePath) return json({ error: "Caminho da mídia inválido." }, 400);
          if (safePath[1] !== inst.provider_instance_name) return json({ error: "A mídia não pertence à instância WhatsApp desta conversa." }, 403);
          const remote = await fetch(`${wahaUrl}${relative}`, { headers: { "X-Api-Key": wahaKey }, signal: AbortSignal.timeout(60_000) });
          if (!remote.ok) return json({ error: `A WAHA não conseguiu recuperar a mídia (HTTP ${remote.status}).` }, 502);
          // Limite aplicado durante o streaming, sem bufferizar o arquivo inteiro antes.
          const declaredMediaSize = Number(remote.headers.get("content-length") || 0);
          if (Number.isFinite(declaredMediaSize) && declaredMediaSize > 50 * 1024 * 1024) {
            await remote.body?.cancel().catch(() => null);
            return json({ error: "A mídia excede o limite de 50 MB para recuperação." }, 413);
          }
          const mediaReader = remote.body?.getReader();
          if (!mediaReader) return json({ error: "A WAHA retornou mídia vazia." }, 502);
          const mediaChunks: Uint8Array[] = [];
          let mediaBytes = 0;
          try {
            while (true) {
              const { done, value } = await mediaReader.read();
              if (done) break;
              mediaBytes += value.byteLength;
              if (mediaBytes > 50 * 1024 * 1024) {
                await mediaReader.cancel().catch(() => null);
                return json({ error: "A mídia excede o limite de 50 MB para recuperação." }, 413);
              }
              mediaChunks.push(value);
            }
          } finally { mediaReader.releaseLock(); }
          const blob = new Blob(mediaChunks, { type: remote.headers.get("content-type") || "" });
          const originalName = (message.media_filename || safePath[2]).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 160) || safePath[2];
          storagePath = `archive/${inst.id}/${message.id}-${originalName}`;
          const { error: uploadError } = await db.storage.from("chat-media").upload(storagePath, blob, {
            contentType: message.media_mime || remote.headers.get("content-type") || blob.type || "application/octet-stream",
            upsert: true,
          });
          if (uploadError) throw uploadError;
          const { error: rawError } = await db.from("whatsapp_messages").update({
            raw: { ...raw, crm_media_storage_path: storagePath, crm_media_archived_at: new Date().toISOString() },
          }).eq("id", message.id).eq("instance_id", inst.id);
          if (rawError) throw rawError;
          }
        }
        const { data: signed, error: signError } = await db.storage.from("chat-media").createSignedUrl(storagePath, 60 * 60);
        if (signError || !signed?.signedUrl) throw signError || new Error("Não foi possível gerar link temporário para a mídia.");
        return json({ url: signed.signedUrl, stored: true, storage_path: storagePath });
      }
      case "get_chats": {
        const inst = await getOwnedInstance({ allowAnyAssigned: true });
        // Overview inclui última mensagem e dados de exibição; fallback para /chats em versões antigas.
        let rawChats: any;
        try {
          rawChats = await callWaha(`/api/${encodeURIComponent(inst.provider_instance_name)}/chats/overview`);
        } catch (error) {
          // O fallback é útil para versões antigas, mas não deve reiniciar uma espera
          // já vencida e dobrar a latência máxima quando a WAHA está travada.
          if (error instanceof Error && error.message.startsWith("Tempo limite")) throw error;
          rawChats = await callWaha(`/api/${encodeURIComponent(inst.provider_instance_name)}/chats`);
        }
        let chats = Array.isArray(rawChats) ? rawChats
          : Array.isArray(rawChats?.chats) ? rawChats.chats
          : Array.isArray(rawChats?.items) ? rawChats.items : [];
        if (inst.owner_id !== user.id) {
          const { data: assignedRows, error: assignedRowsError } = await db.from("whatsapp_chats")
            .select("wa_chat_id").eq("instance_id", inst.id).eq("assigned_to", user.id);
          if (assignedRowsError) throw assignedRowsError;
          const allowedIds = new Set((assignedRows || []).map((row: any) => String(row.wa_chat_id)));
          chats = chats.filter((chat: any) => {
            const rawId = chat?.id?._serialized || chat?.id || chat?.chatId || chat?.wa_chat_id;
            return typeof rawId === "string" && allowedIds.has(rawId);
          });
        }
        // Uma única leitura da tabela substitui as consultas exatas e por telefone
        // executadas dentro do loop (2N+ leituras para N conversas).
        const { data: existingRows, error: existingRowsError } = await db.from("whatsapp_chats")
          .select("id,instance_id,wa_chat_id,contact_number,contact_name,avatar_url,unread_count,last_message_at,last_message,is_group,archived,assigned_to")
          .eq("instance_id", inst.id).limit(2000);
        if (existingRowsError) throw existingRowsError;

        // WAHA pode identificar contatos pela chave privada @lid sem expor o telefone
        // no resumo de chats. Recupera o número alternativo das mensagens já salvas.
        const missingLidRows = (existingRows || []).filter((row: any) =>
          String(row.wa_chat_id || "").endsWith("@lid") && !String(row.contact_number || "").replace(/\D/g, "")
        );
        if (missingLidRows.length) {
          const missingIds = missingLidRows.map((row: any) => String(row.id));
          const { data: identityMessages, error: identityMessagesError } = await db.from("whatsapp_messages")
            .select("chat_id,from_me,raw,timestamp")
            .eq("instance_id", inst.id).in("chat_id", missingIds)
            .order("timestamp", { ascending: false }).limit(5000);
          if (identityMessagesError) {
            console.warn("[waha-proxy] Não foi possível recuperar números a partir do histórico:", identityMessagesError.message);
          } else {
            const rowById = new Map(missingLidRows.map((row: any) => [String(row.id), row]));
            for (const message of identityMessages || []) {
              const target = rowById.get(String(message.chat_id));
              if (!target || String(target.contact_number || "").replace(/\D/g, "")) continue;
              const raw = message.raw && typeof message.raw === "object" ? message.raw as Record<string, any> : {};
              const info = raw?._data?.Info || raw?.info || {};
              const alternate = message.from_me
                ? (info.RecipientAlt || raw.RecipientAlt || info.SenderAlt || raw.SenderAlt)
                : (info.SenderAlt || raw.SenderAlt || info.RecipientAlt || raw.RecipientAlt);
              const jid = String(alternate || "");
              const match = jid.match(/(?:^|:)(\d{8,15})@s\.whatsapp\.net/i);
              if (!match) continue;
              target.contact_number = match[1];
              const pushName = String(info.PushName || raw.pushName || "").trim();
              if (pushName && (!target.contact_name || /^contato do whatsapp$/i.test(String(target.contact_name)) || /^\d+$/.test(String(target.contact_name)))) {
                target.contact_name = pushName;
              }
            }
          }
        }

        const parseRemoteTime = (value: unknown): number => {
          if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 10_000_000_000 ? value * 1000 : value;
          if (typeof value === "string" && value.trim()) {
            const trimmed = value.trim();
            const numeric = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
            if (Number.isFinite(numeric) && numeric > 0) return numeric < 10_000_000_000 ? numeric * 1000 : numeric;
            const parsed = Date.parse(trimmed);
            return Number.isFinite(parsed) ? parsed : 0;
          }
          return 0;
        };
        // O número de um JID @lid é um identificador privado, não um telefone.
        // Para esta caixa brasileira, só aceitamos telefones com 10/11 dígitos
        // nacionais (ou 12/13 com DDI 55), após normalização do nono dígito.
        const phoneKey = (value: unknown) => {
          let digits = collapseRepeatedPhoneDigits(String(value || "").split("@")[0].replace(/\D/g, ""));
          if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
          if (digits.length === 11 && digits[2] === "9") digits = digits.slice(0, 2) + digits.slice(3);
          return digits.length === 10 ? digits : "";
        };
        const existingByJid = new Map<string, any>();
        const existingByPhone = new Map<string, any>();
        for (const row of existingRows || []) {
          existingByJid.set(String(row.wa_chat_id || ""), row);
          if (row.is_group) continue;
          const key = phoneKey(row.contact_number);
          if (key.length < 10) continue;
          const previous = existingByPhone.get(key);
          const rowIsLid = String(row.wa_chat_id || "").endsWith("@lid");
          const previousIsLid = String(previous?.wa_chat_id || "").endsWith("@lid");
          const rowTime = new Date(row.last_message_at || 0).getTime();
          const previousTime = new Date(previous?.last_message_at || 0).getTime();
          if (!previous || (rowIsLid && !previousIsLid) ||
              (rowIsLid === previousIsLid && rowTime > previousTime)) existingByPhone.set(key, row);
        }

        // Deduplica a resposta remota antes de persistir. A WAHA pode devolver @c.us e
        // @lid para o mesmo telefone; preferimos @lid para manter o identificador do histórico.
        const remoteChatsByKey = new Map<string, any>();
        for (const candidate of chats) {
          const candidateIdValue = candidate?.id?._serialized || candidate?.id || candidate?.chatId || candidate?.wa_chat_id;
          const candidateId = typeof candidateIdValue === "string" ? candidateIdValue : "";
          if (!candidateId || candidateId === "status@broadcast" || candidateId.endsWith("@newsletter") || candidateId.endsWith("@broadcast")) continue;
          const candidateExisting = existingByJid.get(candidateId);
          const candidateNumberValue = candidateId.endsWith("@lid")
            ? (candidate?.number || candidate?.phone || candidate?.contact?.number || candidate?.contact?.phone || candidateExisting?.contact_number || "")
            : candidateId.split("@")[0];
          const candidatePhone = phoneKey(candidateNumberValue);
          const candidateGroup = candidateId.endsWith("@g.us") || candidate?.isGroup === true || candidate?.is_group === true;
          const candidateLast = candidate?.lastMessage || candidate?.last_message || {};
          const candidateRawTime = candidateLast?.timestamp || candidate?.timestamp || candidate?.lastMessageAt || null;
          const candidateText = typeof candidateLast === "string" ? candidateLast : String(candidateLast?.body || candidateLast?.text || candidateLast?.caption || "");
          const candidateHasMedia = !!(candidateLast?.hasMedia || candidateLast?.media || candidateLast?.mimetype);
          const candidateTime = parseRemoteTime(candidateRawTime);
          const candidateHasHistory = !!(candidateTime || candidateText.trim() || candidateHasMedia);
          if (!candidateHasHistory) continue;

          // Some WAHA overviews emit the same contact twice: once as a private @lid
          // without a phone and once as @c.us. When the last-message identity matches
          // exactly, ignore only the phone-less alias; never infer a phone from LID digits.
          if (!candidateGroup && candidateId.endsWith("@lid") && candidatePhone.length < 10 &&
              candidateTime > 0 && candidateText.trim()) {
            const exactPhoneAliasCount = chats.filter((other: any) => {
              const otherIdValue = other?.id?._serialized || other?.id || other?.chatId || other?.wa_chat_id;
              const otherId = typeof otherIdValue === "string" ? otherIdValue : "";
              if (!otherId.endsWith("@c.us") || otherId === candidateId) return false;
              const otherLast = other?.lastMessage || other?.last_message || {};
              const otherText = typeof otherLast === "string" ? otherLast : String(otherLast?.body || otherLast?.text || otherLast?.caption || "");
              const otherTimeValue = otherLast?.timestamp || other?.timestamp || other?.lastMessageAt || null;
              return phoneKey(otherId.split("@")[0]).length >= 10 &&
                otherText.trim() === candidateText.trim() &&
                parseRemoteTime(otherTimeValue) === candidateTime;
            }).length;
            if (exactPhoneAliasCount === 1) continue;
          }

          const key = candidateGroup ? `group:${candidateId}`
            : candidatePhone.length >= 10 ? `phone:${candidatePhone}` : `chat:${candidateId}`;
          const previous = remoteChatsByKey.get(key);
          if (!previous) { remoteChatsByKey.set(key, candidate); continue; }
          const previousIdValue = previous?.id?._serialized || previous?.id || previous?.chatId || previous?.wa_chat_id;
          const previousId = typeof previousIdValue === "string" ? previousIdValue : "";
          const candidateIsLid = candidateId.endsWith("@lid");
          const previousIsLid = previousId.endsWith("@lid");
          const previousLast = previous?.lastMessage || previous?.last_message || {};
          const previousTimeValue = previousLast?.timestamp || previous?.timestamp || previous?.lastMessageAt || 0;
          const candidateTimeForComparison = parseRemoteTime(candidateRawTime);
          const previousTime = parseRemoteTime(previousTimeValue);
          if ((candidateIsLid && !previousIsLid) ||
              (candidateIsLid === previousIsLid && candidateTimeForComparison > previousTime)) remoteChatsByKey.set(key, candidate);
        }

        const chatsToSync = [...remoteChatsByKey.values()];
        const bulkRecords: Record<string, unknown>[] = [];
        let synced = 0;
        for (const chat of chatsToSync) {
          const rawId = chat?.id?._serialized || chat?.id || chat?.chatId || chat?.wa_chat_id;
          const waChatId = typeof rawId === "string" ? rawId : "";
          if (!waChatId) continue;
          // Não tratar status, listas de transmissão ou canais como conversas individuais.
          if (waChatId === "status@broadcast" || waChatId.endsWith("@newsletter") || waChatId.endsWith("@broadcast")) continue;
          const exactExisting = existingByJid.get(waChatId);
          // Dígitos de @lid são identificadores privados, não números de telefone.
          const rawNumber = waChatId.endsWith("@lid")
            ? (chat?.number || chat?.phone || chat?.contact?.number || chat?.contact?.phone || exactExisting?.contact_number || "")
            : waChatId.split("@")[0];
          const rawNumberDigits = collapseRepeatedPhoneDigits(String(rawNumber).split("@")[0].replace(/\D/g, ""));
          // Nunca persiste os 14-15 dígitos do LID como se fossem um telefone.
          const number = phoneKey(rawNumber) ? rawNumberDigits : "";
          const last = chat?.lastMessage || chat?.last_message || {};
          const rawTime = last?.timestamp || chat?.timestamp || chat?.lastMessageAt || null;
          const parsedRemoteTime = parseRemoteTime(rawTime);
          const lastMessageAt: string | null = parsedRemoteTime > 0 ? new Date(parsedRemoteTime).toISOString() : null;
          const lastText = typeof last === "string" ? last : String(last?.body || last?.text || last?.caption || "");
          const lastMessageFromMe = last?.fromMe === true || last?.from_me === true || last?.key?.fromMe === true;
          const hasLastMedia = !!(last?.hasMedia || last?.media || last?.mimetype);
          // /chats pode retornar todos os contatos. Sincronizar somente conversas com histórico real.
          if (!lastMessageAt && !lastText.trim() && !hasLastMedia) continue;
          const isGroup = waChatId.endsWith("@g.us") || chat?.isGroup === true || chat?.is_group === true;
          const rawContactName = String(chat?.name || chat?.pushName || chat?.contact?.name || "").trim();
          const contactName = rawContactName && !/^\+?\d{12,}$/.test(rawContactName)
            ? rawContactName
            : (String(exactExisting?.contact_name || "").trim() && !/^\+?\d{12,}$/.test(String(exactExisting.contact_name).trim())
              ? String(exactExisting.contact_name).trim()
              : (number || "Contato desconhecido"));
          const record = {
            instance_id: inst.id,
            wa_chat_id: waChatId,
            contact_number: number,
            contact_name: contactName,
            avatar_url: chat?.picture || chat?.profilePictureUrl || exactExisting?.avatar_url || null,
            last_message: lastText || (hasLastMedia ? "[mídia]" : exactExisting?.last_message || null),
            last_message_at: lastMessageAt || exactExisting?.last_message_at || null,
            unread_count: Number(chat?.unreadCount ?? chat?.unread_count ?? 0),
            is_group: isGroup,
            archived: false,
            updated_at: new Date().toISOString(),
          };
          // Reaproveita mapas em memória para não consultar o banco novamente por conversa.
          let existing: any = exactExisting || null;
          const normalizedPhone = phoneKey(number);
          if (!existing && !isGroup && normalizedPhone.length >= 10) {
            existing = existingByPhone.get(normalizedPhone) || null;
          }
          if (existing) {
            const previousMessageAt = existing.last_message_at ? new Date(existing.last_message_at).getTime() : 0;
            const currentMessageAt = record.last_message_at ? new Date(record.last_message_at).getTime() : 0;
            const remoteMessageIsNewer = currentMessageAt >= previousMessageAt;
            const hasNewInboundMessage = !lastMessageFromMe && (currentMessageAt > previousMessageAt || (currentMessageAt === previousMessageAt && String(record.last_message || "") !== String(existing.last_message || "")));
            const updatedRecord = {
              ...record,
              wa_chat_id: waChatId.endsWith("@lid") ? waChatId : existing.wa_chat_id,
              // Repara também registros legados que já gravaram os dígitos do LID como telefone.
              contact_number: phoneKey(existing.contact_number) ? existing.contact_number : number,
              avatar_url: record.avatar_url || existing.avatar_url || null,
              // Uma resposta remota atrasada não pode regredir o preview nem a ordenação da conversa.
              last_message: remoteMessageIsNewer ? (record.last_message || existing.last_message || null) : (existing.last_message || record.last_message || null),
              last_message_at: remoteMessageIsNewer ? (record.last_message_at || existing.last_message_at || null) : (existing.last_message_at || record.last_message_at || null),
              contact_name: (() => {
                const savedName = String(existing.contact_name || "").trim();
                const savedNumber = String(existing.contact_number || "").replace(/\D/g, "");
                const savedNameIsUseful = !!savedName &&
                  savedName.replace(/\D/g, "") !== savedNumber &&
                  !/^salvar contato$/i.test(savedName) &&
                  !/^\+?[\d\s().-]+$/.test(savedName) &&
                  !/^contato do whatsapp$/i.test(savedName);
                return savedNameIsUseful ? savedName : (contactName || savedName);
              })(),
              unread_count: hasNewInboundMessage ? record.unread_count : Number(existing.unread_count || 0),
              // Reconexão/sync nunca desarquiva conversa arquivada no CRM.
              archived: Boolean(existing.archived),
            };
            const identityChanged = !!existing.wa_chat_id && existing.wa_chat_id !== updatedRecord.wa_chat_id;
            const fieldsChanged = identityChanged ||
              existing.contact_number !== updatedRecord.contact_number ||
              existing.contact_name !== updatedRecord.contact_name ||
              existing.avatar_url !== updatedRecord.avatar_url ||
              existing.last_message !== updatedRecord.last_message ||
              (Date.parse(existing.last_message_at || "") || 0) !== (Date.parse(updatedRecord.last_message_at || "") || 0) ||
              Number(existing.unread_count || 0) !== Number(updatedRecord.unread_count || 0) ||
              Boolean(existing.is_group) !== Boolean(updatedRecord.is_group) ||
              Boolean(existing.archived) !== Boolean(updatedRecord.archived);
            if (identityChanged) {
              // Migração de alias (@c.us -> @lid): atualiza a linha existente para
              // não criar uma segunda conversa para o mesmo contato.
              const { error } = await db.from("whatsapp_chats").update(updatedRecord).eq("id", existing.id);
              if (error) throw error;
              synced++;
              existingByJid.delete(existing.wa_chat_id);
            } else if (fieldsChanged) {
              // Só escreve conversas realmente alteradas; evita emitir um evento Realtime
              // por contato em cada ciclo de sincronização da lista.
              bulkRecords.push(updatedRecord);
            }
            const updatedRow = { ...existing, ...updatedRecord, id: existing.id };
            existingByJid.set(String(updatedRow.wa_chat_id), updatedRow);
            const updatedPhone = phoneKey(updatedRow.contact_number);
            if (!isGroup && updatedPhone.length >= 10) existingByPhone.set(updatedPhone, updatedRow);
          } else {
            bulkRecords.push(record);
          }
        }
        // Leitura truncada (teto de 2.000): sem enxergar o estado local completo,
        // não sobrescrever em massa nem criar duplicados; só migração de alias acima.
        const localStateTruncated = (existingRows || []).length >= 2000;
        if (bulkRecords.length && !localStateTruncated) {
          for (let offset = 0; offset < bulkRecords.length; offset += 200) {
            const chunk = bulkRecords.slice(offset, offset + 200);
            const { error } = await db.from("whatsapp_chats")
              .upsert(chunk, { onConflict: "instance_id,wa_chat_id" });
            if (error) throw error;
            synced += chunk.length;
          }
        } else if (bulkRecords.length) {
          console.warn("[waha-proxy] sync de conversas truncado; escrita em massa ignorada para preservar estado local.");
        }
        return json({ chats: chatsToSync, synced });
      }
      case "resolve_lid": {
        const inst = await getOwnedInstance({ waChatId: typeof body.wa_chat_id === "string" ? body.wa_chat_id : "" });
        const waChatId = typeof body.wa_chat_id === "string" ? body.wa_chat_id.trim() : "";
        if (!waChatId.endsWith("@lid")) return json({ phone: null, reason: "not_lid" });
        const lid = waChatId.split("@")[0];
        const resolved = await callWaha(`/api/${encodeURIComponent(inst.provider_instance_name)}/lids/${encodeURIComponent(lid + "@lid")}`);
        const pn = typeof resolved?.pn === "string" ? resolved.pn : "";
        const phone = pn.replace(/@(c\\.us|s\\.whatsapp\\.net)$/i, "").replace(/\\D/g, "");
        if (!/^\\d{10,15}$/.test(phone)) return json({ phone: null, reason: "not_resolved" });
        return json({ phone, pn });
      }
      case "get_contacts": {
        const inst = await getOwnedInstance();
        const contacts = await callWaha(`/api/${encodeURIComponent(inst.provider_instance_name)}/contacts`);
        return json({ contacts });
      }
      case "send_reaction": {
        const messageDbId = typeof body.message_id === "string" ? body.message_id.trim() : "";
        const reaction = typeof body.reaction === "string" ? body.reaction : "";
        if (!messageDbId || (reaction && [...reaction].length > 8)) {
          return json({ error: "Mensagem e emoji válido são obrigatórios." }, 400);
        }
        const inst = await getOwnedInstance({ messageDbId });
        const { data: messageRow, error: messageError } = await db.from("whatsapp_messages")
          .select("id,instance_id,wa_message_id,chat_id")
          .eq("id", messageDbId).eq("instance_id", inst.id).maybeSingle();
        if (messageError) throw messageError;
        if (!messageRow?.wa_message_id) return json({ error: "Mensagem sem identificador remoto para reagir." }, 404);
        const result = await callWaha("/api/reaction", "PUT", {
          session: inst.provider_instance_name, messageId: messageRow.wa_message_id, reaction,
        });
        return json({ success: true, result });
      }
      case "edit_message": {
        const inst = await getOwnedInstance({ chatDbId: typeof body.chat_id === "string" ? body.chat_id.trim() : "" });
        const chatDbId = typeof body.chat_id === "string" ? body.chat_id.trim() : "";
        const messageDbId = typeof body.message_id === "string" ? body.message_id.trim() : "";
        const editedText = typeof body.text === "string" ? body.text.trim() : "";
        if (!chatDbId || !messageDbId || !editedText) {
          return json({ error: "Conversa, mensagem e texto editado são obrigatórios." }, 400);
        }
        const { data: chat, error: chatError } = await db.from("whatsapp_chats")
          .select("id,instance_id,wa_chat_id,last_message")
          .eq("id", chatDbId).eq("instance_id", inst.id).maybeSingle();
        if (chatError) throw chatError;
        if (!chat) return json({ error: "Conversa não encontrada nesta instância." }, 404);
        const { data: messageRow, error: messageError } = await db.from("whatsapp_messages")
          .select("id,chat_id,instance_id,wa_message_id,from_me,text,message_type,raw")
          .eq("id", messageDbId).eq("chat_id", chat.id).eq("instance_id", inst.id).maybeSingle();
        if (messageError) throw messageError;
        if (!messageRow) return json({ error: "Mensagem não encontrada." }, 404);
        if (!messageRow.from_me) return json({ error: "Só é possível editar mensagens enviadas por esta conta." }, 403);
        if (!messageRow.wa_message_id) return json({ error: "Esta mensagem não possui ID remoto para edição no WhatsApp." }, 409);
        if (messageRow.message_type !== "text" && messageRow.message_type !== "image" && messageRow.message_type !== "video" && messageRow.message_type !== "document") {
          return json({ error: "Este tipo de mensagem não permite edição de texto." }, 400);
        }
        const remotePath = `/api/${encodeURIComponent(inst.provider_instance_name)}/chats/${encodeURIComponent(chat.wa_chat_id)}/messages/${encodeURIComponent(messageRow.wa_message_id)}`;
        const remoteResult = await callWaha(remotePath, "PUT", { text: editedText });
        const { error: updateError } = await db.from("whatsapp_messages").update({
          text: editedText,
          raw: { ...(messageRow.raw && typeof messageRow.raw === "object" ? messageRow.raw : {}), crm_edited_at: new Date().toISOString(), crm_edit_response: remoteResult },
        }).eq("id", messageRow.id);
        if (updateError) throw updateError;
        if (chat.last_message === messageRow.text) {
          await db.from("whatsapp_chats").update({ last_message: editedText, updated_at: new Date().toISOString() }).eq("id", chat.id);
        }
        return json({ success: true, message_id: messageRow.id, text: editedText, remote: remoteResult });
      }
      case "get_messages": {
        const waChatId = typeof body.wa_chat_id === "string" ? body.wa_chat_id : "";
        const inst = await getOwnedInstance({ waChatId });
        if (!waChatId) return json({ error: "wa_chat_id é obrigatório." }, 400);
        const rawMessages = await callWaha(`/api/${encodeURIComponent(inst.provider_instance_name)}/chats/${encodeURIComponent(waChatId)}/messages?limit=100`);
        const messages = Array.isArray(rawMessages) ? rawMessages : Array.isArray(rawMessages?.messages) ? rawMessages.messages : [];
        const isLidChat = waChatId.endsWith("@lid");
        const number = isLidChat ? "" : waChatId.split("@")[0].replace(/\D/g, "");
        const { data: existingChat, error: exactChatError } = await db.from("whatsapp_chats")
          .select("id,wa_chat_id,contact_number,contact_name,last_message_at").eq("instance_id", inst.id).eq("wa_chat_id", waChatId).maybeSingle();
        if (exactChatError) throw exactChatError;
        let chat: any = existingChat;
        // If the UI still has a stale @c.us JID, reuse the existing phone/LID row rather
        // than creating a second conversation after WAHA resolves that phone to @lid.
        if (!chat && number.length >= 10 && !waChatId.endsWith("@g.us")) {
          const { data: phoneCandidates, error: phoneLookupError } = await db.from("whatsapp_chats")
            .select("id,wa_chat_id,contact_number,contact_name,last_message_at").eq("instance_id", inst.id)
            .eq("is_group", false).limit(500);
          if (phoneLookupError) throw phoneLookupError;
          const targetPhone = normalizeWhatsAppPhone(number);
          const matches = (phoneCandidates || []).filter((row: any) =>
            targetPhone && normalizeWhatsAppPhone(row.contact_number) === targetPhone
          );
          chat = matches.find((row: any) => String(row.wa_chat_id || "").endsWith("@lid")) || matches[0] || null;
        }
        if (!chat) {
          const { data: insertedChat, error: chatError } = await db.from("whatsapp_chats").insert({
            instance_id: inst.id,
            wa_chat_id: waChatId,
            contact_number: number,
            contact_name: number || waChatId,
            is_group: waChatId.endsWith("@g.us"),
            updated_at: new Date().toISOString(),
          }).select("id").single();
          if (chatError) throw chatError;
          chat = insertedChat;
        }
        let synced = 0;
        const remoteMessageIds = new Set<string>();
        const remoteTimestamps: string[] = [];
        const deletedRemoteIds = new Set<string>();
        const parseWahaTime = (value: unknown): string | null => {
          if (typeof value === "number" && Number.isFinite(value) && value > 0) {
            const date = new Date(value < 10_000_000_000 ? value * 1000 : value);
            return Number.isNaN(date.getTime()) ? null : date.toISOString();
          }
          if (typeof value === "string" && value.trim()) {
            const numeric = Number(value.trim());
            if (Number.isFinite(numeric) && numeric > 0) {
              const date = new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric);
              return Number.isNaN(date.getTime()) ? null : date.toISOString();
            }
            const date = new Date(value);
            return Number.isNaN(date.getTime()) ? null : date.toISOString();
          }
          return null;
        };
        const remoteEntries: Array<{ msg: any; id: string; sentAt: string | null; fromMe: boolean }> = [];
        let remoteMessagesComplete = messages.length > 0;
        for (const msg of messages) {
          const rawId = msg?.id?._serialized || msg?.id || msg?.key?.id || msg?.messageId;
          const waMessageId = typeof rawId === "string" ? rawId : "";
          if (!waMessageId) {
            remoteMessagesComplete = false;
            continue;
          }
          remoteMessageIds.add(waMessageId);
          const rawTime = msg?.timestamp ?? msg?.t ?? msg?.createdAt ?? msg?.messageTimestamp ??
            msg?._data?.messageTimestamp ?? msg?._data?.timestamp ?? msg?._data?.t ?? msg?.key?.timestamp ?? null;
          const sentAt = parseWahaTime(rawTime);
          if (sentAt) remoteTimestamps.push(sentAt);
          else remoteMessagesComplete = false;
          remoteEntries.push({
            msg,
            id: waMessageId,
            sentAt,
            fromMe: msg?.fromMe === true || msg?.from_me === true || msg?.key?.fromMe === true,
          });
        }

        // Carrega IDs/tombstones em uma consulta, em vez de consultar cada mensagem
        // individualmente (até 100 leituras sequenciais por abertura de conversa).
        const existingByRemoteId = new Map<string, any>();
        if (remoteMessageIds.size > 0) {
          const { data: existingMessages, error: existingMessagesError } = await db.from("whatsapp_messages")
            .select("id,chat_id,wa_message_id,text,timestamp,status,from_me,sent_by")
            .eq("instance_id", inst.id).in("wa_message_id", [...remoteMessageIds]);
          if (existingMessagesError) throw existingMessagesError;
          for (const row of existingMessages || []) {
            existingByRemoteId.set(String(row.wa_message_id), row);
            if (row.text === "[crm_deleted]") deletedRemoteIds.add(String(row.wa_message_id));
          }
        }

        // Resolve todos os grupos mencionados no histórico com no máximo uma leitura e um upsert.
        const groupJids = [...new Set(remoteEntries
          .map(entry => entry.id.match(/\d+(?:-\d+)?@g\.us/i)?.[0] || "")
          .filter(jid => jid && jid !== waChatId))];
        const groupByJid = new Map<string, any>();
        if (groupJids.length > 0) {
          const { data: existingGroups, error: existingGroupsError } = await db.from("whatsapp_chats")
            .select("id,wa_chat_id").eq("instance_id", inst.id).in("wa_chat_id", groupJids);
          if (existingGroupsError) throw existingGroupsError;
          for (const group of existingGroups || []) groupByJid.set(String(group.wa_chat_id), group);
          const missingGroups = groupJids.filter(jid => !groupByJid.has(jid));
          if (missingGroups.length > 0) {
            const { data: createdGroups, error: createGroupsError } = await db.from("whatsapp_chats")
              .upsert(missingGroups.map(jid => ({
                instance_id: inst.id,
                wa_chat_id: jid,
                contact_number: jid.split("@")[0],
                contact_name: jid,
                is_group: true,
                updated_at: new Date().toISOString(),
              })), { onConflict: "instance_id,wa_chat_id" })
              .select("id,wa_chat_id");
            if (createGroupsError) throw createGroupsError;
            for (const group of createdGroups || []) groupByJid.set(String(group.wa_chat_id), group);
          }
        }

        const messageRecordsById = new Map<string, Record<string, unknown>>();
        let directNumberToPersist = "";
        for (const entry of remoteEntries) {
          const { msg, id: waMessageId, sentAt: parsedSentAt, fromMe } = entry;
          const existingMessage = existingByRemoteId.get(waMessageId);
          // Tombstones são permanentes: uma sincronização antiga não pode ressuscitar exclusões.
          if (existingMessage?.text === "[crm_deleted]") continue;

          const messageGroupJid = waMessageId.match(/\d+(?:-\d+)?@g\.us/i)?.[0] || "";
          const messageChatId = messageGroupJid && messageGroupJid !== waChatId
            ? groupByJid.get(messageGroupJid)?.id || chat.id
            : chat.id;

          const directJid = waMessageId.match(/\d+@c\.us/i)?.[0] || "";
          if (isLidChat && directJid && !chat.contact_number && !directNumberToPersist) {
            directNumberToPersist = directJid.split("@")[0];
          }

          const existingTime = existingMessage?.timestamp && Date.parse(existingMessage.timestamp) > 0
            ? new Date(existingMessage.timestamp).toISOString()
            : null;
          // Se o provedor omitir o horário, preserva o horário já salvo; só usa "agora"
          // quando a mensagem ainda não existe. A reconciliação só roda com timestamps remotos válidos.
          const timestamp = parsedSentAt || existingTime || new Date().toISOString();
          const rawType = String(msg?.type || msg?.media?.mimetype || "").toLowerCase();
          const isRevoked = rawType.includes("revok") || rawType.includes("protocol") ||
            msg?.isRevoked === true || msg?._data?.isRevoked === true;
          const vCardRaw = Array.isArray(msg?.vCards) ? msg.vCards[0]
            : typeof msg?.vcard === "string" ? msg.vcard
            : typeof msg?.vCard === "string" ? msg.vCard
            : typeof msg?.body === "string" && /BEGIN:VCARD/i.test(msg.body) ? msg.body
            : typeof msg?.text === "string" && /BEGIN:VCARD/i.test(msg.text) ? msg.text
            : typeof msg?._data?.message?.contactMessage?.vcard === "string" ? msg._data.message.contactMessage.vcard
            : "";
          const isSharedContact = !!vCardRaw || rawType.includes("vcard") || rawType.includes("contact");
          const vCardField = (key: string) => {
            const match = String(vCardRaw || "").match(new RegExp("^" + key + "(?:;[^:]*)?:(.*)$", "im"));
            return match?.[1]?.trim().replace(/\\n/g, " ") || "";
          };
          const sharedContactName = String(msg?.contact?.name || msg?.contactName || msg?.displayName ||
            vCardField("FN") || vCardField("N") || "").replace(/\\;/g, ";").trim();
          const sharedContactPhoneRaw = String(msg?.contact?.phone || msg?.contact?.number ||
            (Array.isArray(msg?.contact?.phones) ? msg.contact.phones[0] : "") ||
            vCardField("TEL") || "").trim();
          const sharedContactPhone = sharedContactPhoneRaw.replace(/^tel:/i, "").replace(/[^0-9+]/g, "");
          const sharedContactText = ["Contato compartilhado", sharedContactName ? "Nome: " + sharedContactName : "",
            sharedContactPhone ? "Telefone: " + sharedContactPhone : ""].filter(Boolean).join("\n");
          const messageType = isSharedContact ? "contact" : rawType.includes("image") ? "image" : rawType.includes("audio") || rawType.includes("ptt") ? "audio"
            : rawType.includes("video") ? "video" : msg?.hasMedia ? "document" : "text";
          const messageText = isRevoked ? "[message_revoke]" : isSharedContact ? sharedContactText : String(msg?.body || msg?.text || "");
          messageRecordsById.set(waMessageId, {
            chat_id: messageChatId,
            instance_id: inst.id,
            wa_message_id: waMessageId,
            from_me: fromMe,
            sender: fromMe ? "me" : (messageGroupJid ? (() => {
              // Em grupos, participant pode ser um LID privado (ex.: 1203...@lid),
              // que NÃO é telefone. Preferimos o JID alternativo real fornecido pela WAHA.
              const info = msg?._data?.Info || msg?.info || {};
              const participant = String(msg?.participant || msg?._data?.id?.participant || msg?.author || "");
              const alternate = String(info.SenderAlt || msg?.SenderAlt || info.ParticipantAlt ||
                msg?.participantAlt || msg?._data?.Info?.ParticipantAlt || "");
              const phoneJid = (value: string) => {
                const match = value.match(/(?:^|:)(\d{8,15})@s\.whatsapp\.net/i);
                return match?.[1] || "";
              };
              const realPhone = phoneJid(alternate) || phoneJid(participant);
              if (realPhone) return realPhone;
              const pushName = String(msg?.pushName || info.PushName || msg?._data?.pushName || "").trim();
              // Nunca exibir os dígitos de @lid como se fossem o telefone do participante.
              if (participant.endsWith("@lid")) return pushName || "Participante do grupo";
              return pushName || participant.replace(/@.*$/, "") || "Participante do grupo";
            })() : (number || chat.contact_number || "")),
            message_type: messageType,
            text: messageText,
            media_url: msg?.media?.url || msg?.mediaUrl || null,
            media_mime: msg?.media?.mimetype || null,
            media_filename: msg?.media?.filename || null,
            status: fromMe ? mergeWhatsAppAckStatus(existingMessage?.status, normalizeWhatsAppAck(msg?.ack, msg?.ackName)) : "received",
            timestamp,
            raw: msg,
            sent_by: fromMe ? (existingMessage?.sent_by ?? null) : null,
          });
        }

        if (directNumberToPersist) {
          const { error: enrichChatError } = await db.from("whatsapp_chats")
            .update({ contact_number: directNumberToPersist, contact_name: directNumberToPersist, updated_at: new Date().toISOString() })
            .eq("id", chat.id).eq("instance_id", inst.id);
          if (enrichChatError) throw enrichChatError;
          chat.contact_number = directNumberToPersist;
          chat.contact_name = directNumberToPersist;
        }

        const messageRecords = [...messageRecordsById.values()];
        if (messageRecords.length > 0) {
          const { error: messagesUpsertError } = await db.from("whatsapp_messages")
            .upsert(messageRecords, { onConflict: "instance_id,wa_message_id" });
          if (messagesUpsertError) throw messagesUpsertError;
          synced = messageRecords.length;
        }

        // NUNCA deletar mensagem local por ausência na lista remota: a janela é
        // truncada (limit=100), IDs podem vir em formato diferente e reações não
        // aparecem como mensagens. Exclusão só via revogação explícita (webhook
        // message.revoked / tombstone), nunca por ausência.
        if (remoteMessagesComplete && remoteTimestamps.length > 0) {
          const newestRemote = remoteEntries
            .filter(entry => !deletedRemoteIds.has(entry.id) && entry.sentAt)
            .filter(entry => {
              const groupJid = entry.id.match(/\d+(?:-\d+)?@g\.us/i)?.[0] || "";
              return !groupJid || groupJid === waChatId || waChatId.endsWith("@g.us");
            })
            .sort((a, b) => Date.parse(b.sentAt || "") - Date.parse(a.sentAt || ""))[0];
          const existingPreviewAt = chat.last_message_at ? Date.parse(chat.last_message_at) : 0;
          if (newestRemote?.sentAt && Date.parse(newestRemote.sentAt) >= existingPreviewAt) {
            const last = newestRemote.msg?.lastMessage || newestRemote.msg;
            const latestText = String(last?.body || last?.text || "");
            const latestType = String(last?.type || "").toLowerCase();
            const { error: latestChatError } = await db.from("whatsapp_chats").update({
              last_message: latestType.includes("revok") || newestRemote.msg?.isRevoked === true
                ? "[message_revoke]" : latestText || (newestRemote.msg?.hasMedia ? "[mídia]" : ""),
              last_message_at: newestRemote.sentAt,
              updated_at: new Date().toISOString(),
            }).eq("id", chat.id);
            if (latestChatError) throw latestChatError;
          }
        }
        return json({ messages, synced });
      }
      case "get_profile_pic": {
        const chatId = typeof body.wa_chat_id === "string" ? body.wa_chat_id.trim() : "";
        if (!chatId) return json({ error: "wa_chat_id é obrigatório." }, 400);
        const inst = await getOwnedInstance({ waChatId: chatId });
        const path = `/api/${encodeURIComponent(inst.provider_instance_name)}/contacts/${encodeURIComponent(chatId)}/profile-picture`;
        let lastError = "";
        // Foto de perfil é leitura idempotente: permite uma segunda tentativa curta
        // quando a WAHA oscila, sem prender o carregamento do painel por 25 segundos.
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const pic = await callWaha(path, "GET", undefined, 8_000);
            const url = typeof pic === "string" ? pic : pic?.url || pic?.profilePictureUrl || pic?.profile_picture_url || null;
            if (typeof url === "string" && url.trim()) return json({ url: url.trim(), recovered: true });
            lastError = "A WAHA respondeu sem URL de foto.";
          } catch (error) {
            lastError = error instanceof Error ? error.message : "Falha desconhecida ao consultar foto.";
            const retryable = /tempo limite|timeout|WAHA HTTP (429|5[0-9][0-9])/i.test(lastError);
            if (!retryable || attempt === 2) break;
          }
          if (attempt === 1) await new Promise(resolve => setTimeout(resolve, 350));
        }
        console.warn("[WAHA] profile picture unavailable", {
          attempt: 2,
          reason: lastError.replace(/[0-9]{7,}/g, "[número]").slice(0, 180),
        });
        return json({ url: null, unavailable: true, retryable: true });
      }
      default:
        return json({ error: `Ação não suportada: ${action}` }, 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro inesperado na integração WAHA.";
    // Registra apenas a ação e uma mensagem sanitizada para diagnosticar falhas 502
    // sem expor telefones, JIDs ou URLs que possam conter dados de contato.
    const safeMessage = message
      .replace(/\b\d{7,}\b/g, "[número]")
      .replace(/[^\s@]+@(c\.us|lid|g\.us)/gi, "[chat-id]")
      .slice(0, 300);
    console.error("[WAHA] action failed", { action, error: safeMessage });
    return json({ error: message }, 502);
  }
});
