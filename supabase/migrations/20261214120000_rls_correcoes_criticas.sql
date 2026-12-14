-- ============================================================================
-- Correções críticas/altas de RLS (auditoria de 14/12/2026)
-- ============================================================================
-- Fecha policies permissivas ("qualquer autenticado" / USING(true)) que
-- expunham dados de outros usuários. O service_role (Edge Functions como
-- future-remote, ryze-proxy e waha-webhook) ignora RLS, então os fluxos
-- públicos/servidor não são afetados.
--
-- Padrões reutilizados do projeto:
--   * public.has_role(auth.uid(), 'gestor'|'atendimento'|'vendedor')
--   * private.can_access_whatsapp_instance(instance_id): dono da instância
--     OU atendente com conversa atribuída nela (20261026150000)
--   * conta dona pelo e-mail do JWT (mesmo padrão de 20261016120000)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) whatsapp_contacts
--    Antes: "Autenticados veem contatos" (SELECT USING(true)) e
--    "Autenticados gerenciam contatos" (ALL, auth.uid() IS NOT NULL).
--    Qualquer login lia/editava/apagava contatos de todas as instâncias.
--    Agora: só quem acessa a instância (dono ou atendente atribuído) ou gestor.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Autenticados veem contatos" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "Autenticados gerenciam contatos" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "WhatsApp contacts instance select" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "WhatsApp contacts instance insert" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "WhatsApp contacts instance update" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "WhatsApp contacts instance delete" ON public.whatsapp_contacts;

CREATE POLICY "WhatsApp contacts instance select"
  ON public.whatsapp_contacts FOR SELECT TO authenticated
  USING (
    private.can_access_whatsapp_instance(instance_id)
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
  );

CREATE POLICY "WhatsApp contacts instance insert"
  ON public.whatsapp_contacts FOR INSERT TO authenticated
  WITH CHECK (
    private.can_access_whatsapp_instance(instance_id)
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
  );

CREATE POLICY "WhatsApp contacts instance update"
  ON public.whatsapp_contacts FOR UPDATE TO authenticated
  USING (
    private.can_access_whatsapp_instance(instance_id)
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
  )
  WITH CHECK (
    private.can_access_whatsapp_instance(instance_id)
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
  );

CREATE POLICY "WhatsApp contacts instance delete"
  ON public.whatsapp_contacts FOR DELETE TO authenticated
  USING (
    private.can_access_whatsapp_instance(instance_id)
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
  );

-- ----------------------------------------------------------------------------
-- 2) whatsapp_chat_labels (vínculo conversa <-> etiqueta, sem dono direto)
--    Antes: "Autenticados gerenciam chat_labels" (ALL, auth.uid() IS NOT NULL).
--    Agora: exige acesso à instância da conversa E etiqueta própria
--    (whatsapp_labels.user_id = auth.uid()); gestor acessa tudo.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Autenticados gerenciam chat_labels" ON public.whatsapp_chat_labels;
DROP POLICY IF EXISTS "WhatsApp chat labels owner select" ON public.whatsapp_chat_labels;
DROP POLICY IF EXISTS "WhatsApp chat labels owner insert" ON public.whatsapp_chat_labels;
DROP POLICY IF EXISTS "WhatsApp chat labels owner update" ON public.whatsapp_chat_labels;
DROP POLICY IF EXISTS "WhatsApp chat labels owner delete" ON public.whatsapp_chat_labels;

CREATE POLICY "WhatsApp chat labels owner select"
  ON public.whatsapp_chat_labels FOR SELECT TO authenticated
  USING (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.whatsapp_chats c
        WHERE c.id = whatsapp_chat_labels.chat_id
          AND private.can_access_whatsapp_instance(c.instance_id)
      )
      AND EXISTS (
        SELECT 1 FROM public.whatsapp_labels l
        WHERE l.id = whatsapp_chat_labels.label_id
          AND l.user_id = (SELECT auth.uid())
      )
    )
  );

CREATE POLICY "WhatsApp chat labels owner insert"
  ON public.whatsapp_chat_labels FOR INSERT TO authenticated
  WITH CHECK (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.whatsapp_chats c
        WHERE c.id = whatsapp_chat_labels.chat_id
          AND private.can_access_whatsapp_instance(c.instance_id)
      )
      AND EXISTS (
        SELECT 1 FROM public.whatsapp_labels l
        WHERE l.id = whatsapp_chat_labels.label_id
          AND l.user_id = (SELECT auth.uid())
      )
    )
  );

CREATE POLICY "WhatsApp chat labels owner update"
  ON public.whatsapp_chat_labels FOR UPDATE TO authenticated
  USING (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.whatsapp_chats c
        WHERE c.id = whatsapp_chat_labels.chat_id
          AND private.can_access_whatsapp_instance(c.instance_id)
      )
      AND EXISTS (
        SELECT 1 FROM public.whatsapp_labels l
        WHERE l.id = whatsapp_chat_labels.label_id
          AND l.user_id = (SELECT auth.uid())
      )
    )
  )
  WITH CHECK (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.whatsapp_chats c
        WHERE c.id = whatsapp_chat_labels.chat_id
          AND private.can_access_whatsapp_instance(c.instance_id)
      )
      AND EXISTS (
        SELECT 1 FROM public.whatsapp_labels l
        WHERE l.id = whatsapp_chat_labels.label_id
          AND l.user_id = (SELECT auth.uid())
      )
    )
  );

CREATE POLICY "WhatsApp chat labels owner delete"
  ON public.whatsapp_chat_labels FOR DELETE TO authenticated
  USING (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR (
      EXISTS (
        SELECT 1 FROM public.whatsapp_chats c
        WHERE c.id = whatsapp_chat_labels.chat_id
          AND private.can_access_whatsapp_instance(c.instance_id)
      )
      AND EXISTS (
        SELECT 1 FROM public.whatsapp_labels l
        WHERE l.id = whatsapp_chat_labels.label_id
          AND l.user_id = (SELECT auth.uid())
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3) future_remote_requests
--    Antes: SELECT/UPDATE USING(true) — qualquer login via nome/telefone/
--    código de todos os atendimentos e alterava o status de qualquer um.
--    Agora: fila de suporte é de gestor/atendimento (e conta dona); quem
--    criou ou está atendendo também acessa a própria solicitação.
--    O fluxo público do cliente passa pela Edge Function future-remote
--    (service_role), que ignora RLS — suporte público não quebra.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "fr_requests_select" ON public.future_remote_requests;
DROP POLICY IF EXISTS "fr_requests_insert" ON public.future_remote_requests;
DROP POLICY IF EXISTS "fr_requests_update" ON public.future_remote_requests;
DROP POLICY IF EXISTS "fr_requests_delete" ON public.future_remote_requests;

CREATE POLICY "fr_requests_select"
  ON public.future_remote_requests FOR SELECT TO authenticated
  USING (
    created_by = (SELECT auth.uid())
    OR attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

-- Criar solicitação continua exigindo ser o próprio criador (sem mudança).
CREATE POLICY "fr_requests_insert"
  ON public.future_remote_requests FOR INSERT TO authenticated
  WITH CHECK (created_by = (SELECT auth.uid()));

CREATE POLICY "fr_requests_update"
  ON public.future_remote_requests FOR UPDATE TO authenticated
  USING (
    created_by = (SELECT auth.uid())
    OR attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  )
  WITH CHECK (
    created_by = (SELECT auth.uid())
    OR attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

CREATE POLICY "fr_requests_delete"
  ON public.future_remote_requests FOR DELETE TO authenticated
  USING (
    created_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

-- ----------------------------------------------------------------------------
-- 4) future_remote_sessions
--    Antes: SELECT/INSERT/UPDATE USING(true).
--    Agora: histórico é de gestor/atendimento (e conta dona); o atendente
--    da sessão acessa a própria. INSERT exige attended_by = auth.uid()
--    (é assim que o front já grava ao iniciar o atendimento).
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "fr_sessions_select" ON public.future_remote_sessions;
DROP POLICY IF EXISTS "fr_sessions_insert" ON public.future_remote_sessions;
DROP POLICY IF EXISTS "fr_sessions_update" ON public.future_remote_sessions;
DROP POLICY IF EXISTS "fr_sessions_delete" ON public.future_remote_sessions;

CREATE POLICY "fr_sessions_select"
  ON public.future_remote_sessions FOR SELECT TO authenticated
  USING (
    attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

CREATE POLICY "fr_sessions_insert"
  ON public.future_remote_sessions FOR INSERT TO authenticated
  WITH CHECK (attended_by = (SELECT auth.uid()));

CREATE POLICY "fr_sessions_update"
  ON public.future_remote_sessions FOR UPDATE TO authenticated
  USING (
    attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  )
  WITH CHECK (
    attended_by = (SELECT auth.uid())
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

CREATE POLICY "fr_sessions_delete"
  ON public.future_remote_sessions FOR DELETE TO authenticated
  USING (
    public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
  );

-- ----------------------------------------------------------------------------
-- 5) future_remote_devices (inventário de computadores, sem coluna de dono)
--    Antes: fr_devices_* USING(true) + "future_remote_authenticated_users"
--    (ALL para qualquer autenticado, 20261016130000/20261026190130).
--    Agora: volta ao desenho de 20261016120000 — gestor, atendimento ou
--    conta dona. A sincronização com o MeshCentral é via Edge Function
--    (service_role) e não depende destas policies.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "fr_devices_select" ON public.future_remote_devices;
DROP POLICY IF EXISTS "fr_devices_insert" ON public.future_remote_devices;
DROP POLICY IF EXISTS "fr_devices_update" ON public.future_remote_devices;
DROP POLICY IF EXISTS "fr_devices_delete" ON public.future_remote_devices;
DROP POLICY IF EXISTS "future_remote_authenticated_users" ON public.future_remote_devices;
DROP POLICY IF EXISTS "future_remote_admin_gestor_atendimento" ON public.future_remote_devices;
DROP POLICY IF EXISTS "future_remote_admin_or_gestor" ON public.future_remote_devices;

CREATE POLICY "future_remote_admin_gestor_atendimento"
  ON public.future_remote_devices FOR ALL TO authenticated
  USING (
    lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
  )
  WITH CHECK (
    lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'dalprapf1@gmail.com'
    OR public.has_role((SELECT auth.uid()), 'gestor'::public.app_role)
    OR public.has_role((SELECT auth.uid()), 'atendimento'::public.app_role)
  );

-- ----------------------------------------------------------------------------
-- 6) vendedores_comissoes
--    Antes: "Vendedores podem ver" (SELECT para qualquer vendedor, todas as
--    linhas — incluindo email, chave_pix e dados_bancarios dos colegas).
--    Agora: vendedor lê só a própria linha (user_id = auth.uid());
--    "Gestores podem gerenciar tudo" permanece. Linhas sem user_id
--    (cadastro manual antigo) ficam visíveis só para gestor.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Vendedores podem ver" ON public.vendedores_comissoes;
DROP POLICY IF EXISTS "Vendedor ve a propria comissao" ON public.vendedores_comissoes;

CREATE POLICY "Vendedor ve a propria comissao"
  ON public.vendedores_comissoes FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ----------------------------------------------------------------------------
-- 7) leads — SEM ALTERAÇÃO (decisão documentada)
--    A leitura compartilhada é desenho explícito do produto:
--    20261022200237 ("Shared read access for cross-profile collaboration")
--    e 20261211120000 (mover lead compartilhado no Kanban). O front busca
--    todos os leads sem filtro por usuário (AppContext). Restringir ao
--    dono quebraria o Kanban compartilhado. Risco residual aceito:
--    qualquer login lê a base de leads; escrita continua pelas policies
--    de dono/gestor existentes.
-- ----------------------------------------------------------------------------
