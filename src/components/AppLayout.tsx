import { ReactNode, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import AppSidebar from './AppSidebar';
import MobileBottomNav from './MobileBottomNav';
import { useAuth } from '@/hooks/useAuth';
import { BookOpen, LogOut, Palette, ShieldAlert, UserRound, Users } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from '@/hooks/use-toast';
import CRMNotificationBell from '@/components/CRMNotificationBell';

// Mantém a caixa de conversas montada ao navegar entre módulos do CRM.
const PersistentWhatsAppChat = lazy(() => import('@/pages/WhatsAppChat'));

const moduleForPath = (pathname: string): string | null => {
  if (pathname.startsWith('/manual')) return 'manual';
  if (pathname === '/') return 'dashboard';
  if (pathname.startsWith('/crm')) return 'crm';
  if (pathname.startsWith('/leads')) return 'leads';
  if (pathname.startsWith('/agenda')) return 'agenda';
  if (pathname.startsWith('/argumentos')) return 'crm';
  if (pathname.startsWith('/relatorios-comissoes') || pathname.startsWith('/cadastro-vendedores') || pathname.startsWith('/comissoes/')) return 'comissoes';
  if (pathname.startsWith('/relatorios')) return 'relatorios';
  if (pathname.startsWith('/metas')) return 'metas';
  if (pathname.startsWith('/notas')) return 'notas';
  if (pathname.startsWith('/chat')) return 'chat';
  if (pathname.startsWith('/campanhas')) return 'campaigns';
  if (pathname.startsWith('/consultas/cnpj-lote')) return 'consulta_cnpj_lote';
  if (pathname.startsWith('/consultas/sintegra')) return 'consulta_sintegra';
  if (pathname.startsWith('/consultas/cnpj')) return 'consulta_cnpj';
  if (pathname.startsWith('/consultas')) return 'consultas_spc';
  if (pathname.startsWith('/whatsapp')) return 'whatsapp';
  if (pathname.startsWith('/future-remote')) return 'future_remote';
  if (pathname.startsWith('/parceiros-spc')) return 'parceiros';
  if (pathname.startsWith('/indicacoes')) return 'indicacoes_atendimento';
  if (pathname.startsWith('/financeiro')) return 'financeiro';
  if (pathname.startsWith('/perfil')) return 'perfil';
  if (pathname.startsWith('/assinapdf-admin')) return 'assinapdf_admin';
  if (pathname.startsWith('/usuarios')) return 'usuarios';
  return null;
};

const AppLayout = ({ children, noPadding }: { children?: ReactNode; noPadding?: boolean }) => {
  const location = useLocation();
  const currentPathname = useRef(location.pathname);
  currentPathname.current = location.pathname;
  const { user, canAccessModule, canManageUsers, signOut, modulePermissions } = useAuth();
  const userId = user?.id;
  const [profileActionsOpen, setProfileActionsOpen] = useState(false);
  const [hasVisitedWhatsApp, setHasVisitedWhatsApp] = useState(() => location.pathname === '/whatsapp');
  useEffect(() => {
    if (location.pathname === '/whatsapp') setHasVisitedWhatsApp(true);
  }, [location.pathname]);

  // Unread internal-chat messages update the browser tab title and desktop notification.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const baseTitle = document.title.replace(/^\(\d+\)\s*/, '');
    const refreshUnread = async () => {
      const { count, error } = await supabase.from('chat_messages').select('id', { count: 'exact', head: true }).eq('recipient_id', userId).eq('read', false);
      if (!active || error) return;
      document.title = (count || 0) > 0 ? `(${count}) ${baseTitle}` : baseTitle;
    };
    void refreshUnread();
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission().catch(() => undefined);
    const channel = supabase.channel(`chat-notifications-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `recipient_id=eq.${userId}` }, payload => {
        const message = payload.new as { sender_id?: string; recipient_id?: string; content?: string; read?: boolean };
        if (message.recipient_id !== userId) return;
        void refreshUnread();
        if (message.sender_id && message.sender_id !== userId && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          void supabase.from('profiles').select('display_name').eq('user_id', message.sender_id).maybeSingle().then(({ data }) => {
            if (!active) return;
            const notification = new Notification(data?.display_name || 'Nova mensagem', { body: message.content?.startsWith('__chat_media__:') ? 'Enviou um arquivo de mídia' : (message.content || 'Nova mensagem'), icon: '/favicon.ico', tag: `chat-${message.sender_id}` });
            notification.onclick = () => { window.focus(); window.location.href = '/chat'; notification.close(); };
          });
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages', filter: `recipient_id=eq.${userId}` }, () => { void refreshUnread(); })
      .subscribe();
    const onFocus = () => { void refreshUnread(); };
    window.addEventListener('focus', onFocus);
    return () => { active = false; window.removeEventListener('focus', onFocus); supabase.removeChannel(channel); document.title = baseTitle; };
  }, [userId]);
  // Global lead/chat assignment notifications remain available while navigating the CRM.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const channel = supabase.channel(`crm-assignment-notifications-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'whatsapp_notifications', filter: `user_id=eq.${userId}` }, payload => {
        if (!active || currentPathname.current.startsWith('/whatsapp')) return;
        const item = payload.new as { id: string; title?: string; body?: string; chat_id?: string | null; lead_id?: string | null };
        toast({ title: item.title || 'Nova notificação', description: item.body || 'Você recebeu uma nova atribuição.' });
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          const notification = new Notification(item.title || 'Future Soluções', {
            body: item.body || 'Você recebeu uma nova atribuição.',
            icon: '/favicon.ico',
            tag: `crm-notification-${item.id}`,
          });
          notification.onclick = () => {
            window.focus();
            window.location.href = item.lead_id ? `/crm?leadId=${encodeURIComponent(item.lead_id)}` : (item.chat_id ? '/whatsapp' : '/crm');
            notification.close();
          };
        }
      })
      .subscribe();
    return () => { active = false; supabase.removeChannel(channel); };
  }, [userId]);

  const moduleKey = moduleForPath(location.pathname);
  const useNoPadding = noPadding ?? location.pathname.startsWith('/whatsapp');
  // Toda rota renderizada dentro do layout precisa ter módulo explícito e permissão salva.
  const allowed = moduleKey !== null
    && (moduleKey === 'assinapdf_admin'
      ? canManageUsers
      : canAccessModule(moduleKey) && (location.pathname !== '/usuarios' || canManageUsers));

  // Perda de permissão (ou falha ao recarregar permissões) NÃO desmonta a
  // página em que o usuário já está trabalhando — isso apagava mensagem do
  // WhatsApp e formulário em andamento. A página atual continua montada com
  // aviso sobreposto; o bloqueio vale a partir da próxima navegação.
  const lastAllowedPathname = useRef<string | null>(null);
  if (allowed) lastAllowedPathname.current = location.pathname;
  const permissionsNotLoaded = modulePermissions === null;
  const keepCurrentPage = !allowed
    && lastAllowedPathname.current === location.pathname;
  const showPage = allowed || keepCurrentPage;
  // WhatsApp persistente: uma vez aberto com permissão, não desmonta por
  // oscilação de permissão; só some de verdade no logout (layout desmonta).
  const whatsappEverAllowed = useRef(false);
  if (canAccessModule('whatsapp')) whatsappEverAllowed.current = true;
  const showWhatsApp = hasVisitedWhatsApp && whatsappEverAllowed.current;
  // Ao sair da página tolerada, a tolerância acaba: voltar pela URL depois
  // não reabre um módulo cuja permissão foi revogada.
  useEffect(() => {
    if (location.pathname !== lastAllowedPathname.current) lastAllowedPathname.current = null;
  }, [location.pathname]);

  return (
    <div className="flex min-h-screen bg-background">
      <div className="fixed right-4 top-3 z-[60] flex flex-row-reverse items-center gap-2">
        {user && (
          <div className="relative">
            <button type="button" onClick={() => setProfileActionsOpen(value => !value)} aria-label="Abrir opções do perfil" aria-expanded={profileActionsOpen} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md transition hover:bg-muted">
              <UserRound size={18} />
            </button>
            {profileActionsOpen && (
              <div className="absolute right-0 top-12 z-[70] w-48 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
                {canManageUsers && (
                  <Link to="/usuarios" onClick={() => setProfileActionsOpen(false)} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                    <Users size={15} /> Usuários
                  </Link>
                )}
                <Link to="/perfil" onClick={() => setProfileActionsOpen(false)} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                  <UserRound size={15} /> Meu Perfil
                </Link>
                <Link to="/perfil/personalizacao" onClick={() => setProfileActionsOpen(false)} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                  <Palette size={15} /> Personalização
                </Link>
                <button type="button" onClick={() => { setProfileActionsOpen(false); void signOut(); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-destructive hover:bg-muted">
                  <LogOut size={15} /> Sair
                </button>
              </div>
            )}
          </div>
        )}
        <CRMNotificationBell />
        {user && canAccessModule('manual') && (
          <a href="/manual/" aria-label="Manual Interativo" title="Manual Interativo" className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md transition hover:bg-muted">
            <BookOpen size={18} />
          </a>
        )}
      </div>
      <div className="hidden md:block"><AppSidebar /></div>
      <main className={`flex-1 overflow-hidden ${useNoPadding ? 'pb-16 md:pb-0' : 'pb-20 md:pb-0'}`}>
        <div className={useNoPadding ? 'h-full' : 'p-4 sm:p-5 lg:p-7 xl:p-8 max-w-[1600px] mx-auto'}>
          {showWhatsApp && (
            <div className={location.pathname === '/whatsapp' && showPage ? 'h-full min-h-0' : 'hidden'} aria-hidden={location.pathname !== '/whatsapp' || !showPage}>
              <Suspense fallback={<div className="min-h-[50vh] flex items-center justify-center text-sm text-muted-foreground">Carregando conversas...</div>}>
                <PersistentWhatsAppChat />
              </Suspense>
            </div>
          )}
          {keepCurrentPage && (
            <div role="alert" className="pointer-events-none fixed left-1/2 top-16 z-[80] w-[min(92vw,560px)] -translate-x-1/2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm text-amber-900 shadow-lg dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
              {permissionsNotLoaded
                ? 'Não foi possível confirmar suas permissões agora. Você pode continuar nesta página; se o problema persistir, fale com o administrador.'
                : 'Sua permissão para este módulo foi alterada. Termine o que está fazendo nesta página — o acesso será bloqueado ao navegar para outra tela.'}
            </div>
          )}
          {showPage ? (
            <>{children ?? <Outlet />}</>
          ) : (
            <div className="min-h-[50vh] flex flex-col items-center justify-center text-center p-8">
              <ShieldAlert size={42} className="text-muted-foreground mb-4" />
              <h1 className="text-xl font-semibold">Acesso não autorizado</h1>
              <p className="text-sm text-muted-foreground mt-2">Seu perfil não tem permissão para acessar este módulo. Solicite acesso ao administrador.</p>
            </div>
          )}
        </div>
      </main>
      <MobileBottomNav />
    </div>
  );
};

export default AppLayout;
