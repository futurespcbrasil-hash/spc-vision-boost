// Edge function: SPC Brasil - consulta REST real
// Docs: WebService_Integracao_v4.3
// Endpoints:
//  - Homologação: https://treinamento.spcbrasil.com.br/spcconsulta/recurso/consulta/padrao
//  - Produção:    https://api.spcbrasil.com.br/spcconsulta/recurso/consulta/padrao
// Autenticação: Basic Auth (usuário/senha de WebService — diferente da senha WEB)
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors'
import { createClient } from 'npm:@supabase/supabase-js@2'

const OWNER_EMAIL = 'dalprapf1@gmail.com'

// Mapa tipoConsulta -> codigoProduto (ajustável conforme contrato do cliente)
const PRODUTO_MAP: Record<string, string> = {
  SPC_PADRAO: '325',
  SPC_MAXI: '325',
  SPC_FULL: '325',
  SPC_BUSCA: '632',
  SCORE: '676',
  PJ: '679',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status,
    })

  try {
    // Autenticação obrigatória: esta consulta é paga e expõe dado pessoal.
    // A anon/publishable key do site NÃO basta — é preciso um usuário logado
    // com acesso ao módulo de consultas SPC (ou gestor/responsável principal).
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Não autenticado. Entre no CRM para consultar.' }, 401)

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: userData, error: userErr } = await supabase.auth.getUser()
    if (userErr || !userData?.user) return json({ error: 'Sessão inválida. Entre novamente no CRM.' }, 401)
    const user = userData.user

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )
    const [{ data: roleRows, error: roleErr }, { data: permRow, error: permErr }] = await Promise.all([
      admin.from('user_roles').select('role').eq('user_id', user.id),
      admin.from('user_module_permissions').select('can_access')
        .eq('user_id', user.id).eq('module_key', 'consultas_spc').maybeSingle(),
    ])
    if (roleErr || permErr) return json({ error: 'Não foi possível verificar suas permissões. Tente novamente.' }, 500)
    const isGestor = (roleRows || []).some((row: any) => row.role === 'gestor')
    const isOwner = user.email?.toLowerCase() === OWNER_EMAIL
    if (!isOwner && !isGestor && permRow?.can_access !== true) {
      return json({ error: 'Você não tem acesso ao módulo de Consulta SPC. Peça a liberação a um gestor.' }, 403)
    }

    const body = await req.json().catch(() => ({}))
    // codigoProduto/codigoInsumoOpcional vindos do cliente são IGNORADOS:
    // quem define o produto consultado (e o custo) é o servidor.
    const {
      tipoDocumento = 'CPF',
      documento = '',
      tipoConsulta = 'SPC_MAXI',
    } = body ?? {}

    const doc = String(documento).replace(/\D/g, '')
    if (!doc) {
      return new Response(JSON.stringify({ error: 'Documento é obrigatório' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      })
    }

    const usuario = Deno.env.get('SPC_USUARIO')
    const senha = Deno.env.get('SPC_SENHA')
    const ambiente = (Deno.env.get('SPC_AMBIENTE') ?? 'producao').toLowerCase()

    if (!usuario || !senha) {
      return new Response(
        JSON.stringify({
          error: 'Credenciais SPC não configuradas (SPC_USUARIO / SPC_SENHA).',
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 },
      )
    }

    const baseUrl =
      ambiente === 'homologacao' || ambiente === 'treinamento'
        ? 'https://treinamento.spcbrasil.com.br/spcconsulta/recurso/consulta/padrao'
        : 'https://api.spcbrasil.com.br/spcconsulta/recurso/consulta/padrao'

    const produto = PRODUTO_MAP[tipoConsulta] || '325'
    const tipoConsumidor = (tipoDocumento || '').toUpperCase() === 'CNPJ' ? 'J' : 'F'

    const payload = {
      codigoProduto: String(produto),
      tipoConsumidor,
      documentoConsumidor: doc,
      codigoInsumoOpcional: [] as string[],
    }

    const authHeader = 'Basic ' + btoa(`${usuario}:${senha}`)

    const resp = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify(payload),
    })

    const text = await resp.text()
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      data = { raw: text }
    }

    if (!resp.ok) {
      // Nunca logar o corpo da resposta: pode conter dados do consultado.
      console.error('SPC error HTTP', resp.status)
      return new Response(
        JSON.stringify({
          error: `SPC retornou HTTP ${resp.status}`,
          detalhe: data,
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: resp.status },
      )
    }

    return new Response(JSON.stringify(data), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })
  } catch (e) {
    console.error('spc-consultar exception', e instanceof Error ? e.message : 'erro desconhecido')
    return new Response(JSON.stringify({ error: String(e) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    })
  }
})
