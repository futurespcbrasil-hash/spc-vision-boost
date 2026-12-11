// Consulta de CNPJ: BrasilAPI como fonte principal e OpenCNPJ como fallback.
// O fallback só é chamado quando a BrasilAPI falha, retorna 404 ou não fornece situação cadastral.
// OpenCNPJ: https://kitana.opencnpj.com/cnpj/{cnpj} (API pública gratuita).
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors'
import { createClient } from 'npm:@supabase/supabase-js@2'

const BASE = 'https://brasilapi.com.br/api/cnpj/v1/'
const FALLBACK_BASE = 'https://kitana.opencnpj.com/cnpj/'
const MAX_LOTE = 25

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const onlyDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '')

// O Excel pode remover zeros à esquerda quando interpreta CNPJ como número.
// Recupera entradas com 12 ou 13 dígitos antes de filtrar/consultar.
const normalizeInputCnpj = (value: unknown): string | null => {
  const digits = onlyDigits(value)
  if (digits.length < 12 || digits.length > 14) return null
  return digits.padStart(14, '0')
}

function opcaoAtiva(value: any): boolean | null {
  if (typeof value === 'boolean') return value
  if (value == null) return null
  if (typeof value === 'object') {
    if (typeof value.optante === 'boolean') return value.optante
    if (typeof value.opcao === 'boolean') return value.opcao
    if (value.data_opcao || value.dataOpcao) return !(value.data_exclusao || value.dataExclusao)
  }
  return null
}

function normalize(cnpj: string, data: any, fonte = 'BrasilAPI') {
  const socios = Array.isArray(data?.qsa)
    ? data.qsa.map((s: any) => ({
        nome: s?.nome_socio ?? s?.nome ?? null,
        qualificacao: s?.qualificacao_socio ?? s?.qual ?? null,
        data_entrada: s?.data_entrada_sociedade ?? null,
      }))
    : []

  return {
    cnpj,
    razao_social: data?.razao_social ?? null,
    nome_fantasia: data?.nome_fantasia ?? null,
    situacao: data?.descricao_situacao_cadastral ?? data?.situacao_cadastral ?? null,
    cep: data?.cep ? onlyDigits(data.cep) : null,
    logradouro: data?.logradouro ?? null,
    numero: data?.numero ?? null,
    complemento: data?.complemento ?? null,
    bairro: data?.bairro ?? null,
    cidade: data?.municipio ?? null,
    uf: data?.uf ?? null,
    telefone: data?.ddd_telefone_1 ?? null,
    telefone_2: data?.ddd_telefone_2 ?? null,
    email: data?.email ?? null,
    socios,
    cnae: data?.cnae_fiscal_descricao ?? null,
    cnae_codigo: data?.cnae_fiscal ? String(data.cnae_fiscal) : null,
    porte: data?.porte ?? null,
    capital_social: data?.capital_social ?? null,
    data_abertura: data?.data_inicio_atividade ?? null,
    opcao_simples: opcaoAtiva(data?.opcao_pelo_simples),
    opcao_mei: opcaoAtiva(data?.opcao_pelo_mei),
    faturamento_estimado: null,
    faixa_faturamento: null,
    fonte,
    status: 'encontrado' as const,
    erro: null as string | null,
  }
}

function normalizeOpenCNPJ(cnpj: string, payload: any) {
  const data = payload?.data ?? payload
  const estabelecimento = data?.estabelecimento ?? {}
  const situacao =
    data?.situacaoCadastral ??
    data?.situacao_cadastral ??
    estabelecimento?.situacao_cadastral ??
    estabelecimento?.situacaoCadastral ??
    null

  if (payload?.success === false || !situacao) {
    throw new Error(payload?.message || 'OpenCNPJ não retornou situação cadastral')
  }

  const cidade = estabelecimento?.cidade
  const estado = estabelecimento?.estado
  return {
    cnpj,
    razao_social: data?.razaoSocial ?? data?.razao_social ?? data?.nome ?? null,
    nome_fantasia: estabelecimento?.nome_fantasia ?? data?.nomeFantasia ?? data?.nome_fantasia ?? null,
    situacao,
    data_situacao_cadastral:
      data?.dataSituacaoCadastral ??
      data?.data_situacao_cadastral ??
      estabelecimento?.data_situacao_cadastral ??
      null,
    cep: onlyDigits(estabelecimento?.cep ?? data?.cep ?? '') || null,
    logradouro: [estabelecimento?.tipo_logradouro, estabelecimento?.logradouro]
      .filter(Boolean).join(' ') || data?.logradouro || null,
    numero: estabelecimento?.numero ?? data?.numero ?? null,
    complemento: estabelecimento?.complemento ?? data?.complemento ?? null,
    bairro: estabelecimento?.bairro ?? data?.bairro ?? null,
    cidade: cidade?.nome ?? data?.municipio ?? data?.cidade ?? null,
    uf: estado?.sigla ?? data?.uf ?? null,
    telefone: estabelecimento?.ddd1 && estabelecimento?.telefone1
      ? String(estabelecimento.ddd1) + String(estabelecimento.telefone1)
      : data?.telefone ?? null,
    telefone_2: estabelecimento?.ddd2 && estabelecimento?.telefone2
      ? String(estabelecimento.ddd2) + String(estabelecimento.telefone2)
      : null,
    email: estabelecimento?.email ?? data?.email ?? null,
    socios: Array.isArray(data?.socios)
      ? data.socios.map((s: any) => ({
          nome: s?.nome ?? s?.nome_socio ?? null,
          qualificacao: s?.qualificacao?.descricao ?? s?.qualificacao ?? null,
          data_entrada: s?.data_entrada ?? null,
        }))
      : [],
    cnae: estabelecimento?.atividade_principal?.descricao ?? data?.atividade_principal?.descricao ?? null,
    cnae_codigo: estabelecimento?.atividade_principal?.id ?? data?.atividade_principal?.id ?? null,
    porte: data?.porte?.descricao ?? data?.porte ?? null,
    capital_social: data?.capitalSocial ?? data?.capital_social ?? null,
    data_abertura: estabelecimento?.data_inicio_atividade ?? data?.dataAbertura ?? data?.data_abertura ?? null,
    opcao_simples: opcaoAtiva(data?.simples ?? data?.opcao_pelo_simples),
    opcao_mei: opcaoAtiva(data?.mei ?? data?.opcao_pelo_mei),
    faturamento_estimado: null,
    faixa_faturamento: null,
    fonte: 'OpenCNPJ (fallback)',
    status: 'encontrado' as const,
    erro: null as string | null,
  }
}

async function consultarOpenCNPJ(cnpj: string): Promise<any> {
  const res = await fetch(FALLBACK_BASE + cnpj, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`OpenCNPJ HTTP ${res.status}`)
  return normalizeOpenCNPJ(cnpj, await res.json())
}

async function consultarBrasilAPI(cnpj: string, tentativa = 0): Promise<any> {
  try {
    const res = await fetch(BASE + cnpj, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    })

    if (res.status === 404) {
      return { cnpj, status: 'nao_encontrado', erro: 'CNPJ não encontrado na base da BrasilAPI', fonte: 'BrasilAPI' }
    }

    if ((res.status === 429 || res.status >= 500) && tentativa < 3) {
      await sleep(1000 * Math.pow(2, tentativa))
      return consultarBrasilAPI(cnpj, tentativa + 1)
    }

    if (!res.ok) {
      return { cnpj, status: 'erro', erro: `Falha na consulta (HTTP ${res.status})`, fonte: 'BrasilAPI' }
    }

    const result = normalize(cnpj, await res.json())
    // Resposta HTTP 200 sem situação cadastral é considerada incompleta e aciona fallback.
    if (!result.situacao) {
      return { cnpj, status: 'erro', erro: 'BrasilAPI não retornou situação cadastral', fonte: 'BrasilAPI' }
    }
    return result
  } catch (e) {
    if (tentativa < 2) {
      await sleep(800 * (tentativa + 1))
      return consultarBrasilAPI(cnpj, tentativa + 1)
    }
    return {
      cnpj,
      status: 'erro',
      erro: e instanceof Error ? e.message : 'Erro desconhecido',
      fonte: 'BrasilAPI',
    }
  }
}

async function consultar(cnpj: string): Promise<any> {
  const principal = await consultarBrasilAPI(cnpj)
  // Não consulta a segunda fonte quando a primeira respondeu corretamente,
  // inclusive quando a situação é BAIXADA, INAPTA ou SUSPENSA.
  if (principal.status === 'encontrado') return principal

  try {
    return await consultarOpenCNPJ(cnpj)
  } catch (e) {
    return {
      ...principal,
      erro: `${principal.erro || 'Falha na BrasilAPI'}; fallback OpenCNPJ também falhou: ${e instanceof Error ? e.message : 'erro desconhecido'}`,
      fonte: 'BrasilAPI + OpenCNPJ indisponíveis',
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status,
    })

  try {
    // Autenticação: valida o JWT do usuário
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Não autenticado' }, 401)

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: userData, error: userErr } = await supabase.auth.getUser()
    if (userErr || !userData?.user) return json({ error: 'Não autenticado' }, 401)

    const body = await req.json().catch(() => ({}))
    const lista: string[] = Array.isArray(body?.cnpjs)
      ? body.cnpjs
      : body?.cnpj
        ? [body.cnpj]
        : []

    const cnpjs = [...new Set(lista.map(normalizeInputCnpj).filter((c): c is string => Boolean(c)))]

    if (cnpjs.length === 0) return json({ error: 'Informe ao menos um CNPJ válido (14 dígitos).' }, 400)
    if (cnpjs.length > MAX_LOTE) return json({ error: `Máximo de ${MAX_LOTE} CNPJs por requisição.` }, 400)

    const results: any[] = []
    for (const cnpj of cnpjs) {
      results.push(await consultar(cnpj))
      await sleep(180) // intervalo entre CNPJs da fonte principal
    }

    return json({ results })
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Erro inesperado' }, 500)
  }
})
