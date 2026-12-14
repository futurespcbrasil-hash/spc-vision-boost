import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  Search, Filter, MoreVertical, Plus, ChevronDown, User, RefreshCw, Send, Smile, Paperclip,
  Check, CheckCheck, AlertCircle, Mic, Clock, ArrowLeft, Zap, MessageSquare, UserPlus, GitBranch,
  Image as ImageIcon, FileText, Camera, Video, Square, Loader2, Trash2,
  Pin, PinOff, Eye, Bell, Copy, Forward, Star, Reply, Share2, Download, ExternalLink, Info, CheckSquare,
  Phone, Ban, Flag, Link as LinkIcon, Contact, CheckCircle2, Cpu
} from 'lucide-react';

import { supabase } from '@/integrations/supabase/client';
import { waha } from '@/services/ryzeService';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { useIsMobile } from '@/hooks/use-mobile';
import { tokenizeWhatsAppRichText } from '@/lib/whatsappRichText';
import { getWhatsAppDeliveryState } from '../../supabase/functions/_shared/whatsappMessageStatus';
import { deduplicateMessages, dropConfirmedTemps, isConfirmedOptimisticMatch } from '@/lib/whatsappMessageReconciliation';
import { deriveWhatsAppInboxStates, matchesWhatsAppInboxFilter, type WhatsAppInboxState } from '@/lib/whatsappInboxStatus';

interface Instance { id: string; name: string; status: string; }
interface Chat {
  id: string; instance_id: string; wa_chat_id: string; contact_number: string;
  contact_name: string | null; last_message: string | null; last_message_at: string | null;
  unread_count: number; assigned_to: string | null; funnel_stage: string | null; lead_id?: string | null; is_group?: boolean;
  avatar_url?: string | null; is_pinned?: boolean; inbox_state?: WhatsAppInboxState;
}
interface Message {
  id: string; chat_id: string; from_me: boolean; text: string | null;
  message_type: string; status: string | null; timestamp: string; media_url: string | null;
  wa_message_id?: string | null; reply_to?: string | null; sender?: string | null;
  media_mime?: string | null;
  media_filename?: string | null;
  raw?: Record<string, unknown> | null;
}
interface QuickReply { id: string; shortcut: string; text: string; }
interface WhatsAppNotification { id: string; title: string; body: string; chat_id: string | null; created_at: string; read_at: string | null; }

// Palette for contact avatars
const AVATAR_COLORS = [
  'bg-amber-400 text-amber-950',
  'bg-emerald-500 text-white',
  'bg-blue-600 text-white',
  'bg-purple-600 text-white',
  'bg-pink-500 text-white',
  'bg-indigo-600 text-white',
];

const getAvatarColor = (name: string) => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
};

const getInitials = (name: string) => {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
};

const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
  { label: 'Frequentes', emojis: ['😀','😃','😄','😁','😅','😂','🤣','😊','😇','🙂','😉','😍','😘','😜','🤔','🤗','👍','👎','👏','🙏','💪','🔥','✅','❌','⚠️','💰','📈','📌','📞','📱','✉️','🗓️','⏰','🎯','🚀','⭐','❤️','🎉','😎','🤝'] },
  { label: 'Negócios', emojis: ['💼','📊','📋','🧾','🏦','💳','🔒','📎','🖊️','📄','🏢','🤑','💵','🧮','📥','📤'] },
  { label: 'Reações', emojis: ['😢','😭','😡','😱','😴','🤒','🥳','😬','🙄','😏','😌','🤐','😤','🫡','🫶','👌'] },
];

const uploadMedia = async (file: Blob, filename: string, userId: string) => {
  const path = `${userId}/${Date.now()}-${filename.replace(/[^\w.\-]/g, '_')}`;
  const { error } = await supabase.storage.from('chat-media').upload(path, file, {
    contentType: (file as File).type || 'application/octet-stream',
    upsert: false,
  });
  if (error) throw error;
  const { data, error: sErr } = await supabase.storage.from('chat-media').createSignedUrl(path, 15 * 60);
  if (sErr || !data?.signedUrl) throw sErr || new Error('Não foi possível gerar o link do arquivo');
  return data.signedUrl;
};

const onlyDigits = (v: string) => v.replace(/\D/g, '');
// Corrige números legados que foram concatenados duas vezes, sem alterar números legítimos.
const collapseRepeatedPhoneDigits = (value: string) => {
  const digits = onlyDigits(value);
  if (digits.length % 2 === 0) {
    const half = digits.slice(0, digits.length / 2);
    if (half.length >= 10 && half.length <= 13 && half === digits.slice(digits.length / 2)) return half;
  }
  return digits;
};
const canonicalWhatsAppPhone = (value: string) => {
  let digits = collapseRepeatedPhoneDigits(value);
  // Brazilian individual WhatsApp numbers have 10-13 digits including country code.
  // Longer values on @lid rows are legacy identifier fragments, not phone numbers.
  if (digits.length > 13 || digits.length < 10) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
  if (digits.length === 11 && digits[2] === '9') digits = digits.slice(0, 2) + digits.slice(3);
  return digits;
};

// Variantes exatas de um número BR (com/sem 55, com/sem 9º dígito) para
// localizar conversa sem substring: só registros que batem exatamente.
const phoneExactVariants = (value: string): string[] => {
  const canonical = canonicalWhatsAppPhone(value); // DDD + 8 dígitos
  if (canonical.length !== 10) return [];
  const ddd = canonical.slice(0, 2); const rest = canonical.slice(2);
  const variants = [canonical, `55${canonical}`, `${ddd}9${rest}`, `55${ddd}9${rest}`];
  return Array.from(new Set(variants));
};
const chatMatchesPhoneExactly = (chat: { contact_number?: string | null; wa_chat_id?: string | null; is_group?: boolean }, value: string) => {
  if (chat.is_group) return false;
  const target = canonicalWhatsAppPhone(value);
  if (!target) return false;
  if (canonicalWhatsAppPhone(chat.contact_number || '') === target) return true;
  const jid = String(chat.wa_chat_id || '');
  if (/@(c\.us|s\.whatsapp\.net)$/i.test(jid)) return canonicalWhatsAppPhone(jid.split('@')[0]) === target;
  return false;
};

// Cache local com TTL: envelope {savedAt, data}; formato antigo (array cru)
// é considerado expirado e reconstruído. Escrita com quota cheia poda os
// caches antigos do WhatsApp e tenta de novo — nunca quebra o rascunho.
const WHATSAPP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const readWhatsAppCache = <T,>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.savedAt !== 'number'
      || Date.now() - parsed.savedAt > WHATSAPP_CACHE_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed.data as T;
  } catch { return null; }
};
const pruneWhatsAppCaches = (keepKey?: string) => {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k !== keepKey && (k.startsWith('whatsapp_chats_cache_') || k.startsWith('whatsapp_messages_cache_'))) keys.push(k);
    }
    keys.forEach(k => localStorage.removeItem(k));
  } catch { /* armazenamento indisponível */ }
};
const writeWhatsAppCache = (key: string, data: unknown) => {
  const payload = JSON.stringify({ savedAt: Date.now(), data });
  try { localStorage.setItem(key, payload); }
  catch {
    pruneWhatsAppCaches(key);
    try { localStorage.setItem(key, payload); } catch { /* segue só em memória */ }
  }
};
const clearWhatsAppCachesForUser = (userId: string) => {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(`whatsapp_chats_cache_${userId}_`) || k.startsWith(`whatsapp_messages_cache_${userId}_`))) keys.push(k);
    }
    keys.forEach(k => localStorage.removeItem(k));
  } catch { /* armazenamento indisponível */ }
};

// Guard the list against legacy duplicate rows while the backend consolidation runs.
// Group conversations remain separate; only individual chats with a real phone are merged.
const deduplicateChatsForDisplay = <T extends { id: string; instance_id?: string; wa_chat_id: string; contact_number: string; contact_name?: string | null; last_message?: string | null; is_group: boolean; last_message_at?: string | null; unread_count?: number; is_pinned?: boolean }>(items: T[], mergeAcrossInstances = false): T[] => {
  const byPhone = new Map<string, T>();
  const passthrough: T[] = [];
  for (const item of items) {
    const jid = String(item.wa_chat_id || '').trim().toLowerCase();
    const jidPhone = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : '';
    const phone = canonicalWhatsAppPhone(item.contact_number || jidPhone);
    const isGroup = !!item.is_group || jid.endsWith('@g.us');
    if (isGroup) {
      const key = `group:${item.instance_id || 'unknown-instance'}:${jid}`;
      const current = byPhone.get(key);
      if (!current) byPhone.set(key, item);
      else {
        const currentTime = new Date(current.last_message_at || 0).getTime();
        const itemTime = new Date(item.last_message_at || 0).getTime();
        const preferItem = (!!item.is_pinned && !current.is_pinned) ||
          (!!item.is_pinned === !!current.is_pinned && itemTime > currentTime);
        const winner = preferItem ? item : current;
        byPhone.set(key, { ...winner, unread_count: Math.max(current.unread_count || 0, item.unread_count || 0) });
      }
      continue;
    }
    if (phone.length < 9) {
      if (!mergeAcrossInstances || !jid) { passthrough.push(item); continue; }
      const key = `jid:${item.instance_id || 'unknown-instance'}:${jid}`;
      const current = byPhone.get(key);
      if (!current) byPhone.set(key, item);
      else {
        const winner = new Date(item.last_message_at || 0).getTime() > new Date(current.last_message_at || 0).getTime() ? item : current;
        byPhone.set(key, { ...winner, unread_count: Math.max(current.unread_count || 0, item.unread_count || 0) });
      }
      continue;
    }
    // A phone number is only unique inside a WAHA instance. Never merge two accounts.
    const key = `${item.instance_id || 'unknown-instance'}:${phone}`;
    const current = byPhone.get(key);
    if (!current) {
      byPhone.set(key, item);
      continue;
    }
    const currentIsLid = current.wa_chat_id?.endsWith('@lid');
    const itemIsLid = item.wa_chat_id?.endsWith('@lid');
    // Prefer LID as the canonical remote chat id; then prefer unread/latest metadata.
    const currentTime = new Date(current.last_message_at || 0).getTime();
    const itemTime = new Date(item.last_message_at || 0).getTime();
    const preferItem = (itemIsLid && !currentIsLid) ||
      (itemIsLid === currentIsLid && ((!!item.is_pinned && !current.is_pinned) ||
        (!!item.is_pinned === !!current.is_pinned && ((item.unread_count || 0) > (current.unread_count || 0) ||
          ((item.unread_count || 0) === (current.unread_count || 0) && itemTime > currentTime)))));
    if (preferItem) byPhone.set(key, item);
  }
  const phoneChats = [...byPhone.values()];
  // Hide a legacy phone-less @lid row only when one real-phone chat in the same
  // instance has the exact same last-message text and timestamp.
  const safePassthrough = passthrough.filter((item) => {
    if (item.is_group || !item.wa_chat_id?.endsWith('@lid') ||
        canonicalWhatsAppPhone(item.contact_number || '').length >= 10) return true;
    const matches = phoneChats.filter((other) =>
      !other.is_group &&
      (!item.instance_id || !other.instance_id || item.instance_id === other.instance_id) &&
      canonicalWhatsAppPhone(other.contact_number || '').length >= 10 &&
      (other.last_message || '') === (item.last_message || '') &&
      !!item.last_message_at && other.last_message_at === item.last_message_at
    );
    return matches.length !== 1;
  });
  return [...safePassthrough, ...phoneChats];
};

// Aceita valores brasileiros (1.000,00) e valores digitados com ponto decimal (1000.00).
const parsePlanValue = (raw: string): number | null => {
  const value = raw.trim().replace(/[^0-9,.-]/g, '');
  if (!value) return null;
  const normalized = value.includes(',') ? value.replace(/\./g, '').replace(',', '.') : value;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

// Formata número brasileiro: 5554991811902 -> +55 (54) 99181-1902
const formatNumber = (raw: string) => {
  const d = onlyDigits(raw || '');
  if (d.length >= 12 && d.startsWith('55')) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return `+55 (${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return raw ? `+${d}` : raw;
};

// Um JID @lid é um identificador privado do WhatsApp, não um telefone.
// Nunca o mostramos como número: usamos o telefone alternativo validado ou o nome.
const chatTitle = (c?: Chat | null) => {
  if (!c) return '';
  const name = (c.contact_name || '').trim();
  const lidDigits = c.wa_chat_id?.endsWith('@lid') ? onlyDigits(c.wa_chat_id.split('@')[0]) : '';
  const rawContactDigits = onlyDigits(c.contact_number || '');
  const contactDigits = rawContactDigits.length >= 10 && rawContactDigits.length <= 13 ? rawContactDigits : '';
  const contactIsLid = !!lidDigits && contactDigits === lidDigits;
  const nameDigits = onlyDigits(name);
  const nameIsLid = !!lidDigits && nameDigits === lidDigits;
  if (name && !nameIsLid && (!contactDigits || nameDigits !== contactDigits)) return name;
  if (contactDigits && !contactIsLid) return formatNumber(contactDigits);
  return name && !nameIsLid ? name : 'Contato sem número identificado';
};
const hasRealName = (c?: Chat | null) => {
  if (!c) return false;
  const name = (c.contact_name || '').trim();
  return !!name && onlyDigits(name) !== onlyDigits(c.contact_number);
};

// Interpreta cartões de contato recebidos como vCard do WhatsApp.
const parseSharedContact = (raw?: string | null) => {
  // WAHA pode entregar o mesmo cartão com LF, CRLF, espaços ou prefixos de formatação.
  const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!/^Contato compartilhado\b/i.test(text)) return null;
  const name = text.match(/(?:^|\n)\s*Nome\s*:\s*([^\n]+)/i)?.[1]?.trim() || 'Contato sem nome';
  const phone = text.match(/(?:^|\n)\s*Telefone\s*:\s*([^\n]+)/i)?.[1]?.trim() || '';
  const digits = onlyDigits(phone);
  // Sem telefone utilizável não é possível oferecer ações de conversa/cadastro.
  if (digits.length < 10) return { name, phone, digits: '' };
  return { name, phone, digits };
};

// Nome (ou número formatado) do remetente em grupos
const senderLabel = (raw?: string | null) => {
  const v = (raw || '').trim();
  if (!v) return '';
  if (v.includes('@')) return formatNumber(v.split('@')[0]);
  if (onlyDigits(v).length >= 10 && onlyDigits(v) === v.replace(/\D/g, '')) return formatNumber(v);
  return v;
};

// Detecta mensagens compostas só por emojis (mostradas em tamanho maior)
const EMOJI_ONLY = /^(?:[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\s]){1,8}$/u;

// Forçar rolagem para o final sem usar scrollToBottom
const scrollToBottomDirect = (ref: React.RefObject<HTMLDivElement>, behavior: ScrollBehavior = 'auto') => {
  if (ref.current) {
    ref.current.scrollIntoView({ behavior });
  }
};

// Helper to check if string is a valid phone number format
const isPotentialPhone = (v: string) => {
  const digits = onlyDigits(v);
  return digits.length >= 10 && digits.length <= 13;
};

// Transforma links e números de telefone em âncoras clicáveis
const renderRichText = (text: string, onNumberClick?: (num: string) => void) => {
  if (!text) return null;
  // Se o mesmo telefone foi concatenado duas vezes, corrige somente a exibição do token.
  // O texto original da mensagem no banco não é alterado.
  const displayText = text.replace(/(?<!\d)(\d{10,13})\1(?!\d)/g, '$1');
  const tokens = tokenizeWhatsAppRichText(displayText);

  return tokens.map(({ type, value }, i) => {
    if (type === 'url') {
      const href = value.startsWith('http') ? value : `https://${value}`;
      return (
        <a key={i} href={href} target="_blank" rel="noreferrer" className="underline break-all text-blue-600 dark:text-blue-400">
          {value}
        </a>
      );
    }
    if (type === 'phone' && isPotentialPhone(value)) {
      const cleanNum = onlyDigits(value);
      return (
        <button
          key={i}
          onClick={(e) => {
            e.stopPropagation();
            onNumberClick?.(cleanNum);
          }}
          className="underline text-blue-600 dark:text-blue-400 hover:opacity-80 transition-opacity"
        >
          {value}
        </button>
      );
    }
    return <span key={i}>{value}</span>;
  });
};



const WhatsAppChat = () => {
  const [clipboardFiles, setClipboardFiles] = useState<File[]>([]);
  // Arquivos colados pertencem à conversa onde foram colados: trocar de
  // conversa descarta a seleção para não enviar ao destinatário errado.
  const [clipboardChatId, setClipboardChatId] = useState<string | null>(null);
  const [clipboardMediaType, setClipboardMediaType] = useState<'image' | 'video' | 'document'>('image');
  const clipboardPreviewUrls = useMemo(() => clipboardFiles.map(file => URL.createObjectURL(file)), [clipboardFiles]);
  useEffect(() => () => clipboardPreviewUrls.forEach(url => URL.revokeObjectURL(url)), [clipboardPreviewUrls]);
  const { user } = useAuth();
  const { toast } = useToast();

  // A barra horizontal fica fixa na base da janela. Reserva espaço no WhatsApp
  // somente nesse modo, evitando que ela cubra o campo de mensagem/anexos.
  const [menuLayout, setMenuLayout] = useState<'vertical' | 'horizontal'>(() => {
    try {
      return localStorage.getItem('future-vision-menu-layout:' + (user?.id || 'guest')) === 'horizontal'
        ? 'horizontal'
        : 'vertical';
    } catch {
      return 'vertical';
    }
  });

  useEffect(() => {
    const readMenuLayout = () => {
      try {
        setMenuLayout(localStorage.getItem('future-vision-menu-layout:' + (user?.id || 'guest')) === 'horizontal'
          ? 'horizontal'
          : 'vertical');
      } catch {
        setMenuLayout('vertical');
      }
    };
    readMenuLayout();
    const syncLayout = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string; layout?: 'vertical' | 'horizontal' }>).detail;
      if (detail?.userId === (user?.id || 'guest') &&
          (detail.layout === 'vertical' || detail.layout === 'horizontal')) {
        setMenuLayout(detail.layout);
      }
    };
    window.addEventListener('future-vision-menu-layout-change', syncLayout);
    window.addEventListener('focus', readMenuLayout);
    return () => {
      window.removeEventListener('future-vision-menu-layout-change', syncLayout);
      window.removeEventListener('focus', readMenuLayout);
    };
  }, [user?.id]);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [instances, setInstances] = useState<Instance[]>([]);
  const [instanceId, setInstanceId] = useState<string>('');
  // A caixa unificada agrega somente as instâncias que a política RLS libera para este usuário.
  const [inboxAllInstances, setInboxAllInstances] = useState(true);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [selected, setSelected] = useState<Chat | null>(null);
  const [peeking, setPeeking] = useState<string | null>(null);
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const isMobile = useIsMobile();
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  // A citação só vale na conversa de origem; ao trocar de conversa ela é limpa.
  const [replyingToChatId, setReplyingToChatId] = useState<string | null>(null);
  const [messageDetails, setMessageDetails] = useState<Message | null>(null);
  const [pdfPreviewMessage, setPdfPreviewMessage] = useState<Message | null>(null);

  // Resolve URLs de mídia da WAHA antes de abrir/baixar: localhost é o próprio
  // computador do usuário e nunca deve ser usado diretamente pelo navegador.
  const resolveChatMediaUrl = useCallback(async (message: Message): Promise<string> => {
    let url = message.media_url || '';
    if (!url) throw new Error('O arquivo não possui uma URL disponível.');

    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('O endereço do arquivo é inválido.'); }
    const isLocalHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
    const isLocalWahaFile = isLocalHost && parsed.pathname.startsWith('/api/files/');
    const isSignedChatMedia = /\/storage\/v1\/object\/sign\/chat-media\//i.test(parsed.pathname);

    if (isLocalWahaFile || isSignedChatMedia) {
      if (!selected?.instance_id) throw new Error('Não foi possível identificar a instância do WhatsApp para recuperar o arquivo.');
      const resolved = await waha.resolveMedia(selected.instance_id, message.id);
      if (typeof resolved?.url !== 'string' || !resolved.url) {
        throw new Error('O servidor não conseguiu recuperar este documento.');
      }
      url = resolved.url;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('O servidor retornou um endereço de arquivo inválido.');
      }
      if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())) {
        throw new Error('O servidor retornou um endereço local inacessível pelo navegador.');
      }
      setMessages(current => current.map(item => item.id === message.id ? { ...item, media_url: url } : item));
    }
    return url;
  }, [selected?.instance_id, setMessages]);

  const openPdfPreview = useCallback(async (message: Message) => {
    try {
      const url = await resolveChatMediaUrl(message);
      setPdfPreviewMessage({ ...message, media_url: url });
    } catch (error) {
      toast({
        title: 'Não foi possível abrir o PDF',
        description: error instanceof Error ? error.message : 'Tente novamente em instantes.',
        variant: 'destructive',
      });
    }
  }, [resolveChatMediaUrl, toast]);
  const [pinnedMessageIds, setPinnedMessageIds] = useState<string[]>([]);
  const [favoriteMessageIds, setFavoriteMessageIds] = useState<string[]>([]);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const messageFlagKey = 'whatsapp_message_flags_' + (user?.id || 'anonymous') + '_' + (instanceId || 'none');

  // Abre uma conversa do CRM apenas depois de carregar as conversas da instância
  // do usuário. Isso evita abrir o modal de nova conversa antes de localizar uma existente.
  useEffect(() => {
    const requestedPhone = searchParams.get('phone');
    if (!requestedPhone || !instanceId || !chatsLoaded) return;
    const digitsOnly = (value: string) => {
      const number = onlyDigits(value);
      return number.length % 2 === 0 && number.slice(0, number.length / 2) === number.slice(number.length / 2)
        ? number.slice(0, number.length / 2)
        : number;
    };
    const digits = digitsOnly(requestedPhone);
    // Compara números na mesma forma, independentemente de estarem salvos
    // com código do país, sem código do país ou duplicados em registros antigos.
    const canonicalPhone = (value: string) => {
      let number = digitsOnly(value);
      if (number.startsWith('55') && number.length >= 12) number = number.slice(2);
      if (number.length > 11) number = number.slice(-11);
      return number;
    };
    const requestedCanonical = canonicalPhone(digits);
    // Somente correspondência exata do número; entre chips, prefere a
    // instância atualmente aberta — nunca abre conversa/chip errado por cache.
    const exactMatches = chats.filter(chat => !!requestedCanonical && chatMatchesPhoneExactly(chat, digits));
    const target = exactMatches.find(chat => chat.instance_id === instanceId)
      || exactMatches.slice().sort((a, b) =>
        new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime()
        || a.id.localeCompare(b.id))[0];
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('phone');
    nextParams.delete('compose');
    setSearchParams(nextParams, { replace: true });
    if (target) {
      setPeeking(null);
      setInstanceId(target.instance_id);
      setSelected(target);
      setNewChatOpen(false);
      setNewChatNumber('');
      setNewChatMessage('');
      setSearch('');
      if (isMobile) setMobileShowChat(true);
      if (searchParams.get('compose') === '1') window.setTimeout(() => inputRef.current?.focus(), 300);
    } else {
      setSearch(digits);
      if (searchParams.get('compose') === '1') {
        setNewChatNumber(digits);
        setNewChatMessage('');
        setNewChatOpen(true);
      }
    }
  }, [searchParams, chats, isMobile, instanceId, chatsLoaded, setSearchParams]);

  // Lead registration modal state
  const [leadDialog, setLeadDialog] = useState(false);
  const [leadName, setLeadName] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const [leadPlanValue, setLeadPlanValue] = useState('');
  const [leadBiro, setLeadBiro] = useState('');
  const [leadFunnel, setLeadFunnel] = useState('spc');
  const [leadStage, setLeadStage] = useState('lead_novo');
  const [leadAssignee, setLeadAssignee] = useState('');
  const [leadAssignees, setLeadAssignees] = useState<{user_id: string; display_name: string; email: string | null}[]>([]);
  const [kanbanStages, setKanbanStages] = useState<{key: string; label: string; funnel: string}[]>([]);
  const [kanbanFunnels, setKanbanFunnels] = useState<{key: string; label: string}[]>([]);
  const [savingLead, setSavingLead] = useState(false);

  useEffect(() => {
    let active = true;
    const loadAssignees = async () => {
      const { data, error } = await supabase.rpc('get_assignable_users');
      if (!error && data && active) setLeadAssignees(data);
      if (error) console.warn('[WhatsApp] Não foi possível carregar responsáveis:', error.message);
    };
    void loadAssignees();
    return () => { active = false; };
  }, []);

  // Atualização do status do lead diretamente pela conversa.
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [statusFunnel, setStatusFunnel] = useState('spc');
  const [statusStage, setStatusStage] = useState('lead_novo');
  const [savingStatus, setSavingStatus] = useState(false);

  // Cores pessoais dos responsáveis, visíveis para todos os usuários autenticados.
  const [agentColors, setAgentColors] = useState<Record<string, { display_name: string; color: string }>>({});
  const [notifications, setNotifications] = useState<WhatsAppNotification[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const unreadNotifications = notifications.filter(item => !item.read_at).length;
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [transferAssignee, setTransferAssignee] = useState('');
  const [transferringChat, setTransferringChat] = useState(false);
  const [assignmentHistory, setAssignmentHistory] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [closingService, setClosingService] = useState(false);
  const [closeServiceDialogOpen, setCloseServiceDialogOpen] = useState(false);
  const [activeFilter, setActiveFilter] = useState<'todos' | 'grupos' | 'aguardando' | 'resolvidos'>('todos');
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>([]);
  const [syncing, setSyncing] = useState(false);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<Chat | null>(null);
  const messagesRef = useRef<Message[]>([]);
  // Cache local por conversa: trocar de chat mostra o histórico imediatamente sem remontar mídias.
  const messagesCacheRef = useRef<Map<string, Message[]>>(new Map());
  const messagesChatIdRef = useRef<string>('');
  const chatsLoadSequenceRef = useRef(0);
  const messageLoadSequenceRef = useRef(0);
  // Evita sincronizações remotas concorrentes por conversa, sem bloquear a conversa nova ao trocar de chat.
  const remoteSyncInFlightRef = useRef<Set<string>>(new Set());
  // O bloqueio por ref é síncrono: evita envios duplicados por duplo clique/Enter rápido.
  const sendInFlightRef = useRef(false);
  // Trava síncrona da nova conversa: Enter repetido não duplica o envio.
  const startingChatRef = useRef(false);
  const peekingRef = useRef<string | null>(null);
  const mobileShowChatRef = useRef(false);
  const isMobileRef = useRef(false);
  // Encaminhar congela a conversa/chip de origem ao abrir o diálogo.
  const forwardOriginRef = useRef<{ chatId: string; instanceId: string } | null>(null);
  const recordingRef = useRef(false);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingChatIdRef = useRef<string | null>(null);
  const [failedAudio, setFailedAudio] = useState<{ blob: Blob; mime: string; chat: Chat } | null>(null);
  // Reconciliação que troca a conversa aberta só pode acontecer na carga inicial.
  const chatsInitialLoadDoneRef = useRef(false);
  const draftRestorePending = useRef(false);
  const activeDraftKey = useRef('');
  const profilePicFetched = useRef<Set<string>>(new Set());
  const [instanceUnread, setInstanceUnread] = useState<Record<string, number>>({});

  // Painel de detalhes do contato e conteúdo compartilhado na conversa.
  const [contactPanelOpen, setContactPanelOpen] = useState(false);
  const [contactPanelTab, setContactPanelTab] = useState<'info' | 'media' | 'links' | 'docs'>('info');
  const [contactSearch, setContactSearch] = useState('');
  // Salvar contato
  const [saveContactOpen, setSaveContactOpen] = useState(false);
  const [contactNameInput, setContactNameInput] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [sharedContactPhotos, setSharedContactPhotos] = useState<Record<string, string>>({});
  const sharedContactPhotoFetched = useRef<Set<string>>(new Set());

  // Info do grupo
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);

  // New conversation modal
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatInstanceId, setNewChatInstanceId] = useState('');
  const [newChatSearch, setNewChatSearch] = useState('');
  const [newChatName, setNewChatName] = useState('');
  const [newChatNumber, setNewChatNumber] = useState('');
  const [newChatMessage, setNewChatMessage] = useState('');
  const [forwardMessages, setForwardMessages] = useState<Message[]>([]);
  const [startingChat, setStartingChat] = useState(false);

  // Attachments / audio
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const cancelRecRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Carrega fotos dos contatos compartilhados quando a WAHA disponibiliza a foto de perfil.
  useEffect(() => {
    const picInstanceId = selected?.instance_id || instanceId;
    if (!picInstanceId) return;
    const contacts = messages.map(message => parseSharedContact(message.text))
      .filter((contact): contact is { name: string; phone: string; digits: string } => !!contact?.digits)
      .slice(-12);
    for (const contact of contacts) {
      const digits = contact.digits;
      const cacheKey = picInstanceId + ':' + digits;
      if (sharedContactPhotoFetched.current.has(cacheKey)) continue;
      sharedContactPhotoFetched.current.add(cacheKey);
      let phone = digits;
      if (phone.length <= 11 && !phone.startsWith('55')) phone = '55' + phone;
      void waha.getProfilePic(picInstanceId, phone + '@c.us').then((result: any) => {
        const url = typeof result?.url === 'string' ? result.url : '';
        if (url) setSharedContactPhotos(previous => ({ ...previous, [digits]: url }));
      }).catch(() => {
        // Foto opcional: mantém o avatar com iniciais se a WAHA não retornar imagem.
      });
    }
  }, [messages, instanceId, selected?.instance_id]);

  // Paste handler for prints/images from clipboard
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || !selected) return;
      // Só intercepta colagem no campo de mensagem ou na área da conversa:
      // colar print num formulário/busca não pode abrir envio ao cliente.
      const target = e.target as HTMLElement | null;
      const inMessageInput = !!target && target === inputRef.current;
      const inConversationArea = !!target && !!messagesViewportRef.current?.contains(target);
      if (!inMessageInput && !inConversationArea) return;
      
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const file = items[i].getAsFile();
          if (file) files.push(file);
        }
      }
      
      if (files.length > 0) {
        setClipboardMediaType('image');
        setClipboardChatId(selected.id);
        setClipboardFiles(prev => [...prev, ...files]);
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [selected]);

  const handleSendPaste = async () => {
    if (clipboardFiles.length === 0 || !selected || !user || uploading) return;
    // Arquivo colado em outra conversa nunca é enviado nesta.
    if (clipboardChatId && clipboardChatId !== selected.id) {
      setClipboardFiles([]); setClipboardChatId(null);
      toast({ title: 'Arquivos descartados', description: 'Os arquivos foram colados em outra conversa.', variant: 'destructive' });
      return;
    }
    const originChat = selected;
    setUploading(true); let sent = 0;
    try {
      const sendInstanceId = conversationInstanceId(originChat);
      for (const file of clipboardFiles) {
        if (file.size > 25 * 1024 * 1024) { toast({ title: 'Arquivo muito grande', description: file.name + ': limite de 25 MB.', variant: 'destructive' }); continue; }
        const url = await uploadMedia(file, file.name || 'arquivo', user.id);
        const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : clipboardMediaType;
        await waha.sendMedia(sendInstanceId, originChat.wa_chat_id || originChat.contact_number, url, type, sent === 0 ? (text.trim() || undefined) : undefined, file.type || 'application/octet-stream', file.name || 'arquivo', `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
        sent += 1; setClipboardFiles(prev => prev.filter(item => item !== file)); await touchLeadInteraction(originChat);
      }
      if (sent > 0) { if (selectedRef.current?.id === originChat.id) setText(''); setClipboardChatId(null); loadMessages(originChat.id); loadChats(); toast({ title: sent === 1 ? 'Arquivo enviado' : sent + ' arquivos enviados' }); }
      if (sent === 0) { setClipboardFiles([]); setClipboardChatId(null); }
    } catch (err: any) { toast({ title: sent ? 'Envio parcial' : 'Falha ao enviar arquivos', description: err.message, variant: 'destructive' }); }
    finally { setUploading(false); }
  };


  const userName = user?.email?.split('@')[0] || 'Diogo';
  const currentInstance = instances.find(i => i.id === instanceId);

  // Mantém a conversa selecionada acessível dentro de intervalos/realtime
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  useEffect(() => { peekingRef.current = peeking; }, [peeking]);
  useEffect(() => { mobileShowChatRef.current = mobileShowChat; }, [mobileShowChat]);
  useEffect(() => { isMobileRef.current = isMobile; }, [isMobile]);

  // Conversa só conta como "vista" com aba visível, janela focada, sem
  // espiar e (no mobile) com o chat aberto. Abrir a tela não marca lida.
  const isConversationVisible = useCallback((chatId: string) => (
    document.visibilityState === 'visible' && document.hasFocus()
    && selectedRef.current?.id === chatId && peekingRef.current !== chatId
    && (!isMobileRef.current || mobileShowChatRef.current)
  ), []);
  const markChatAsRead = useCallback((chatId: string) => {
    if (!isConversationVisible(chatId)) return;
    setChats(prev => prev.map(c => c.id === chatId && c.unread_count > 0 ? { ...c, unread_count: 0 } : c));
    setSelected(prev => prev?.id === chatId && prev.unread_count > 0 ? { ...prev, unread_count: 0 } : prev);
    void supabase.from('whatsapp_chats').update({ unread_count: 0 }).eq('id', chatId)
      .then(({ error }) => { if (error) console.warn('[WhatsApp] Não foi possível marcar como lida:', error.message); });
  }, [isConversationVisible]);
  // Ao voltar o foco/visibilidade com a conversa aberta, aí sim marca lida.
  useEffect(() => {
    const onVisible = () => {
      const id = selectedRef.current?.id;
      if (id) markChatAsRead(id);
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [markChatAsRead]);

  // Cache de conversas/mensagens não sobrevive ao logout (PC compartilhado).
  const previousUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousUserIdRef.current;
    if (previous && previous !== (user?.id || null)) {
      clearWhatsAppCachesForUser(previous);
      messagesCacheRef.current.clear();
    }
    previousUserIdRef.current = user?.id || null;
  }, [user?.id]);
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        if (previousUserIdRef.current) clearWhatsAppCachesForUser(previousUserIdRef.current);
        pruneWhatsAppCaches();
        messagesCacheRef.current.clear();
      }
    });
    return () => subscription.unsubscribe();
  }, []);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  // A instância correta de qualquer operação é a da conversa aberta, nunca a
  // instância global da caixa: ao espiar conversa de outro chip, enviar pelo
  // global mandaria a mensagem pelo número errado.
  const conversationInstanceId = (chat: Chat | null | undefined): string => {
    const id = chat?.instance_id || '';
    if (!id) throw new Error('Não foi possível identificar o chip desta conversa. Reabra a conversa e tente de novo.');
    return id;
  };

  // Citação e arquivos colados não atravessam a troca de conversa.
  useEffect(() => {
    if (replyingToChatId && replyingToChatId !== selected?.id) {
      setReplyingTo(null);
      setReplyingToChatId(null);
    }
    if (clipboardChatId && clipboardChatId !== selected?.id) {
      setClipboardFiles([]);
      setClipboardChatId(null);
    }
  }, [selected?.id, replyingToChatId, clipboardChatId]);

  // Restaura a conversa e o texto não enviado por usuário, instância e conversa.
  // A chave usa a instância DA CONVERSA (espiar outro chip não mistura rascunhos).
  useEffect(() => {
    if (!user?.id || !selected?.id || !selected.instance_id) {
      activeDraftKey.current = '';
      return;
    }
    const selectionKey = `whatsapp_chat_selected_${user.id}_${selected.instance_id}`;
    const draftKey = `whatsapp_chat_draft_${user.id}_${selected.instance_id}_${selected.id}`;
    // Chave antiga usava a instância global; lê uma vez para não perder rascunho.
    const legacyDraftKey = instanceId && instanceId !== selected.instance_id
      ? `whatsapp_chat_draft_${user.id}_${instanceId}_${selected.id}` : '';
    try {
      localStorage.setItem(selectionKey, selected.id);
      activeDraftKey.current = draftKey;
      draftRestorePending.current = true;
      setText(localStorage.getItem(draftKey) || (legacyDraftKey ? localStorage.getItem(legacyDraftKey) || '' : ''));
    } catch {
      activeDraftKey.current = draftKey;
      draftRestorePending.current = true;
      setText('');
    }
  }, [selected?.id, selected?.instance_id, instanceId, user?.id]);

  useEffect(() => {
    if (!activeDraftKey.current || !selected?.id || draftRestorePending.current) {
      draftRestorePending.current = false;
      return;
    }
    try {
      if (text) localStorage.setItem(activeDraftKey.current, text);
      else localStorage.removeItem(activeDraftKey.current);
    } catch { /* armazenamento indisponível ou quota excedida */ }
  }, [text, selected?.id]);

  // Persiste o rascunho quando a aba é suspensa ou a página é fechada.
  useEffect(() => {
    const persistDraft = () => {
      if (!activeDraftKey.current || !selectedRef.current?.id) return;
      try { if (text) localStorage.setItem(activeDraftKey.current, text); else localStorage.removeItem(activeDraftKey.current); } catch { /* mantém em memória */ }
    };
    window.addEventListener('pagehide', persistDraft);
    document.addEventListener('visibilitychange', persistDraft);
    return () => { persistDraft(); window.removeEventListener('pagehide', persistDraft); document.removeEventListener('visibilitychange', persistDraft); };
  }, [text]);

  // Load instances
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    (async () => {
      // RLS limits this list to instances owned by or assigned to the current user.
      const { data, error } = await supabase.from('whatsapp_instances')
        .select('id,name,status').order('created_at').limit(100);
      if (error) {
        console.error('[WhatsApp] Falha ao carregar instâncias:', error);
        return;
      }
      if (cancelled) return;
      const list = (data as Instance[]) || [];
      setInstances(list);

      // A instância escolhida é individual por usuário e deve sobreviver
      // ao sair do menu, voltar ou recarregar a página.
      const storageKey = `whatsapp_chat_instance_${user.id}`;
      const savedId = localStorage.getItem(storageKey);
      const savedInstance = list.find((item) => item.id === savedId);
      const defaultInstance = savedInstance?.id
        || list.find((item) => item.status === 'connected')?.id
        || list[0]?.id
        || '';
      setInstanceId(defaultInstance);

      // A instância usada na última Nova conversa é uma preferência separada
      // da instância atualmente aberta na caixa de entrada.
      const newChatStorageKey = `whatsapp_new_chat_instance_${user.id}`;
      const savedNewChatId = localStorage.getItem(newChatStorageKey);
      const savedNewChatInstance = list.find((item) => item.id === savedNewChatId);
      setNewChatInstanceId(savedNewChatInstance?.id || defaultInstance);
    })();
    return () => { cancelled = true; };
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || !instanceId) return;
    localStorage.setItem(`whatsapp_chat_instance_${user.id}`, instanceId);
  }, [instanceId, user?.id]);

  useEffect(() => {
    if (!user?.id || !newChatInstanceId) return;
    try {
      localStorage.setItem(`whatsapp_new_chat_instance_${user.id}`, newChatInstanceId);
    } catch { /* armazenamento indisponível */ }
  }, [newChatInstanceId, user?.id]);


  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(messageFlagKey) || '{}');
      setPinnedMessageIds(Array.isArray(saved.pinned) ? saved.pinned : []);
      setFavoriteMessageIds(Array.isArray(saved.favorites) ? saved.favorites : []);
    } catch { setPinnedMessageIds([]); setFavoriteMessageIds([]); }
    setSelectedMessageIds([]);
  }, [messageFlagKey]);

  const saveMessageFlags = (pinned: string[], favorites: string[]) => {
    setPinnedMessageIds(pinned);
    setFavoriteMessageIds(favorites);
    try { localStorage.setItem(messageFlagKey, JSON.stringify({ pinned, favorites })); } catch { /* localStorage indisponível */ }
  };

  const handleMessageAction = async (action: string, message: Message) => {
    const content = (message.text || '').trim();
    const copyContent = content || message.media_url || '';
    try {
      if (action === 'details') { setMessageDetails(message); return; }
      if (action === 'delete') {
        if (message.id.startsWith('temp-')) throw new Error('Aguarde o envio terminar antes de excluir a mensagem.');
        const confirmed = window.confirm('Excluir esta mensagem do histórico do CRM? Se ela também foi apagada no celular, a sincronização será refletida aqui.');
        if (!confirmed) return;
        // Marcador persistente impede que a sincronização remota ressuscite a mensagem.
        const { error } = await supabase.from('whatsapp_messages')
          .update({ text: '[crm_deleted]', status: 'deleted', raw: { crm_deleted: true, deleted_at: new Date().toISOString() } })
          .eq('id', message.id);
        if (error) throw error;
        setMessages(prev => prev.filter(item => item.id !== message.id));
        messagesRef.current = messagesRef.current.filter(item => item.id !== message.id);
        setPinnedMessageIds(prev => prev.filter(id => id !== message.id));
        setFavoriteMessageIds(prev => prev.filter(id => id !== message.id));
        setSelectedMessageIds(prev => prev.filter(id => id !== message.id));
        toast({ title: 'Mensagem removida do histórico do CRM' });
        return;
      }
      if (action === 'reply') { setReplyingTo(message); setReplyingToChatId(message.chat_id || selectedRef.current?.id || null); window.setTimeout(() => inputRef.current?.focus(), 50); return; }
      if (action === 'copy') {
        if (!copyContent) return toast({ title: 'Nada para copiar' });
        await navigator.clipboard.writeText(copyContent);
        toast({ title: 'Copiado para a área de transferência' }); return;
      }
      if (action === 'forward') {
        if (!content && !message.media_url) return toast({ title: 'Conteúdo indisponível', description: 'Esta mensagem não tem texto nem mídia acessível.' });
        setSelectionMode(true);
        setSelectedMessageIds(prev => prev.includes(message.id) ? prev : [...prev, message.id]);
        toast({ title: 'Modo de seleção ativado', description: 'Marque as caixas das outras mensagens e depois clique em Encaminhar.' });
        return;
      }
      if (action === 'pin') {
        const next = pinnedMessageIds.includes(message.id) ? pinnedMessageIds.filter(id => id !== message.id) : [...pinnedMessageIds, message.id];
        saveMessageFlags(next, favoriteMessageIds);
        toast({ title: next.includes(message.id) ? 'Mensagem fixada no CRM' : 'Mensagem desafixada' }); return;
      }
      if (action === 'favorite') {
        const next = favoriteMessageIds.includes(message.id) ? favoriteMessageIds.filter(id => id !== message.id) : [...favoriteMessageIds, message.id];
        saveMessageFlags(pinnedMessageIds, next);
        toast({ title: next.includes(message.id) ? 'Mensagem favoritada' : 'Favorito removido' }); return;
      }
      if (action === 'select') {
        setSelectionMode(true);
        setSelectedMessageIds(prev => prev.includes(message.id) ? prev.filter(id => id !== message.id) : [...prev, message.id]); return;
      }
      if (action === 'save' || action === 'open') {
        let url = message.media_url || '';
        if (!url && content) url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
        if (!url) return toast({ title: 'Conteúdo indisponível' });
        if (action === 'open') {
          // Abrir a janela sincronamente para evitar bloqueio de pop-up e renovar
          // links assinados expirados antes de navegar para o arquivo.
          const popup = window.open('about:blank', '_blank');
          if (!popup) throw new Error('Permita pop-ups para abrir arquivos do WhatsApp.');
          popup.opener = null;
          try {
            const needsResolve = !!message.media_url && (
              /localhost:3000\/api\/files\//i.test(message.media_url) ||
              /\/storage\/v1\/object\/(sign|public)\/chat-media\//i.test(message.media_url)
            );
            if (needsResolve && selected?.instance_id) {
              const resolved = await waha.resolveMedia(selected.instance_id, message.id);
              if (typeof resolved?.url === 'string' && resolved.url) {
                url = resolved.url;
                setMessages(current => current.map(item => item.id === message.id ? { ...item, media_url: url } : item));
              }
            }
            popup.location.replace(url);
          } catch (openError) {
            popup.close();
            throw openError;
          }
          return;
        }
        if (message.media_url) {
          // Nunca baixar diretamente a URL original da WAHA: ela pode conter localhost.
          // Resolve/arquiva a mídia no storage privado do CRM antes do download.
          url = await resolveChatMediaUrl(message);
          const response = await fetch(url);
          if (!response.ok) throw new Error('Não foi possível baixar a mídia.');
          url = URL.createObjectURL(await response.blob());
        }
        const anchor = document.createElement('a');
        anchor.href = url;
        const fallbackExt = (message.media_mime || '').split('/')[1]?.split(';')[0] || 'bin';
        anchor.download = message.media_url ? (message.media_filename || ('whatsapp-arquivo-' + message.id + '.' + fallbackExt)) : ('mensagem-whatsapp-' + message.id + '.txt');
        document.body.appendChild(anchor); anchor.click(); anchor.remove();
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        return;
      }
      if (action === 'share') {
        if (navigator.share) await navigator.share({ title: 'Mensagem do WhatsApp', text: content || undefined, url: message.media_url || undefined });
        else if (copyContent) { await navigator.clipboard.writeText(copyContent); toast({ title: 'Conteúdo copiado para compartilhar' }); }
        else toast({ title: 'Nada para compartilhar' });
      }
    } catch (error: any) {
      toast({ title: 'Não foi possível executar a ação', description: error?.message || 'Tente novamente.', variant: 'destructive' });
    }
  };

  // Load quick replies
  useEffect(() => {
    if (!user) return;
    supabase.from('whatsapp_quick_replies').select('*').order('created_at').limit(200).then(({ data }) => setQuickReplies((data as QuickReply[]) || []));
  }, [user]);

  // Não lidas por instância: Realtime é prioritário; fallback mais espaçado e com debounce.
  useEffect(() => {
    let running = false;
    let pending = false;
    let realtimeTimer: number | undefined;
    const load = async () => {
      if (running) { pending = true; return; }
      running = true;
      try {
        const { data, error } = await supabase.from('whatsapp_chats')
          .select('instance_id,unread_count').gt('unread_count', 0).order('last_message_at', { ascending: false }).limit(1000);
        if (error) throw error;
        const map: Record<string, number> = {};
        (data as { instance_id: string; unread_count: number }[] | null)?.forEach(r => {
          map[r.instance_id] = (map[r.instance_id] || 0) + (r.unread_count || 0);
        });
        setInstanceUnread(map);
      } catch (error) {
        console.warn('[WhatsApp] Não foi possível atualizar os contadores de não lidas:', error);
      } finally {
        running = false;
        if (pending) { pending = false; void load(); }
      }
    };
    const scheduleLoad = () => {
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      realtimeTimer = window.setTimeout(() => { void load(); }, 350);
    };
    void load();
    const ch = supabase.channel('wa-unread-global')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_chats' }, scheduleLoad)
      .subscribe();
    const poll = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 300000);
    // Alternar de aba não deve disparar uma consulta global. Realtime continua ativo;
    // a sincronização de retorno só ocorre após uma ausência prolongada.
    let lastVisibleSync = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastVisibleSync < 300000) return;
      lastVisibleSync = Date.now();
      void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(poll);
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(ch);
    };
  }, []);

  // Cache-first: evita caixa vazia enquanto a consulta remota está em andamento.
  const loadChats = async () => {
    const loadSequence = ++chatsLoadSequenceRef.current;
    const cacheScope = inboxAllInstances ? 'all' : (instanceId || 'none');
    const chatCacheKey = user?.id ? `whatsapp_chats_cache_${user.id}_${cacheScope}` : '';
    if (chatCacheKey && chats.length === 0) {
      const cachedRows = readWhatsAppCache<Chat[]>(chatCacheKey);
      if (Array.isArray(cachedRows) && cachedRows.length) {
        setChats(cachedRows);
        setChatsLoaded(true);
      }
    }
    const visibleInstanceIds = inboxAllInstances ? instances.map(instance => instance.id) : (instanceId ? [instanceId] : []);
    if (visibleInstanceIds.length === 0) { setChats([]); setSelected(null); setMessages([]); setChatsLoaded(false); return; }
    let { data, error } = await supabase.from('whatsapp_chats').select('*')
      .in('instance_id', visibleInstanceIds).eq('archived', false)
      .not('last_message_at', 'is', null).order('is_pinned', { ascending: false })
      .order('last_message_at', { ascending: false }).limit(500);
    if (error && loadSequence === chatsLoadSequenceRef.current) {
      console.warn('[WhatsApp] Falha inicial ao carregar conversas; nova tentativa:', error.message);
      await new Promise(resolve => window.setTimeout(resolve, 700));
      if (loadSequence !== chatsLoadSequenceRef.current) return;
      const retry = await supabase.from('whatsapp_chats').select('*')
        .in('instance_id', visibleInstanceIds).eq('archived', false)
        .not('last_message_at', 'is', null).order('is_pinned', { ascending: false })
        .order('last_message_at', { ascending: false }).limit(500);
      data = retry.data;
      error = retry.error;
    }
    if (loadSequence !== chatsLoadSequenceRef.current) return;
    if (error) {
      console.error('[WhatsApp] Falha ao carregar conversas:', error);
      toast({ title: 'Não foi possível carregar as conversas', description: error.message, variant: 'destructive' });
      return;
    }
    // Aguardando/Resolvidos são derivados do fluxo do bot e do ciclo de atendimento fechado.
    // Não lidos ou sem responsável, por si só, não alteram o estado do atendimento.
    const rawRows = (data || []) as Chat[];
    let sourceRows = rawRows;
    if (rawRows.length > 0) {
      const chatIds = rawRows.map(chat => chat.id);
      const [flowResult, serviceResult] = await Promise.all([
        (supabase as any).from('whatsapp_flow_sessions').select('chat_id,status').in('chat_id', chatIds).limit(500),
        (supabase as any).from('whatsapp_service_sessions').select('chat_id,started_at,closed_at').in('chat_id', chatIds).limit(500),
      ]);
      if (loadSequence !== chatsLoadSequenceRef.current) return;
      if (flowResult.error || serviceResult.error) {
        console.warn('[WhatsApp] Não foi possível atualizar o estado das filas:', flowResult.error?.message || serviceResult.error?.message);
        const previousStates = new Map(chats.map(chat => [chat.id, chat.inbox_state]));
        sourceRows = rawRows.map(chat => ({ ...chat, inbox_state: previousStates.get(chat.id) || 'open' }));
      } else {
        const inboxStates = deriveWhatsAppInboxStates(
          rawRows.map(chat => ({ id: chat.id, is_group: isGroupChat(chat) })),
          (flowResult.data || []) as { chat_id: string; status: string | null }[],
          (serviceResult.data || []) as { chat_id: string; started_at: string | null; closed_at: string | null }[],
        );
        sourceRows = rawRows.map(chat => ({ ...chat, inbox_state: inboxStates[chat.id] || 'open' }));
      }
    }
    if (loadSequence !== chatsLoadSequenceRef.current) return;
    // Proteção contra JID @c.us e LID do mesmo telefone aparecendo duas vezes.
    const unique = new Map<string, Chat>();
    for (const sourceRow of sourceRows) {
      // Corrige apenas a repetição exata de um telefone; mantém o JID remoto intacto.
      const row = { ...sourceRow, contact_number: sourceRow.is_group ? sourceRow.contact_number : collapseRepeatedPhoneDigits(sourceRow.contact_number || '') };
      if (!row.wa_chat_id || row.wa_chat_id === 'status@broadcast' || row.wa_chat_id.endsWith('@newsletter') || row.wa_chat_id.endsWith('@broadcast')) continue;
      const jid = String(row.wa_chat_id || '').trim().toLowerCase();
      const jidPhone = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : '';
      const phone = canonicalWhatsAppPhone(row.contact_number || jidPhone);
      const instanceKey = row.instance_id || 'unknown-instance';
      const group = !!row.is_group || jid.endsWith('@g.us');
      const key = group
        ? `group:${instanceKey}:${jid}`
        : phone.length >= 9
          ? `phone:${instanceKey}:${phone}`
          : jid ? `jid:${instanceKey}:${jid}` : `chat:${row.id}`;
      const previous = unique.get(key);
      if (!previous) { unique.set(key, row); continue; }
      const rowTime = new Date(row.last_message_at || 0).getTime();
      const previousTime = new Date(previous.last_message_at || 0).getTime();
      const rowHasName = hasRealName(row);
      const previousHasName = hasRealName(previous);
      const rowIsLid = row.wa_chat_id.endsWith('@lid');
      const previousIsLid = previous.wa_chat_id.endsWith('@lid');
      // Prefira o LID para que a conversa aberta aponte para o histórico usado pela WAHA.
      // Só compara nome/recência quando ambos os registros usam o mesmo tipo de identificador.
      const preferRow = (rowIsLid && !previousIsLid) ||
        (rowIsLid === previousIsLid && ((rowHasName && !previousHasName) ||
          (rowHasName === previousHasName && ((!!row.is_pinned && !previous.is_pinned) ||
            (!!row.is_pinned === !!previous.is_pinned && rowTime > previousTime)))));
      const winner = preferRow ? row : previous;
      unique.set(key, {
        ...winner,
        unread_count: Math.max(previous.unread_count || 0, row.unread_count || 0),
        contact_name: winner.contact_name || (preferRow ? previous.contact_name : row.contact_name),
        avatar_url: winner.avatar_url || previous.avatar_url || row.avatar_url,
      });
    }
    const list = [...unique.values()].sort((a, b) => {
      if (!!a.is_pinned !== !!b.is_pinned) return a.is_pinned ? -1 : 1;
      return new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime();
    });
    setChats(list);
    setChatsLoaded(true);
    if (chatCacheKey) writeWhatsAppCache(chatCacheKey, list);
    // Ao trocar de instância, nunca manter a conversa da instância anterior aberta.
    // Recargas (realtime/poll) NUNCA arrancam o usuário da conversa aberta:
    // trocar a seleção só é permitido na carga inicial ou quando o usuário
    // troca de instância manualmente (conversa fora das instâncias visíveis).
    const cur = selectedRef.current;
    const isInitialLoad = !chatsInitialLoadDoneRef.current;
    chatsInitialLoadDoneRef.current = true;
    if (cur && (inboxAllInstances ? visibleInstanceIds.includes(cur.instance_id) : cur.instance_id === instanceId)) {
      const fresh = list.find(c => c.id === cur.id)
        || (!cur.is_group ? list.find(c => !c.is_group && c.instance_id === cur.instance_id &&
          canonicalWhatsAppPhone(c.contact_number || '') === canonicalWhatsAppPhone(cur.contact_number || '')) : undefined);
      if (fresh) {
        if (fresh.id !== cur.id && user?.id) {
          // O registro deduplicado mudou de id: migra o rascunho para não órfão.
          try {
            const oldKey = `whatsapp_chat_draft_${user.id}_${cur.instance_id}_${cur.id}`;
            const newKey = `whatsapp_chat_draft_${user.id}_${fresh.instance_id}_${fresh.id}`;
            const draft = localStorage.getItem(oldKey);
            if (draft && !localStorage.getItem(newKey)) localStorage.setItem(newKey, draft);
            localStorage.removeItem(oldKey);
          } catch { /* rascunho é auxiliar */ }
        }
        const visibleFresh = isConversationVisible(fresh.id) ? { ...fresh, unread_count: 0 } : fresh;
        if (visibleFresh.unread_count === 0 && fresh.unread_count > 0) markChatAsRead(fresh.id);
        setSelected(prev => prev && prev.id === visibleFresh.id ? { ...prev, ...visibleFresh } : visibleFresh);
      }
      else if (isInitialLoad) {
        const fallbackChat = list[0] || null;
        setSelected(fallbackChat);
        if (fallbackChat) setInstanceId(fallbackChat.instance_id);
      }
      // Recarga sem a conversa na lista (arquivada, fora do limite, dedupe):
      // mantém a conversa aberta como está.
    } else {
      let savedChatId = '';
      try { savedChatId = user?.id ? localStorage.getItem(`whatsapp_chat_selected_${user.id}_${instanceId}`) || '' : ''; } catch { /* armazenamento indisponível */ }
      const savedChat = sourceRows.find(chat => chat.id === savedChatId);
      const savedPhone = savedChat && !savedChat.is_group ? canonicalWhatsAppPhone(savedChat.contact_number || '') : '';
      const restored = list.find(chat => chat.id === savedChatId)
        || (savedPhone ? list.find(chat => chat.instance_id === instanceId && !chat.is_group && canonicalWhatsAppPhone(chat.contact_number || '') === savedPhone) : undefined);
      const nextSelected = restored || list[0] || null;
      setSelected(nextSelected);
      if (nextSelected) setInstanceId(nextSelected.instance_id);
      setMessages([]);
    }
  };

  const togglePin = async (chat: Chat) => {
    const pinnedCount = chats.filter(c => c.is_pinned).length;
    if (!chat.is_pinned && pinnedCount >= 5) {
      toast({ title: 'Limite atingido', description: 'Você pode fixar no máximo 5 conversas.', variant: 'destructive' });
      return;
    }
    const newVal = !chat.is_pinned;
    try {
      const { error } = await supabase.from('whatsapp_chats').update({ is_pinned: newVal }).eq('id', chat.id);
      if (error) throw error;
      setChats(prev => prev.map(c => c.id === chat.id ? { ...c, is_pinned: newVal } : c));
      if (selected?.id === chat.id) setSelected(prev => prev ? { ...prev, is_pinned: newVal } : prev);
      toast({ title: newVal ? 'Conversa fixada' : 'Conversa desafixada' });
    } catch (e: any) {
      toast({ title: 'Erro ao fixar', description: e.message, variant: 'destructive' });
    }
  };

  // Solicita permissão para notificações push
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }, []);

  const showPushNotification = (chat: Chat, msg: string) => {
    if ('Notification' in window && Notification.permission === 'granted') {
      const title = chat.contact_name || chat.contact_number;
      new Notification(title, {
        body: msg,
        icon: chat.avatar_url || '/favicon.ico',
      });
    }
  };

  useEffect(() => { setChatsLoaded(false); void loadChats(); }, [instanceId, instances, inboxAllInstances]);


  // Realtime chats (com debounce para evitar recargas em rajada)
  useEffect(() => {
    if (!instanceId) return;
    let t: number | null = null;
    const schedule = () => {
      if (t) window.clearTimeout(t);
      t = window.setTimeout(() => loadChats(), 400);
    };
    const channel = supabase.channel(`wa-chats-${inboxAllInstances ? 'all' : instanceId}`);
    const ch = (inboxAllInstances
      ? channel.on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_chats' }, schedule)
      : channel.on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_chats', filter: `instance_id=eq.${instanceId}` }, schedule)
    ).subscribe();
    // Fallback: garante atualização mesmo se o realtime cair
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadChats();
    }, 300000);
    let lastVisibleSync = Date.now();
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastVisibleSync < 300000) return;
      lastVisibleSync = Date.now();
      void loadChats();
    };
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      if (t) window.clearTimeout(t);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      supabase.removeChannel(ch);
    };
  }, [instanceId, inboxAllInstances, instances]);


  // Controla a rolagem no viewport real, sem deslocar a página inteira.
  const getMessagesViewport = () => messagesViewportRef.current;
  const isMessagesViewportNearBottom = (threshold = 120) => {
    const viewport = getMessagesViewport();
    if (!viewport) return true;
    return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= threshold;
  };
  const scrollToBottom = (smooth = false) => {
    const viewport = messagesViewportRef.current;
    if (!viewport) return;
    viewport.scrollTo({ top: viewport.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  // Ao abrir/trocar conversa inicia no fim. Não reagir a cada alteração de messages:
  // isso roubava o scroll manual do usuário enquanto lia mensagens antigas.
  useEffect(() => {
    if (!selected) return;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      scrollToBottom(false);
      secondFrame = window.requestAnimationFrame(() => scrollToBottom(false));
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [selected?.id]);

  // Load messages (últimas 80, ordem crescente na tela — muito mais rápido)
  // Sincroniza a conversa com o funil SPC: resolve vínculos antigos pelo telefone
  // quando houver exatamente um lead correspondente, registra a interação e move
  // somente leads novos para "em_negociacao" (sem reabrir vendas/perdas/retornos).
  // Busca leads por telefone COM filtro no servidor (nunca baixar a tabela
  // inteira): ilike nos últimos dígitos reduz os candidatos e o filtro exato
  // continua no cliente. Limite explícito evita truncamento silencioso.
  const queryLeadsByPhone = async (digits: string, columns: string) => {
    const last8 = digits.slice(-8);
    const last4 = digits.slice(-4);
    return supabase.from('leads').select(columns)
      .or(`phone.ilike.%${last8}%,whatsapp.ilike.%${last8}%,phone.ilike.%${last4},whatsapp.ilike.%${last4}`)
      .order('created_at', { ascending: false }).limit(100);
  };

  const touchLeadInteraction = useCallback(async (chat: Chat | null | undefined, timestamp?: string) => {
    if (!chat) return;
    const parsed = timestamp ? new Date(timestamp) : new Date();
    const interactionAt = Number.isFinite(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString();
    let leadId = chat.lead_id || null;
    let matchedLead: { id: string; status: string | null; funnel: string | null } | null = null;

    const normalizeLeadPhone = (value: string) => {
      let digits = onlyDigits(value);
      if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
      if (digits.length === 11 && digits[2] === '9') digits = digits.slice(0, 2) + digits.slice(3);
      return digits;
    };

    if (!leadId) {
      const contactPhone = normalizeLeadPhone(chat.contact_number || '');
      if (contactPhone.length < 10 || chat.is_group) return;
      const { data: leads, error: lookupError } = await queryLeadsByPhone(contactPhone, 'id,phone,whatsapp,status,funnel');
      if (lookupError) {
        console.warn('[WhatsApp] Não foi possível localizar lead para sincronização:', lookupError.message);
        return;
      }
      const matches = (leads || []).filter((lead: any) => {
        const numbers = [normalizeLeadPhone(lead.phone || ''), normalizeLeadPhone(lead.whatsapp || '')].filter(Boolean);
        return numbers.some(number => number === contactPhone ||
          (number.length >= 10 && contactPhone.length >= 10 && number.slice(-10) === contactPhone.slice(-10)));
      });
      const uniqueMatches = Array.from(new Map<string, any>(matches.map((lead: any) => [lead.id, lead] as [string, any])).values());
      // Não vincular automaticamente quando o número aponta para mais de um cadastro.
      if (uniqueMatches.length !== 1) return;
      matchedLead = uniqueMatches[0];
      leadId = matchedLead.id;
    }

    const { data: currentLead, error: leadLookupError } = matchedLead
      ? { data: matchedLead, error: null }
      : await supabase.from('leads').select('id,status,funnel').eq('id', leadId).maybeSingle();
    if (leadLookupError || !currentLead) {
      if (leadLookupError) console.warn('[WhatsApp] Não foi possível carregar o lead:', leadLookupError.message);
      return;
    }

    const nextStatus = currentLead.funnel === 'spc' && currentLead.status === 'lead_novo'
      ? 'em_negociacao'
      : currentLead.status;
    const { error: updateError } = await supabase.from('leads').update({
      last_interaction_at: interactionAt,
      ...(nextStatus && nextStatus !== currentLead.status ? { status: nextStatus } : {}),
    }).eq('id', leadId);
    if (updateError) {
      console.warn('[WhatsApp] Não foi possível sincronizar a interação do lead:', updateError.message);
      return;
    }

    if (!chat.lead_id) {
      const { error: linkError } = await (supabase as any).from('whatsapp_chats')
        .update({ lead_id: leadId, funnel_stage: nextStatus || currentLead.status })
        .eq('id', chat.id);
      if (linkError) {
        console.warn('[WhatsApp] Lead atualizado, mas não foi possível vincular a conversa:', linkError.message);
      } else {
        setSelected(prev => prev?.id === chat.id ? { ...prev, lead_id: leadId, funnel_stage: nextStatus || currentLead.status } : prev);
        setChats(prev => prev.map(item => item.id === chat.id
          ? { ...item, lead_id: leadId, funnel_stage: nextStatus || currentLead.status }
          : item));
      }
    } else if (nextStatus && nextStatus !== chat.funnel_stage) {
      const { error: stageError } = await (supabase as any).from('whatsapp_chats')
        .update({ funnel_stage: nextStatus }).eq('id', chat.id);
      if (stageError) console.warn('[WhatsApp] Não foi possível atualizar a etapa da conversa:', stageError.message);
      setSelected(prev => prev?.id === chat.id ? { ...prev, funnel_stage: nextStatus } : prev);
      setChats(prev => prev.map(item => item.id === chat.id ? { ...item, funnel_stage: nextStatus } : item));
    }
  }, []);

  const loadMessages = useCallback(async (chatId: string, silent = false) => {
    const loadStartedAt = Date.now();
    // Impede uma consulta antiga ou lenta de sobrescrever o histórico da conversa atual.
    const loadSequence = ++messageLoadSequenceRef.current;
    const { data, error } = await supabase.from('whatsapp_messages')
      .select('id,chat_id,from_me,text,message_type,status,timestamp,media_url,media_mime,media_filename,wa_message_id,reply_to,sender,raw')
      .eq('chat_id', chatId).order('timestamp', { ascending: false }).limit(80);
    if (error) {
      console.warn('[WhatsApp] Falha ao carregar mensagens; mantendo o histórico atual:', error.message);
      return;
    }
    if (loadSequence !== messageLoadSequenceRef.current || messagesChatIdRef.current !== chatId) return;
    // Repara links históricos localhost da WAHA: arquiva no bucket privado e gera URL temporária.
    const sourceMessages = ((data as Message[]) || []).filter(message => message.text !== '[crm_deleted]');
    const previousById = new Map(messagesRef.current.map(message => [message.id, message]));
    // Primeiro renderiza o histórico vindo do Supabase sem esperar a recuperação
    // de anexos. A resolução de mídia acontece em segundo plano para não atrasar
    // mensagens de texto quando WAHA/Storage estiverem lentos.
    const resolvedItems: Message[] = sourceMessages.map(message => {
      const previous = previousById.get(message.id);
      const url = message.media_url || '';
      const isLocal = /localhost:3000\/api\/files\//i.test(url);
      const isSigned = /\/storage\/v1\/object\/sign\/chat-media\//i.test(url);
      if (message.raw?.crm_media_too_large === true) return { ...message, media_url: null };
      if ((isLocal || isSigned) && previous?.media_url && !/localhost:3000\/api\/files\//i.test(previous.media_url)) {
        return { ...message, media_url: previous.media_url };
      }
      return message;
    });
    const list = resolvedItems.sort((a, b) => {
      const at = Date.parse(a.timestamp || '');
      const bt = Date.parse(b.timestamp || '');
      const av = Number.isFinite(at) ? at : 0;
      const bv = Number.isFinite(bt) ? bt : 0;
      return av - bv || String(a.id).localeCompare(String(b.id));
    });
    // Marcadores internos de exclusão nunca aparecem na interface.
    const sortedList = list;
    const orderedList = sortedList
      .filter(message => message.text !== '[crm_deleted]')
      .slice()
      .sort((a, b) => {
        const at = Date.parse(a.timestamp || '');
        const bt = Date.parse(b.timestamp || '');
        const av = Number.isFinite(at) ? at : 0;
        const bv = Number.isFinite(bt) ? bt : 0;
        return av - bv || String(a.id).localeCompare(String(b.id));
      });
    const previous = messagesRef.current;
    // Um evento Realtime pode chegar depois que a consulta começou, mas antes de ela terminar.
    // Preserva mensagens recentes recebidas durante a consulta para evitar que sumam até o próximo polling.
    const loadedIds = new Set(orderedList.map(message => message.id));
    const loadedRemoteIds = new Set(orderedList.map(message => message.wa_message_id).filter(Boolean));
    const oldestLoadedAt = orderedList.length ? Date.parse(orderedList[0].timestamp || '') : Number.NaN;
    const concurrentMessages = previous.filter(message => {
      if (message.id.startsWith('temp-') || message.text === '[crm_deleted]') return false;
      if (loadedIds.has(message.id) || (message.wa_message_id && loadedRemoteIds.has(message.wa_message_id))) return false;
      const timestamp = Date.parse(message.timestamp || '');
      if (!Number.isFinite(timestamp)) return false;
      return Number.isFinite(oldestLoadedAt) ? timestamp >= oldestLoadedAt : timestamp >= loadStartedAt;
    });
    const merged = dropConfirmedTemps(deduplicateMessages([...orderedList, ...concurrentMessages]), previous)
      .sort((a, b) => {
        const at = Date.parse(a.timestamp || '');
        const bt = Date.parse(b.timestamp || '');
        return (Number.isFinite(at) ? at : 0) - (Number.isFinite(bt) ? bt : 0) || String(a.id).localeCompare(String(b.id));
      });
    // Mantém a última lista já resolvida em memória e no navegador para reabrir instantaneamente.
    // Chave pela instância da conversa; bolha otimista 'temp-' nunca vai ao cache.
    const cacheInstanceId = selected?.instance_id || instanceId;
    const persistable = merged.filter(message => !message.id.startsWith('temp-'));
    const cacheKey = `${user?.id || 'anonymous'}:${cacheInstanceId}:${chatId}`;
    messagesCacheRef.current.set(cacheKey, persistable);
    if (user?.id) writeWhatsAppCache(`whatsapp_messages_cache_${user.id}_${cacheInstanceId}_${chatId}`, persistable);
    const changed = previous.length !== merged.length || previous.some((message, index) => {
      const next = merged[index];
      return !next || message.id !== next.id || message.text !== next.text || message.status !== next.status || message.media_url !== next.media_url;
    });
    if (changed) {
      messagesRef.current = merged;
      // Usa a lista reconciliada (inclui eventos Realtime que chegaram durante a consulta),
      // e preserva mensagens recebidas entre o snapshot e o commit do estado.
      setMessages(current => {
        const knownIds = new Set(merged.map(message => message.id));
        const knownRemoteIds = new Set(merged.map(message => message.wa_message_id).filter(Boolean));
        const lateMessages = current.filter(message => {
          if (message.id.startsWith('temp-') || message.text === '[crm_deleted]') return false;
          if (knownIds.has(message.id) || (message.wa_message_id && knownRemoteIds.has(message.wa_message_id))) return false;
          const timestamp = Date.parse(message.timestamp || '');
          if (!Number.isFinite(timestamp)) return false;
          return Number.isFinite(oldestLoadedAt) ? timestamp >= oldestLoadedAt : timestamp >= loadStartedAt;
        });
        return dropConfirmedTemps(deduplicateMessages([...merged, ...lateMessages]), current);
      });
    }
    // Recupera anexos depois que o histórico já foi renderizado.
    // Assim uma mídia lenta/não disponível nunca bloqueia o restante do chat.
    if (selected?.instance_id) {
      const pendingMedia = sourceMessages.filter(message => {
        const url = message.media_url || '';
        return message.raw?.crm_media_too_large !== true &&
          (/localhost:3000\/api\/files\//i.test(url) || /\/storage\/v1\/object\/sign\/chat-media\//i.test(url)) &&
          (!previousById.get(message.id)?.media_url ||
            /localhost:3000\/api\/files\//i.test(previousById.get(message.id)?.media_url || ''));
      }).slice(0, 20);
      void (async () => {
        for (const message of pendingMedia) {
          if (loadSequence !== messageLoadSequenceRef.current || messagesChatIdRef.current !== chatId) return;
          try {
            const result = await waha.resolveMedia(selected.instance_id, message.id);
            if (typeof result?.url !== 'string' || !result.url) continue;
            if (loadSequence !== messageLoadSequenceRef.current || messagesChatIdRef.current !== chatId) return;
            const updated = messagesRef.current.map(item => item.id === message.id ? { ...item, media_url: result.url } : item);
            messagesRef.current = updated;
            setMessages(current => current.map(item => item.id === message.id ? { ...item, media_url: result.url } : item));
            messagesCacheRef.current.set(`${user?.id || 'anonymous'}:${selected.instance_id}:${chatId}`,
              updated.filter(item => !item.id.startsWith('temp-')));
          } catch (error) {
            console.warn('[WhatsApp] Falha ao recuperar anexo em segundo plano:', message.id, error);
          }
        }
      })();
    }
    // Na carga inicial vai para a última mensagem; no polling só acompanha se novas mensagens chegaram
    // e o usuário já estava próximo do final. Ao ler mensagens antigas, preserva a posição.
    if (!silent || (changed && isMessagesViewportNearBottom())) {
      window.setTimeout(() => scrollToBottom(!silent), 100);
    }
  }, [selected?.instance_id, user?.id, instanceId]);

  useEffect(() => {
    if (!selected) return;
    const chatId = selected.id;
    // Reaproveita o histórico anterior antes de consultar Supabase/WAHA.
    // Chave pela instância da conversa; 'temp-' gravado por versões antigas é descartado.
    const cacheInstanceId = selected.instance_id || instanceId;
    const cacheKey = `${user?.id || 'anonymous'}:${cacheInstanceId}:${chatId}`;
    let cached = messagesCacheRef.current.get(cacheKey);
    if (!cached?.length && user?.id) {
      const saved = readWhatsAppCache<Message[]>(`whatsapp_messages_cache_${user.id}_${cacheInstanceId}_${chatId}`)
        || (instanceId !== cacheInstanceId ? readWhatsAppCache<Message[]>(`whatsapp_messages_cache_${user.id}_${instanceId}_${chatId}`) : null);
      if (Array.isArray(saved)) cached = deduplicateMessages(saved.filter(m => !m.id.startsWith('temp-')));
    }
    messagesChatIdRef.current = chatId;
    if (cached?.length) {
      cached = deduplicateMessages(cached);
      messagesCacheRef.current.set(cacheKey, cached);
      messagesRef.current = cached;
      setMessages(cached);
    } else {
      messagesRef.current = [];
      setMessages([]);
    }
    setSelectedMessageIds([]);
    setSelectionMode(false);
    let cancelled = false;
    // O histórico persistido no Supabase e os eventos Realtime são a fonte imediata.
    // Evita consultar WAHA ao abrir cada conversa, reduzindo latência e carga no serviço.
    const hydrateConversation = async () => { await loadMessages(chatId); };
    void hydrateConversation();

    // Foto de perfil: apenas 1 GET por conversa (Ryze /api/profile/getAccount)
    if (!selected.avatar_url && selected.instance_id && !profilePicFetched.current.has(chatId)) {
      profilePicFetched.current.add(chatId);
      const picInstanceId = selected.instance_id;
      waha.getProfilePic(picInstanceId, selected.wa_chat_id)
        .then(async (res: any) => {
          // O proxy WAHA retorna a foto no campo "url"; aceitar aliases antigos também.
          const url = res?.avatar_url || res?.url || res?.profilePictureUrl;
          if (!url) return;
          setChats(prev => prev.map(c => c.id === chatId ? { ...c, avatar_url: url } : c));
          setSelected(prev => prev && prev.id === chatId ? { ...prev, avatar_url: url } : prev);
          const { error } = await supabase.from('whatsapp_chats').update({ avatar_url: url })
            .eq('id', chatId).eq('instance_id', picInstanceId);
          if (error) console.warn('[WhatsApp] Foto carregada, mas não foi possível persistir:', error.message);
        })
        .catch(err => console.warn('[WhatsApp] Falha ao buscar foto de perfil:', err?.message));
    }

    const isSignedChatMediaUrl = (url: string) => /\/storage\/v1\/object\/sign\/chat-media\//i.test(url);
    const isReusableSignedChatMediaUrl = (url: string) => {
      if (!isSignedChatMediaUrl(url)) return false;
      try {
        const token = new URL(url).searchParams.get('token');
        const encodedPayload = token?.split('.')[1];
        if (!encodedPayload) return false;
        const normalizedPayload = encodedPayload.replace(/-/g, '+').replace(/_/g, '/');
        const paddedPayload = normalizedPayload + '='.repeat((4 - normalizedPayload.length % 4) % 4);
        const expiresAt = Number(JSON.parse(atob(paddedPayload)).exp);
        return Number.isFinite(expiresAt) && expiresAt * 1000 > Date.now() + 60_000;
      } catch {
        return false;
      }
    };
    // Eventos Realtime podem trazer de volta a URL original (curta ou localhost)
    // depois que loadMessages já renovou a mídia; preserve o link válido ou renove antes de renderizar.
    const resolveRealtimeMedia = async (message: Message): Promise<Message> => {
      const url = message.media_url || '';
      const isLocalWahaFile = /localhost:3000\/api\/files\//i.test(url);
      if (!isLocalWahaFile && !isSignedChatMediaUrl(url)) return message;
      const previous = messagesRef.current.find(item =>
        item.id === message.id || (!!message.wa_message_id && item.wa_message_id === message.wa_message_id)
      );
      if (previous?.media_url && isReusableSignedChatMediaUrl(previous.media_url)) {
        return { ...message, media_url: previous.media_url };
      }
      if (!selected.instance_id) return message;
      try {
        const resolved = await waha.resolveMedia(selected.instance_id, message.id);
        return typeof resolved?.url === 'string' && resolved.url
          ? { ...message, media_url: resolved.url }
          : message;
      } catch (error) {
        console.warn('Não foi possível renovar mídia recebida em tempo real', message.id, error);
        return message;
      }
    };

    const ch = supabase.channel(`wa-msgs-${chatId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'whatsapp_messages', filter: `chat_id=eq.${chatId}` },
        payload => {
          const incoming = payload.new as Message;
          void resolveRealtimeMedia(incoming).then(m => {
            if (cancelled || messagesChatIdRef.current !== chatId) return;
            if (!m.from_me) {
              const activeChat = selectedRef.current;
              if (activeChat?.id === chatId) void touchLeadInteraction(activeChat, m.timestamp);
              // Mensagem na conversa aberta e visível já foi vista: sem badge.
              if (isConversationVisible(chatId)) markChatAsRead(chatId);
            }
            const shouldFollowIncoming = isMessagesViewportNearBottom();
            setMessages(prev => {
              if (prev.some(x => x.id === m.id || (!!m.wa_message_id && x.wa_message_id === m.wa_message_id))) return prev;
              // descarta o balão otimista equivalente
              const cleaned = prev.filter(x => !isConfirmedOptimisticMatch(x, m));
              return deduplicateMessages([...cleaned, m]);
            });
            // Segue novas mensagens somente se o usuário já estava no fim; se estiver
            // lendo o histórico, preserva a posição para permitir scroll manual.
            if (shouldFollowIncoming) {
              requestAnimationFrame(() => scrollToBottom(false));
              window.setTimeout(() => scrollToBottom(false), 80);
            }

            // Notificação Push se não for minha e a janela estiver oculta ou outro chat selecionado
            if (!m.from_me && (document.hidden || selectedRef.current?.id !== chatId)) {
              const chat = chats.find(c => c.id === chatId);
              if (chat) showPushNotification(chat, m.text || 'Nova mensagem de mídia');
            }
          });
        })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'whatsapp_messages', filter: `chat_id=eq.${chatId}` },
        payload => {
          const incoming = payload.new as Message;
          if (incoming.text === '[crm_deleted]') {
            setMessages(prev => prev.filter(x => x.id !== incoming.id && (!incoming.wa_message_id || x.wa_message_id !== incoming.wa_message_id)));
            messagesRef.current = messagesRef.current.filter(x => x.id !== incoming.id && (!incoming.wa_message_id || x.wa_message_id !== incoming.wa_message_id));
            return;
          }
          void resolveRealtimeMedia(incoming).then(m => {
            if (cancelled || messagesChatIdRef.current !== chatId) return;
            setMessages(prev => prev.map(x => x.id === m.id ? m : x));
          });
        })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'whatsapp_messages' },
        payload => {
          const deleted = payload.old as { id?: string; chat_id?: string; wa_message_id?: string };
          if (deleted.chat_id && deleted.chat_id !== chatId) return;
          setMessages(prev => prev.filter(message =>
            message.id !== deleted.id && (!deleted.wa_message_id || message.wa_message_id !== deleted.wa_message_id)
          ));
        })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // Faz uma leitura imediata após a assinatura para fechar a janela de corrida
          // entre a consulta inicial e a conexão Realtime.
          void loadMessages(chatId, true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn('[WhatsApp] Canal Realtime de mensagens desconectado:', status, chatId);
        }
      });

    // Só marca lida se a conversa estiver realmente visível/focada (e não
    // espiando). Restaurar a última conversa ao abrir a tela não marca lida.
    if (selected.unread_count > 0) markChatAsRead(chatId);
    // Realtime é o caminho principal. Consulta curta de segurança cobre eventos perdidos
    // durante reconexões temporárias do navegador/rede.
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadMessages(chatId, true);
    }, 30000);
    let lastVisibleSync = Date.now();
    const refreshMessagesWhenVisible = () => {
      if (document.visibilityState !== 'visible' || cancelled || Date.now() - lastVisibleSync < 300000) return;
      lastVisibleSync = Date.now();
      void loadMessages(chatId, true);
    };
    document.addEventListener('visibilitychange', refreshMessagesWhenVisible);
    // Realtime e polling do Supabase mantêm a conversa atualizada sem chamadas WAHA periódicas.
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', refreshMessagesWhenVisible);
      window.clearInterval(poll);
      supabase.removeChannel(ch);
    };
  }, [selected?.id, loadMessages, instanceId, touchLeadInteraction, markChatAsRead, isConversationVisible]);

  // Persiste atualizações em tempo real no cache correto, sem associar mensagens ao chat errado.
  // Bolha otimista 'temp-' nunca é persistida: viraria "pendente" permanente ao reabrir.
  useEffect(() => {
    if (!selected?.id || messagesChatIdRef.current !== selected.id) return;
    const cacheInstanceId = selected.instance_id || instanceId;
    const cacheKey = `${user?.id || 'anonymous'}:${cacheInstanceId}:${selected.id}`;
    const currentMessages = messagesRef.current.filter(message => !message.id.startsWith('temp-'));
    messagesCacheRef.current.set(cacheKey, currentMessages);
    if (user?.id) writeWhatsAppCache(`whatsapp_messages_cache_${user.id}_${cacheInstanceId}_${selected.id}`, currentMessages);
  }, [messages, selected?.id, selected?.instance_id, instanceId, user?.id]);

  const handleSend = async () => {
    if (!text.trim() || !selected || sendInFlightRef.current) return;
    // Congela a conversa de origem: trocar de conversa durante o envio não
    // pode mudar destinatário, chip, citação nem o rascunho restaurado.
    const originChat = selected;
    const originReply = replyingToChatId === originChat.id ? replyingTo : null;
    let sendInstanceId: string;
    try {
      sendInstanceId = conversationInstanceId(originChat);
    } catch (e: any) {
      toast({ title: 'Falha ao enviar', description: e.message, variant: 'destructive' });
      return;
    }
    sendInFlightRef.current = true;
    const msg = text.trim();
    setText('');
    // Envio otimista: a mensagem aparece na hora e é reconciliada pelo realtime
    const tempId = `temp-${Date.now()}`;
    setMessages(prev => [...prev, {
      id: tempId, chat_id: originChat.id, from_me: true, text: msg,
      message_type: 'text', status: 'pending', timestamp: new Date().toISOString(), media_url: null, reply_to: originReply?.wa_message_id || null,
    }]);
    requestAnimationFrame(() => scrollToBottom(false));
    window.setTimeout(() => scrollToBottom(false), 80);
    try {
      if (!originChat.assigned_to && user) {
        const { error: assignError } = await (supabase as any).rpc('take_over_whatsapp_chat', { p_chat_id: originChat.id });
        if (assignError) throw assignError;
        setSelected(prev => prev?.id === originChat.id ? { ...prev, assigned_to: user.id } : prev);
        setChats(prev => prev.map(chat => chat.id === originChat.id ? { ...chat, assigned_to: user.id } : chat));
      }
      await waha.sendText(sendInstanceId, originChat.wa_chat_id || originChat.contact_number, msg,
        originReply?.wa_message_id || undefined,
        `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      const sentAt = new Date().toISOString();
      // Não deixa a atualização auxiliar do lead atrasar a confirmação visual do envio.
      void touchLeadInteraction(originChat);
      // A Edge Function grava a mensagem antes de responder. Descarte o balão
      // temporário e carregue a linha canônica pelo banco: comparar apenas texto
      // e horário falha quando a resposta da WAHA chega atrasada, deixando uma
      // cópia temporária ao lado da mensagem persistida.
      messagesRef.current = messagesRef.current.filter(m => m.id !== tempId);
      setMessages(prev => prev.filter(m => m.id !== tempId));
      // Erro de recarga NÃO é erro de envio: a mensagem já foi entregue.
      try {
        await loadMessages(originChat.id, true);
      } catch (reloadError) {
        console.warn('[WhatsApp] Mensagem enviada, mas a recarga falhou:', reloadError);
      }
      setChats(prev => prev.map(chat => chat.id === originChat.id
        ? { ...chat, last_message: msg, last_message_at: sentAt }
        : chat).sort((a, b) => {
          if (!!a.is_pinned !== !!b.is_pinned) return a.is_pinned ? -1 : 1;
          return new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime();
        }));
      setSelected(prev => prev?.id === originChat.id ? { ...prev, last_message: msg, last_message_at: sentAt } : prev);
      if (replyingToChatId === originChat.id) { setReplyingTo(null); setReplyingToChatId(null); }

    } catch (e: any) {
      setMessages(prev => prev.filter(m => m.id !== tempId));
      // Só devolve o texto ao campo se a conversa aberta ainda for a de origem;
      // senão grava no rascunho da origem, sem sobrescrever o da conversa atual.
      if (selectedRef.current?.id === originChat.id) {
        // Não apaga rascunho novo digitado durante o envio: devolve a
        // mensagem que falhou antes do texto atual, preservando os dois.
        setText(current => current.trim() ? `${msg}\n${current}` : msg);
      } else if (user?.id) {
        try { localStorage.setItem(`whatsapp_chat_draft_${user.id}_${originChat.instance_id}_${originChat.id}`, msg); }
        catch { /* rascunho é auxiliar */ }
      }
      toast({ title: 'Falha ao enviar', description: e.message, variant: 'destructive' });
    } finally {
      sendInFlightRef.current = false;
    }

  };

  // Reage pela API oficial da WAHA; a confirmação chega pelo webhook message.reaction.
  const handleReactToMessage = async (message: Message, emoji: string) => {
    if (!selected || !message.wa_message_id) {
      toast({ title: 'Não foi possível reagir', description: 'Esta mensagem não possui identificador remoto.', variant: 'destructive' });
      return;
    }
    const originChat = selected;
    try {
      await waha.sendReaction(conversationInstanceId(originChat), message.id, emoji);
      toast({ title: 'Reação enviada', description: emoji });
      void loadMessages(originChat.id, true);
    } catch (error: any) {
      toast({ title: 'Falha ao reagir à mensagem', description: error?.message || 'Tente novamente.', variant: 'destructive' });
    }
  };

  const updateDraftText = (value: string) => {
    setText(value);
    const key = activeDraftKey.current;
    if (!key) return;
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch { /* fallback para o estado React e o salvamento do ciclo de vida */ }
  };

  // ── Emoji ───────────────────────────────────────────────
  const insertEmoji = (emoji: string) => {
    updateDraftText(text + emoji);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  // ── Anexos (arquivo, foto, vídeo, câmera) ───────────────
  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>, mediaType: 'image' | 'video' | 'document' | 'audio') => {
    const files = Array.from(e.target.files || []); e.target.value = '';
    if (!files.length || !selected || !user) return;
    const allowed = files.filter(file => file.size <= 25 * 1024 * 1024);
    const rejected = files.length - allowed.length;
    if (rejected) toast({ title: 'Alguns arquivos são muito grandes', description: rejected + ' arquivo(s) excedem o limite de 25 MB.', variant: 'destructive' });
    if (!allowed.length) return;
    setClipboardMediaType(mediaType === 'image' || mediaType === 'video' ? mediaType : 'document');
    setClipboardChatId(selected.id);
    setClipboardFiles(prev => [...prev, ...allowed]);
  };

  // ── Gravação de áudio ───────────────────────────────────
  const sendRecordedAudio = async (blob: Blob, mime: string, originChat: Chat) => {
    setUploading(true);
    try {
      const ext = mime.includes('webm') ? 'webm' : 'm4a';
      const url = await uploadMedia(blob, `audio.${ext}`, user!.id);
      // Nota: o serviço atual (waha-proxy send_media) só expõe sendImage/
      // sendVideo/sendFile — não há endpoint de nota de voz (sendVoice/ptt).
      // O áudio vai como arquivo de áudio até o proxy suportar voz.
      await waha.sendMedia(conversationInstanceId(originChat), originChat.wa_chat_id || originChat.contact_number, url, 'audio', undefined, mime, `audio.${ext}`, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      setFailedAudio(null);
      await touchLeadInteraction(originChat);
      loadMessages(originChat.id);
      loadChats();
    } catch (err: any) {
      // Guarda o áudio para reenvio manual sem precisar regravar.
      setFailedAudio({ blob, mime, chat: originChat });
      toast({ title: 'Falha ao enviar áudio', description: (err.message || 'Tente novamente.') + ' Você pode reenviar sem regravar.', variant: 'destructive' });
    } finally { setUploading(false); }
  };

  const startRecording = async () => {
    // Trava síncrona: duplo clique não cria dois streams/microfones órfãos.
    if (!selected || recordingRef.current || recorderRef.current) return;
    recordingRef.current = true;
    // Congela a conversa/chip de origem: trocar de conversa gravando não
    // pode mandar o áudio para outro contato ou por outro número.
    const originChat = selected;
    recordingChatIdRef.current = originChat.id;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStreamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      cancelRecRef.current = false;
      rec.ondataavailable = ev => { if (ev.data.size > 0) chunksRef.current.push(ev.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        if (recordingStreamRef.current === stream) recordingStreamRef.current = null;
        if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
        recordingRef.current = false;
        recordingChatIdRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        setRecordSecs(0);
        if (cancelRecRef.current) return;
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size < 2000) {
          toast({ title: 'Áudio muito curto', description: 'Segure para gravar por mais tempo.', variant: 'destructive' });
          return;
        }
        await sendRecordedAudio(blob, mime, originChat);
      };
      rec.start();
      recorderRef.current = rec;
      setRecording(true);
      setRecordSecs(0);
      timerRef.current = window.setInterval(() => setRecordSecs(s => s + 1), 1000);
    } catch {
      recordingRef.current = false;
      recordingChatIdRef.current = null;
      recordingStreamRef.current?.getTracks().forEach(t => t.stop());
      recordingStreamRef.current = null;
      toast({ title: 'Microfone indisponível', description: 'Permita o acesso ao microfone no navegador.', variant: 'destructive' });
    }
  };

  const stopRecording = (cancel = false) => {
    cancelRecRef.current = cancel;
    if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
    else {
      recordingStreamRef.current?.getTracks().forEach(t => t.stop());
      recordingStreamRef.current = null;
      recordingRef.current = false;
      setRecording(false);
    }
  };

  // Trocar de conversa ou sair da tela cancela a gravação e desliga o microfone.
  useEffect(() => {
    if (recordingChatIdRef.current && recordingChatIdRef.current !== selected?.id) stopRecording(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);
  useEffect(() => () => {
    cancelRecRef.current = true;
    try { if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop(); } catch { /* já parado */ }
    recordingStreamRef.current?.getTracks().forEach(t => t.stop());
    if (timerRef.current) window.clearInterval(timerRef.current);
  }, []);

  // Persiste o contato quando nome e telefone já foram informados.
  const saveNewChatContact = async () => {
    const name = newChatName.trim();
    const digits = collapseRepeatedPhoneDigits(newChatNumber);
    if (!name || digits.length < 10 || digits.length > 13 || !newChatInstanceId) return;
    const number = digits.length <= 11 ? `55${digits}` : digits;
    const phone = canonicalWhatsAppPhone(number);
    if (phone.length < 10 || phone.length > 13) return;
    try {
      const { error } = await supabase.from('whatsapp_contacts').upsert({
        instance_id: newChatInstanceId, wa_number: phone, name, push_name: null,
        avatar_url: null, is_group: false, updated_at: new Date().toISOString(),
      }, { onConflict: 'instance_id,wa_number' });
      if (error) throw error;
      const { data: existing, error: lookupError } = await supabase.from('whatsapp_chats')
        .select('id').eq('instance_id', newChatInstanceId).eq('wa_chat_id', `${number}@c.us`).maybeSingle();
      if (lookupError) throw lookupError;
      if (existing?.id) {
        const { error: chatError } = await supabase.from('whatsapp_chats')
          .update({ contact_name: name, contact_number: phone, updated_at: new Date().toISOString() })
          .eq('id', existing.id);
        if (chatError) throw chatError;
      }
    } catch (error: any) {
      toast({ title: 'Não foi possível salvar o contato', description: error?.message || 'Tente novamente.', variant: 'destructive' });
    }
  };

  // ── Nova conversa ───────────────────────────────────────
  const handleStartNewChat = async () => {
    // Trava síncrona ANTES de qualquer await: Enter repetido ou clique duplo
    // não pode duplicar o loop de envio/encaminhamento.
    if (startingChatRef.current) return;
    const digits = collapseRepeatedPhoneDigits(newChatNumber);
    if (!digits || !newChatInstanceId) return;
    const targetInstance = instances.find((item) => item.id === newChatInstanceId);
    if (!targetInstance || targetInstance.status !== 'connected') {
      toast({ title: 'Instância indisponível', description: 'Selecione uma instância conectada para iniciar a conversa.', variant: 'destructive' });
      return;
    }
    startingChatRef.current = true;
    setStartingChat(true);
    const number = digits.length <= 11 ? `55${digits}` : digits;
    const contactName = newChatName.trim();
    try {
      if (contactName) await saveNewChatContact();
      if (forwardMessages.length > 0) {
        for (const item of forwardMessages) {
          if (item.media_url) {
            let mediaUrl = item.media_url;
            try {
              const resolved = await waha.resolveMedia(forwardOriginRef.current?.instanceId || selected?.instance_id || instanceId, item.id);
              if (typeof resolved?.url === 'string' && resolved.url) mediaUrl = resolved.url;
            } catch (resolveError) {
              console.warn('[WhatsApp] Não foi possível renovar mídia para encaminhar; tentando URL atual.', item.id, resolveError);
            }
            await waha.sendMedia(
              newChatInstanceId, number, mediaUrl, item.message_type || 'document',
              item.text?.trim() || undefined, item.media_mime || 'application/octet-stream',
              item.media_filename || (item.media_mime?.startsWith('image/') ? 'imagem' : 'arquivo')
            );
          } else if (item.text?.trim()) {
            await waha.sendText(newChatInstanceId, number, item.text.trim(), undefined, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
          }
        }
        if (newChatMessage.trim()) {
          await waha.sendText(newChatInstanceId, number, newChatMessage.trim(), undefined, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
        }
      } else if (newChatMessage.trim()) {
        await waha.sendText(newChatInstanceId, number, newChatMessage.trim(), undefined, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      }
      // O atalho do lead abre esta tela com a busca preenchida pelo telefone.
      // Depois do envio, limpamos a busca para restaurar a caixa de entrada completa,
      // em vez de deixar somente o contato recém-aberto visível até atualizar a página.
      setSearch('');
      await loadChats();
      // Localização EXATA do número (com/sem 55 e 9º dígito), ordenação
      // determinística: nunca selecionar/renomear conversa de outro número.
      const variants = phoneExactVariants(number);
      const { data } = await supabase.from('whatsapp_chats').select('*')
        .eq('instance_id', newChatInstanceId)
        .or(`contact_number.in.(${variants.join(',')}),wa_chat_id.in.(${variants.map(v => `${v}@c.us`).join(',')})`)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true }).limit(20);
      let chat = ((data as Chat[]) || []).find(candidate => chatMatchesPhoneExactly(candidate, number));
      if (chat && contactName) {
        const { error: chatNameError } = await supabase.from('whatsapp_chats')
          .update({ contact_name: contactName, contact_number: canonicalWhatsAppPhone(number), updated_at: new Date().toISOString() })
          .eq('id', chat.id);
        if (chatNameError) throw chatNameError;
        chat = { ...chat, contact_name: contactName, contact_number: canonicalWhatsAppPhone(number) };
      }
      if (chat) setSelected(chat);
      setNewChatOpen(false);
      setNewChatName(''); setNewChatNumber(''); setNewChatMessage(''); setNewChatSearch('');
      const wasForwarding = forwardMessages.length > 0;
      forwardOriginRef.current = null;
      setForwardMessages([]);
      setSelectedMessageIds([]);
      setSelectionMode(false);
      toast({ title: wasForwarding ? `${forwardMessages.length} mensagem(ns) encaminhada(s)` : newChatMessage.trim() ? 'Mensagem enviada' : 'Conversa aberta' });
    } catch (e: any) {
      toast({ title: 'Falha ao iniciar conversa', description: e.message, variant: 'destructive' });
    } finally { startingChatRef.current = false; setStartingChat(false); }
  };



  const handleNumberClick = (number: string) => {
    setNewChatNumber(number);
    setNewChatName('');
    setNewChatOpen(true);
    setNewChatMessage('');
    setForwardMessages([]);
  };

  const handleSync = async () => {
    if (!instanceId) return;
    setSyncing(true);
    try {
      await waha.getChats(instanceId);
      toast({ title: 'Conversas sincronizadas com sucesso' });
      loadChats();
    } catch (e: any) {
      toast({ title: 'Erro na Sincronização', description: e.message, variant: 'destructive' });
    } finally { setSyncing(false); }
  };

  const handleSyncMessages = async () => {
    if (!selected) return;
    const originChat = selected;
    try {
      await waha.getMessages(conversationInstanceId(originChat), originChat.wa_chat_id);
      loadMessages(originChat.id);
    } catch (e: any) {
      toast({ title: 'Erro', description: e.message, variant: 'destructive' });
    }
  };

  // Funis e etapas vêm do banco; atualize a lista em tempo real quando o Kanban mudar.
  useEffect(() => {
    let cancelled = false;
    const loadKanbanMetadata = async () => {
      const [stageResult, funnelResult] = await Promise.all([
        supabase.from('kanban_stages').select('key, label, funnel').order('position').limit(200),
        supabase.from('sectors').select('key, label').order('position').limit(100),
      ]);
      if (cancelled) return;
      if (stageResult.error) console.error('[WhatsApp] Falha ao carregar etapas:', stageResult.error.message);
      if (funnelResult.error) console.error('[WhatsApp] Falha ao carregar funis:', funnelResult.error.message);
      setKanbanStages((stageResult.data as any[]) || []);
      const funnels = (funnelResult.data as any[] || []).map(f => ({ key: String(f.key), label: String(f.label || f.key) }));
      const known = new Map<string, { key: string; label: string }>();
      [{ key: 'spc', label: 'SPC Brasil' }, ...funnels].forEach(f => { if (!known.has(f.key)) known.set(f.key, f); });
      setKanbanFunnels(Array.from(known.values()).filter(f => f.key !== 'comercial'));
    };
    void loadKanbanMetadata();
    const channel = supabase.channel('whatsapp-kanban-metadata')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kanban_stages' }, () => { void loadKanbanMetadata(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sectors' }, () => { void loadKanbanMetadata(); })
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }, []);

  const getStagesForFunnel = (funnel: string) => {
    const unique = new Map<string, { key: string; label: string; funnel: string }>();
    kanbanStages
      .filter(stage => stage.funnel === funnel)
      .forEach(stage => { if (!unique.has(stage.key)) unique.set(stage.key, stage); });
    return Array.from(unique.values());
  };

  // Notificações de atendimento transferido: persistidas no banco e entregues em tempo real.
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    const loadNotifications = async () => {
      const { data, error } = await (supabase as any).from('whatsapp_notifications')
        .select('id,title,body,chat_id,created_at,read_at').eq('user_id', user.id)
        .order('created_at', { ascending: false }).limit(20);
      if (error) {
        console.warn('[WhatsApp] Não foi possível carregar notificações:', error.message);
        return;
      }
      if (!cancelled) setNotifications((data || []) as WhatsAppNotification[]);
    };
    void loadNotifications();
    const channel = supabase.channel(`whatsapp-notifications-${user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'whatsapp_notifications', filter: `user_id=eq.${user.id}` }, payload => {
        const item = payload.new as WhatsAppNotification;
        setNotifications(prev => [item, ...prev.filter(old => old.id !== item.id)].slice(0, 20));
        toast({ title: item.title, description: item.body });
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(item.title, { body: item.body, icon: '/favicon.ico' });
        }
      })
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }, [user?.id]);

  // Fonte única das cores pessoais: preferências salvas no banco.
  // Espera a sessão carregar e atualiza também ao retornar à aba.
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    const loadAgentColors = async () => {
      const { data, error } = await (supabase as any)
        .from('whatsapp_agent_preferences')
        .select('user_id,display_name,color').limit(200);
      if (error) {
        console.warn('[WhatsApp] Preferências de cor ainda indisponíveis:', error.message);
        return;
      }
      if (!cancelled) {
        const map: Record<string, { display_name: string; color: string }> = {};
        (data || []).forEach((item: any) => {
          if (item.user_id && item.color) {
            map[item.user_id] = { display_name: item.display_name, color: item.color };
          }
        });
        setAgentColors(map);
      }
    };
    void loadAgentColors();
    const channel = supabase.channel(`whatsapp-agent-preferences-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_agent_preferences' }, () => { void loadAgentColors(); })
      .subscribe();
    const onVisible = () => { if (document.visibilityState === 'visible') void loadAgentColors(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [user?.id]);

  // Open lead registration modal pre-filled with contact info
  const handleOpenLeadDialog = () => {
    if (!selected) return;
    if (selected.lead_id) {
      toast({ title: 'Lead já cadastrado', description: 'Este contato já está vinculado ao Kanban. Use “Status do Kanban” para mover sua coluna.' });
      return;
    }
    setLeadName(selected.contact_name || '');
    setLeadPhone(selected.contact_number.replace('@s.whatsapp.net', '').replace('@c.us', ''));
    const preferredFunnel = kanbanFunnels.find(f => f.key === 'spc')?.key || kanbanFunnels[0]?.key || 'spc';
    setLeadFunnel(preferredFunnel);
    setLeadStage('lead_novo');
    setLeadAssignee(selected.assigned_to || user?.id || '');
    setLeadDialog(true);
  };

  // Register selected contact as a lead in the chosen funnel/stage
  const handleRegisterLead = async () => {
    if (!leadName.trim() || !user) return;
    setSavingLead(true);
    try {
      const parsedPlanValue = leadFunnel === 'spc' ? parsePlanValue(leadPlanValue) : null;
      if (leadFunnel === 'spc' && leadPlanValue.trim() && (parsedPlanValue === null || !Number.isFinite(parsedPlanValue) || parsedPlanValue < 0)) {
        throw new Error('Informe um valor de plano válido, por exemplo 1.000,00.');
      }
      const digits = onlyDigits(leadPhone);
      if (digits.length >= 10 && selected) {
        const { data: existingLeads, error: lookupError } = await queryLeadsByPhone(digits, 'id,phone,whatsapp,status,funnel,assigned_to');
        if (lookupError) throw lookupError;
        const matches = (existingLeads || []).filter((lead: any) =>
          [onlyDigits(lead.phone || ''), onlyDigits(lead.whatsapp || '')].filter(Boolean)
            .some(number => number === digits || (number.length >= 10 && number.slice(-11) === digits.slice(-11)))
        );
        const uniqueMatches = Array.from(new Map<string, any>(matches.map((lead: any) => [lead.id, lead] as [string, any])).values());
        if (uniqueMatches.length > 1) throw new Error('Há mais de um lead com este telefone. Revise os cadastros antes de vincular.');
        if (uniqueMatches.length === 1) {
          const existing = uniqueMatches[0];
          if (leadFunnel === 'spc' && (leadPlanValue.trim() || leadBiro.trim())) {
            const planValue = leadPlanValue.trim() ? parsedPlanValue : null;
            if (planValue !== null && !Number.isFinite(planValue)) throw new Error('Informe um valor de plano válido.');
            const { error: detailsError } = await supabase.from('leads').update({
              ...(planValue !== null ? { plan_value: planValue } : {}),
              ...(leadBiro.trim() ? { biro: leadBiro.trim() } : {}),
            }).eq('id', existing.id);
            if (detailsError) throw detailsError;
          }
          if (leadAssignee && leadAssignee !== existing.assigned_to) {
            const { error: assignError } = await supabase.rpc('assign_lead_to_user', { p_lead_id: existing.id, p_assignee: leadAssignee });
            if (assignError) throw assignError;
          }
          const { error: linkError } = await (supabase as any).from('whatsapp_chats').update({ lead_id: existing.id, funnel_stage: existing.status }).eq('id', selected.id);
          if (linkError) throw linkError;
          setSelected(prev => prev?.id === selected.id ? { ...prev, lead_id: existing.id, funnel_stage: existing.status } : prev);
          setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, lead_id: existing.id, funnel_stage: existing.status } : chat));
          setLeadDialog(false);
          toast({ title: 'Lead existente vinculado', description: 'O contato já estava cadastrado e agora está vinculado à conversa.' });
          return;
        }
      }
      const { data: newLead, error } = await supabase.from('leads').insert({
        user_id: user.id,
        name: leadName.trim(),
        phone: leadPhone.trim(),
        whatsapp: leadPhone.trim(),
        status: leadStage,
        funnel: leadFunnel,
        plan_value: leadFunnel === 'spc' ? parsedPlanValue : null,
        biro: leadFunnel === 'spc' ? (leadBiro.trim() || null) : null,
        assigned_to: leadAssignee || user.id,
        type: 'PJ',
        origin: 'WhatsApp',
      }).select('id').single();
      if (error) throw error;
      if (!newLead?.id || !selected) throw new Error('Lead criado, mas não foi possível identificar a conversa para vincular.');
      const { error: linkError } = await (supabase as any).from('whatsapp_chats').update({
        lead_id: newLead.id,
        funnel_stage: leadStage,
        assigned_to: selected.assigned_to || user.id,
      }).eq('id', selected.id);
      if (linkError) throw linkError;
      setSelected(prev => prev?.id === selected.id ? { ...prev, lead_id: newLead.id, funnel_stage: leadStage, assigned_to: prev.assigned_to || user.id } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, lead_id: newLead.id, funnel_stage: leadStage, assigned_to: chat.assigned_to || user.id } : chat));
      toast({
        title: '✅ Lead cadastrado!',
        description: `${leadName} adicionado ao funil. Redirecionando...`,
      });
      setLeadDialog(false);
      setLeadPlanValue('');
      setLeadBiro('');
      setTimeout(() => navigate('/crm'), 1200);
    } catch (e: any) {
      toast({ title: 'Erro ao cadastrar lead', description: e.message, variant: 'destructive' });
    } finally { setSavingLead(false); }
  };

  const handleOpenAssignmentHistory = async () => {
    if (!selected) return;
    setLoadingHistory(true);
    try {
      const { data, error } = await (supabase as any).from('whatsapp_chat_assignment_history')
        .select('id,previous_assignee,new_assignee,changed_by,changed_at')
        .eq('chat_id', selected.id).order('changed_at', { ascending: false }).limit(50);
      if (error) throw error;
      setAssignmentHistory(data || []);
      setHistoryDialogOpen(true);
    } catch (e: any) {
      toast({ title: 'Não foi possível carregar o histórico', description: e.message || 'Tente novamente.', variant: 'destructive' });
    } finally { setLoadingHistory(false); }
  };

  const handleCloseService = async (sendSurvey: boolean) => {
    if (!selected || !user || isGroupChat(selected) || closingService) return;
    const originChat = selected;
    setCloseServiceDialogOpen(false);
    setClosingService(true);
    let sessionId: string | null = null;
    try {
      const db = supabase as any;
      const { data: activeSession, error: activeError } = await db.from('whatsapp_service_sessions').select('id,started_at').eq('chat_id', selected.id).is('closed_at', null).order('started_at', { ascending: false }).limit(1).maybeSingle();
      if (activeError) throw activeError;
      const now = new Date();
      let startedAt = now.toISOString();
      if (activeSession?.id) { sessionId = activeSession.id; if (activeSession.started_at) startedAt = activeSession.started_at; }
      else {
        const { data: firstMessage, error: firstMessageError } = await db.from('whatsapp_messages').select('timestamp').eq('chat_id', selected.id).order('timestamp', { ascending: true }).limit(1).maybeSingle();
        if (firstMessageError) throw firstMessageError;
        if (firstMessage?.timestamp) startedAt = firstMessage.timestamp;
        const { data: created, error: createError } = await db.from('whatsapp_service_sessions').insert({ chat_id: selected.id, instance_id: selected.instance_id, assigned_to: selected.assigned_to || user.id, created_by: user.id, status: 'in_progress', started_at: startedAt, last_activity_at: now.toISOString() }).select('id').single();
        if (createError) throw createError;
        sessionId = created.id;
      }
      const started = new Date(startedAt).getTime();
      const durationSeconds = Number.isFinite(started) ? Math.max(0, Math.floor((now.getTime() - started) / 1000)) : 0;
      const { error: closeError } = await db.from('whatsapp_service_sessions').update({
        status: 'closed', closed_at: now.toISOString(), duration_seconds: durationSeconds,
        last_activity_at: now.toISOString(), close_reason: 'agent_closed',
        survey_status: sendSurvey ? 'pending' : 'skipped', updated_at: now.toISOString()
      }).eq('id', sessionId);
      if (closeError) throw closeError;
      void loadChats();

      const recipient = originChat.wa_chat_id || originChat.contact_number;
      if (!sendSurvey) {
        const closingMessage = 'Agradecemos o seu contato com a Future Soluções! 😊\\n\\nEste atendimento foi encerrado. Se precisar de ajuda novamente, é só nos enviar uma mensagem. Estamos à disposição!';
        try {
          await waha.sendText(conversationInstanceId(originChat), recipient, closingMessage, undefined, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
          toast({ title: 'Atendimento encerrado', description: 'Mensagem de encerramento enviada sem pesquisa de satisfação.' });
        } catch (sendError: any) {
          toast({ title: 'Atendimento encerrado, mas a mensagem não foi enviada', description: sendError?.message || 'Confira a conexão do WhatsApp e envie a mensagem manualmente.', variant: 'destructive' });
        }
        return;
      }

      const survey = 'Como você avalia o atendimento da Future Soluções? ⭐\\n\\nResponda com uma nota de 1 a 5:\\n1 ⭐ — Muito ruim\\n2 ⭐⭐ — Ruim\\n3 ⭐⭐⭐ — Regular\\n4 ⭐⭐⭐⭐ — Bom\\n5 ⭐⭐⭐⭐⭐ — Excelente';
      try {
        await waha.sendText(conversationInstanceId(originChat), recipient, survey, undefined, `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
        const { error: surveyUpdateError } = await db.from('whatsapp_service_sessions').update({ survey_status: 'sent', survey_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', sessionId);
        if (surveyUpdateError) throw surveyUpdateError;
        toast({ title: 'Atendimento encerrado', description: 'Pesquisa de satisfação enviada ao cliente.' });
      } catch (sendError: any) {
        await db.from('whatsapp_service_sessions').update({ survey_status: 'failed', updated_at: new Date().toISOString() }).eq('id', sessionId);
        throw new Error('Atendimento encerrado, mas não foi possível enviar a pesquisa: ' + (sendError?.message || 'erro de envio'));
      }
    } catch (e: any) {
      toast({ title: 'Não foi possível encerrar o atendimento', description: e.message || 'Tente novamente.', variant: 'destructive' });
    } finally { setClosingService(false); }
  };
  const handleTransferChat = async () => {
    if (!selected || !user || !transferAssignee) return;
    if (transferAssignee === selected.assigned_to) { toast({ title: 'Esta conversa já está atribuída a esse usuário.' }); return; }
    setTransferringChat(true);
    try {
      // Uma única RPC faz a transferência, sincroniza o lead e registra o histórico
      // na mesma transação. Evita deixar a conversa transferida sem histórico.
      const { data, error } = await (supabase as any).rpc('transfer_whatsapp_chat', {
        p_chat_id: selected.id,
        p_assignee: transferAssignee,
      });
      if (error) throw error;
      if (data?.changed === false) {
        toast({ title: 'Esta conversa já está atribuída a esse usuário.' });
        return;
      }
      const recipient = leadAssignees.find(member => member.user_id === transferAssignee);
      setSelected(prev => prev?.id === selected.id ? { ...prev, assigned_to: transferAssignee } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, assigned_to: transferAssignee } : chat));
      setTransferDialogOpen(false); setTransferAssignee('');
      toast({ title: 'Conversa transferida', description: 'Responsabilidade transferida para ' + (recipient?.display_name || recipient?.email || 'o usuário selecionado') + '.' });
    } catch (e: any) {
      toast({ title: 'Falha ao transferir conversa', description: e.message || 'Confira as permissões e tente novamente.', variant: 'destructive' });
    } finally { setTransferringChat(false); }
  };

  const handleTakeOver = async () => {
    if (!selected || !user) return;
    try {
      const { error } = await (supabase as any).rpc('take_over_whatsapp_chat', { p_chat_id: selected.id });
      if (error) throw error;
      if (selected.lead_id) {
        const { error: leadAssignmentError } = await supabase.rpc('assign_lead_to_user', {
          p_lead_id: selected.lead_id,
          p_assignee: user.id,
        });
        if (leadAssignmentError) {
          toast({ title: 'Atendimento assumido, mas o lead não foi sincronizado', description: leadAssignmentError.message, variant: 'destructive' });
          return;
        }
      }
      setSelected(prev => prev?.id === selected.id ? { ...prev, assigned_to: user.id } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, assigned_to: user.id } : chat));
      toast({ title: 'Atendimento assumido', description: 'A responsabilidade foi atualizada e registrada no histórico.' });
    } catch (e: any) {
      toast({ title: 'Não foi possível assumir o atendimento', description: e.message || 'Tente novamente.', variant: 'destructive' });
    }
  };

  const handleMarkNotificationRead = async (item: WhatsAppNotification) => {
    if (item.read_at) return;
    const readAt = new Date().toISOString();
    const { error } = await (supabase as any).from('whatsapp_notifications').update({ read_at: readAt }).eq('id', item.id);
    if (error) {
      toast({ title: 'Não foi possível marcar como lida', description: error.message, variant: 'destructive' });
      return;
    }
    setNotifications(prev => prev.map(old => old.id === item.id ? { ...old, read_at: readAt } : old));
    if (item.chat_id) {
      const chat = chats.find(old => old.id === item.chat_id);
      if (chat) { setInstanceId(chat.instance_id); setSelected(chat); }
    }
    setNotificationsOpen(false);
  };

  const handleOpenStatusDialog = async () => {
    if (!selected) return;
    let leadId = selected.lead_id || null;

    // Legacy chats may predate lead_id; link only when the phone matches one unique lead.
    if (!leadId) {
      const { data: leadsByPhone, error: searchError } = await queryLeadsByPhone(onlyDigits(selected.contact_number), 'id,phone,whatsapp,status,funnel');
      if (searchError) {
        toast({ title: 'Não foi possível localizar o lead', description: searchError.message, variant: 'destructive' });
        return;
      }
      const digits = onlyDigits(selected.contact_number);
      const matches = (leadsByPhone || []).filter((lead: any) => {
        const numbers = [onlyDigits(lead.phone || ''), onlyDigits(lead.whatsapp || '')].filter(Boolean);
        return numbers.some(number => number === digits || (number.length >= 10 && digits.length >= 10 && number.slice(-11) === digits.slice(-11)));
      });
      const uniqueMatches = Array.from(new Map<string, any>(matches.map((lead: any) => [lead.id, lead] as [string, any])).values());
      if (uniqueMatches.length > 1) {
        toast({ title: 'Vínculo ambíguo', description: 'Há mais de um lead com este telefone. Revise os cadastros antes de alterar o status.', variant: 'destructive' });
        return;
      }
      if (uniqueMatches.length === 0) {
        toast({ title: 'Contato ainda não está no Kanban', description: 'Use “Lead no Funil” para cadastrar este contato antes de alterar sua coluna.', variant: 'destructive' });
        return;
      }
      const matchedLead = uniqueMatches[0];
      const { error: linkError } = await (supabase as any).from('whatsapp_chats')
        .update({ lead_id: matchedLead.id, funnel_stage: matchedLead.status })
        .eq('id', selected.id);
      if (linkError) {
        toast({ title: 'Não foi possível vincular o contato', description: linkError.message, variant: 'destructive' });
        return;
      }
      leadId = matchedLead.id;
      setSelected(prev => prev?.id === selected.id ? { ...prev, lead_id: matchedLead.id, funnel_stage: matchedLead.status } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, lead_id: matchedLead.id, funnel_stage: matchedLead.status } : chat));
    }

    const { data, error } = await supabase.from('leads').select('id,status,funnel').eq('id', leadId).maybeSingle();
    if (error || !data) {
      toast({ title: 'Não foi possível carregar o status do lead', description: error?.message || 'Confira se o contato está vinculado ao Kanban.', variant: 'destructive' });
      return;
    }
    const funnel = data.funnel || 'spc';
    setStatusFunnel(funnel);
    setStatusStage(data.status || selected.funnel_stage || 'lead_novo');
    setStatusDialogOpen(true);
  };

  const handleSaveKanbanStatus = async () => {
    if (!selected || !statusStage || savingStatus) return;
    setSavingStatus(true);
    try {
      const { data, error } = await (supabase as any).rpc('set_whatsapp_chat_kanban_status', {
        p_chat_id: selected.id,
        p_stage: statusStage,
      });
      if (error) throw error;
      const savedStage = (data as any)?.status || statusStage;
      setSelected(prev => prev?.id === selected.id ? { ...prev, funnel_stage: savedStage } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id ? { ...chat, funnel_stage: savedStage } : chat));
      setStatusDialogOpen(false);
      toast({ title: 'Status do Kanban atualizado', description: 'A coluna da conversa e do lead foi atualizada.' });
    } catch (e: any) {
      toast({ title: 'Não foi possível alterar o status', description: e.message || 'Tente novamente.', variant: 'destructive' });
    } finally { setSavingStatus(false); }
  };

  // Grupos vão exclusivamente para a aba "Grupos"
  const isGroupChat = (c: Chat) => !!c.is_group || c.wa_chat_id.includes('@g.us');

  const matchesFilter = (c: Chat, f: typeof activeFilter) => matchesWhatsAppInboxFilter(c, f);

  // Contadores de não lidas por aba
  const uniqueDisplayChats = useMemo(() => deduplicateChatsForDisplay(chats, inboxAllInstances), [chats, inboxAllInstances]);
  const tabUnread = (f: typeof activeFilter) =>
    uniqueDisplayChats.filter(c => matchesFilter(c, f)).reduce((s, c) => s + (c.unread_count || 0), 0);
  const tabCount = (f: typeof activeFilter) => uniqueDisplayChats.filter(c => matchesFilter(c, f)).length;

  // Filter chats by tab & search query
  const filteredChats = uniqueDisplayChats.filter(c => {
    const matchSearch = !search ||
      (c.contact_name || '').toLowerCase().includes(search.toLowerCase()) ||
      c.contact_number.includes(onlyDigits(search) || search);
    if (!matchSearch) return false;
    return matchesFilter(c, activeFilter);
  }).sort((a, b) => {
    // 1. Fixados (Pined) no topo
    const ap = a.is_pinned ? 1 : 0;
    const bp = b.is_pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;

    // 2. Conversas com mensagens novas (não lidas) logo abaixo dos fixados
    const au = a.unread_count > 0 ? 1 : 0;
    const bu = b.unread_count > 0 ? 1 : 0;
    if (au !== bu) return bu - au;

    // 3. Ordem cronológica
    return new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime();
  });

  // Participantes do grupo (a partir dos remetentes das mensagens carregadas)
  const groupParticipants = Array.from(
    new Set(messages.filter(m => !m.from_me && m.sender).map(m => String(m.sender)))
  );

  const handleShareContact = async () => {
    if (!selected) return;
    const name = chatTitle(selected);
    const phone = formatNumber(selected.contact_number);
    const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nTEL;TYPE=CELL:${selected.contact_number}\nEND:VCARD`;
    try {
      await navigator.clipboard.writeText(`${name}\n${phone}\n\n${vcard}`);
      toast({ title: 'Contato preparado para compartilhar', description: 'Nome e telefone copiados. Cole no destino desejado.' });
    } catch {
      toast({ title: 'Não foi possível copiar o contato', description: 'Verifique a permissão de área de transferência do navegador.', variant: 'destructive' });
    }
  };

  const openContactEditor = () => {
    if (!selected) return;
    setContactNameInput(hasRealName(selected) ? selected.contact_name || '' : '');
    setContactPanelOpen(false);
    setSaveContactOpen(true);
  };

  const contactLinks = messages.filter(m => /https?:\/\/|www\./i.test(m.text || ''));
  const contactMedia = messages.filter(m => !!m.media_url && /image|photo|sticker|video|audio|ptt/i.test(m.message_type || ''));
  const contactDocs = messages.filter(m => !!m.media_url && /document|file|application|pdf/i.test(`${m.message_type || ''} ${m.media_mime || ''}`));
  const panelMessages = contactPanelTab === 'media' ? contactMedia : contactPanelTab === 'links' ? contactLinks : contactPanelTab === 'docs' ? contactDocs : [];
  const filteredPanelMessages = panelMessages.filter(m => !contactSearch.trim() || `${m.text || ''} ${m.media_url || ''}`.toLowerCase().includes(contactSearch.toLowerCase()));

  const handleContactAction = (action: 'clear' | 'block' | 'report') => {
    if (!selected) return;
    if (action === 'clear') {
      toast({ title: 'Limpeza do histórico requer confirmação', description: 'Para preservar registros e auditoria, a exclusão em massa será implementada após definir o escopo: apenas no CRM ou também no WhatsApp.' });
      return;
    }
    if (action === 'block') {
      toast({ title: 'Bloqueio não executado', description: 'A integração WAHA atualmente usada nesta tela não expõe uma operação de bloqueio confirmada. Não vamos simular um bloqueio real.' });
      return;
    }
    toast({ title: 'Denúncia não enviada ao WhatsApp', description: 'A integração atual não confirma suporte à denúncia oficial. Use esta opção somente após implementarmos um fluxo interno auditável.' });
  };

  // Salvar nome do contato
  const handleSaveSharedContact = async (contact: { name: string; phone: string; digits: string }) => {
    // Chip da conversa onde o cartão foi recebido, nunca a instância global.
    const originInstanceId = selected?.instance_id || '';
    if (!originInstanceId || !contact.digits || contact.digits.length < 10) {
      toast({ title: 'Telefone do contato inválido', description: 'O WhatsApp não forneceu um número válido para salvar.', variant: 'destructive' });
      return;
    }
    setSavingContact(true);
    try {
      let digits = contact.digits;
      if (digits.length <= 11 && !digits.startsWith('55')) digits = '55' + digits;
      const waChatId = digits + '@c.us';
      const { data: existing, error: lookupError } = await supabase.from('whatsapp_chats')
        .select('id,contact_name,contact_number,wa_chat_id,last_message_at')
        .eq('instance_id', originInstanceId).eq('wa_chat_id', waChatId).maybeSingle();
      if (lookupError) throw lookupError;
      const nowIso = new Date().toISOString();
      if (existing) {
        const { error } = await supabase.from('whatsapp_chats').update({
          contact_name: contact.name, contact_number: digits, is_group: false, updated_at: nowIso,
          // Sem last_message_at a conversa some da lista (filtro not null).
          ...(existing.last_message_at ? {} : { last_message_at: nowIso }),
        }).eq('id', existing.id).eq('instance_id', originInstanceId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('whatsapp_chats').insert({
          instance_id: originInstanceId, wa_chat_id: waChatId, contact_number: digits,
          contact_name: contact.name, is_group: false, unread_count: 0, archived: false,
          last_message_at: nowIso, updated_at: nowIso,
        });
        if (error) throw error;
      }
      setNewChatInstanceId(originInstanceId);
      await loadChats();
      setNewChatNumber(digits);
      setNewChatSearch(contact.name);
      setNewChatMessage('');
      setNewChatOpen(true);
      toast({ title: 'Contato salvo', description: contact.name + ' foi adicionado às conversas. Você já pode abrir o chat ou enviar uma mensagem.' });
    } catch (e: any) {
      toast({ title: 'Não foi possível salvar o contato', description: e.message || 'Tente novamente.', variant: 'destructive' });
    } finally {
      setSavingContact(false);
    }
  };

  const handleSaveContact = async () => {
    if (!selected || !contactNameInput.trim() || !instanceId) return;
    setSavingContact(true);
    try {
      // O identificador @lid é privado e não é telefone. Só aceitamos o número
      // já validado no registro ou um JID telefônico @c.us/@s.whatsapp.net.
      const storedDigits = canonicalWhatsAppPhone(selected.contact_number || '');
      const jid = String(selected.wa_chat_id || '');
      const jidDigitsRaw = /@(c\\.us|s\\.whatsapp\\.net)$/i.test(jid) ? onlyDigits(jid.split('@')[0]) : '';
      const jidDigits = jidDigitsRaw.length >= 10 && jidDigitsRaw.length <= 13 ? canonicalWhatsAppPhone(jidDigitsRaw) : '';
      let phone = storedDigits || jidDigits;
      // Quando a conversa chega como @lid, consulta o mapeamento oficial disponível na sessão WAHA.
      if (!phone && jid.endsWith("@lid")) {
        const resolved = await waha.resolveLid(selected.instance_id, jid);
        const resolvedDigits = onlyDigits(String(resolved?.phone || ""));
        if (resolvedDigits.length >= 10 && resolvedDigits.length <= 15) {
          phone = canonicalWhatsAppPhone(resolvedDigits);
        }
      }
      if (!phone || phone.length < 10 || phone.length > 13) {
        throw new Error('A WAHA não possui o telefone associado a este identificador. O contato permanece protegido e não será salvo com número falso.');
      }

      const name = contactNameInput.trim();
      const { error: contactError } = await supabase.from('whatsapp_contacts').upsert({
        instance_id: selected.instance_id,
        wa_number: phone,
        name,
        push_name: selected.contact_name || null,
        avatar_url: selected.avatar_url || null,
        is_group: false,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'instance_id,wa_number' });
      if (contactError) throw contactError;

      const { error: chatError } = await supabase.from('whatsapp_chats')
        .update({ contact_name: name, contact_number: phone, updated_at: new Date().toISOString() })
        .eq('id', selected.id).eq('instance_id', selected.instance_id);
      if (chatError) throw chatError;

      setSelected(prev => prev ? { ...prev, contact_name: name, contact_number: phone } : prev);
      setChats(prev => prev.map(chat => chat.id === selected.id
        ? { ...chat, contact_name: name, contact_number: phone } : chat));
      setSaveContactOpen(false);
      await loadChats();
      toast({ title: 'Contato salvo', description: 'Nome e telefone gravados no cadastro de contatos e na conversa.' });
    } catch (e: any) {
      toast({ title: 'Erro ao salvar contato', description: e.message || 'Tente novamente.', variant: 'destructive' });
    } finally { setSavingContact(false); }
  };

  const totalOtherUnread = inboxAllInstances ? 0 : Object.entries(instanceUnread)
    .filter(([id]) => id !== instanceId)
    .reduce((s, [, v]) => s + v, 0);



  return (
    <>
    <div className={`flex flex-col h-[calc(100vh-64px)] ${menuLayout === 'horizontal' ? 'md:h-[calc(100dvh-76px)]' : 'md:h-screen'} bg-background font-sans overflow-hidden fixed inset-0 md:relative z-40`}>
      {/* Top Bar: Instance Selection & Global Actions */}
      <div className="flex items-center justify-between px-2 py-1 flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-bold text-foreground">WhatsApp</h1>
          <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700 border-purple-200">
            {chats.length} conversas
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Select value={inboxAllInstances ? '__all__' : instanceId} onValueChange={value => {
              if (value === '__all__') setInboxAllInstances(true);
              else { setInboxAllInstances(false); setInstanceId(value); }
            }}>
              <SelectTrigger className="w-56 h-9 bg-card text-xs">
                <SelectValue placeholder="Selecionar instância" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__" className="text-xs font-semibold">Todas as minhas instâncias</SelectItem>
                {instances.map(i => (
                  <SelectItem key={i.id} value={i.id} className="text-xs">
                    <span className="flex items-center gap-2">
                      {i.name} {i.status === 'connected' ? '🟢' : '⚫'}
                      {(instanceUnread[i.id] || 0) > 0 && (
                        <span className="bg-purple-600 text-white rounded-full px-1.5 text-[10px] font-bold">
                          {instanceUnread[i.id]}
                        </span>
                      )}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!inboxAllInstances && totalOtherUnread > 0 && (
              <span className="absolute -top-1.5 -right-1.5 bg-purple-600 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center shadow">
                {totalOtherUnread}
              </span>
            )}
          </div>
          <Popover open={notificationsOpen} onOpenChange={setNotificationsOpen}>
            <PopoverTrigger asChild>
              <Button size="icon" variant="outline" className="relative h-9 w-9" aria-label="Notificações de atendimento">
                <Bell size={16} />
                {unreadNotifications > 0 && <span className="absolute -right-1 -top-1 min-w-[17px] h-[17px] rounded-full bg-red-600 px-1 text-[10px] font-bold text-white flex items-center justify-center">{unreadNotifications}</span>}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-0">
              <div className="border-b p-3 flex items-center justify-between"><p className="font-semibold text-sm">Notificações</p><Badge variant="secondary">{unreadNotifications} não lidas</Badge></div>
              <div className="max-h-80 overflow-y-auto divide-y">
                {notifications.map(item => <button key={item.id} onClick={() => void handleMarkNotificationRead(item)} className={`w-full text-left p-3 hover:bg-muted/60 ${item.read_at ? 'opacity-70' : 'bg-purple-50/60 dark:bg-purple-950/20'}`}>
                  <p className="text-sm font-medium">{item.title}</p><p className="text-xs text-muted-foreground mt-1">{item.body}</p><p className="text-[10px] text-muted-foreground mt-2">{new Date(item.created_at).toLocaleString('pt-BR')}</p>
                </button>)}
                {notifications.length === 0 && <p className="p-4 text-xs text-muted-foreground text-center">Nenhuma notificação ainda.</p>}
              </div>
            </PopoverContent>
          </Popover>
          <Button size="sm" variant="outline" onClick={handleSync} disabled={syncing} className="h-9 gap-1 text-xs">
            <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
            Sincronizar
          </Button>
        </div>
      </div>

      {/* Main Grid Layout (Competitor Style) */}
      <div className="grid grid-cols-1 md:grid-cols-[380px_1fr] gap-0 border-t overflow-hidden flex-1 min-h-0 bg-card">
        
        {/* Left Column: Chat List Sidebar */}
        <div className={`flex flex-col min-h-0 overflow-hidden border-r bg-background relative ${isMobile && mobileShowChat ? 'hidden' : 'flex'}`}>

          
          {/* Header Search & Toolbar */}
          <div className="p-3 space-y-2.5 border-b bg-card">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Pesquisar..."
                  className="pl-9 pr-3 h-9 text-xs bg-muted/40 border-muted rounded-lg focus-visible:ring-purple-500"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>
              <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-foreground">
                <Filter size={18} />
              </Button>
              <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-foreground">
                <MoreVertical size={18} />
              </Button>
            </div>

            {/* Filter Pills (Todos, Grupos, Aguardando, Resolvidos) */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {([
                { key: 'todos', label: 'Todos' },
                { key: 'grupos', label: 'Grupos' },
                { key: 'aguardando', label: 'Aguardando' },
                { key: 'resolvidos', label: 'Resolvidos' },
              ] as { key: typeof activeFilter; label: string }[]).map(tab => {
                const unread = tabUnread(tab.key);
                return (
                  <button
                    key={tab.key}
                    onClick={() => setActiveFilter(tab.key)}
                    className={`relative flex items-center gap-1 text-xs px-3 py-1.5 rounded-full font-medium transition-all ${
                      activeFilter === tab.key
                        ? 'bg-purple-600 text-white shadow-sm'
                        : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {tab.label}
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                      activeFilter === tab.key ? 'bg-purple-700/50 text-white' : 'bg-muted-foreground/20 text-foreground'
                    }`}>
                      {tabCount(tab.key)}
                    </span>
                    {unread > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 bg-red-500 text-white text-[10px] font-bold rounded-full min-w-[17px] h-[17px] px-1 flex items-center justify-center shadow">
                        {unread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conversations List */}
          <ScrollArea className="flex-1">
            <div className="divide-y-0 [&>*]:border-0">
              {filteredChats.map((c, idx) => {
                const name = chatTitle(c);
                const isSelected = selected?.id === c.id;
                const avatarColor = getAvatarColor(name);
                const initials = getInitials(name);
                const timeStr = c.last_message_at
                  ? new Date(c.last_message_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
                  : '';
                
                // Left border indicator colors
                const indicatorColors = ['bg-amber-400', 'bg-emerald-500', 'bg-blue-500', 'bg-purple-500', 'bg-pink-500'];
                const indicatorColor = indicatorColors[idx % indicatorColors.length];
                const assignedAgent = c.assigned_to ? agentColors[c.assigned_to] : undefined;

                return (
                  <div key={c.id} className="group relative">
                    <button
                      onClick={() => {
                        setPeeking(null);
                        setInstanceId(c.instance_id);
                        setSelected(c);
                        if (isMobile) setMobileShowChat(true);
                        // Marca lida só com a conversa visível/focada (efeito de
                        // seleção/foco); o clique sozinho não zera o contador.
                      }}
                      className={`w-full flex items-center gap-3 p-3 text-left relative transition-all hover:bg-muted/50 ${
                        isSelected ? 'bg-muted/80' : ''
                      }`}
                    >
                      {/* Left vertical color bar */}
                      <div className={`absolute left-0 top-0 bottom-0 w-1 ${assignedAgent ? '' : indicatorColor}`} style={assignedAgent ? { backgroundColor: assignedAgent.color } : undefined} />

                      {/* Avatar Circle */}
                      <div className="relative flex-shrink-0">
                        {c.avatar_url ? (
                          <img src={c.avatar_url} alt={name} loading="lazy"
                            className="w-11 h-11 rounded-full object-cover shadow-sm border border-border/50" />
                        ) : (
                          <div className={`w-11 h-11 rounded-full ${avatarColor} flex items-center justify-center font-bold text-sm shadow-sm border border-border/50`}>
                            {initials}
                          </div>
                        )}
                        <div className="absolute -bottom-0.5 -right-0.5 bg-green-500 text-white rounded-full p-0.5 border-2 border-background">
                          <MessageSquare size={10} className="fill-current" />
                        </div>
                      </div>

                      {/* Chat Content Preview */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {c.is_pinned && <Pin size={10} className="text-purple-600 fill-current flex-shrink-0" />}
                            <span className="font-semibold text-xs text-foreground truncate">{name}</span>
                            {inboxAllInstances && (() => {
                              const sourceIndex = instances.findIndex(instance => instance.id === c.instance_id);
                              const sourceName = instances[sourceIndex]?.name || 'Instância';
                              return <span title={`Recebida pela instância ${sourceName}`} className="inline-flex items-center gap-0.5 rounded border border-purple-300/60 bg-purple-500/10 px-1 py-0.5 text-[9px] leading-none font-semibold text-purple-700 dark:text-purple-300 flex-shrink-0"><Cpu size={9} />{`chip ${sourceIndex >= 0 ? sourceIndex + 1 : '?'}`}</span>;
                            })()}
                            {assignedAgent && <span title={`Responsável: ${assignedAgent.display_name}`} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-medium bg-muted text-muted-foreground flex-shrink-0"><span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: assignedAgent.color }} />{assignedAgent.display_name}</span>}
                          </div>
                          {timeStr && <span className="text-[10px] text-muted-foreground flex-shrink-0">{timeStr}</span>}
                        </div>
                        <p className={`text-xs truncate mt-0.5 pr-6 ${c.unread_count > 0 ? 'text-foreground font-medium' : 'text-muted-foreground'}`}>
                          {c.last_message?.includes('[message_revoke]') ? '🚫 Mensagem apagada' : (c.last_message || 'Clique para abrir').replace(/(?<!\d)(\d{10,13})\1(?!\d)/g, '$1')}
                        </p>
                      </div>

                      {/* Badges / Unread */}
                      <div className="flex flex-col items-end gap-1 flex-shrink-0 min-w-[20px]">
                        {c.unread_count > 0 && (
                          <span className="bg-green-500 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center shadow-sm">
                            {c.unread_count}
                          </span>
                        )}
                      </div>
                    </button>

                    {/* Hover Actions (Pin & Peek) */}
                    <div className="absolute right-2 bottom-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 rounded-full bg-background/90 shadow-sm border text-muted-foreground hover:text-purple-600"
                        onClick={(e) => { e.stopPropagation(); togglePin(c); }}
                        title={c.is_pinned ? "Desafixar" : "Fixar"}
                      >
                        {c.is_pinned ? <PinOff size={14} /> : <Pin size={14} />}
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 rounded-full bg-background/90 shadow-sm border text-muted-foreground hover:text-blue-600"
                        onClick={(e) => { e.stopPropagation(); setPeeking(c.id); setSelected(c); }}
                        title="Espiar (não marcar como lida)"
                      >
                        <Eye size={14} />
                      </Button>
                    </div>
                  </div>
                );
              })}

              {filteredChats.length === 0 && (
                <div className="p-8 text-center text-xs text-muted-foreground space-y-2">
                  <User size={32} className="mx-auto text-muted-foreground/30" />
                  <p>Nenhuma conversa encontrada.</p>
                  <p className="text-[11px]">Clique no botão Sincronizar acima para carregar.</p>
                </div>
              )}
            </div>
          </ScrollArea>

          {/* Floating Action Button (FAB) */}
          <button
            onClick={() => setNewChatOpen(true)}
            title="Nova conversa"
            className="absolute bottom-4 left-4 w-12 h-12 rounded-full bg-purple-600 hover:bg-purple-700 text-white flex items-center justify-center shadow-lg transition-transform hover:scale-105 active:scale-95"
          >
            <Plus size={22} />
          </button>

        </div>

        {/* Right Column: Active Conversation Area */}
        <div className={`flex flex-col min-h-0 h-full bg-slate-50/50 dark:bg-zinc-900/50 relative ${isMobile && !mobileShowChat ? 'hidden md:flex' : 'flex flex-1'}`}>
          {selected ? (
            <>
              {/* Active Chat Header */}
              <div className="p-3 border-b bg-card flex items-center justify-between shadow-2xs">
                <div className="flex items-center gap-3">
                  <Button variant="ghost" size="icon" className="md:hidden h-8 w-8 text-muted-foreground"
                    onClick={() => { setMobileShowChat(false); setSelected(null); }}>
                    <ArrowLeft size={18} />
                  </Button>

                  <button type="button" onClick={() => { if (isGroupChat(selected)) setGroupInfoOpen(true); else { setContactPanelTab('info'); setContactSearch(''); setContactPanelOpen(true); } }} className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" aria-label="Abrir perfil do contato">
                    {selected.avatar_url ? (
                      <img src={selected.avatar_url} alt={chatTitle(selected)} className="w-10 h-10 rounded-full object-cover" />
                    ) : (
                      <div className={`w-10 h-10 rounded-full ${getAvatarColor(chatTitle(selected))} flex items-center justify-center font-bold text-sm`}>
                        {getInitials(chatTitle(selected))}
                      </div>
                    )}
                  </button>

                  <div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => { if (isGroupChat(selected)) setGroupInfoOpen(true); else { setContactPanelTab('info'); setContactSearch(''); setContactPanelOpen(true); } }}
                        className="font-semibold text-sm text-foreground hover:underline text-left"
                        title={isGroupChat(selected) ? 'Ver participantes do grupo' : 'Abrir perfil do contato'}
                        aria-label={isGroupChat(selected) ? 'Ver participantes do grupo' : 'Abrir perfil do contato'}
                      >
                        {chatTitle(selected)}
                      </button>
                      {!isGroupChat(selected) && !hasRealName(selected) && (
                        <Button
                          variant="outline" size="sm"
                          className="h-6 px-2 text-[10px]"
                          onClick={() => { setContactNameInput(''); setSaveContactOpen(true); }}
                        >
                          Salvar contato
                        </Button>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {selected.assigned_to && agentColors[selected.assigned_to] && <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: agentColors[selected.assigned_to].color }} />{agentColors[selected.assigned_to].display_name}</span>}
                      {!isGroupChat(selected) && hasRealName(selected) && (
                        <span className="font-mono">{formatNumber(selected.contact_number)}</span>
                      )}
                      {isGroupChat(selected) && <span>Grupo</span>}
                    </div>
                  </div>
                </div>


                <div className="flex items-center gap-1">
                  <Button size="icon" variant="outline" onClick={handleOpenAssignmentHistory} disabled={loadingHistory} title="Histórico de responsáveis" aria-label="Histórico de responsáveis" className="h-8 w-8">
                    {loadingHistory ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}
                  </Button>
                  {selected.assigned_to !== user?.id && <Button
                    variant="outline"
                    size="sm"
                    onClick={handleTakeOver}
                    title="Assumir responsabilidade por esta conversa"
                    className="h-8 gap-1 text-xs border-blue-300 text-blue-700 hover:bg-blue-50"
                  ><UserPlus size={13}/><span className="hidden sm:inline">Assumir</span></Button>}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-foreground" title="Mais opções da conversa" aria-label="Mais opções da conversa"><MoreVertical size={17}/></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-60">
                      <DropdownMenuItem onSelect={() => { setContactPanelTab('info'); setContactPanelOpen(true); }}><Contact size={14} className="mr-2"/>Dados do contato</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void handleShareContact()}><Share2 size={14} className="mr-2"/>Compartilhar contato</DropdownMenuItem>
                      <DropdownMenuItem onSelect={openContactEditor}><User size={14} className="mr-2"/>Editar contato</DropdownMenuItem>
                      <DropdownMenuSeparator/>
                      <DropdownMenuItem onSelect={handleOpenLeadDialog} disabled={!!selected.lead_id}><GitBranch size={14} className="mr-2"/>{selected.lead_id ? 'Lead já cadastrado' : 'Cadastrar no Kanban'}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={handleOpenStatusDialog}><GitBranch size={14} className="mr-2"/>Status do Kanban</DropdownMenuItem>
                      <DropdownMenuSeparator/>
                      <DropdownMenuItem onSelect={() => { setTransferAssignee(selected.assigned_to || ''); setTransferDialogOpen(true); }}><Forward size={14} className="mr-2"/>Transferir atendimento</DropdownMenuItem>
                      {!isGroupChat(selected) && <DropdownMenuItem onSelect={() => setCloseServiceDialogOpen(true)} disabled={closingService} className="text-destructive focus:text-destructive"><CheckCircle2 size={14} className="mr-2"/>{closingService ? 'Encerrando atendimento…' : 'Encerrar atendimento'}</DropdownMenuItem>}
                      <DropdownMenuSeparator/>
                      <DropdownMenuItem onSelect={() => handleContactAction('clear')}><Trash2 size={14} className="mr-2"/>Limpar conversa</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => handleContactAction('block')}><Ban size={14} className="mr-2"/>Bloquear contato</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => handleContactAction('report')} className="text-destructive focus:text-destructive"><Flag size={14} className="mr-2"/>Denunciar contato</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button variant="ghost" size="icon" onClick={handleSyncMessages} title="Atualizar mensagens" className="h-9 w-9 text-muted-foreground hover:text-foreground">
                    <RefreshCw size={17} />
                  </Button>
                  <Button variant="ghost" size="icon" onClick={() => { setContactPanelTab('links'); setContactSearch(''); setContactPanelOpen(true); }} title="Pesquisar links e conteúdo da conversa" aria-label="Pesquisar na conversa" className="h-9 w-9 text-muted-foreground hover:text-foreground">
                    <Search size={17} />
                  </Button>

                </div>
              </div>

              {pinnedMessageIds.length > 0 && (
                <div className="mx-3 mt-2 flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-xs">
                  <Pin size={14} className="text-primary shrink-0"/>
                  <span className="font-medium">Mensagem fixada</span>
                  <span className="truncate flex-1 text-muted-foreground">{messages.find(m => m.id === pinnedMessageIds[pinnedMessageIds.length - 1])?.text || 'Mensagem fixada nesta conversa'}</span>
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => {
                    const pinnedId = pinnedMessageIds[pinnedMessageIds.length - 1];
                    document.getElementById('whatsapp-message-' + pinnedId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}>Ver</Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" title="Desafixar mensagem" onClick={() => saveMessageFlags(pinnedMessageIds.slice(0, -1), favoriteMessageIds)}><PinOff size={13}/></Button>
                </div>
              )}
              {(selectionMode || selectedMessageIds.length > 0) && (
                <div className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2">
                  <span className="text-xs font-medium">{selectedMessageIds.length} selecionada(s)</span>
                  <Button variant="outline" size="sm" className="h-7" onClick={() => setSelectedMessageIds(messages.filter(m => m.message_type !== 'reaction' && m.text !== '[crm_deleted]').map(m => m.id))}>Selecionar todas</Button>
                  <Button variant="outline" size="sm" className="h-7" onClick={() => {
                    const picked = messages.filter(m => selectedMessageIds.includes(m.id) && m.message_type !== 'reaction' && m.text !== '[crm_deleted]');
                    if (!picked.length) return;
                    setForwardMessages(picked);
                    // Fixa a conversa/chip de origem: trocar de conversa ou a
                    // preferência salva não muda de onde a mídia é resolvida,
                    // e o destino parte do mesmo chip da origem.
                    if (selected) {
                      forwardOriginRef.current = { chatId: selected.id, instanceId: selected.instance_id };
                      setNewChatInstanceId(selected.instance_id);
                    }
                    setNewChatNumber('');
                    setNewChatMessage('');
                    setNewChatSearch('');
                    setNewChatOpen(true);
                  }}><Forward size={13} className="mr-1"/>Encaminhar</Button>
                  <Button variant="outline" size="sm" className="h-7" onClick={() => void handleMessageAction('share', messages.find(m => m.id === selectedMessageIds[0])!)} disabled={!messages.some(m => m.id === selectedMessageIds[0])}><Share2 size={13} className="mr-1"/>Compartilhar</Button>
                  <Button variant="ghost" size="sm" className="h-7" onClick={() => { setSelectedMessageIds([]); setSelectionMode(false); }}>Cancelar seleção</Button>
                </div>
              )}
              {/* Chat Message Canvas */}
              <div ref={messagesViewportRef} className="wa-chat-wallpaper flex-1 min-h-0 overflow-y-auto p-4 custom-scrollbar relative flex flex-col">
                <div className="flex flex-col min-h-full space-y-3 max-w-5xl mx-auto pb-4 w-full">
                  <div className="flex-1 min-h-0" /> {/* Alinha no rodapé quando há poucas mensagens */}
                  {messages.filter(m => m.message_type !== 'reaction').map((m, messageIndex, visibleMessages) => {
                    const currentDate = new Date(m.timestamp || '');
                    const validCurrentDate = Number.isFinite(currentDate.getTime()) && currentDate.getTime() > 0;
                    const previousMessage = messageIndex > 0 ? visibleMessages[messageIndex - 1] : null;
                    const previousDate = previousMessage ? new Date(previousMessage.timestamp || '') : null;
                    const showDateDivider = validCurrentDate && (!previousDate || !Number.isFinite(previousDate.getTime()) || currentDate.toDateString() !== previousDate.toDateString());
                    const today = new Date();
                    const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
                    const dateLabel = currentDate.toDateString() === today.toDateString()
                      ? 'Hoje'
                      : currentDate.toDateString() === yesterday.toDateString()
                        ? 'Ontem'
                        : currentDate.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
                    const reactions = messages.filter(
                      r => r.message_type === 'reaction' && !!r.text && !!r.reply_to && r.reply_to === m.wa_message_id
                    );
                    const messageDate = new Date(m.timestamp || '');
                    const hasValidTimestamp = Number.isFinite(messageDate.getTime()) && messageDate.getTime() > 0;
                    const timeStr = hasValidTimestamp
                      ? messageDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
                      : '';

                    return (
                      <React.Fragment key={m.id}>
                      {showDateDivider && <div className="sticky top-1 z-10 flex justify-center py-1"><span className="rounded-full border bg-background/90 px-3 py-1 text-[10px] font-medium text-muted-foreground shadow-sm">{dateLabel}</span></div>}
                      <div id={`whatsapp-message-${m.id}`} className={`group flex ${m.from_me ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] md:max-w-[70%] p-3 shadow-xs rounded-2xl text-xs space-y-1 ${
                            m.from_me
                              ? 'bg-purple-100 text-purple-950 border border-purple-200/60 rounded-tr-xs dark:bg-purple-900/40 dark:text-purple-100 dark:border-purple-800/40'
                              : 'bg-white text-slate-900 border border-slate-200/80 rounded-tl-xs dark:bg-zinc-800 dark:text-zinc-100 dark:border-zinc-700/60'
                          }`}
                        >
                          <div className="flex items-center justify-end gap-1 -mt-1 -mr-1">
                            {selectionMode && (
                              <button type="button" title={selectedMessageIds.includes(m.id) ? 'Desmarcar mensagem' : 'Selecionar mensagem'}
                                aria-label={selectedMessageIds.includes(m.id) ? 'Desmarcar mensagem' : 'Selecionar mensagem'}
                                aria-pressed={selectedMessageIds.includes(m.id)}
                                onClick={() => setSelectedMessageIds(prev => prev.includes(m.id) ? prev.filter(id => id !== m.id) : [...prev, m.id])}
                                className={`rounded p-1 transition-colors ${selectedMessageIds.includes(m.id) ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10'}`}>
                                <CheckSquare size={15} />
                              </button>
                            )}
                            {pinnedMessageIds.includes(m.id) && <Pin size={12} className="text-primary" />}
                            {favoriteMessageIds.includes(m.id) && <Star size={12} className="text-amber-500 fill-amber-500" />}
                            <Popover>
                              <PopoverTrigger asChild>
                                <button type="button" title="Reagir" aria-label="Reagir à mensagem" className="rounded-full p-1 opacity-60 transition-opacity md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 hover:bg-black/5 dark:hover:bg-white/10"><Smile size={15} /></button>
                              </PopoverTrigger>
                              <PopoverContent align={m.from_me ? 'end' : 'start'} side="top" className="w-64 p-2">
                                {EMOJI_GROUPS.map(g => <div key={g.label} className="mb-2 last:mb-0">
                                  <p className="px-1 pb-1 text-[10px] font-semibold text-muted-foreground">{g.label}</p>
                                  <div className="grid grid-cols-8 gap-0.5">{g.emojis.map(em => <button key={em} type="button" title={em} onClick={() => void handleReactToMessage(m, em)} className="rounded p-1 text-lg leading-none hover:bg-muted">{em}</button>)}</div>
                                </div>)}
                              </PopoverContent>
                            </Popover>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild><button type="button" className="rounded p-1 opacity-60 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10" title="Ações da mensagem" aria-label="Ações da mensagem"><ChevronDown size={14} /></button></DropdownMenuTrigger>
                              <DropdownMenuContent align={m.from_me ? 'end' : 'start'} className="w-56">
                                <DropdownMenuItem onSelect={() => void handleMessageAction('details', m)}><Info size={14} className="mr-2" />Dados da mensagem</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('reply', m)}><Reply size={14} className="mr-2" />Responder</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('copy', m)}><Copy size={14} className="mr-2" />Copiar</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('forward', m)}><Forward size={14} className="mr-2" />Encaminhar</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('pin', m)}><Pin size={14} className="mr-2" />{pinnedMessageIds.includes(m.id) ? 'Desafixar' : 'Fixar'}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('favorite', m)}><Star size={14} className="mr-2" />{favoriteMessageIds.includes(m.id) ? 'Remover dos favoritos' : 'Favoritar'}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('select', m)}><CheckSquare size={14} className="mr-2" />{selectedMessageIds.includes(m.id) ? 'Desmarcar seleção' : 'Selecionar'}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => void handleMessageAction('delete', m)} className="text-destructive focus:text-destructive"><Trash2 size={14} className="mr-2" />Excluir do chat</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => void handleMessageAction('save', m)}><Download size={14} className="mr-2" />Salvar como</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('share', m)}><Share2 size={14} className="mr-2" />Compartilhar</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handleMessageAction('open', m)}><ExternalLink size={14} className="mr-2" />Abrir com</DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          {m.reply_to && (() => {
                            const quoted = messages.find(item => item.wa_message_id === m.reply_to);
                            return quoted ? <div className="rounded-md border-l-2 border-primary/70 bg-black/5 dark:bg-white/5 px-2 py-1 text-[11px] opacity-80"><span className="font-semibold">{quoted.from_me ? 'Você' : chatTitle(selected)}</span><p className="truncate">{quoted.text || 'Mídia'}</p></div> : null;
                          })()}
                          {!m.from_me && isGroupChat(selected) && m.sender && (
                            <p className="font-bold text-[11px] text-emerald-700 dark:text-emerald-300">
                              {senderLabel(m.sender)}
                            </p>
                          )}
                          {m.media_url && (['image', 'sticker', 'gif'].includes(m.message_type || '') || (m.media_mime || '').toLowerCase().startsWith('image/')) && (
                            <div className="relative rounded-lg overflow-hidden border bg-zinc-100 dark:bg-zinc-900 min-h-[100px] flex items-center justify-center">
                              <img
                                src={m.media_url}
                                alt={m.message_type === 'sticker' ? 'Figurinha' : 'Imagem'}
                                loading="lazy"
                                className={m.message_type === 'sticker'
                                  ? 'w-32 h-32 object-contain'
                                  : 'max-h-80 w-full object-contain cursor-pointer hover:opacity-90'}
                                onClick={() => { void handleMessageAction('open', m); }}
                                onLoad={(e) => {
                                  const target = e.currentTarget;
                                  target.style.display = '';
                                  delete target.dataset.retryCount;
                                  target.parentElement?.querySelector('[data-media-error="true"]')?.remove();
                                }}
                                onError={async (e) => {
                                  const target = e.currentTarget;
                                  const attempts = Number(target.dataset.retryCount || '0');
                                  if (attempts < 3 && selected?.instance_id) {
                                    target.dataset.retryCount = String(attempts + 1);
                                    try {
                                      const result = await waha.resolveMedia(selected.instance_id, m.id);
                                      if (typeof result?.url === 'string' && result.url) {
                                        setMessages(current => current.map(item => item.id === m.id ? { ...item, media_url: result.url } : item));
                                        target.src = result.url;
                                        return;
                                      }
                                    } catch (error) {
                                      console.warn('Falha ao recuperar imagem do WhatsApp', m.id, error);
                                    }
                                  }
                                  target.style.display = 'none';
                                  const parent = target.parentElement;
                                  if (parent && !parent.querySelector('[data-media-error="true"]')) {
                                    const errorMsg = document.createElement('div');
                                    errorMsg.dataset.mediaError = 'true';
                                    errorMsg.className = 'p-4 text-xs text-muted-foreground flex flex-col items-center gap-2';
                                    errorMsg.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="opacity-20"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg><span>Não foi possível carregar a imagem</span>`;
                                    parent.appendChild(errorMsg);
                                  }
                                }}
                              />
                            </div>
                          )}
                          {m.media_url && m.message_type === 'video' && (
                            <video key={m.id} src={m.media_url} controls playsInline className="rounded-lg max-w-full max-h-80 bg-black" preload="metadata"
                              onError={async (event) => {
                                const video = event.currentTarget;
                                if (video.dataset.mediaRetry === '1' || !selected?.instance_id) return;
                                video.dataset.mediaRetry = '1';
                                try {
                                  const resolved = await waha.resolveMedia(selected.instance_id, m.id);
                                  if (typeof resolved?.url === 'string' && resolved.url && resolved.url !== m.media_url) {
                                    setMessages(current => current.map(item => item.id === m.id ? { ...item, media_url: resolved.url } : item));
                                  }
                                } catch (error) {
                                  console.warn('[WhatsApp] Falha ao renovar vídeo', m.id, error);
                                }
                              }} />
                          )}
                          {m.media_url && (m.message_type === 'audio' || m.message_type === 'ptt' || (m.media_mime || '').toLowerCase().startsWith('audio/')) && (
                            <div className="min-w-[220px] max-w-[320px] rounded-lg bg-black/5 dark:bg-white/5 p-2">
                              <audio
                                key={m.id + ':' + m.media_url}
                                src={m.media_url}
                                controls
                                preload="metadata"
                                playsInline
                                className="block w-full h-10"
                                onError={async (event) => {
                                  const audio = event.currentTarget;
                                  if (audio.dataset.mediaRetry === '1' || !selected?.instance_id) return;
                                  audio.dataset.mediaRetry = '1';
                                  try {
                                    const resolved = await waha.resolveMedia(selected.instance_id, m.id);
                                    if (typeof resolved?.url === 'string' && resolved.url && resolved.url !== m.media_url) {
                                      setMessages(current => current.map(item => item.id === m.id ? { ...item, media_url: resolved.url } : item));
                                    }
                                  } catch (error) {
                                    console.warn('[WhatsApp] Falha ao carregar áudio no player', m.id, error);
                                  }
                                }}
                              />
                            </div>
                          )}
                          {!m.media_url && (m.message_type === 'audio' || m.message_type === 'ptt') && (
                            <span className="text-[11px] italic opacity-70">🎤 Áudio indisponível</span>
                          )}
                          {!m.media_url && m.raw?.crm_media_too_large === true && (
                            <div className="flex items-center gap-2 rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                              <FileText size={16} />
                              Arquivo acima de 50 MB. A mensagem e o histórico foram preservados, mas a mídia não pode ser carregada no CRM.
                            </div>
                          )}
                          {m.media_url && (
                            (m.media_mime || '').toLowerCase().includes('pdf') ||
                            /\.pdf(?:$|[?#])/i.test(m.media_filename || '') ||
                            (m.message_type === 'document' && (/\.pdf(?:$|[?#])/i.test(m.media_url || '') || /\.pdf\b/i.test(m.text || '')))
                          ) && (() => {
                            const rawName = m.media_filename || '';
                            let fileName = rawName;
                            if (!fileName) {
                              try {
                                const urlPath = new URL(m.media_url!).pathname;
                                const candidate = decodeURIComponent(urlPath.split('/').pop() || '');
                                if (/\.pdf$/i.test(candidate)) fileName = candidate;
                              } catch { /* URL may be a storage alias; use a safe fallback below. */ }
                            }
                            if (!fileName && /\.pdf$/i.test(m.text || '')) fileName = m.text!.trim();
                            if (!fileName) fileName = `Documento-${m.id.slice(0, 8)}.pdf`;
                            return (
                              <div className="w-full min-w-[220px] max-w-[340px] overflow-hidden rounded-xl border border-border/70 bg-background/80 shadow-sm">
                                <button type="button" onClick={() => void openPdfPreview(m)} className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-muted/60">
                                  <span className="flex h-12 w-11 shrink-0 flex-col items-center justify-center rounded-md bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                    <FileText size={21} />
                                    <span className="text-[9px] font-bold tracking-wide">PDF</span>
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-semibold" title={fileName}>{fileName}</span>
                                    <span className="mt-1 block text-xs text-muted-foreground">Documento PDF · Recebido no WhatsApp</span>
                                    <span className="mt-1 flex items-center gap-1 text-xs font-medium text-primary"><Eye size={13} /> Visualizar documento</span>
                                  </span>
                                </button>
                                <div className="flex border-t border-border/70">
                                  <button type="button" onClick={() => void openPdfPreview(m)} className="flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium hover:bg-muted/60">
                                    <Eye size={14} /> Abrir PDF
                                  </button>
                                  <span className="my-2 w-px bg-border" />
                                  <button type="button" onClick={async () => {
                                    try {
                                      const mediaUrl = await resolveChatMediaUrl(m);
                                      const response = await fetch(mediaUrl);
                                      if (!response.ok) throw new Error('Falha ao baixar o PDF');
                                      const blob = await response.blob();
                                      const objectUrl = window.URL.createObjectURL(blob);
                                      const anchor = document.createElement('a');
                                      anchor.href = objectUrl;
                                      anchor.download = fileName;
                                      document.body.appendChild(anchor);
                                      anchor.click();
                                      anchor.remove();
                                      window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
                                    } catch (error) {
                                      toast({
                                        title: 'Não foi possível baixar o PDF',
                                        description: error instanceof Error ? error.message : 'Tente abrir o documento e baixar novamente.',
                                        variant: 'destructive',
                                      });
                                    }
                                  }} className="flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium hover:bg-muted/60">
                                    <Download size={14} /> Baixar
                                  </button>
                                </div>
                              </div>
                            );
                          })()}
                          {m.media_url && !(
                            (m.media_mime || '').toLowerCase().includes('pdf') ||
                            /\.pdf(?:$|[?#])/i.test(m.media_filename || '') ||
                            (m.message_type === 'document' && (/\.pdf(?:$|[?#])/i.test(m.media_url || '') || /\.pdf\b/i.test(m.text || '')))
                          ) && !['image', 'sticker', 'gif', 'video', 'audio', 'ptt'].includes(m.message_type || '') && (
                            <button 
                              onClick={async (e) => {
                                e.preventDefault();
                                try {
                                  // Links antigos podem apontar para localhost:3000; recuperar pelo proxy autenticado.
                                  const mediaUrl = await resolveChatMediaUrl(m);
                                  const response = await fetch(mediaUrl);
                                  if (!response.ok) throw new Error('Falha ao baixar o arquivo');
                                  const blob = await response.blob();
                                  const url = window.URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  const mimeExt: Record<string, string> = {
                                    'application/pdf': '.pdf',
                                    'application/msword': '.doc',
                                    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
                                    'application/vnd.ms-excel': '.xls',
                                    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
                                    'text/plain': '.txt',
                                    'text/csv': '.csv',
                                    'application/zip': '.zip',
                                  };
                                  const fallbackName = m.text?.trim() || 'whatsapp-arquivo-' + m.id;
                                  const ext = mimeExt[m.media_mime || ''] || '';
                                  a.download = m.media_filename || (fallbackName.includes('.') ? fallbackName : fallbackName + ext);
                                  document.body.appendChild(a);
                                  a.click();
                                  window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
                                  document.body.removeChild(a);
                                } catch (err) {
                                  window.open(m.media_url!, '_blank');
                                }
                              }}
                              className="flex items-center gap-2 underline text-xs p-2 bg-black/5 rounded hover:bg-black/10 transition-colors w-full text-left"
                            >
                              <FileText size={14} /> {m.text || (m.media_mime?.includes('pdf') ? 'Documento PDF' : 'Baixar arquivo')}
                            </button>
                          )}
                          {parseSharedContact(m.text) ? (() => {
                            const sharedContact = parseSharedContact(m.text)!;
                            return (
                              <div className="w-[250px] max-w-full overflow-hidden rounded-xl border border-emerald-200/80 bg-white text-slate-900 shadow-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
                                <div className="flex items-center gap-3 p-3">
                                  {sharedContactPhotos[sharedContact.digits] ? (
                                    <img src={sharedContactPhotos[sharedContact.digits]} alt={sharedContact.name} loading="lazy" className="h-12 w-12 shrink-0 rounded-full object-cover" onError={() => setSharedContactPhotos(previous => {
                                      const next = { ...previous };
                                      delete next[sharedContact.digits];
                                      return next;
                                    })} />
                                  ) : (
                                    <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${getAvatarColor(sharedContact.name)} text-sm font-bold`}>
                                      {getInitials(sharedContact.name)}
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-semibold">{sharedContact.name}</p>
                                    <p className="mt-0.5 text-xs text-muted-foreground">{sharedContact.phone || 'Telefone não informado'}</p>
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 border-t dark:border-zinc-700">
                                  <button type="button" className="px-2 py-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-zinc-800" onClick={() => {
                                    if (!sharedContact.digits) {
                                      toast({ title: 'Telefone não informado', description: 'Este cartão não contém um número para iniciar a conversa.', variant: 'destructive' });
                                      return;
                                    }
                                    let digits = sharedContact.digits;
                                    if (digits.length <= 11 && !digits.startsWith('55')) digits = '55' + digits;
                                    setNewChatNumber(digits);
                                    setNewChatSearch(sharedContact.name);
                                    setNewChatMessage('');
                                    setForwardMessages([]);
                                    setNewChatOpen(true);
                                  }}>Conversar</button>
                                  <button type="button" className="border-l px-2 py-2.5 text-xs font-semibold hover:bg-muted/60 dark:border-zinc-700" disabled={savingContact} onClick={() => void handleSaveSharedContact(sharedContact)}>
                                    {savingContact ? 'Salvando…' : 'Salvar contato'}
                                  </button>
                                </div>
                              </div>
                            );
                          })() : m.text && !m.text.includes('[message_revoke]') && (
                            <p className={`whitespace-pre-wrap break-words leading-relaxed ${
                              EMOJI_ONLY.test(m.text.trim()) ? 'text-3xl leading-tight' : 'text-sm'
                            }`}>
                              {renderRichText(m.text, handleNumberClick)}
                            </p>
                          )}
                          {m.text && m.text.includes('[message_revoke]') && (
                            <p className="text-xs italic text-muted-foreground flex items-center gap-1 opacity-60">
                              <Clock size={12} /> Mensagem apagada
                            </p>
                          )}

                          <div className="flex items-center justify-end gap-1 pt-0.5 text-[10px] opacity-70">
                            <span>{timeStr}</span>
                            {m.from_me && (() => {
                              const deliveryState = getWhatsAppDeliveryState(m.status);
                              if (deliveryState === 'pending') {
                                return <Clock size={13} className="text-muted-foreground" title="Mensagem pendente" aria-label="Mensagem pendente" />;
                              }
                              if (deliveryState === 'error') {
                                return <AlertCircle size={13} className="text-destructive" title="Falha ao enviar" aria-label="Falha ao enviar" />;
                              }
                              if (deliveryState === 'sent') {
                                return <Check size={13} className="text-muted-foreground" title="Enviada" aria-label="Enviada" />;
                              }
                              const isRead = deliveryState === 'read';
                              return <CheckCheck size={13} className={isRead ? "text-blue-500" : "text-muted-foreground"} title={isRead ? "Lida" : "Entregue"} aria-label={isRead ? "Lida" : "Entregue"} />;
                            })()}
                          </div>

                          {reactions.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-1">
                              {reactions.map(r => (
                                <span key={r.id} className="rounded-full bg-background/80 border px-1.5 py-0.5 text-sm leading-none shadow-xs">
                                  {r.text}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      </React.Fragment>
                    );
                  })}

                  {/* Typing Indicator */}
                  {selected && syncing && (
                    <div className="flex justify-start">
                      <div className="bg-white dark:bg-zinc-800 p-2 rounded-2xl shadow-xs border border-border/50 flex items-center gap-1">
                        <span className="w-1.5 h-1.5 bg-muted-foreground/40 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                        <span className="w-1.5 h-1.5 bg-muted-foreground/40 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                        <span className="w-1.5 h-1.5 bg-muted-foreground/40 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                      </div>
                    </div>
                  )}

                  {messages.length === 0 && (
                    <div className="py-16 text-center text-xs text-muted-foreground space-y-2">
                      <p>Nenhuma mensagem carregada nesta conversa.</p>
                    </div>
                  )}
                </div>
                <div ref={messagesEndRef} className="h-4" />
              </div>

              
              {failedAudio && (
                <div className="border-t bg-card px-4 py-2 flex items-center gap-3">
                  <Mic size={16} className="text-destructive shrink-0" />
                  <p className="min-w-0 flex-1 text-xs text-muted-foreground truncate">
                    Áudio não enviado para {chatTitle(failedAudio.chat)}. Reenviar sem regravar?
                  </p>
                  <Button variant="outline" size="sm" className="h-7" disabled={uploading}
                    onClick={() => void sendRecordedAudio(failedAudio.blob, failedAudio.mime, failedAudio.chat)}>
                    Reenviar áudio
                  </Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" title="Descartar áudio" onClick={() => setFailedAudio(null)}>
                    <Trash2 size={14} />
                  </Button>
                </div>
              )}
              {replyingTo && (
                <div className="border-t bg-card px-4 py-2 flex items-center gap-3">
                  <Reply size={16} className="text-primary shrink-0" />
                  <div className="min-w-0 flex-1 border-l-2 border-primary pl-2">
                    <p className="text-xs font-semibold text-primary">Respondendo {replyingTo.from_me ? 'sua mensagem' : chatTitle(selected)}</p>
                    <p className="text-xs text-muted-foreground truncate">{replyingTo.text || 'Mídia'}</p>
                  </div>
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => { setReplyingTo(null); setReplyingToChatId(null); }} title="Cancelar resposta"><Trash2 size={14} /></Button>
                </div>
              )}
              {/* Input Bar - Travada no rodapé */}
              <div className="p-3 border-t bg-card flex items-center gap-3 flex-shrink-0 relative z-[100] sticky bottom-0 border-b md:border-b-0 shadow-[0_-8px_30px_rgba(0,0,0,0.15)] pb-safe-bottom">
                {/* hidden pickers */}
                <input ref={fileInputRef} type="file" multiple className="hidden" onChange={e => handleFilePicked(e, 'document')} />
                <input ref={imageInputRef} type="file" accept="image/*" multiple className="hidden" onChange={e => handleFilePicked(e, 'image')} />
                <input ref={videoInputRef} type="file" accept="video/*" multiple className="hidden" onChange={e => handleFilePicked(e, 'video')} />
                <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => handleFilePicked(e, 'image')} />

                {recording ? (
                  <div className="flex-1 flex items-center gap-3 px-3 h-10 rounded-full bg-destructive/10 text-destructive">
                    <span className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" />
                    <span className="text-xs font-medium tabular-nums">
                      Gravando… {String(Math.floor(recordSecs / 60)).padStart(2, '0')}:{String(recordSecs % 60).padStart(2, '0')}
                    </span>
                    <button onClick={() => stopRecording(true)} title="Cancelar gravação" className="ml-auto text-muted-foreground hover:text-destructive">
                      <Trash2 size={18} />
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Emojis */}
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="ghost" size="icon" title="Emojis" className="h-10 w-10 text-muted-foreground hover:text-foreground">
                          <Smile size={20} />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-72 p-2 max-h-72 overflow-y-auto">
                        {EMOJI_GROUPS.map(g => (
                          <div key={g.label} className="mb-2">
                            <p className="text-[11px] font-semibold text-muted-foreground px-1 pb-1">{g.label}</p>
                            <div className="grid grid-cols-8 gap-0.5">
                              {g.emojis.map(em => (
                                <button
                                  key={em}
                                  type="button"
                                  onClick={() => insertEmoji(em)}
                                  className="text-lg leading-none p-1 rounded hover:bg-muted transition"
                                >
                                  {em}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </PopoverContent>
                    </Popover>

                    {/* Respostas rápidas */}
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="ghost" size="icon" title="Respostas rápidas" className="h-10 w-10 text-muted-foreground hover:text-foreground">
                          <Zap size={19} />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-64 p-2 space-y-1 text-xs">
                        <p className="font-semibold px-2 py-1 text-muted-foreground">Respostas Rápidas</p>
                        {quickReplies.length === 0 && (
                          <p className="p-2 text-muted-foreground">Nenhuma resposta rápida cadastrada.</p>
                        )}
                        {quickReplies.map(q => (
                          <button key={q.id} onClick={() => {
                            // Preserva o rascunho atual: insere a resposta rápida
                            // depois do texto já digitado e persiste como draft.
                            updateDraftText(text.trim() ? `${text.trimEnd()}\n${q.text}` : q.text);
                            window.setTimeout(() => inputRef.current?.focus(), 0);
                          }} className="w-full text-left p-2 rounded hover:bg-muted">
                            <span className="font-bold text-purple-600">/{q.shortcut}</span>
                            <p className="truncate text-muted-foreground">{q.text}</p>
                          </button>
                        ))}
                      </PopoverContent>
                    </Popover>

                    {/* Anexos */}
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="ghost" size="icon" title="Anexar" disabled={uploading} className="h-10 w-10 text-muted-foreground hover:text-foreground">
                          {uploading ? <Loader2 size={20} className="animate-spin" /> : <Paperclip size={20} />}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-56 p-1.5 text-sm">
                        <button onClick={() => imageInputRef.current?.click()} className="w-full flex items-center gap-2 p-2 rounded hover:bg-muted">
                          <ImageIcon size={16} className="text-purple-600" /> Fotos
                        </button>
                        <button onClick={() => videoInputRef.current?.click()} className="w-full flex items-center gap-2 p-2 rounded hover:bg-muted">
                          <Video size={16} className="text-blue-600" /> Vídeos
                        </button>
                        <button onClick={() => fileInputRef.current?.click()} className="w-full flex items-center gap-2 p-2 rounded hover:bg-muted">
                          <FileText size={16} className="text-amber-600" /> Documento
                        </button>
                        <button onClick={() => cameraInputRef.current?.click()} className="w-full flex items-center gap-2 p-2 rounded hover:bg-muted">
                          <Camera size={16} className="text-emerald-600" /> Câmera
                        </button>
                      </PopoverContent>
                    </Popover>

                    <div className="flex-1 relative">
                      <Input
                        ref={inputRef}
                        placeholder="Digite uma mensagem…"
                        value={text}
                        onChange={e => updateDraftText(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleSend())}
                        className="h-10 text-xs bg-muted/30 border-muted rounded-full px-4 focus-visible:ring-purple-500"
                      />
                    </div>
                  </>
                )}

                <Button
                  onClick={() => {
                    if (recording) return stopRecording(false);
                    if (text.trim()) return handleSend();
                    startRecording();
                  }}
                  disabled={uploading}
                  size="icon"
                  title={recording ? 'Enviar áudio' : text.trim() ? 'Enviar' : 'Gravar áudio'}
                  className="h-10 w-10 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex-shrink-0"
                >
                  {recording ? <Square size={16} className="fill-current" /> : text.trim() ? <Send size={18} /> : <Mic size={18} />}
                </Button>
              </div>

            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground text-xs p-8 space-y-3">
              <MessageSquare size={48} className="text-muted-foreground/30" />
              <p className="font-medium text-sm">Selecione uma conversa para iniciar o atendimento</p>
            </div>
          )}

          {/* Paste Preview Overlay */}
          {clipboardFiles.length > 0 && (
            <div className="absolute inset-0 z-[150] bg-black/60 flex items-center justify-center p-4 md:p-10 backdrop-blur-sm">
              <div className="bg-card w-full max-w-lg rounded-xl shadow-2xl overflow-hidden flex flex-col border border-border">
                <div className="p-4 border-b flex items-center justify-between bg-muted/20">
                  <div className="min-w-0">
                    <h3 className="font-semibold">Enviar {clipboardFiles.length} {clipboardFiles.length === 1 ? 'arquivo' : 'arquivos'}</h3>
                    <p className="truncate text-xs text-muted-foreground">
                      Para: {chatTitle(selected)}{selected?.contact_number ? ` · ${formatNumber(selected.contact_number)}` : ''}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => { setClipboardFiles([]); setClipboardChatId(null); }} className="h-8 w-8">
                    <Trash2 size={16} />
                  </Button>
                </div>
                <div className="p-4 flex flex-wrap gap-2 justify-center max-h-[50vh] overflow-y-auto bg-slate-50/50 dark:bg-zinc-900/50">
                  {clipboardFiles.map((file, i) => (
                    <div key={i} className="relative group rounded-lg overflow-hidden border shadow-sm bg-background">
                      {file.type.startsWith('image/') ? <img src={clipboardPreviewUrls[i]} alt={file.name} className="max-h-48 max-w-48 object-contain" /> : <div className="flex h-28 w-36 flex-col items-center justify-center gap-2 p-3 text-center"><FileText size={28} className="text-primary" /><span className="w-full truncate text-xs">{file.name}</span><span className="text-[10px] text-muted-foreground">{(file.size / 1024 / 1024).toFixed(2)} MB</span></div>}
                      <button 
                        onClick={() => setClipboardFiles(prev => prev.filter((_, idx) => idx !== i))}
                        className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity shadow"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="p-4 border-t space-y-3">
                  <Input 
                    placeholder="Legenda (opcional)" 
                    value={text} 
                    onChange={e => updateDraftText(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleSendPaste()}
                    className="rounded-lg"
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => { setClipboardFiles([]); setClipboardChatId(null); }} disabled={uploading}>Cancelar</Button>
                    <Button onClick={handleSendPaste} disabled={uploading} className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2">
                      {uploading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                      Enviar
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>



    {/* Visualizador de PDF recebido no WhatsApp */}
    <Dialog open={!!pdfPreviewMessage} onOpenChange={open => { if (!open) setPdfPreviewMessage(null); }}>
      <DialogContent className="flex h-[90dvh] w-[96vw] max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex-row items-center justify-between gap-3 border-b px-4 py-3 pr-12">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-9 shrink-0 items-center justify-center rounded-md bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"><FileText size={20} /></span>
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm sm:text-base">{pdfPreviewMessage?.media_filename || 'Documento PDF'}</DialogTitle>
              <p className="text-xs text-muted-foreground">Pré-visualização do documento recebido</p>
            </div>
          </div>
          {pdfPreviewMessage?.media_url && <Button variant="outline" size="sm" className="shrink-0 gap-2" onClick={() => window.open(pdfPreviewMessage.media_url!, '_blank', 'noopener,noreferrer')}><ExternalLink size={14} /><span className="hidden sm:inline">Abrir em nova aba</span></Button>}
        </DialogHeader>
        <div className="min-h-0 flex-1 bg-muted/30">
          {pdfPreviewMessage?.media_url ? (
            <iframe key={pdfPreviewMessage.id} src={pdfPreviewMessage.media_url} title={pdfPreviewMessage.media_filename || 'Pré-visualização do PDF'} className="h-full w-full border-0" />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
              <FileText size={36} />
              Não foi possível localizar o arquivo deste documento.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>

    {/* ─── Nova Conversa Dialog ─── */}
    <Dialog open={newChatOpen} onOpenChange={open => { setNewChatOpen(open); if (!open && !startingChatRef.current) { forwardOriginRef.current = null; setForwardMessages([]); } }}>

      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare size={18} className="text-purple-600" />
            {forwardMessages.length > 0 ? 'Encaminhar mensagens' : 'Nova conversa'}
          </DialogTitle>
          <p className="text-sm text-muted-foreground">{forwardMessages.length > 0 ? `Selecione o contato de destino para ${forwardMessages.length} mensagem(ns).` : 'Busque um contato existente ou digite um novo número.'}</p>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="space-y-1">
            <Label htmlFor="new-chat-instance">Enviar pela instância</Label>
            <select
              id="new-chat-instance"
              value={newChatInstanceId}
              onChange={e => setNewChatInstanceId(e.target.value)}
              disabled={startingChat || instances.length === 0}
              className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {instances.length === 0 && <option value="">Nenhuma instância disponível</option>}
              {instances.map(instance => (
                <option key={instance.id} value={instance.id}>
                  {instance.name} — {instance.status === 'connected' ? 'Conectada' : instance.status === 'connecting' ? 'Conectando' : 'Desconectada'}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">A última instância escolhida fica salva para suas próximas conversas.</p>
          </div>

          <div className="space-y-1">
            <Label>Buscar nas conversas</Label>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder="Nome ou número"
                disabled={startingChat}
                value={newChatSearch}
                onChange={e => setNewChatSearch(e.target.value)}
              />
            </div>
            {newChatSearch.trim() && (
              <div className="max-h-44 overflow-y-auto border rounded-lg divide-y mt-2">
                {chats
                  .filter(c =>
                    (c.contact_name || '').toLowerCase().includes(newChatSearch.toLowerCase()) ||
                    c.contact_number.includes(onlyDigits(newChatSearch) || newChatSearch))
                  .slice(0, 20)
                  .map(c => (
                    <button
                      key={c.id}
                      onClick={() => { setNewChatNumber(c.contact_number || c.wa_chat_id.split('@')[0]); setNewChatName(c.contact_name || ''); setNewChatSearch(c.contact_name || c.contact_number || ''); }}
                      className="w-full flex items-center gap-2 p-2 text-left hover:bg-muted text-sm"
                    >
                      <div className={`w-8 h-8 rounded-full ${getAvatarColor(c.contact_name || c.contact_number)} flex items-center justify-center text-[11px] font-bold`}>
                        {getInitials(c.contact_name || c.contact_number)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{c.contact_name || c.contact_number}</p>
                        <p className="text-xs text-muted-foreground truncate">{c.contact_number}</p>
                      </div>
                    </button>
                  ))}
                {chats.filter(c =>
                  (c.contact_name || '').toLowerCase().includes(newChatSearch.toLowerCase()) ||
                  c.contact_number.includes(onlyDigits(newChatSearch) || newChatSearch)).length === 0 && (
                  <p className="p-3 text-xs text-muted-foreground text-center">Nenhum contato encontrado nas conversas.</p>
                )}
              </div>
            )}
          </div>

          <div className="relative flex items-center gap-2">
            <div className="flex-1 h-px bg-border" />
            <span className="text-[11px] uppercase text-muted-foreground">ou novo número</span>
            <div className="flex-1 h-px bg-border" />
          </div>

          <div className="space-y-1">
            <Label htmlFor="new-contact-name">Nome</Label>
            <Input id="new-contact-name" placeholder="Nome do contato" disabled={startingChat} value={newChatName}
              onChange={e => setNewChatName(e.target.value)} onBlur={() => { void saveNewChatContact(); }} />
          </div>

          <div className="space-y-1">
            <Label htmlFor="new-number">Número (com DDD)</Label>
            <Input
              id="new-number"
              disabled={startingChat}
              placeholder="54999999999"
              value={newChatNumber}
              onChange={e => {
                const value = e.target.value;
                const digits = onlyDigits(value);
                if (digits.length >= 20 && digits.length <= 26 && digits.length % 2 === 0) {
                  const half = digits.slice(0, digits.length / 2);
                  if (half.length >= 10 && half.length <= 13 && half === digits.slice(digits.length / 2)) {
                    setNewChatNumber(half);
                    return;
                  }
                }
                setNewChatNumber(value);
              }}
              onBlur={() => { void saveNewChatContact(); }}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="new-msg">{forwardMessages.length > 0 ? 'Texto adicional (opcional)' : 'Mensagem'}</Label>
            <Input
              id="new-msg"
              disabled={startingChat}
              placeholder={forwardMessages.length > 0 ? 'Opcional — as mensagens selecionadas serão encaminhadas' : 'Digite a primeira mensagem'}
              value={newChatMessage}
              onChange={e => setNewChatMessage(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleStartNewChat()}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setNewChatOpen(false)}>Cancelar</Button>
          <Button onClick={handleStartNewChat} disabled={startingChat || !onlyDigits(newChatNumber)} className="gap-2">
            {startingChat ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {forwardMessages.length > 0 ? 'Encaminhar' : 'Enviar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>


    {/* ─── Lead Registration Dialog ─── */}
    <Dialog open={leadDialog} onOpenChange={setLeadDialog}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitBranch size={18} className="text-purple-600" />
            Cadastrar Lead no Funil
          </DialogTitle>
          <p className="text-sm text-muted-foreground">Transforme este contato em um lead e adicione ao funil de vendas.</p>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1">
            <Label htmlFor="lead-name">Nome *</Label>
            <Input id="lead-name" placeholder="Nome do lead" value={leadName} onChange={e => setLeadName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lead-phone">WhatsApp / Telefone</Label>
            <Input id="lead-phone" placeholder="Número" value={leadPhone} onChange={e => setLeadPhone(e.target.value)} />
          </div>
          {leadFunnel === 'spc' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="lead-plan-value">Valor do plano (R$)</Label>
                <Input id="lead-plan-value" placeholder="1000,00" value={leadPlanValue} onChange={e => setLeadPlanValue(e.target.value)} inputMode="decimal" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="lead-biro">Birô que utiliza</Label>
                <Input id="lead-biro" placeholder="Serasa, Boa Vista..." value={leadBiro} onChange={e => setLeadBiro(e.target.value)} />
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Funil</Label>
              <Select value={leadFunnel} onValueChange={v => { setLeadFunnel(v); setLeadStage(''); }}>
                <SelectTrigger><SelectValue placeholder="Selecionar funil" /></SelectTrigger>
                <SelectContent>
                  {kanbanFunnels.map(f => (
                    <SelectItem key={f.key} value={f.key}>{f.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Etapa Inicial</Label>
              <Select value={leadStage} onValueChange={setLeadStage}>
                <SelectTrigger><SelectValue placeholder="Selecionar etapa" /></SelectTrigger>
                <SelectContent>
                  {getStagesForFunnel(leadFunnel).map(s => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label>Responsável pelo lead</Label>
            <Select value={leadAssignee} onValueChange={setLeadAssignee}>
              <SelectTrigger><SelectValue placeholder="Selecionar responsável" /></SelectTrigger>
              <SelectContent>
                {leadAssignees.map(member => <SelectItem key={member.user_id} value={member.user_id}>{member.display_name || member.email || 'Usuário'}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setLeadDialog(false)}>Cancelar</Button>
          <Button onClick={handleRegisterLead} disabled={savingLead || !leadName.trim() || !leadStage} className="gap-2">
            <UserPlus size={14} />
            {savingLead ? 'Salvando...' : 'Cadastrar e Ir ao Funil'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* ─── Alterar status do Kanban a partir da conversa ─── */}
    <Dialog open={statusDialogOpen} onOpenChange={setStatusDialogOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><GitBranch size={18} className="text-emerald-600" />Status do Kanban</DialogTitle>
          <p className="text-sm text-muted-foreground">Altere a coluna do lead sem sair da conversa do WhatsApp.</p>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="space-y-1">
            <Label>Funil</Label>
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{kanbanFunnels.find(f => f.key === statusFunnel)?.label || statusFunnel}</div>
          </div>
          <div className="space-y-1">
            <Label>Nova coluna</Label>
            <Select value={statusStage} onValueChange={setStatusStage}>
              <SelectTrigger><SelectValue placeholder="Selecionar coluna" /></SelectTrigger>
              <SelectContent>{getStagesForFunnel(statusFunnel).map(stage => <SelectItem key={stage.key} value={stage.key}>{stage.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">A mudança será salva no lead vinculado e refletida no Kanban.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setStatusDialogOpen(false)} disabled={savingStatus}>Cancelar</Button>
          <Button onClick={handleSaveKanbanStatus} disabled={savingStatus || !statusStage} className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white">
            {savingStatus ? <Loader2 size={14} className="animate-spin" /> : <GitBranch size={14} />}
            {savingStatus ? 'Salvando...' : 'Salvar status'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* ─── Histórico de responsáveis ─── */}
    <Dialog open={historyDialogOpen} onOpenChange={setHistoryDialogOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Clock size={18} className="text-purple-600" />Histórico de responsáveis</DialogTitle>
          <p className="text-sm text-muted-foreground">{selected ? chatTitle(selected) : 'Conversa selecionada'}</p>
        </DialogHeader>
        <div className="max-h-[55vh] overflow-y-auto space-y-3 py-2">
          {assignmentHistory.map(item => {
            const previous = item.previous_assignee ? agentColors[item.previous_assignee] : null;
            const next = agentColors[item.new_assignee];
            return <div key={item.id} className="rounded-lg border p-3 space-y-2">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">De</span>
                <span className="inline-flex items-center gap-2 font-medium">{previous && <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: previous.color }} />}{previous?.display_name || (item.previous_assignee ? 'Usuário anterior' : 'Sem responsável')}</span>
              </div>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">Para</span>
                <span className="inline-flex items-center gap-2 font-medium">{next && <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: next.color }} />}{next?.display_name || 'Usuário responsável'}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">{new Date(item.changed_at).toLocaleString('pt-BR')}</p>
            </div>;
          })}
          {assignmentHistory.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">Ainda não há transferências registradas para esta conversa.</p>}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => setHistoryDialogOpen(false)}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={!!messageDetails} onOpenChange={open => { if (!open) setMessageDetails(null); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Dados da mensagem</DialogTitle></DialogHeader>
        {messageDetails && <div className="space-y-3 text-sm">
          <div><p className="text-xs text-muted-foreground">Remetente</p><p>{messageDetails.from_me ? 'Você / equipe' : (messageDetails.sender ? senderLabel(messageDetails.sender) : chatTitle(selected))}</p></div>
          <div><p className="text-xs text-muted-foreground">Data e hora</p><p>{new Date(messageDetails.timestamp).toLocaleString('pt-BR')}</p></div>
          <div><p className="text-xs text-muted-foreground">Tipo</p><p>{messageDetails.message_type || 'Mensagem'}</p></div>
          <div><p className="text-xs text-muted-foreground">Status</p><p>{messageDetails.status || 'Não informado'}</p></div>
          <div><p className="text-xs text-muted-foreground">Identificador</p><p className="break-all font-mono text-xs">{messageDetails.wa_message_id || messageDetails.id}</p></div>
        </div>}
        <DialogFooter><Button variant="outline" onClick={() => setMessageDetails(null)}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Perfil do contato e conteúdo compartilhado */}
    <Dialog open={contactPanelOpen} onOpenChange={setContactPanelOpen}>
      <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto p-0 gap-0">
        <DialogHeader className="p-5 pb-3 border-b">
          <div className="flex items-start gap-3 pr-7">
            {selected?.avatar_url ? <img src={selected.avatar_url} alt={selected ? chatTitle(selected) : 'Contato'} className="h-16 w-16 rounded-full object-cover"/> : <div className={`h-16 w-16 shrink-0 rounded-full ${getAvatarColor(selected ? chatTitle(selected) : '')} flex items-center justify-center text-lg font-bold`}>{getInitials(selected ? chatTitle(selected) : '?')}</div>}
            <div className="min-w-0 flex-1">
              <DialogTitle className="break-words">{selected ? chatTitle(selected) : 'Contato'}</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">{selected ? formatNumber(selected.contact_number) : ''}</p>
              <div className="flex flex-wrap gap-2 mt-3">
                <Button size="sm" variant="outline" onClick={() => { if (selected) window.location.href = `tel:${onlyDigits(selected.contact_number)}`; }}><Phone size={14} className="mr-1.5"/>Ligar</Button>
                <Button size="sm" variant="outline" onClick={() => { if (selected) window.open(`https://web.whatsapp.com/send?phone=${onlyDigits(selected.contact_number)}`, '_blank', 'noopener,noreferrer'); }}><MessageSquare size={14} className="mr-1.5"/>Abrir WhatsApp</Button>
                <Button size="sm" variant="outline" onClick={openContactEditor}><User size={14} className="mr-1.5"/>Editar</Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button size="icon" variant="outline" aria-label="Mais ações do contato"><MoreVertical size={16}/></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void handleShareContact()}><Share2 size={14} className="mr-2"/>Compartilhar contato</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => handleContactAction('clear')}><Trash2 size={14} className="mr-2"/>Limpar conversa</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => handleContactAction('block')}><Ban size={14} className="mr-2"/>Bloquear contato</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => handleContactAction('report')} className="text-destructive focus:text-destructive"><Flag size={14} className="mr-2"/>Denunciar contato</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
        </DialogHeader>
        <div className="p-5 space-y-5">
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Informações adicionais</h3>
            <div className="rounded-lg border divide-y">
              <div className="flex items-center gap-3 p-3"><User size={16} className="text-muted-foreground"/><div className="min-w-0"><p className="text-xs text-muted-foreground">Nome</p><p className="text-sm font-medium break-words">{selected ? chatTitle(selected) : '—'}</p></div></div>
              <div className="flex items-center gap-3 p-3"><Phone size={16} className="text-muted-foreground"/><div><p className="text-xs text-muted-foreground">Telefone</p><p className="text-sm font-medium">{selected ? formatNumber(selected.contact_number) : '—'}</p></div><Button size="icon" variant="ghost" className="ml-auto h-8 w-8" title="Copiar telefone" onClick={() => { if (selected) void navigator.clipboard.writeText(formatNumber(selected.contact_number)).then(() => toast({title:'Telefone copiado'})).catch(() => toast({title:'Não foi possível copiar',variant:'destructive'})); }}><Copy size={14}/></Button></div>
              <div className="flex items-center gap-3 p-3"><UserPlus size={16} className="text-muted-foreground"/><div><p className="text-xs text-muted-foreground">Responsável</p><p className="text-sm font-medium">{selected?.assigned_to ? agentColors[selected.assigned_to]?.display_name || 'Responsável atribuído' : 'Sem responsável'}</p></div></div>
              <div className="flex items-center gap-3 p-3"><GitBranch size={16} className="text-muted-foreground"/><div><p className="text-xs text-muted-foreground">Lead / Kanban</p><p className="text-sm font-medium">{selected?.lead_id ? 'Lead vinculado' : 'Ainda não vinculado a um lead'}</p></div><Button size="sm" variant="ghost" className="ml-auto" onClick={() => { setContactPanelOpen(false); if (!selected?.lead_id) handleOpenLeadDialog(); else handleOpenStatusDialog(); }}>{selected?.lead_id ? 'Ver status' : 'Cadastrar'}</Button></div>
            </div>
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Mídia, links e documentos</h3>
            <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted/60 p-1">
              {([{key:'media',label:'Mídia',count:contactMedia.length},{key:'links',label:'Links',count:contactLinks.length},{key:'docs',label:'Docs',count:contactDocs.length},{key:'info',label:'Tudo',count:messages.length}] as const).map(tab => <button key={tab.key} type="button" onClick={() => {setContactPanelTab(tab.key);setContactSearch('');}} className={`rounded-md px-2 py-2 text-xs font-medium transition-colors ${contactPanelTab===tab.key?'bg-background shadow-sm':'text-muted-foreground hover:text-foreground'}`}>{tab.label}<span className="ml-1 opacity-70">{tab.count}</span></button>)}
            </div>
            {contactPanelTab !== 'info' && <Input value={contactSearch} onChange={e => setContactSearch(e.target.value)} placeholder="Filtrar conteúdo desta conversa..." className="h-9"/>}
            {contactPanelTab === 'info' ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><MessageSquare size={16}/> {messages.length} mensagens carregadas nesta conversa</div> : <div className="max-h-64 overflow-y-auto rounded-lg border divide-y">
              {filteredPanelMessages.map(m => <div key={m.id} className="flex items-center gap-3 p-3 min-w-0">
                {contactPanelTab === 'media' ? <ImageIcon size={18} className="shrink-0 text-muted-foreground"/> : contactPanelTab === 'links' ? <LinkIcon size={18} className="shrink-0 text-muted-foreground"/> : <FileText size={18} className="shrink-0 text-muted-foreground"/>}
                <div className="min-w-0 flex-1"><p className="text-sm truncate">{m.text || (contactPanelTab === 'links' ? 'Link na mensagem' : m.media_mime || m.message_type || 'Arquivo')}</p><p className="text-[11px] text-muted-foreground">{new Date(m.timestamp).toLocaleString('pt-BR')} · {m.from_me ? 'Enviado' : 'Recebido'}</p></div>
                {m.media_url && <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" title="Abrir arquivo" onClick={() => window.open(m.media_url!, '_blank', 'noopener,noreferrer')}><ExternalLink size={14}/></Button>}
                {contactPanelTab === 'links' && m.text && <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" title="Copiar mensagem/link" onClick={() => void navigator.clipboard.writeText(m.text || '').then(() => toast({title:'Link/mensagem copiado'}))}><Copy size={14}/></Button>}
              </div>)}
              {filteredPanelMessages.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nenhum item deste tipo foi encontrado nas mensagens carregadas.</p>}
            </div>}
            <p className="text-[11px] text-muted-foreground">A lista considera as mensagens atualmente carregadas pelo CRM; mídias antigas podem não aparecer até serem sincronizadas.</p>
          </section>
        </div>
        <DialogFooter className="border-t p-4"><Button variant="outline" onClick={() => setContactPanelOpen(false)}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Salvar contato */}
    <Dialog open={saveContactOpen} onOpenChange={setSaveContactOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Salvar contato</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground font-mono">
              {selected && canonicalWhatsAppPhone(selected.contact_number)
                ? formatNumber(canonicalWhatsAppPhone(selected.contact_number))
                : 'Número real não identificado'}
            </p>
            {selected && !canonicalWhatsAppPhone(selected.contact_number) && (
              <p className="text-xs text-destructive">Este identificador não é um telefone válido. O contato não poderá ser salvo até o WhatsApp fornecer o número real.</p>
            )}
          </div>
          <Input
            placeholder="Nome do contato"
            value={contactNameInput}
            onChange={e => setContactNameInput(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setSaveContactOpen(false)}>Cancelar</Button>
          <Button onClick={handleSaveContact} disabled={savingContact || !contactNameInput.trim()}>
            {savingContact ? 'Salvando...' : 'Salvar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={transferDialogOpen} onOpenChange={setTransferDialogOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Transferir atendimento</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label>Transferir conversa para</Label>
          <Select value={transferAssignee} onValueChange={setTransferAssignee}>
            <SelectTrigger><SelectValue placeholder="Selecione um usuário do CRM"/></SelectTrigger>
            <SelectContent>{leadAssignees.map(member => <SelectItem key={member.user_id} value={member.user_id}>{member.display_name || member.email || 'Usuário'}</SelectItem>)}</SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">A conversa e o lead vinculado, se houver, serão atribuídos ao usuário escolhido e a transferência será registrada no histórico de responsáveis.</p>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => setTransferDialogOpen(false)}>Cancelar</Button><Button onClick={() => void handleTransferChat()} disabled={!transferAssignee || transferringChat}>{transferringChat ? <Loader2 size={14} className="mr-2 animate-spin"/> : <Forward size={14} className="mr-2"/>}Transferir</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={closeServiceDialogOpen} onOpenChange={setCloseServiceDialogOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Encerrar atendimento</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p>Como deseja encerrar este atendimento?</p>
          <div className="rounded-lg border p-3">
            <p className="font-medium">Encerrar e enviar pesquisa de satisfação</p>
            <p className="mt-1 text-muted-foreground">O cliente receberá a pesquisa de 1 a 5 estrelas.</p>
          </div>
          <div className="rounded-lg border p-3">
            <p className="font-medium">Encerrar sem pesquisa</p>
            <p className="mt-1 text-muted-foreground">O cliente receberá somente a mensagem de encerramento, sem pedido de avaliação.</p>
          </div>
        </div>
        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="outline" onClick={() => setCloseServiceDialogOpen(false)} disabled={closingService}>Cancelar</Button>
          <Button variant="secondary" onClick={() => void handleCloseService(false)} disabled={closingService}>
            {closingService ? <Loader2 size={14} className="mr-2 animate-spin"/> : <CheckCircle2 size={14} className="mr-2"/>}
            Encerrar sem avaliação
          </Button>
          <Button onClick={() => void handleCloseService(true)} disabled={closingService}>
            {closingService ? <Loader2 size={14} className="mr-2 animate-spin"/> : <Star size={14} className="mr-2"/>}
            Encerrar e enviar pesquisa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Info do grupo */}
    <Dialog open={groupInfoOpen} onOpenChange={setGroupInfoOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{selected ? chatTitle(selected) : 'Grupo'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Participantes ativos ({groupParticipants.length})
          </p>
          <div className="max-h-64 overflow-y-auto divide-y">
            {groupParticipants.map(p => (
              <div key={p} className="flex items-center gap-2 py-2">
                <div className={`w-8 h-8 rounded-full ${getAvatarColor(senderLabel(p))} flex items-center justify-center text-[11px] font-bold`}>
                  {getInitials(senderLabel(p))}
                </div>
                <span className="text-xs">{senderLabel(p)}</span>
              </div>
            ))}
            {groupParticipants.length === 0 && (
              <p className="text-xs text-muted-foreground py-4 text-center">
                Nenhum participante identificado nas mensagens recentes.
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
};

export default WhatsAppChat;
