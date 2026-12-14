import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_MESSAGES = 50;
const MAX_TOTAL_CHARS = 100_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // Autenticação obrigatória: cada chamada consome créditos de IA.
    // A anon/publishable key do site não basta — precisa de usuário logado.
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Não autenticado. Entre no CRM para gerar o texto." }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "Sessão inválida. Entre novamente no CRM." }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { messages, type } = await req.json();

    if (!Array.isArray(messages) || messages.length === 0) {
      return new Response(JSON.stringify({ error: "Informe ao menos uma mensagem." }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const totalChars = messages.reduce(
      (sum: number, m: any) => sum + String(m?.content ?? "").length,
      0,
    );
    if (messages.length > MAX_MESSAGES || totalChars > MAX_TOTAL_CHARS) {
      return new Response(JSON.stringify({
        error: `Texto muito grande: máximo de ${MAX_MESSAGES} mensagens e ${MAX_TOTAL_CHARS.toLocaleString("pt-BR")} caracteres no total.`,
      }), {
        status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY is not configured");

    const systemPrompt = type === 'whatsapp'
      ? `Você é um especialista em vendas do SPC Brasil. Gere mensagens profissionais e persuasivas para WhatsApp. 
         Use emojis moderadamente. Seja direto e objetivo. Foque em benefícios e valor para o cliente.
         Sempre inclua uma chamada para ação. Retorne apenas o texto da mensagem, sem explicações.`
      : type === 'email'
      ? `Você é um especialista em vendas do SPC Brasil. Gere emails profissionais e persuasivos para prospecção.
         Inclua assunto, saudação, corpo e despedida. Foque em benefícios e valor. 
         Use formatação markdown. Sempre inclua uma chamada para ação.`
      : `Você é um especialista em vendas do SPC Brasil. Gere scripts de conversa para abordagem comercial.
         Seja natural e consultivo. Foque em entender a dor do cliente e apresentar soluções SPC.
         Retorne em formato de diálogo ou roteiro de conversa.`;

    const response = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${LOVABLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "google/gemini-3-flash-preview",
        messages: [
          { role: "system", content: systemPrompt },
          ...messages,
        ],
        stream: true,
      }),
    });

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(JSON.stringify({ error: "Limite de requisições excedido. Tente novamente em instantes." }), {
          status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (response.status === 402) {
        return new Response(JSON.stringify({ error: "Créditos insuficientes." }), {
          status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const t = await response.text();
      console.error("AI gateway error:", response.status, t);
      return new Response(JSON.stringify({ error: "Erro no serviço de IA" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(response.body, {
      headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    });
  } catch (e) {
    console.error("generate-copy error:", e);
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "Erro desconhecido" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
