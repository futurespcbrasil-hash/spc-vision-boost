// Webhook Ryze desativado por decisão do dono em 14/12/2026.
//
// O front usa somente o caminho WAHA (waha-proxy/waha-webhook). Este stub
// existe para o deploy substituir a function antiga em produção: qualquer
// evento recebe HTTP 410, sem acessar banco, rede externa ou segredos.
// Não reative sem uma nova auditoria — o legado tinha críticos de segurança
// (quebra em mensagem sem texto, sem idempotência, roteamento adivinhando
// a instância e logs com conteúdo de mensagem).
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

Deno.serve((req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  return new Response(
    JSON.stringify({ error: 'Integração Ryze desativada. Use o WhatsApp via WAHA.' }),
    {
      status: 410,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    },
  );
});
