import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase as typedSupabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { waha } from '@/services/ryzeService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Upload, FileText, Send, Eye, Pencil, Trash2, RefreshCw, Plus, Loader2, AlertTriangle } from 'lucide-react';

const supabase = typedSupabase as any;

type Boleto = {
  id: string; user_id: string; client_id: string | null; arquivo_path: string; arquivo_nome: string; arquivo_hash: string; tentativas?: number;
  nome_extraido: string | null; cpf_cnpj_extraido: string | null; valor: number | null; vencimento: string | null;
  nosso_numero: string | null; linha_digitavel: string | null; codigo_barras: string | null; numero_documento: string | null;
  data_emissao: string | null; banco: string | null; whatsapp: string | null; mensagem: string | null; match_info: string | null;
  status: string; api_message_id: string | null; api_resposta: string | null; enviado_em: string | null; erro: string | null; created_at: string; updated_at?: string | null;
};
type Cliente = { id: string; nome: string; razao_social: string | null; contato_nome: string | null; cpf_cnpj: string | null; whatsapp: string | null; email: string | null; observacoes: string | null };
type Template = { id: string; nome: string; mensagem: string; ativo: boolean };
type Log = { id: string; boleto_id: string; status: string; whatsapp: string | null; resposta: string | null; created_at: string };

const DEFAULT_TEMPLATE = `Olá, {nome}! Tudo bem?

Estamos encaminhando seu boleto referente à cobrança deste mês.

💰 Valor: {valor}
📅 Vencimento: {vencimento}

O boleto segue em anexo.

Qualquer dúvida, estamos à disposição.

Future Soluções`;

const STATUS: Record<string, { label: string; cls: string }> = {
  importado: { label: 'Importado', cls: 'bg-muted text-muted-foreground' },
  processando: { label: 'Processando', cls: 'bg-blue-100 text-blue-800' },
  processado: { label: 'Processado', cls: 'bg-blue-100 text-blue-800' },
  aguardando_revisao: { label: 'Em revisão', cls: 'bg-amber-100 text-amber-800' },
  pronto_envio: { label: 'Pronto', cls: 'bg-green-100 text-green-800' },
  enviando: { label: 'Enviando', cls: 'bg-blue-100 text-blue-800' },
  enviado: { label: 'Enviado', cls: 'bg-green-600 text-white' },
  erro: { label: 'Erro', cls: 'bg-red-100 text-red-800' },
  cancelado: { label: 'Cancelado', cls: 'bg-muted text-muted-foreground' },
};

const brl = (v: number | null) => v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dateBR = (d: string | null) => d ? d.split('-').reverse().join('/') : '—';
const dtBR = (d: string | null) => d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const digits = (s: string | null | undefined) => (s || '').replace(/\D/g, '');
const fmtDoc = (s: string | null) => {
  const d = digits(s);
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  return s || '—';
};
const fmtPhone = (s: string | null) => {
  let d = digits(s); if (!d) return '—';
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  return d.length === 11 ? d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3') : d.length === 10 ? d.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3') : d;
};
const waNumber = (s: string | null) => { const d = digits(s); if (d.length < 10) return null; return d.startsWith('55') && d.length >= 12 ? d : '55' + d; };

// Teto diário de disparo (anti-banimento), configurável na aba Configurações.
const DAILY_CAP_KEY = 'boletos_teto_diario';
const DAILY_CAP_DEFAULT = 200;
// Boleto preso em "enviando" há mais que isso é considerado interrompido.
const ENVIANDO_STUCK_MS = 15 * 60 * 1000;
// Não há campo de opt-out/descadastro no cadastro de clientes; como trava
// mínima, observações com estes termos bloqueiam o envio para o cliente.
const OPT_OUT_RE = /n[aã]o\s+(enviar|mandar)|descadastr|opt[\s-]?out|remover\s+da\s+lista/i;
const clienteOptOut = (c?: Cliente | null) => !!c?.observacoes && OPT_OUT_RE.test(c.observacoes);
// Documento do PDF diverge do documento do cliente selecionado?
const docDivergente = (b: Boleto, c?: Cliente | null) => {
  const pdf = digits(b.cpf_cnpj_extraido); const cli = digits(c?.cpf_cnpj);
  return !!pdf && !!cli && pdf !== cli;
};
// Chaves de duplicidade de um boleto dentro do lote (arquivo idêntico OU
// mesmo cliente/valor/vencimento/nosso número).
const chavesBoleto = (b: Boleto) => [
  ...(b.arquivo_hash ? [`hash:${b.arquivo_hash}`] : []),
  ...((b.client_id || digits(b.cpf_cnpj_extraido)) && b.valor != null && b.vencimento
    ? [`doc:${b.client_id || digits(b.cpf_cnpj_extraido)}|${b.valor}|${b.vencimento}|${b.nosso_numero || ''}`]
    : []),
];

async function sha256(file: File) {
  const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function renderMensagem(tpl: string, b: Boleto, c?: Cliente | null) {
  const nome = c?.contato_nome || c?.nome || b.nome_extraido || '';
  const vars: Record<string, string> = {
    nome, razao_social: c?.razao_social || b.nome_extraido || nome, cpf_cnpj: fmtDoc(c?.cpf_cnpj || b.cpf_cnpj_extraido),
    valor: brl(b.valor), vencimento: dateBR(b.vencimento), numero_documento: b.numero_documento || '', nosso_numero: b.nosso_numero || '',
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

const FILTROS = [
  { key: 'todos', label: 'Todos' }, { key: 'pronto_envio', label: 'Prontos' }, { key: 'aguardando_revisao', label: 'Em revisão' },
  { key: 'sem_cliente', label: 'Sem cliente' }, { key: 'sem_whatsapp', label: 'Sem WhatsApp' }, { key: 'erro', label: 'Erro' }, { key: 'enviado', label: 'Já enviados' },
];

export default function BoletosWhatsApp({ initialTab = 'conferencia' }: { initialTab?: string }) {
  const { user } = useAuth();
  const [boletos, setBoletos] = useState<Boleto[]>([]);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [logs, setLogs] = useState<Log[]>([]);
  const [instances, setInstances] = useState<{ id: string; name: string; status: string; phone: string | null }[]>([]);
  const [instanceId, setInstanceId] = useState<string>(() => localStorage.getItem('boletos_instance') || '');
  const [templateId, setTemplateId] = useState<string>('');
  const [filtro, setFiltro] = useState('todos');
  const [busca, setBusca] = useState('');
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [review, setReview] = useState<Boleto | null>(null);
  const [preview, setPreview] = useState<Boleto | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [confirmSend, setConfirmSend] = useState<Boleto[] | null>(null);
  const [sending, setSending] = useState<{ total: number; ok: number; err: number; done: number } | null>(null);
  const [preparandoReenvioTodos, setPreparandoReenvioTodos] = useState(false);
  const [clienteEdit, setClienteEdit] = useState<Partial<Cliente> | null>(null);
  const [tplEdit, setTplEdit] = useState<Partial<Template> | null>(null);
  const [dailyCap, setDailyCap] = useState<number>(() => {
    const v = Number(localStorage.getItem(DAILY_CAP_KEY));
    return Number.isFinite(v) && v > 0 ? v : DAILY_CAP_DEFAULT;
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);
  const sendingRef = useRef(false); // um único loop de envio por vez nesta aba
  const recoveredRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!user) return;
    const [b, c, t, l, i] = await Promise.all([
      supabase.from('boleto_envios').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(2000),
      supabase.from('boleto_clientes').select('*').eq('user_id', user.id).order('nome'),
      supabase.from('boleto_mensagem_templates').select('*').order('created_at'),
      supabase.from('boleto_envio_logs').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(1000),
      supabase.from('whatsapp_instances').select('id,name,status,phone').order('created_at'),
    ]);
    const lista: Boleto[] = b.data || [];
    // Recuperação: boleto preso em "enviando" (aba fechada, queda de conexão)
    // volta para revisão com aviso — nunca é reenviado automaticamente, pois
    // não sabemos se a mensagem chegou ao cliente.
    const presos = lista.filter((x) => x.status === 'enviando' && !recoveredRef.current.has(x.id)
      && Date.now() - new Date(x.updated_at || x.created_at).getTime() > ENVIANDO_STUCK_MS);
    if (presos.length) {
      presos.forEach((x) => recoveredRef.current.add(x.id));
      await Promise.all(presos.map((x) => supabase.from('boleto_envios')
        .update({ status: 'aguardando_revisao', match_info: 'Envio interrompido (preso em "enviando"). Confira se o cliente recebeu antes de reenviar.' })
        .eq('id', x.id).eq('status', 'enviando')));
      presos.forEach((x) => { x.status = 'aguardando_revisao'; x.match_info = 'Envio interrompido (preso em "enviando"). Confira se o cliente recebeu antes de reenviar.'; });
      toast.warning(`${presos.length} boleto(s) estavam presos em "enviando" e voltaram para revisão. Confira se o cliente já recebeu antes de reenviar.`);
    }
    setBoletos(lista); setClientes(c.data || []); setLogs(l.data || []); setInstances(i.data || []);
    let tpls: Template[] = t.data || [];
    if (!tpls.length) {
      const { data } = await supabase.from('boleto_mensagem_templates').insert({ nome: 'Padrão', mensagem: DEFAULT_TEMPLATE }).select();
      tpls = data || [];
    }
    setTemplates(tpls);
    setTemplateId((cur) => cur || tpls.find((x) => x.ativo)?.id || tpls[0]?.id || '');
  }, [user]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (instanceId) localStorage.setItem('boletos_instance', instanceId); }, [instanceId]);

  const clienteById = useMemo(() => Object.fromEntries(clientes.map((c) => [c.id, c])), [clientes]);
  const template = templates.find((t) => t.id === templateId)?.mensagem || DEFAULT_TEMPLATE;

  const stats = useMemo(() => ({
    total: boletos.length,
    prontos: boletos.filter((b) => b.status === 'pronto_envio').length,
    revisao: boletos.filter((b) => b.status === 'aguardando_revisao').length,
    enviados: boletos.filter((b) => b.status === 'enviado').length,
    erros: boletos.filter((b) => b.status === 'erro').length,
    identificados: boletos.filter((b) => b.client_id).length,
  }), [boletos]);

  const filtrados = useMemo(() => boletos.filter((b) => {
    if (filtro === 'sem_cliente' && b.client_id) return false;
    if (filtro === 'sem_whatsapp' && (!b.client_id || b.whatsapp)) return false;
    if (['pronto_envio', 'aguardando_revisao', 'erro', 'enviado'].includes(filtro) && b.status !== filtro) return false;
    if (busca) {
      const q = busca.toLowerCase();
      const c = b.client_id ? clienteById[b.client_id] : null;
      if (![b.arquivo_nome, b.nome_extraido, c?.nome, b.cpf_cnpj_extraido].some((x) => x?.toLowerCase().includes(q))) return false;
    }
    return true;
  }), [boletos, filtro, busca, clienteById]);

  // ---------- Upload ----------
  const processar = async (id: string) => {
    const { data, error } = await supabase.functions.invoke('boletos-extrair', { body: { boleto_id: id } });
    if (error) throw new Error(error.message || 'Falha ao processar o boleto');
    if (data?.error || data?.ok === false) throw new Error(String(data.error || 'A leitura do boleto não foi concluída'));
    return data;
  };

  const onFiles = async (files: FileList | null) => {
    if (!files || !user) return;
    const pdfs = Array.from(files).filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
    if (!pdfs.length) return toast.error('Selecione arquivos PDF');
    setUploading({ done: 0, total: pdfs.length });
    const novos: string[] = []; let dup = 0;
    const hashesNaSelecao = new Set<string>(); // o state `boletos` não atualiza durante o loop
    for (const f of pdfs) {
      try {
        if (f.size > 20 * 1024 * 1024) { toast.error(`${f.name}: arquivo maior que 20MB`); continue; }
        const hash = await sha256(f);
        if (hashesNaSelecao.has(hash)) {
          dup++;
          toast.warning(`${f.name}: arquivo repetido nesta seleção — importado uma única vez.`);
          continue;
        }
        hashesNaSelecao.add(hash);
        const existente = boletos.find((b) => b.arquivo_hash === hash && b.status !== 'cancelado');
        if (existente) {
          dup++;
          const msg = existente.status === 'enviado'
            ? `${f.name}: este boleto já foi enviado em ${dtBR(existente.enviado_em)}. Importado novamente apenas se confirmado.`
            : `${f.name}: este boleto já foi importado.`;
          if (!window.confirm(`⚠️ ${msg}\n\nDeseja importar mesmo assim?`)) continue;
        }
        const path = `${user.id}/${Date.now()}-${crypto.randomUUID()}.pdf`;
        const up = await supabase.storage.from('boletos').upload(path, f, { contentType: 'application/pdf' });
        if (up.error) throw up.error;
        const { data, error } = await supabase.from('boleto_envios').insert({ arquivo_path: path, arquivo_nome: f.name, arquivo_hash: hash, status: 'importado' }).select('id').single();
        if (error) throw error;
        novos.push(data.id);
      } catch (e: any) {
        toast.error(`${f.name}: ${e.message || 'falha no envio'}`);
      } finally {
        setUploading((u) => u && { ...u, done: u.done + 1 });
      }
    }
    setUploading(null);
    if (fileRef.current) fileRef.current.value = '';
    await load();
    if (novos.length) {
      toast.info(`Lendo ${novos.length} boleto(s)...`);
      // 3 por vez para não sobrecarregar a leitura
      let falhasLeitura = 0;
      for (let i = 0; i < novos.length; i += 3) {
        const resultados = await Promise.allSettled(novos.slice(i, i + 3).map(processar));
        falhasLeitura += resultados.filter((resultado) => resultado.status === 'rejected').length;
        await load();
      }
      if (falhasLeitura) toast.warning(`Leitura concluída com ${falhasLeitura} falha(s). Confira os boletos marcados com erro e tente novamente.`);
      else toast.success('Leitura concluída. Confira os boletos antes de enviar.');
    } else if (dup) toast.warning('Nenhum boleto novo importado.');
  };

  // ---------- PDF ----------
  const openPdf = async (b: Boleto) => {
    setPdfUrl(null);
    const { data } = await supabase.storage.from('boletos').createSignedUrl(b.arquivo_path, 600);
    setPdfUrl(data?.signedUrl || null);
  };

  // ---------- Envio ----------
  const pedirEnvio = async (lista: Boleto[]) => {
    if (!instanceId) return toast.error('Escolha o WhatsApp de envio na aba Instâncias WAHA');
    const instancia = instances.find((i) => i.id === instanceId);
    if (!instancia) return toast.error('A instância selecionada não foi encontrada. Atualize a página e escolha novamente.');
    try {
      const statusAtual = await waha.status(instanceId);
      setInstances((current) => current.map((item) => item.id === instanceId
        ? { ...item, status: statusAtual?.status || item.status, phone: statusAtual?.phone || item.phone }
        : item));
      if (statusAtual?.status !== 'connected') {
        return toast.error('O WhatsApp não está conectado à WAHA. Acesse WhatsApp → Instâncias WAHA e conecte pelo QR Code.');
      }
    } catch (error: any) {
      return toast.error(`Não foi possível validar a conexão WAHA: ${error?.message || 'erro de conexão'}`);
    }
    const prontosComNumero = lista.filter((b) => b.status === 'pronto_envio' && waNumber(b.whatsapp));
    const bloqueados = prontosComNumero.filter((b) => {
      const c = b.client_id ? clienteById[b.client_id] : null;
      return docDivergente(b, c) || clienteOptOut(c);
    });
    if (bloqueados.length) toast.warning(`${bloqueados.length} boleto(s) foram retirados do lote por documento divergente ou descadastro do cliente. Confira na revisão.`);
    const validos = prontosComNumero.filter((b) => !bloqueados.includes(b));
    if (!validos.length) return toast.error('Nenhum boleto pronto para envio com número de WhatsApp válido');
    setConfirmSend(validos);
  };

  const jaEnviado = (b: Boleto) => boletos.find((o) => o.id !== b.id && o.status === 'enviado' && (
    o.arquivo_hash === b.arquivo_hash ||
    (o.client_id && o.client_id === b.client_id && o.valor === b.valor && o.vencimento === b.vencimento && (o.nosso_numero || '') === (b.nosso_numero || ''))
  ));

  const enviadosHoje = () => {
    const hoje = new Date().toLocaleDateString('sv-SE');
    return boletos.filter((b) => b.status === 'enviado' && b.enviado_em
      && new Date(b.enviado_em).toLocaleDateString('sv-SE') === hoje).length;
  };

  const enviar = async (listaOriginal: Boleto[], forcar = false) => {
    if (sendingRef.current) return toast.warning('Já existe um envio em andamento. Aguarde terminar para iniciar outro.');
    setConfirmSend(null);
    // Teto diário anti-banimento: o excedente continua "pronto" para amanhã.
    const restantesHoje = Math.max(0, dailyCap - enviadosHoje());
    let lista = listaOriginal;
    if (lista.length > restantesHoje) {
      lista = lista.slice(0, restantesHoje);
      toast.warning(`Teto diário de ${dailyCap} envios: ${lista.length} serão enviados agora e ${listaOriginal.length - lista.length} ficam prontos para o próximo dia (ajuste em Configurações).`);
      if (!lista.length) return;
    }
    sendingRef.current = true;
    cancelRef.current = false;
    setSending({ total: lista.length, ok: 0, err: 0, done: 0 });
    const vistosNoLote = new Set<string>(); // duplicidade dentro do próprio lote
    const enviadosNoLote = new Set<string>();
    let duplicadosNoLote = 0;
    try {
    for (const b of lista) {
      if (cancelRef.current) break;
      const chaves = chavesBoleto(b);
      const c = b.client_id ? clienteById[b.client_id] : null;
      if (chaves.some((k) => vistosNoLote.has(k) || enviadosNoLote.has(k))) {
        duplicadosNoLote++;
        await supabase.from('boleto_envios').update({ status: 'aguardando_revisao', match_info: 'Duplicado dentro do lote: boleto igual já processado neste envio.' }).eq('id', b.id);
        setSending((s) => s && { ...s, err: s.err + 1, done: s.done + 1 });
        continue;
      }
      chaves.forEach((k) => vistosNoLote.add(k));
      if (!forcar && docDivergente(b, c)) {
        await supabase.from('boleto_envios').update({ status: 'aguardando_revisao', match_info: `Documento divergente: PDF é de ${fmtDoc(b.cpf_cnpj_extraido)} e o cliente selecionado é ${fmtDoc(c?.cpf_cnpj ?? null)}. Confira antes de enviar.` }).eq('id', b.id);
        setSending((s) => s && { ...s, err: s.err + 1, done: s.done + 1 });
        continue;
      }
      if (clienteOptOut(c)) {
        await supabase.from('boleto_envios').update({ status: 'aguardando_revisao', match_info: 'Cliente pediu para não receber mensagens (descadastro nas observações). Envio bloqueado.' }).eq('id', b.id);
        setSending((s) => s && { ...s, err: s.err + 1, done: s.done + 1 });
        continue;
      }
      const dup = jaEnviado(b);
      if (dup && !forcar) {
        await supabase.from('boleto_envios').update({ status: 'aguardando_revisao', match_info: `Possível duplicidade: boleto igual enviado em ${dtBR(dup.enviado_em)}` }).eq('id', b.id);
        setSending((s) => s && { ...s, err: s.err + 1, done: s.done + 1 });
        continue;
      }
      const msg = renderMensagem(template, b, c);
      const numero = waNumber(b.whatsapp)!;
      // trava: só envia se ainda estiver pronto (evita duplo envio em abas diferentes)
      const { data: lock } = await supabase.from('boleto_envios').update({ status: 'enviando', mensagem: msg, tentativas: (b.tentativas || 0) + 1 }).eq('id', b.id).eq('status', 'pronto_envio').select('id');
      if (!lock?.length) { setSending((s) => s && { ...s, done: s.done + 1 }); continue; }
      try {
        const { data: signed, error: se } = await supabase.storage.from('boletos').createSignedUrl(b.arquivo_path, 15 * 60);
        if (se || !signed) throw new Error('Não foi possível gerar o link do PDF');
        const r: any = await waha.sendMedia(instanceId, numero, signed.signedUrl, 'document', msg, 'application/pdf', b.arquivo_nome || 'boleto.pdf');
        const apiId = r?.wa_message_id || r?.messageId || r?.id?._serialized || r?.id || r?.data?.messageId || r?.data?.id || null;
        chaves.forEach((k) => enviadosNoLote.add(k));
        const { error: updErr } = await supabase.from('boleto_envios').update({ status: 'enviado', enviado_em: new Date().toISOString(), api_message_id: apiId, api_resposta: 'Mensagem enviada com sucesso', erro: null }).eq('id', b.id);
        if (updErr) toast.warning(`${b.arquivo_nome}: mensagem enviada, mas falhou ao registrar no sistema (${updErr.message}). Não reenvie sem conferir.`);
        const { error: logErr } = await supabase.from('boleto_envio_logs').insert({ boleto_id: b.id, status: 'enviado', whatsapp: numero, resposta: 'Mensagem enviada com sucesso' });
        if (logErr) console.error('[boletos] falha ao gravar log de envio', logErr);
        setSending((s) => s && { ...s, ok: s.ok + 1, done: s.done + 1 });
      } catch (e: any) {
        const m = e?.message || 'Falha no envio';
        const { error: updErr } = await supabase.from('boleto_envios').update({ status: 'erro', erro: m, api_resposta: m }).eq('id', b.id);
        if (updErr) toast.warning(`${b.arquivo_nome}: envio falhou e também não foi possível registrar o erro (${updErr.message}).`);
        const { error: logErr } = await supabase.from('boleto_envio_logs').insert({ boleto_id: b.id, status: 'erro', whatsapp: numero, resposta: m });
        if (logErr) console.error('[boletos] falha ao gravar log de erro', logErr);
        setSending((s) => s && { ...s, err: s.err + 1, done: s.done + 1 });
      }
      // intervalo entre envios para evitar bloqueio
      await new Promise((r) => setTimeout(r, 4000 + Math.random() * 3000));
    }
    } finally {
      sendingRef.current = false;
    }
    if (duplicadosNoLote) toast.warning(`${duplicadosNoLote} boleto(s) duplicado(s) no lote foram separados para revisão e não foram enviados de novo.`);
    await load();
    setSending(null);
  };

  const reenviar = async (b: Boleto) => {
    if (sendingRef.current) return toast.warning('Já existe um envio em andamento. Aguarde terminar.');
    // Valida destinatário e instância ANTES de marcar como pronto: boleto já
    // enviado nunca entra no lote comum sem esta ação explícita de reenvio.
    const numero = waNumber(b.whatsapp || (b.client_id ? clienteById[b.client_id]?.whatsapp : null));
    if (!numero) return toast.error('Este boleto está sem WhatsApp válido. Corrija na revisão antes de reenviar.');
    if (!instanceId) return toast.error('Escolha o WhatsApp de envio na aba Configurações');
    try {
      const statusAtual = await waha.status(instanceId);
      if (statusAtual?.status !== 'connected') return toast.error('O WhatsApp não está conectado à WAHA. Conecte pelo QR Code antes de reenviar.');
    } catch (error: any) {
      return toast.error(`Não foi possível validar a conexão WAHA: ${error?.message || 'erro de conexão'}`);
    }
    if (!window.confirm(`⚠️ Este boleto já foi enviado em ${dtBR(b.enviado_em)} para ${fmtPhone(numero)}.\n\nDeseja realmente reenviar?`)) return;
    const { data, error } = await supabase.from('boleto_envios').update({ status: 'pronto_envio', whatsapp: numero })
      .eq('id', b.id).eq('status', 'enviado').select('id');
    if (error) return toast.error('Não foi possível preparar o reenvio: ' + error.message);
    if (!data?.length) return toast.error('Este boleto não está mais como enviado. Atualize a página e confira o status.');
    await load();
    await enviar([{ ...b, status: 'pronto_envio', whatsapp: numero }], true);
  };

  const reenviarErro = async (b: Boleto) => {
    if (sending) return;
    const numero = waNumber(b.whatsapp || (b.client_id ? clienteById[b.client_id]?.whatsapp : null));
    if (!numero) {
      setReview({ ...b });
      await openPdf(b);
      return toast.error('Este boleto está sem WhatsApp. Informe o número na revisão e salve antes de reenviar.');
    }
    if (!instanceId) return toast.error('Escolha o WhatsApp de envio na aba Configurações');
    if (!window.confirm(`Reenviar o boleto "${b.arquivo_nome}" para ${fmtPhone(numero)}?`)) return;
    const { error } = await supabase.from('boleto_envios').update({
      status: 'pronto_envio', whatsapp: numero, erro: null, api_resposta: null,
    }).eq('id', b.id).eq('status', 'erro');
    if (error) return toast.error('Não foi possível preparar o reenvio: ' + error.message);
    await load();
    await enviar([{ ...b, status: 'pronto_envio', whatsapp: numero, erro: null }]);
  };

  const reenviarTodosErros = async () => {
    if (sending || preparandoReenvioTodos) return;
    const erros = boletos.filter((b) => b.status === 'erro');
    if (!erros.length) return toast.info('Não há boletos com erro para reenviar.');

    const preparados = erros.map((b) => ({
      boleto: b,
      numero: waNumber(b.whatsapp || (b.client_id ? clienteById[b.client_id]?.whatsapp : null)),
    }));
    const validos = preparados.filter((item) => item.numero);
    const semNumero = preparados.length - validos.length;
    if (!validos.length) return toast.error('Nenhum boleto com erro possui WhatsApp válido. Corrija os números antes de reenviar.');
    if (!instanceId) return toast.error('Escolha o WhatsApp de envio na aba Configurações.');
    const instancia = instances.find((i) => i.id === instanceId);
    if (!instancia) return toast.error('A instância selecionada não foi encontrada. Atualize a página e escolha novamente.');

    setPreparandoReenvioTodos(true);
    try {
      const statusAtual = await waha.status(instanceId);
      if (statusAtual?.status !== 'connected') {
        toast.error('O WhatsApp não está conectado à WAHA. Conecte pelo QR Code antes de reenviar.');
        return;
      }
      const avisoSemNumero = semNumero ? `\n\n${semNumero} boleto(s) sem WhatsApp serão ignorados.` : '';
      const amostra = validos.slice(0, 10).map((item) => {
        const c = item.boleto.client_id ? clienteById[item.boleto.client_id] : null;
        return `• ${c?.nome || item.boleto.nome_extraido || item.boleto.arquivo_nome} — ${fmtPhone(item.numero)}`;
      }).join('\n');
      const resto = validos.length > 10 ? `\n• … e mais ${validos.length - 10} boleto(s)` : '';
      if (!window.confirm(`Confirma o reenvio de TODOS os ${validos.length} boletos com erro?\n\nDestinatários${validos.length > 10 ? ' (primeiros 10)' : ''}:\n${amostra}${resto}\n\nTeto diário: ${dailyCap} envios (já enviados hoje: ${enviadosHoje()}). Os PDFs serão enviados um por vez, com intervalo de alguns segundos.${avisoSemNumero}\n\nDeseja continuar?`)) return;

      const fila: Boleto[] = [];
      for (const item of validos) {
        const { data, error } = await supabase.from('boleto_envios').update({
          status: 'pronto_envio', whatsapp: item.numero, erro: null, api_resposta: null,
        }).eq('id', item.boleto.id).eq('status', 'erro').select('id');
        if (error) {
          toast.error(`${item.boleto.arquivo_nome}: não foi possível preparar o reenvio: ${error.message}`);
          continue;
        }
        if (data?.length) fila.push({ ...item.boleto, status: 'pronto_envio', whatsapp: item.numero, erro: null, api_resposta: null });
      }
      if (!fila.length) {
        await load();
        return toast.error('Nenhum boleto pôde ser preparado para reenvio.');
      }
      if (semNumero) toast.warning(`${semNumero} boleto(s) foram ignorados por estarem sem WhatsApp válido.`);
      await load();
      toast.info(`Iniciando reenvio de ${fila.length} boleto(s)...`);
      await enviar(fila);
    } catch (error: any) {
      toast.error(`Falha ao preparar o reenvio em lote: ${error?.message || 'erro inesperado'}`);
    } finally {
      setPreparandoReenvioTodos(false);
    }
  };

  const excluir = async (b: Boleto) => {
    if (b.status === 'enviado') return toast.error('Boletos enviados ficam no histórico e não podem ser excluídos');
    if (!window.confirm(`Excluir ${b.arquivo_nome}?`)) return;
    await supabase.storage.from('boletos').remove([b.arquivo_path]);
    await supabase.from('boleto_envios').delete().eq('id', b.id);
    load();
  };

  const [expDe, setExpDe] = useState('');
  const [expAte, setExpAte] = useState('');

  const limparHistorico = async () => {
    const pendentes = boletos.filter((b) => b.status !== 'enviado');
    if (!pendentes.length) { toast.info('Não há boletos pendentes para limpar. Os enviados são mantidos.'); return; }
    if (!window.confirm(`Apagar os ${pendentes.length} boletos NÃO enviados (e seus PDFs)?\n\nOs boletos já enviados, seus arquivos e o histórico de envios serão mantidos. Esta ação não pode ser desfeita.`)) return;
    const ids = pendentes.map((b) => b.id);
    const paths = pendentes.map((b) => b.arquivo_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 100) await supabase.storage.from('boletos').remove(paths.slice(i, i + 100));
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      await supabase.from('boleto_envio_logs').delete().in('boleto_id', chunk);
      const { error } = await supabase.from('boleto_envios').delete().in('id', chunk);
      if (error) { toast.error('Erro ao limpar: ' + error.message); break; }
    }
    toast.success('Boletos pendentes apagados. Enviados mantidos.');
    load();
  };

  const exportarEnviadosPDF = async () => {
    const lista = boletos.filter((b) => b.status === 'enviado' && b.enviado_em).filter((b) => {
      const d = new Date(b.enviado_em!).toLocaleDateString('sv-SE');
      return (!expDe || d >= expDe) && (!expAte || d <= expAte);
    }).sort((a, b) => a.enviado_em!.localeCompare(b.enviado_em!));
    if (!lista.length) return toast.error('Nenhum boleto enviado no período');
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const pdf = new jsPDF('l', 'mm', 'a4');
    const W = pdf.internal.pageSize.getWidth();
    const H = pdf.internal.pageSize.getHeight();
    const now = new Date();
    pdf.setFillColor(107, 33, 168); pdf.rect(0, 0, W, 28, 'F');
    pdf.setTextColor(255, 255, 255); pdf.setFontSize(18); pdf.setFont('helvetica', 'bold');
    pdf.text('Relatório de Boletos Enviados', 14, 13);
    pdf.setFontSize(10); pdf.setFont('helvetica', 'normal');
    const periodo = `Período: ${expDe ? dateBR(expDe) : 'início'} a ${expAte ? dateBR(expAte) : 'hoje'}`;
    pdf.text(`Future Soluções  •  ${periodo}`, 14, 21);
    pdf.text(`Gerado em ${now.toLocaleString('pt-BR')}`, W - 14, 21, { align: 'right' });
    const total = lista.reduce((s, b) => s + (b.valor || 0), 0);
    const clientesUnicos = new Set(lista.map((b) => b.client_id || b.nome_extraido)).size;
    const cards = [['Boletos enviados', String(lista.length)], ['Clientes', String(clientesUnicos)], ['Valor total', brl(total)]];
    const cw = (W - 28 - 16) / 3;
    cards.forEach(([l, v], i) => {
      const x = 14 + i * (cw + 8);
      pdf.setFillColor(245, 240, 252); pdf.roundedRect(x, 34, cw, 18, 2, 2, 'F');
      pdf.setTextColor(107, 33, 168); pdf.setFontSize(9); pdf.text(l, x + 5, 41);
      pdf.setTextColor(30, 30, 30); pdf.setFontSize(13); pdf.setFont('helvetica', 'bold'); pdf.text(v, x + 5, 48); pdf.setFont('helvetica', 'normal');
    });
    autoTable(pdf, {
      startY: 58,
      head: [['Enviado em', 'Cliente', 'CPF/CNPJ', 'WhatsApp', 'Nº Doc.', 'Vencimento', 'Valor']],
      body: lista.map((b) => {
        const c = b.client_id ? clientes.find((x) => x.id === b.client_id) : null;
        return [dtBR(b.enviado_em), c?.nome || b.nome_extraido || '—', fmtDoc(c?.cpf_cnpj || b.cpf_cnpj_extraido), fmtPhone(b.whatsapp), b.numero_documento || b.nosso_numero || '—', dateBR(b.vencimento), brl(b.valor)];
      }),
      foot: [['', '', '', '', '', 'TOTAL', brl(total)]],
      theme: 'striped',
      headStyles: { fillColor: [107, 33, 168], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [34, 197, 94], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 245, 252] },
      styles: { fontSize: 9, cellPadding: 2.5 },
      columnStyles: { 6: { halign: 'right' } },
      margin: { left: 14, right: 14 },
    });
    const pages = pdf.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      pdf.setPage(i); pdf.setFontSize(8); pdf.setTextColor(140);
      pdf.text(`Future Soluções © ${now.getFullYear()}`, 14, H - 8);
      pdf.text(`Página ${i}/${pages}`, W - 14, H - 8, { align: 'right' });
    }
    pdf.save(`boletos-enviados-${now.toLocaleDateString('sv-SE')}.pdf`);
  };

  // ---------- Revisão ----------
  const salvarRevisao = async () => {
    if (!review) return;
    const clienteSel = review.client_id ? clienteById[review.client_id] : null;
    // Trava de documento: PDF de uma pessoa não pode ir para o cliente de outra.
    if (docDivergente(review, clienteSel)) {
      const seguir = window.confirm(`⚠️ Documento divergente!\n\nO boleto é de ${fmtDoc(review.cpf_cnpj_extraido)} (${review.nome_extraido || 'pagador lido do PDF'}), mas o cliente selecionado é ${clienteSel?.nome} (${fmtDoc(clienteSel?.cpf_cnpj ?? null)}).\n\nEnviar assim pode mandar dados financeiros para a pessoa errada. Deseja salvar mesmo assim, mantendo o boleto EM REVISÃO (sem liberar para envio)?`);
      if (!seguir) return;
      const { error } = await supabase.from('boleto_envios').update({
        client_id: review.client_id, valor: review.valor, vencimento: review.vencimento, whatsapp: digits(review.whatsapp) || null,
        cpf_cnpj_extraido: review.cpf_cnpj_extraido, nome_extraido: review.nome_extraido,
        status: 'aguardando_revisao', match_info: `Documento divergente: PDF ${fmtDoc(review.cpf_cnpj_extraido)} × cliente ${fmtDoc(clienteSel?.cpf_cnpj ?? null)}. Corrija o cliente ou o documento para liberar.`, erro: null,
      }).eq('id', review.id);
      if (error) return toast.error(error.message);
      toast.warning('Salvo em revisão por divergência de documento. Não será enviado até corrigir.');
      setReview(null); load();
      return;
    }
    const ok = review.client_id && review.valor && review.vencimento && waNumber(review.whatsapp);
    const { error } = await supabase.from('boleto_envios').update({
      client_id: review.client_id, valor: review.valor, vencimento: review.vencimento, whatsapp: digits(review.whatsapp) || null,
      cpf_cnpj_extraido: review.cpf_cnpj_extraido, nome_extraido: review.nome_extraido,
      status: ok ? 'pronto_envio' : 'aguardando_revisao', match_info: ok ? 'Conferido manualmente' : 'Faltam dados: cliente, valor, vencimento ou WhatsApp', erro: null,
    }).eq('id', review.id);
    if (error) return toast.error(error.message);
    toast.success(ok ? 'Boleto pronto para envio' : 'Salvo, ainda com pendências');
    setReview(null); load();
  };

  const salvarCliente = async () => {
    if (!clienteEdit?.nome?.trim()) return toast.error('Informe o nome');
    const docNovo = digits(clienteEdit.cpf_cnpj);
    if (docNovo) {
      const duplicado = clientes.find((c) => c.id !== clienteEdit.id && digits(c.cpf_cnpj) === docNovo);
      if (duplicado && !window.confirm(`⚠️ Já existe um cliente com o documento ${fmtDoc(docNovo)}: ${duplicado.nome}.\n\nDocumento duplicado pode fazer o boleto ir para a pessoa errada. Deseja salvar mesmo assim?`)) return;
    }
    const payload = {
      nome: clienteEdit.nome.trim().slice(0, 200), razao_social: clienteEdit.razao_social?.trim() || null,
      contato_nome: clienteEdit.contato_nome?.trim().slice(0, 160) || null,
      cpf_cnpj: digits(clienteEdit.cpf_cnpj) || null, whatsapp: digits(clienteEdit.whatsapp) || null,
      email: clienteEdit.email?.trim() || null, observacoes: clienteEdit.observacoes?.trim() || null,
    };
    const q = clienteEdit.id ? supabase.from('boleto_clientes').update(payload).eq('id', clienteEdit.id) : supabase.from('boleto_clientes').insert({ ...payload, user_id: user!.id });
    const { error } = await q;
    if (error) return toast.error(error.message);
    toast.success('Cliente salvo');
    setClienteEdit(null); load();
  };

  const salvarTemplate = async () => {
    if (!tplEdit?.nome?.trim() || !tplEdit?.mensagem?.trim()) return toast.error('Preencha nome e mensagem');
    const payload = { nome: tplEdit.nome.trim(), mensagem: tplEdit.mensagem };
    const q = tplEdit.id ? supabase.from('boleto_mensagem_templates').update(payload).eq('id', tplEdit.id) : supabase.from('boleto_mensagem_templates').insert(payload);
    const { error } = await q;
    if (error) return toast.error(error.message);
    setTplEdit(null); load();
  };

  const prontos = boletos.filter((b) => b.status === 'pronto_envio');
  const inst = instances.find((i) => i.id === instanceId);
  const instOnline = inst && ['connected', 'open', 'online', 'conectado'].includes(String(inst.status).toLowerCase());
  const mesRef = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Envio de boletos</h1>
          <p className="text-sm text-muted-foreground">Importe os PDFs, confira os dados e envie os boletos aos clientes.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {stats.erros > 0 && (
            <Button
              onClick={reenviarTodosErros}
              disabled={!!sending || preparandoReenvioTodos}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {preparandoReenvioTodos || sending ? <Loader2 size={16} className="mr-2 animate-spin" /> : <RefreshCw size={16} className="mr-2" />}
              {sending ? `Reenviando ${sending.done}/${sending.total}` : `Reenviar todos os erros (${stats.erros})`}
            </Button>
          )}
          <Button variant="outline" onClick={load}><RefreshCw size={16} className="mr-2" />Atualizar</Button>
          <Button onClick={() => pedirEnvio(prontos)} disabled={!!sending || !prontos.length} className="bg-green-600 hover:bg-green-700 text-white">
            <Send size={16} className="mr-2" />Enviar boletos ({prontos.length})
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[['Boletos importados', stats.total], ['Prontos para envio', stats.prontos], ['Em revisão', stats.revisao], ['Enviados', stats.enviados], ['Erros', stats.erros]].map(([l, v]) => (
          <div key={l as string} className="rounded-xl border bg-card p-4">
            <div className="text-xs text-muted-foreground">{l}</div>
            <div className="text-2xl font-bold mt-1">{v}</div>
          </div>
        ))}
      </div>

      {sending && (
        <div className="rounded-xl border bg-card p-4 space-y-2">
          <div className="flex justify-between text-sm font-medium">
            <span>{sending.done < sending.total ? 'Enviando boletos...' : 'Envio concluído'}</span>
            <span>{Math.round((sending.done / sending.total) * 100)}%</span>
          </div>
          <Progress value={(sending.done / sending.total) * 100} />
          <div className="text-xs text-muted-foreground flex gap-4">
            <span>Enviados: {sending.ok}</span><span>Pendentes: {sending.total - sending.done}</span><span>Erros: {sending.err}</span>
          </div>
          <div className="flex gap-2">
            {sending.done < sending.total
              ? <Button size="sm" variant="outline" onClick={() => { cancelRef.current = true; }}>Parar fila</Button>
              : <Button size="sm" variant="outline" onClick={() => setSending(null)}>Fechar</Button>}
          </div>
        </div>
      )}

      <Tabs key={initialTab} defaultValue={initialTab}>
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="importar">Importar</TabsTrigger>
          <TabsTrigger value="conferencia">Conferência</TabsTrigger>
          <TabsTrigger value="historico">Histórico</TabsTrigger>
          <TabsTrigger value="erros">Erros ({stats.erros})</TabsTrigger>
          <TabsTrigger value="clientes">Clientes</TabsTrigger>
          <TabsTrigger value="modelos">Modelos</TabsTrigger>
          <TabsTrigger value="config">Configurações</TabsTrigger>
        </TabsList>

        <TabsContent value="importar" className="space-y-4">
          <div onClick={() => fileRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
            className="cursor-pointer rounded-xl border-2 border-dashed p-10 text-center hover:bg-muted/40 transition">
            <Upload className="mx-auto mb-3 text-primary" size={36} />
            <div className="font-semibold">Clique ou arraste os PDFs dos boletos</div>
            <div className="text-sm text-muted-foreground">Você pode selecionar vários arquivos de uma vez (até 20MB cada).</div>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => onFiles(e.target.files)} />
          </div>
          {uploading && (
            <div className="rounded-xl border p-4 space-y-2">
              <div className="text-sm">Enviando arquivos {uploading.done}/{uploading.total}</div>
              <Progress value={(uploading.done / uploading.total) * 100} />
            </div>
          )}
          <div className="rounded-xl border bg-card p-4 text-sm">
            <div className="font-semibold capitalize mb-1">Boletos de {mesRef}</div>
            <div className="text-muted-foreground space-y-0.5">
              <div>{stats.total} importados</div><div>{stats.identificados} identificados</div><div>{stats.enviados} enviados</div>
              <div>{stats.revisao} em revisão</div><div>{stats.erros} com erro</div>
            </div>
          </div>
          {!clientes.length && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 flex gap-2">
              <AlertTriangle size={18} /> Cadastre seus clientes na aba Clientes (com CPF/CNPJ e WhatsApp) para os boletos serem identificados automaticamente.
            </div>
          )}
        </TabsContent>

        <TabsContent value="conferencia" className="space-y-3">
          <div className="flex flex-wrap gap-2 items-center">
            {FILTROS.map((f) => (
              <Button key={f.key} size="sm" variant={filtro === f.key ? 'default' : 'outline'} onClick={() => setFiltro(f.key)}>{f.label}</Button>
            ))}
            <Input placeholder="Buscar..." value={busca} onChange={(e) => setBusca(e.target.value)} className="max-w-xs ml-auto" />
          </div>
          <div className="flex flex-wrap gap-2 items-end">
            {filtro === 'todos' && (
              <Button size="sm" variant="destructive" onClick={limparHistorico} disabled={!boletos.length}><Trash2 size={14} className="mr-1" />Limpar histórico</Button>
            )}
            {filtro === 'enviado' && (<>
              <div><Label className="text-xs">Enviado de</Label><Input type="date" value={expDe} onChange={(e) => setExpDe(e.target.value)} className="h-9" /></div>
              <div><Label className="text-xs">até</Label><Input type="date" value={expAte} onChange={(e) => setExpAte(e.target.value)} className="h-9" /></div>
              <Button size="sm" onClick={exportarEnviadosPDF}><FileText size={14} className="mr-1" />Exportar PDF</Button>
            </>)}
          </div>
          <div className="rounded-xl border bg-card overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Arquivo</TableHead><TableHead>Cliente</TableHead><TableHead>CPF/CNPJ</TableHead>
                  <TableHead className="text-right">Valor</TableHead><TableHead>Vencimento</TableHead><TableHead>WhatsApp</TableHead>
                  <TableHead>Status</TableHead><TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtrados.length === 0 && <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">Nenhum boleto</TableCell></TableRow>}
                {filtrados.map((b) => {
                  const c = b.client_id ? clienteById[b.client_id] : null;
                  const st = STATUS[b.status] || STATUS.importado;
                  return (
                    <TableRow key={b.id}>
                      <TableCell className="max-w-[200px]">
                        <div className="flex items-center gap-1.5 truncate"><FileText size={14} className="shrink-0" /><span className="truncate">{b.arquivo_nome}</span></div>
                        {(b.match_info || b.erro) && <div className="text-[11px] text-muted-foreground truncate" title={b.erro || b.match_info || ''}>{b.erro || b.match_info}</div>}
                      </TableCell>
                      <TableCell>{c?.nome || <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell className="whitespace-nowrap">{fmtDoc(c?.cpf_cnpj || b.cpf_cnpj_extraido)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">{brl(b.valor)}</TableCell>
                      <TableCell>{dateBR(b.vencimento)}</TableCell>
                      <TableCell className="whitespace-nowrap">{fmtPhone(b.whatsapp)}</TableCell>
                      <TableCell><Badge className={`${st.cls} border-0`}>{b.status === 'processando' && <Loader2 size={12} className="mr-1 animate-spin" />}{st.label}</Badge></TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button size="icon" variant="ghost" title="Ver mensagem" onClick={() => { setPreview(b); openPdf(b); }}><Eye size={16} /></Button>
                        {b.status !== 'enviado' && <Button size="icon" variant="ghost" title="Revisar" onClick={() => { setReview({ ...b }); openPdf(b); }}><Pencil size={16} /></Button>}
                        {['erro', 'importado'].includes(b.status) && <Button size="icon" variant="ghost" title="Ler novamente" onClick={async () => { try { await processar(b.id); toast.success('Leitura concluída.'); } catch (e: any) { toast.error(e?.message || 'Falha ao reler o boleto'); } finally { await load(); } }}><RefreshCw size={16} /></Button>}
                        {b.status === 'pronto_envio' && <Button size="icon" variant="ghost" title="Enviar" onClick={() => pedirEnvio([b])}><Send size={16} /></Button>}
                        {b.status === 'enviado' && <Button size="sm" variant="ghost" onClick={() => reenviar(b)}>Reenviar</Button>}
                        {b.status !== 'enviado' && <Button size="icon" variant="ghost" title="Excluir" onClick={() => excluir(b)}><Trash2 size={16} /></Button>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="erros" className="space-y-3">
          <div className="rounded-xl border bg-card p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="font-semibold">Boletos que não foram enviados</div>
              <p className="text-sm text-muted-foreground">Confira os erros. Você pode reenviar individualmente ou todos os boletos com WhatsApp válido.</p>
            </div>
            <Button onClick={reenviarTodosErros} disabled={!!sending || preparandoReenvioTodos || stats.erros === 0} className="shrink-0 bg-red-600 hover:bg-red-700 text-white">
              {preparandoReenvioTodos || sending ? <Loader2 size={16} className="mr-2 animate-spin" /> : <RefreshCw size={16} className="mr-2" />}
              {sending ? `Reenviando ${sending.done}/${sending.total}` : preparandoReenvioTodos ? 'Preparando reenvio...' : `REENVIAR TODOS OS ${stats.erros} BOLETOS`}
            </Button>
          </div>
          {sending && <div className="rounded-lg border p-3 space-y-2">
            <div className="flex justify-between text-sm"><span>Progresso do reenvio</span><span>{sending.done} de {sending.total}</span></div>
            <Progress value={sending.total ? (sending.done / sending.total) * 100 : 0} />
            <div className="text-xs text-muted-foreground">Enviados: {sending.ok} · Falhas: {sending.err}</div>
          </div>}
          {boletos.filter((b) => b.status === 'erro').length === 0
            ? <div className="text-center text-muted-foreground py-8">Nenhum boleto com erro.</div>
            : <div className="rounded-xl border bg-card overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Arquivo / Cliente</TableHead><TableHead>WhatsApp</TableHead><TableHead>Erro registrado</TableHead>
                  <TableHead className="text-right">Tentativas</TableHead><TableHead className="text-right">Ação</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {boletos.filter((b) => b.status === 'erro').map((b) => {
                    const c = b.client_id ? clienteById[b.client_id] : null;
                    return <TableRow key={b.id}>
                      <TableCell className="min-w-[220px]">
                        <div className="font-medium">{b.arquivo_nome}</div>
                        <div className="text-xs text-muted-foreground">{c?.nome || b.nome_extraido || 'Cliente não identificado'}</div>
                        <div className="text-xs text-muted-foreground">{brl(b.valor)} · Venc. {dateBR(b.vencimento)}</div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{fmtPhone(b.whatsapp || c?.whatsapp || null)}</TableCell>
                      <TableCell className="min-w-[260px] max-w-[440px]">
                        <div className="text-sm text-destructive break-words">{b.erro || b.api_resposta || 'Falha sem detalhe retornado pela API'}</div>
                      </TableCell>
                      <TableCell className="text-right">{b.tentativas || 0}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button size="sm" onClick={() => reenviarErro(b)} disabled={!!sending}>
                          <RefreshCw size={14} className="mr-1" />Reenviar
                        </Button>
                        <Button size="icon" variant="ghost" title="Corrigir dados do boleto" onClick={() => { setReview({ ...b }); openPdf(b); }}>
                          <Pencil size={16} />
                        </Button>
                      </TableCell>
                    </TableRow>;
                  })}
                </TableBody>
              </Table>
            </div>}
        </TabsContent>

        <TabsContent value="historico">
          <div className="space-y-2">
            {logs.length === 0 && <div className="text-center text-muted-foreground py-8">Nenhum envio registrado</div>}
            {logs.map((l) => {
              const b = boletos.find((x) => x.id === l.boleto_id);
              const c = b?.client_id ? clienteById[b.client_id] : null;
              return (
                <div key={l.id} className="rounded-xl border bg-card p-4 text-sm grid md:grid-cols-4 gap-2">
                  <div><div className="font-semibold">{c?.nome || b?.nome_extraido || b?.arquivo_nome || '—'}</div><div className="text-muted-foreground text-xs">{b?.arquivo_nome}</div></div>
                  <div>Valor: {brl(b?.valor ?? null)}<br />Vencimento: {dateBR(b?.vencimento ?? null)}</div>
                  <div>WhatsApp: {fmtPhone(l.whatsapp)}<br />Data: {dtBR(l.created_at)}</div>
                  <div>{l.status === 'enviado' ? <span className="text-green-700 font-medium">✅ Enviado</span> : <span className="text-red-700 font-medium">❌ Falha no envio</span>}<div className="text-xs text-muted-foreground">{l.resposta}</div></div>
                </div>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="clientes" className="space-y-3">
          <Button onClick={() => setClienteEdit({})}><Plus size={16} className="mr-2" />Novo cliente</Button>
          <div className="rounded-xl border bg-card overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Nome</TableHead><TableHead>Razão social</TableHead><TableHead>CPF/CNPJ</TableHead><TableHead>WhatsApp</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {clientes.length === 0 && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8">Nenhum cliente cadastrado</TableCell></TableRow>}
                {clientes.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>{c.nome}</TableCell><TableCell>{c.razao_social || '—'}</TableCell><TableCell>{fmtDoc(c.cpf_cnpj)}</TableCell><TableCell>{fmtPhone(c.whatsapp)}</TableCell>
                    <TableCell className="text-right">
                      <Button size="icon" variant="ghost" onClick={() => setClienteEdit(c)}><Pencil size={16} /></Button>
                      <Button size="icon" variant="ghost" onClick={async () => { if (window.confirm(`Excluir ${c.nome}?`)) { await supabase.from('boleto_clientes').delete().eq('id', c.id); load(); } }}><Trash2 size={16} /></Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="modelos" className="space-y-3">
          <div className="flex gap-2 items-center flex-wrap">
            <Label>Modelo usado no envio:</Label>
            <Select value={templateId} onValueChange={setTemplateId}>
              <SelectTrigger className="w-60"><SelectValue /></SelectTrigger>
              <SelectContent>{templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.nome}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" onClick={() => setTplEdit({ nome: '', mensagem: DEFAULT_TEMPLATE })}><Plus size={16} className="mr-2" />Novo modelo</Button>
          </div>
          <div className="text-xs text-muted-foreground">Variáveis: {'{nome} {razao_social} {cpf_cnpj} {valor} {vencimento} {numero_documento} {nosso_numero}'}</div>
          <div className="grid md:grid-cols-2 gap-3">
            {templates.map((t) => (
              <div key={t.id} className="rounded-xl border bg-card p-4">
                <div className="flex justify-between items-center mb-2">
                  <div className="font-semibold">{t.nome}</div>
                  <div><Button size="icon" variant="ghost" onClick={() => setTplEdit(t)}><Pencil size={16} /></Button>
                    {templates.length > 1 && <Button size="icon" variant="ghost" onClick={async () => { await supabase.from('boleto_mensagem_templates').delete().eq('id', t.id); if (templateId === t.id) setTemplateId(''); load(); }}><Trash2 size={16} /></Button>}</div>
                </div>
                <pre className="whitespace-pre-wrap text-sm font-sans text-muted-foreground">{t.mensagem}</pre>
              </div>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="config" className="space-y-3">
          <div className="rounded-xl border bg-card p-4 space-y-3 max-w-xl">
            <div className="font-semibold">Integração WhatsApp</div>
            <div className="text-sm">Status: {inst ? (instOnline ? '🟢 Conectado' : `🟡 ${inst.status}`) : '🔴 Não configurado'}</div>
            <div className="space-y-1">
              <Label>WhatsApp usado para enviar os boletos</Label>
              <Select value={instanceId} onValueChange={setInstanceId}>
                <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>{instances.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}{i.phone ? ` · ${fmtPhone(i.phone)}` : ''} ({i.status})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">Usa a mesma conexão da Central de WhatsApp. Para conectar um número novo, vá em WhatsApp → Ajustes. Os dados de acesso ficam protegidos no servidor.</p>
            <div className="space-y-1">
              <Label>Teto de envios por dia (anti-banimento)</Label>
              <Input type="number" min={1} max={2000} value={dailyCap} className="max-w-[160px]"
                onChange={(e) => {
                  const v = Math.max(1, Math.min(2000, Number(e.target.value) || DAILY_CAP_DEFAULT));
                  setDailyCap(v); localStorage.setItem(DAILY_CAP_KEY, String(v));
                }} />
              <p className="text-xs text-muted-foreground">Padrão: {DAILY_CAP_DEFAULT}/dia. Ao atingir o teto, os boletos restantes continuam prontos para o próximo dia. Já enviados hoje: {enviadosHoje()}.</p>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Revisão */}
      <Dialog open={!!review} onOpenChange={(o) => !o && setReview(null)}>
        <DialogContent className="max-w-5xl">
          <DialogHeader><DialogTitle>Revisar boleto · {review?.arquivo_nome}</DialogTitle></DialogHeader>
          {review && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className="h-[60vh] rounded border bg-muted">{pdfUrl ? <iframe src={pdfUrl} className="w-full h-full rounded" title="PDF" /> : <div className="p-4 text-sm">Carregando PDF...</div>}</div>
              <div className="space-y-3 text-sm overflow-y-auto max-h-[60vh]">
                <div className="rounded border p-3 bg-muted/40 space-y-0.5">
                  <div className="font-medium">Dados lidos do boleto</div>
                  <div>Pagador: {review.nome_extraido || '—'}</div><div>CPF/CNPJ: {fmtDoc(review.cpf_cnpj_extraido)}</div>
                  <div>Nosso número: {review.nosso_numero || '—'} · Documento: {review.numero_documento || '—'}</div>
                  <div>Banco: {review.banco || '—'} · Emissão: {dateBR(review.data_emissao)}</div>
                  <div className="break-all">Linha digitável: {review.linha_digitavel || '—'}</div>
                  {review.match_info && <div className="text-amber-700">{review.match_info}</div>}
                  {docDivergente(review, review.client_id ? clienteById[review.client_id] : null) && (
                    <div className="rounded border border-red-300 bg-red-50 p-2 text-red-900">
                      ⚠️ Documento divergente: o PDF é de {fmtDoc(review.cpf_cnpj_extraido)} e o cliente selecionado é {fmtDoc(clienteById[review.client_id!]?.cpf_cnpj ?? null)}. O boleto não será liberado para envio até corrigir.
                    </div>
                  )}
                </div>
                <div className="space-y-1">
                  <Label>Cliente</Label>
                  <Select value={review.client_id || ''} onValueChange={(v) => { const c = clienteById[v]; setReview({ ...review, client_id: v, whatsapp: c?.whatsapp || review.whatsapp }); }}>
                    <SelectTrigger><SelectValue placeholder="Selecione o cliente" /></SelectTrigger>
                    <SelectContent>{clientes.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}{c.cpf_cnpj ? ` · ${fmtDoc(c.cpf_cnpj)}` : ''}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1"><Label>Valor (R$)</Label><Input type="number" step="0.01" value={review.valor ?? ''} onChange={(e) => setReview({ ...review, valor: e.target.value ? Number(e.target.value) : null })} /></div>
                  <div className="space-y-1"><Label>Vencimento</Label><Input type="date" value={review.vencimento ?? ''} onChange={(e) => setReview({ ...review, vencimento: e.target.value || null })} /></div>
                </div>
                <div className="space-y-1"><Label>WhatsApp</Label><Input value={review.whatsapp ?? ''} onChange={(e) => setReview({ ...review, whatsapp: e.target.value })} placeholder="(54) 99999-9999" /></div>
              </div>
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setReview(null)}>Cancelar</Button><Button onClick={salvarRevisao}>Salvar</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Visualização */}
      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Mensagem que será enviada</DialogTitle></DialogHeader>
          {preview && (
            <div className="space-y-3 text-sm">
              {preview.status === 'enviado' && <div className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">⚠️ Este boleto já foi enviado em {dtBR(preview.enviado_em)}.</div>}
              <pre className="whitespace-pre-wrap font-sans rounded-lg bg-muted p-3">{preview.mensagem && preview.status === 'enviado' ? preview.mensagem : renderMensagem(template, preview, preview.client_id ? clienteById[preview.client_id] : null)}</pre>
              <div><b>Para:</b> {fmtPhone(preview.whatsapp)}</div>
              <div><b>Arquivo anexado:</b> {pdfUrl ? <a href={pdfUrl} target="_blank" rel="noreferrer" className="text-primary underline">{preview.arquivo_nome}</a> : preview.arquivo_nome}</div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Confirmação */}
      <AlertDialog open={!!confirmSend} onOpenChange={(o) => !o && setConfirmSend(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar envio</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>Você está prestes a enviar:<br /><br />
                <b>{confirmSend?.length} boletos</b><br />
                <b>{new Set(confirmSend?.map((b) => b.client_id)).size} clientes</b><br />
                <b>{confirmSend?.length} mensagens</b><br /><br />
                Destinatários{confirmSend && confirmSend.length > 10 ? ' (primeiros 10)' : ''}:<br />
                {confirmSend?.slice(0, 10).map((b) => {
                  const c = b.client_id ? clienteById[b.client_id] : null;
                  return <span key={b.id}>• {c?.nome || b.nome_extraido || b.arquivo_nome} — {fmtPhone(b.whatsapp)} — {brl(b.valor)}<br /></span>;
                })}
                {confirmSend && confirmSend.length > 10 && <>• … e mais {confirmSend.length - 10} boleto(s)<br /></>}
                <br />
                Teto diário: {dailyCap} envios (já enviados hoje: {enviadosHoje()}).<br />
                Pelo WhatsApp: {inst?.name}. Os envios são feitos um por vez, com intervalo de alguns segundos. Deseja continuar?</div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmSend && enviar(confirmSend)}>Enviar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cliente */}
      <Dialog open={!!clienteEdit} onOpenChange={(o) => !o && setClienteEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{clienteEdit?.id ? 'Editar cliente' : 'Novo cliente'}</DialogTitle></DialogHeader>
          {clienteEdit && (
            <div className="space-y-2">
              {(['nome', 'razao_social', 'contato_nome', 'cpf_cnpj', 'whatsapp', 'email'] as const).map((k) => (
                <div key={k} className="space-y-1">
                  <Label>{{ nome: 'Nome *', razao_social: 'Razão social', contato_nome: 'Nome do contato', cpf_cnpj: 'CPF/CNPJ', whatsapp: 'WhatsApp', email: 'E-mail' }[k]}</Label>
                  <Input value={(clienteEdit[k] as string) || ''} maxLength={200} onChange={(e) => setClienteEdit({ ...clienteEdit, [k]: e.target.value })} />
                </div>
              ))}
              <div className="space-y-1"><Label>Observações</Label><Textarea value={clienteEdit.observacoes || ''} maxLength={1000} onChange={(e) => setClienteEdit({ ...clienteEdit, observacoes: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setClienteEdit(null)}>Cancelar</Button><Button onClick={salvarCliente}>Salvar</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modelo */}
      <Dialog open={!!tplEdit} onOpenChange={(o) => !o && setTplEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Modelo de mensagem</DialogTitle></DialogHeader>
          {tplEdit && (
            <div className="space-y-2">
              <div className="space-y-1"><Label>Nome</Label><Input value={tplEdit.nome || ''} onChange={(e) => setTplEdit({ ...tplEdit, nome: e.target.value })} /></div>
              <div className="space-y-1"><Label>Mensagem</Label><Textarea rows={12} value={tplEdit.mensagem || ''} onChange={(e) => setTplEdit({ ...tplEdit, mensagem: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setTplEdit(null)}>Cancelar</Button><Button onClick={salvarTemplate}>Salvar</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}