import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LogOut, Plus, QrCode, RefreshCcw, Smartphone, Trash2, Unplug, Webhook } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { waha } from '@/services/ryzeService';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';

interface Instance {
  id: string; name: string; status: string; phone: string | null;
  ryze_instance_id: string | null; last_status_at: string | null; owner_id: string | null;
}
// QR só existe em memória durante a vinculação: nunca vem da listagem nem é
// enviado a serviço de terceiro para renderizar (quem tem o QR vincula aparelho).
interface QrSession { instance: Instance; qr: string | null; expired: boolean; }
const MAX_INSTANCES = 5;
const isQrImage = (qr: string | null) => !!qr && qr.startsWith('data:image/');

const statusColor = (s: string) => {
  if (s === 'connected') return 'bg-green-500 hover:bg-green-600';
  if (s === 'qr' || s === 'connecting') return 'bg-yellow-500 hover:bg-yellow-600';
  return 'bg-muted';
};
const statusLabel = (s: string) => ({
  connected: 'Online', disconnected: 'Offline', qr: 'Aguardando QR',
  connecting: 'Conectando', created: 'Criada',
} as Record<string, string>)[s] || s;

const WhatsAppInstancias = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const [instances, setInstances] = useState<Instance[]>([]);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [qrOpen, setQrOpen] = useState<QrSession | null>(null);
  const [unverified, setUnverified] = useState<Set<string>>(new Set());
  const qrPollRef = useRef<number | null>(null);
  const stopQrPoll = () => {
    if (qrPollRef.current !== null) { window.clearInterval(qrPollRef.current); qrPollRef.current = null; }
  };
  useEffect(() => stopQrPoll, []);

  const load = async () => {
    // Colunas explícitas: token e QR são credenciais de pareamento e nunca
    // vão ao navegador na listagem.
    const { data } = await supabase.from('whatsapp_instances')
      .select('id, name, status, phone, ryze_instance_id, last_status_at, owner_id')
      .order('created_at', { ascending: false });
    const list = (data as Instance[]) || [];
    setInstances(list);
    void verifyStatuses(list);
  };

  // Status do banco pode estar velho (ex.: VPS caiu): confirma na WAHA as
  // instâncias próprias que constam ativas e marca as não confirmadas.
  const verifyStatuses = async (list: Instance[]) => {
    const active = list.filter(i => i.owner_id === user?.id && ['connected', 'connecting', 'qr'].includes(i.status));
    if (!active.length) return;
    const results = await Promise.allSettled(active.map(i => waha.status(i.id)));
    const bad = new Set<string>();
    setInstances(prev => prev.map(inst => {
      const idx = active.findIndex(a => a.id === inst.id);
      if (idx < 0) return inst;
      const r = results[idx];
      if (r.status === 'fulfilled' && r.value?.status) return { ...inst, status: r.value.status, phone: r.value.phone || inst.phone };
      bad.add(inst.id);
      return inst;
    }));
    setUnverified(bad);
  };

  const ownCount = instances.filter(i => i.owner_id === user?.id).length;
  const canCreate = ownCount < MAX_INSTANCES;
  // O proxy só aceita o dono nas ações de instância; botão para quem não pode
  // executar só geraria erro.
  const canManage = (inst: Instance) => !!user && inst.owner_id === user.id;

  useEffect(() => {
    waha.syncInstances().catch(() => null).finally(load);
    const ch = supabase.channel('wa-instances')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances' }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, []);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    if (!canCreate) {
      toast({ title: 'Limite atingido', description: `Você já tem ${MAX_INSTANCES} instâncias. Exclua uma para criar outra.`, variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      await waha.createInstance(newName.trim());
      setNewName('');
      toast({ title: 'Instância criada!' });
      await load();
    } catch (e: any) {
      toast({ title: 'Erro ao criar', description: e.message, variant: 'destructive' });
    } finally { setCreating(false); }
  };

  const handleConnect = async (inst: Instance) => {
    setLoading(true);
    try {
      const r = await waha.connect(inst.id);
      await load();
      if (r.already_connected) {
        await waha.registerWebhook(inst.id).catch((e: any) => toast({ title: 'WhatsApp conectado, mas webhook não configurado', description: e.message, variant: 'destructive' }));
        await waha.getChats(inst.id).catch((e: any) => toast({ title: 'Conectado, mas falhou a sincronização das conversas', description: e.message, variant: 'destructive' }));
        await load();
        toast({
          title: 'WhatsApp já está conectado',
          description: `Número vinculado: ${r.phone || 'dispositivo ativo'}`,
        });
        return;
      }
      const qrCode = r.qr || r.raw?.base64 || r.raw?.data?.base64 || r.raw?.code;
      setQrOpen({ instance: inst, qr: qrCode || null, expired: false });

      // Poll status every 3 seconds to auto-detect QR scan & login.
      // Um único polling por vez: para o anterior antes de criar outro,
      // e para ao fechar o diálogo ou sair da tela (sem empilhar intervals).
      stopQrPoll();
      const startedAt = Date.now();
      let qrIssuedAt = Date.now();
      const iv = window.setInterval(async () => {
        if (Date.now() - startedAt > 120000) {
          stopQrPoll();
          // Não deixar "aguardando leitura" sobre QR morto: marca expirado.
          setQrOpen(prev => prev ? { ...prev, expired: true } : prev);
          return;
        }
        // QR do WhatsApp rotaciona em ~20-30s: renova antes de expirar.
        if (Date.now() - qrIssuedAt > 25000) {
          qrIssuedAt = Date.now();
          const fresh = await waha.connect(inst.id).catch(() => null);
          const freshQr = fresh?.qr || fresh?.raw?.base64 || fresh?.raw?.data?.base64 || fresh?.raw?.code;
          if (freshQr) setQrOpen(prev => prev ? { ...prev, qr: freshQr, expired: false } : prev);
        }
        const s = await waha.status(inst.id).catch(() => null);
        const isConnected = s?.status === 'connected' || s?.raw?.connection?.state === 'open' || s?.raw?.connection?.state === 'connected';
        if (isConnected) {
          stopQrPoll();
          setQrOpen(null);
          // Register webhook & sync chats automatically
          await waha.registerWebhook(inst.id).catch((e: any) => toast({ title: 'WhatsApp conectado, mas webhook não configurado', description: e.message, variant: 'destructive' }));
          await waha.getChats(inst.id).catch((e: any) => toast({ title: 'Conectado, mas falhou a sincronização das conversas', description: e.message, variant: 'destructive' }));
          await load();
          toast({
            title: 'WhatsApp Conectado com Sucesso!',
            description: `Número vinculado: ${s?.phone || 'Dispositivo conectado'}`,
          });
        }
      }, 3000);
      qrPollRef.current = iv;
    } catch (e: any) {
      toast({ title: 'Erro ao obter QR Code', description: e.message, variant: 'destructive' });
    } finally { setLoading(false); }
  };

  const handleStatus = async (inst: Instance) => {
    try {
      const s = await waha.status(inst.id);
      load();
      if (s?.status === 'connected') {
        toast({ title: 'Instância Online!', description: `Número: ${s.phone || 'Conectado'}` });
      } else {
        toast({ title: `Status: ${statusLabel(s?.status || inst.status)}` });
      }
    } catch (e: any) {
      toast({ title: 'Erro', description: e.message, variant: 'destructive' });
    }
  };

  const handleWebhook = async (inst: Instance) => {
    try {
      await waha.registerWebhook(inst.id);
      toast({ title: 'Webhook registrado!' });
    } catch (e: any) {
      toast({ title: 'Erro webhook', description: e.message, variant: 'destructive' });
    }
  };

  const handleDisconnect = async (inst: Instance) => {
    // Limitação do serviço atual: "disconnect" só para a sessão na WAHA, não faz
    // logout do aparelho — ao reconectar pode não pedir QR. O texto avisa isso.
    if (!confirm(`Pausar a instância "${inst.name}"? A sessão para na WAHA, mas o número continua vinculado no celular (não é logout): ao reconectar, pode voltar sem pedir QR. Para desvincular de verdade, remova o dispositivo no WhatsApp do celular.`)) return;
    try {
      await waha.disconnect(inst.id);
      toast({ title: 'Instância pausada', description: 'Sessão parada na WAHA. O vínculo no celular continua.' });
      await load();
    } catch (e: any) {
      toast({ title: 'Erro ao desconectar', description: e.message, variant: 'destructive' });
    }
  };

  const handleDelete = async (inst: Instance) => {
    if (!confirm(`Excluir a instância "${inst.name}" apaga TAMBÉM todo o histórico dela: conversas, mensagens e contatos serão apagados do CRM e não dá para desfazer. Deseja excluir mesmo assim?`)) return;
    try {
      await waha.deleteInstance(inst.id);
      toast({ title: 'Instância excluída!' });
      await load();
    } catch (e: any) {
      toast({ title: 'Erro ao excluir', description: e.message || 'Não foi possível excluir a sessão na WAHA.', variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">WhatsApp — Instâncias</h1>
        <p className="text-muted-foreground text-sm">Conecte números usando a WAHA. Suporta múltiplas instâncias.</p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Nova instância</CardTitle></CardHeader>
        <CardContent className="flex gap-2">
          <Input placeholder="Nome (ex: atendimento-01)" value={newName} onChange={e => setNewName(e.target.value)} disabled={!canCreate} />
          <Button onClick={handleCreate} disabled={creating || !canCreate} className="gap-2"><Plus size={16}/>Criar</Button>
          <p className="text-xs text-muted-foreground mt-2">{ownCount} de {MAX_INSTANCES} instâncias suas utilizadas.{!canCreate && ' Limite atingido: exclua uma para criar outra.'}</p>
        </CardContent>
      </Card>

      <div className="grid gap-3">
        {instances.map(inst => (
          <Card key={inst.id}>
            <CardContent className="flex items-center justify-between py-4 gap-3 flex-wrap">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-green-100 flex items-center justify-center">
                  <Smartphone size={20} className="text-green-600" />
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-foreground truncate">{inst.name}</p>
                  <p className="text-xs text-muted-foreground">{inst.phone || 'Sem número vinculado'}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Badge className={statusColor(inst.status)} title={unverified.has(inst.id) ? 'Não foi possível confirmar este status na WAHA agora' : undefined}>
                  {statusLabel(inst.status)}{unverified.has(inst.id) ? ' (não confirmado)' : ''}
                </Badge>
                {canManage(inst) && (<>
                <Button variant="outline" size="sm" onClick={() => handleStatus(inst)} className="gap-1">
                  <RefreshCcw size={14}/>Status
                </Button>
                {inst.status !== 'connected' ? (
                  <Button size="sm" onClick={() => handleConnect(inst)} disabled={loading} className="gap-1">
                    <QrCode size={14}/>Conectar
                  </Button>
                ) : (
                  <>
                    <Button size="sm" variant="outline" onClick={() => handleWebhook(inst)} className="gap-1">
                      <Webhook size={14}/>Webhook
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleDisconnect(inst)} className="gap-1 text-orange-600 hover:text-orange-700 hover:bg-orange-50">
                      <LogOut size={14}/>Pausar
                    </Button>
                  </>
                )}
                <Button size="sm" variant="outline" onClick={() => handleDelete(inst)} className="gap-1 text-red-600 hover:text-red-700 hover:bg-red-50">
                  <Trash2 size={14}/>Excluir
                </Button>
                </>)}
              </div>
            </CardContent>
          </Card>
        ))}
        {instances.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">Nenhuma instância criada.</p>
        )}
      </div>

      <Dialog open={!!qrOpen} onOpenChange={o => { if (!o) { stopQrPoll(); setQrOpen(null); } }}>
        <DialogContent className="max-w-sm text-center">
          <DialogHeader><DialogTitle>Escaneie o QR Code</DialogTitle></DialogHeader>
          <div className="flex flex-col items-center gap-3 py-4">
            {qrOpen?.expired ? (
              <div className="w-64 flex flex-col items-center justify-center bg-muted rounded-lg p-4 gap-3">
                <QrCode size={48} className="text-muted-foreground/40" />
                <p className="text-xs text-muted-foreground">Este QR Code expirou. Gere um novo para vincular o aparelho.</p>
                <Button size="sm" onClick={() => qrOpen && handleConnect(qrOpen.instance)} disabled={loading} className="gap-1">
                  <RefreshCcw size={14}/>Gerar novo QR
                </Button>
              </div>
            ) : isQrImage(qrOpen?.qr ?? null) ? (
              <div className="flex flex-col items-center gap-2">
                <img
                  src={qrOpen!.qr!}
                  alt="QR Code WhatsApp"
                  className="w-64 h-64 rounded-lg border shadow-sm object-contain bg-white p-2"
                  onError={() => setQrOpen(prev => prev ? { ...prev, expired: true } : prev)}
                />
                <p className="text-xs font-medium text-green-600 animate-pulse">
                  Aguardando leitura do QR Code no celular...
                </p>
              </div>
            ) : (
              <div className="w-64 h-64 flex flex-col items-center justify-center bg-muted rounded-lg p-4 gap-2">
                <QrCode size={64} className="text-muted-foreground/40 animate-pulse" />
                <p className="text-xs text-muted-foreground">
                  Aguardando geração do QR Code pela WAHA...
                </p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              No celular: WhatsApp → Dispositivos conectados → Vincular dispositivo
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WhatsAppInstancias;
