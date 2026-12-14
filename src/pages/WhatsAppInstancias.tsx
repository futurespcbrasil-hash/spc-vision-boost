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

interface Instance {
  id: string; name: string; status: string; phone: string | null; qr_code: string | null;
  ryze_instance_id: string | null; last_status_at: string | null;
}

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
  const [instances, setInstances] = useState<Instance[]>([]);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [qrOpen, setQrOpen] = useState<Instance | null>(null);
  const qrPollRef = useRef<number | null>(null);
  const stopQrPoll = () => {
    if (qrPollRef.current !== null) { window.clearInterval(qrPollRef.current); qrPollRef.current = null; }
  };
  useEffect(() => stopQrPoll, []);

  const load = async () => {
    // Colunas explícitas: token_instance é credencial e nunca vai ao navegador.
    const { data } = await supabase.from('whatsapp_instances')
      .select('id, name, status, phone, qr_code, ryze_instance_id, last_status_at')
      .order('created_at', { ascending: false });
    setInstances((data as Instance[]) || []);
  };

  useEffect(() => {
    waha.syncInstances().catch(() => null).finally(load);
    const ch = supabase.channel('wa-instances')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances' }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, []);

  const handleCreate = async () => {
    if (!newName.trim()) return;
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
      setQrOpen({ ...inst, qr_code: qrCode });

      // Poll status every 3 seconds to auto-detect QR scan & login.
      // Um único polling por vez: para o anterior antes de criar outro,
      // e para ao fechar o diálogo ou sair da tela (sem empilhar intervals).
      stopQrPoll();
      const startedAt = Date.now();
      const iv = window.setInterval(async () => {
        if (Date.now() - startedAt > 120000) { stopQrPoll(); return; }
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
    try {
      await waha.disconnect(inst.id);
      toast({ title: 'Instância desconectada!' });
      await load();
    } catch (e: any) {
      toast({ title: 'Erro ao desconectar', description: e.message, variant: 'destructive' });
    }
  };

  const handleDelete = async (inst: Instance) => {
    if (!confirm(`Deseja realmente excluir a instância "${inst.name}"?`)) return;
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
          <Input placeholder="Nome (ex: atendimento-01)" value={newName} onChange={e => setNewName(e.target.value)} />
          <Button onClick={handleCreate} disabled={creating} className="gap-2"><Plus size={16}/>Criar</Button>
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
                <Badge className={statusColor(inst.status)}>{statusLabel(inst.status)}</Badge>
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
                      <LogOut size={14}/>Desconectar
                    </Button>
                  </>
                )}
                <Button size="sm" variant="outline" onClick={() => handleDelete(inst)} className="gap-1 text-red-600 hover:text-red-700 hover:bg-red-50">
                  <Trash2 size={14}/>Excluir
                </Button>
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
            {qrOpen?.qr_code ? (
              <div className="flex flex-col items-center gap-2">
                <img
                  src={qrOpen.qr_code}
                  alt="QR Code WhatsApp"
                  className="w-64 h-64 rounded-lg border shadow-sm object-contain bg-white p-2"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (qrOpen?.qr_code && !img.src.includes('qrserver.com')) {
                      img.src = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(qrOpen.qr_code)}`;
                    }
                  }}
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
