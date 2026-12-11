export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      boleto_clientes: {
        Row: {
          cpf_cnpj: string | null
          created_at: string
          email: string | null
          id: string
          nome: string
          observacoes: string | null
          razao_social: string | null
          updated_at: string
          user_id: string
          whatsapp: string | null
        }
        Insert: {
          cpf_cnpj?: string | null
          created_at?: string
          email?: string | null
          id?: string
          nome: string
          observacoes?: string | null
          razao_social?: string | null
          updated_at?: string
          user_id?: string
          whatsapp?: string | null
        }
        Update: {
          cpf_cnpj?: string | null
          created_at?: string
          email?: string | null
          id?: string
          nome?: string
          observacoes?: string | null
          razao_social?: string | null
          updated_at?: string
          user_id?: string
          whatsapp?: string | null
        }
        Relationships: []
      }
      boleto_envio_logs: {
        Row: {
          boleto_id: string
          created_at: string
          id: string
          resposta: string | null
          status: string
          user_id: string
          whatsapp: string | null
        }
        Insert: {
          boleto_id: string
          created_at?: string
          id?: string
          resposta?: string | null
          status: string
          user_id?: string
          whatsapp?: string | null
        }
        Update: {
          boleto_id?: string
          created_at?: string
          id?: string
          resposta?: string | null
          status?: string
          user_id?: string
          whatsapp?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "boleto_envio_logs_boleto_id_fkey"
            columns: ["boleto_id"]
            isOneToOne: false
            referencedRelation: "boleto_envios"
            referencedColumns: ["id"]
          },
        ]
      }
      boleto_envios: {
        Row: {
          api_message_id: string | null
          api_resposta: string | null
          arquivo_hash: string
          arquivo_nome: string
          arquivo_path: string
          banco: string | null
          client_id: string | null
          codigo_barras: string | null
          cpf_cnpj_extraido: string | null
          created_at: string
          data_emissao: string | null
          enviado_em: string | null
          erro: string | null
          id: string
          linha_digitavel: string | null
          match_info: string | null
          mensagem: string | null
          nome_extraido: string | null
          nosso_numero: string | null
          numero_documento: string | null
          status: string
          tentativas: number
          updated_at: string
          user_id: string
          valor: number | null
          vencimento: string | null
          whatsapp: string | null
        }
        Insert: {
          api_message_id?: string | null
          api_resposta?: string | null
          arquivo_hash: string
          arquivo_nome: string
          arquivo_path: string
          banco?: string | null
          client_id?: string | null
          codigo_barras?: string | null
          cpf_cnpj_extraido?: string | null
          created_at?: string
          data_emissao?: string | null
          enviado_em?: string | null
          erro?: string | null
          id?: string
          linha_digitavel?: string | null
          match_info?: string | null
          mensagem?: string | null
          nome_extraido?: string | null
          nosso_numero?: string | null
          numero_documento?: string | null
          status?: string
          tentativas?: number
          updated_at?: string
          user_id?: string
          valor?: number | null
          vencimento?: string | null
          whatsapp?: string | null
        }
        Update: {
          api_message_id?: string | null
          api_resposta?: string | null
          arquivo_hash?: string
          arquivo_nome?: string
          arquivo_path?: string
          banco?: string | null
          client_id?: string | null
          codigo_barras?: string | null
          cpf_cnpj_extraido?: string | null
          created_at?: string
          data_emissao?: string | null
          enviado_em?: string | null
          erro?: string | null
          id?: string
          linha_digitavel?: string | null
          match_info?: string | null
          mensagem?: string | null
          nome_extraido?: string | null
          nosso_numero?: string | null
          numero_documento?: string | null
          status?: string
          tentativas?: number
          updated_at?: string
          user_id?: string
          valor?: number | null
          vencimento?: string | null
          whatsapp?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "boleto_envios_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "boleto_clientes"
            referencedColumns: ["id"]
          },
        ]
      }
      boleto_mensagem_templates: {
        Row: {
          ativo: boolean
          created_at: string
          id: string
          mensagem: string
          nome: string
          updated_at: string
          user_id: string
        }
        Insert: {
          ativo?: boolean
          created_at?: string
          id?: string
          mensagem: string
          nome: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          ativo?: boolean
          created_at?: string
          id?: string
          mensagem?: string
          nome?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      chat_messages: {
        Row: {
          content: string
          created_at: string
          id: string
          read: boolean
          recipient_id: string
          sender_id: string
        }
        Insert: {
          content: string
          created_at?: string
          id?: string
          read?: boolean
          recipient_id: string
          sender_id: string
        }
        Update: {
          content?: string
          created_at?: string
          id?: string
          read?: boolean
          recipient_id?: string
          sender_id?: string
        }
        Relationships: []
      }
      clientes_indicados: {
        Row: {
          cidade: string | null
          cnpj: string | null
          comissao_gerada: number
          created_at: string
          data_indicacao: string
          email: string | null
          id: string
          nome_fantasia: string | null
          observacoes: string | null
          parceiro_id: string
          produto_vendido: string | null
          razao_social: string
          responsavel: string | null
          telefone: string | null
          updated_at: string
          user_id: string
          valor_venda: number
          whatsapp: string | null
        }
        Insert: {
          cidade?: string | null
          cnpj?: string | null
          comissao_gerada?: number
          created_at?: string
          data_indicacao?: string
          email?: string | null
          id?: string
          nome_fantasia?: string | null
          observacoes?: string | null
          parceiro_id: string
          produto_vendido?: string | null
          razao_social: string
          responsavel?: string | null
          telefone?: string | null
          updated_at?: string
          user_id: string
          valor_venda?: number
          whatsapp?: string | null
        }
        Update: {
          cidade?: string | null
          cnpj?: string | null
          comissao_gerada?: number
          created_at?: string
          data_indicacao?: string
          email?: string | null
          id?: string
          nome_fantasia?: string | null
          observacoes?: string | null
          parceiro_id?: string
          produto_vendido?: string | null
          razao_social?: string
          responsavel?: string | null
          telefone?: string | null
          updated_at?: string
          user_id?: string
          valor_venda?: number
          whatsapp?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clientes_indicados_parceiro_id_fkey"
            columns: ["parceiro_id"]
            isOneToOne: false
            referencedRelation: "parceiros_spc"
            referencedColumns: ["id"]
          },
        ]
      }
      cnpj_consultas: {
        Row: {
          bairro: string | null
          cep: string | null
          cidade: string | null
          cnpj: string
          complemento: string | null
          created_at: string
          data_consulta: string
          email: string | null
          erro: string | null
          id: string
          logradouro: string | null
          lote_id: string | null
          nome_fantasia: string | null
          numero: string | null
          razao_social: string | null
          situacao: string | null
          socios: Json
          status: string
          telefone: string | null
          telefone_2: string | null
          uf: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          bairro?: string | null
          cep?: string | null
          cidade?: string | null
          cnpj: string
          complemento?: string | null
          created_at?: string
          data_consulta?: string
          email?: string | null
          erro?: string | null
          id?: string
          logradouro?: string | null
          lote_id?: string | null
          nome_fantasia?: string | null
          numero?: string | null
          razao_social?: string | null
          situacao?: string | null
          socios?: Json
          status?: string
          telefone?: string | null
          telefone_2?: string | null
          uf?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          bairro?: string | null
          cep?: string | null
          cidade?: string | null
          cnpj?: string
          complemento?: string | null
          created_at?: string
          data_consulta?: string
          email?: string | null
          erro?: string | null
          id?: string
          logradouro?: string | null
          lote_id?: string | null
          nome_fantasia?: string | null
          numero?: string | null
          razao_social?: string | null
          situacao?: string | null
          socios?: Json
          status?: string
          telefone?: string | null
          telefone_2?: string | null
          uf?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cnpj_consultas_lote_id_fkey"
            columns: ["lote_id"]
            isOneToOne: false
            referencedRelation: "cnpj_lotes"
            referencedColumns: ["id"]
          },
        ]
      }
      cnpj_lotes: {
        Row: {
          ativos: number
          com_telefone: number
          completed_at: string | null
          created_at: string
          encontrados: number
          id: string
          nome_arquivo: string
          processados: number
          status: string
          total: number
          updated_at: string
          user_id: string
        }
        Insert: {
          ativos?: number
          com_telefone?: number
          completed_at?: string | null
          created_at?: string
          encontrados?: number
          id?: string
          nome_arquivo: string
          processados?: number
          status?: string
          total?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          ativos?: number
          com_telefone?: number
          completed_at?: string | null
          created_at?: string
          encontrados?: number
          id?: string
          nome_arquivo?: string
          processados?: number
          status?: string
          total?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      events: {
        Row: {
          client_email: string | null
          created_at: string
          description: string | null
          end_datetime: string
          google_event_id: string | null
          id: string
          meet_link: string | null
          start_datetime: string
          status: string
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          client_email?: string | null
          created_at?: string
          description?: string | null
          end_datetime: string
          google_event_id?: string | null
          id?: string
          meet_link?: string | null
          start_datetime: string
          status?: string
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          client_email?: string | null
          created_at?: string
          description?: string | null
          end_datetime?: string
          google_event_id?: string | null
          id?: string
          meet_link?: string | null
          start_datetime?: string
          status?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      future_remote_devices: {
        Row: {
          client_company: string | null
          client_name: string | null
          created_at: string
          device_name: string
          id: string
          last_seen: string | null
          mesh_device_id: string
          operating_system: string | null
          raw: Json | null
          status: string
          updated_at: string
        }
        Insert: {
          client_company?: string | null
          client_name?: string | null
          created_at?: string
          device_name: string
          id?: string
          last_seen?: string | null
          mesh_device_id: string
          operating_system?: string | null
          raw?: Json | null
          status?: string
          updated_at?: string
        }
        Update: {
          client_company?: string | null
          client_name?: string | null
          created_at?: string
          device_name?: string
          id?: string
          last_seen?: string | null
          mesh_device_id?: string
          operating_system?: string | null
          raw?: Json | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      future_remote_requests: {
        Row: {
          attended_by: string | null
          attended_by_name: string | null
          client_company: string | null
          client_name: string
          client_phone: string | null
          code: string
          computer_name: string | null
          created_at: string
          created_by: string | null
          expires_at: string
          finished_at: string | null
          id: string
          mesh_device_id: string | null
          notes: string | null
          started_at: string | null
          status: string
          updated_at: string
          validated_at: string | null
        }
        Insert: {
          attended_by?: string | null
          attended_by_name?: string | null
          client_company?: string | null
          client_name: string
          client_phone?: string | null
          code: string
          computer_name?: string | null
          created_at?: string
          created_by?: string | null
          expires_at: string
          finished_at?: string | null
          id?: string
          mesh_device_id?: string | null
          notes?: string | null
          started_at?: string | null
          status?: string
          updated_at?: string
          validated_at?: string | null
        }
        Update: {
          attended_by?: string | null
          attended_by_name?: string | null
          client_company?: string | null
          client_name?: string
          client_phone?: string | null
          code?: string
          computer_name?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string
          finished_at?: string | null
          id?: string
          mesh_device_id?: string | null
          notes?: string | null
          started_at?: string | null
          status?: string
          updated_at?: string
          validated_at?: string | null
        }
        Relationships: []
      }
      future_remote_sessions: {
        Row: {
          attended_by: string | null
          attended_by_name: string | null
          created_at: string
          device_id: string | null
          duration_seconds: number | null
          finished_at: string | null
          id: string
          notes: string | null
          request_id: string | null
          started_at: string
          status: string
          updated_at: string
        }
        Insert: {
          attended_by?: string | null
          attended_by_name?: string | null
          created_at?: string
          device_id?: string | null
          duration_seconds?: number | null
          finished_at?: string | null
          id?: string
          notes?: string | null
          request_id?: string | null
          started_at?: string
          status?: string
          updated_at?: string
        }
        Update: {
          attended_by?: string | null
          attended_by_name?: string | null
          created_at?: string
          device_id?: string | null
          duration_seconds?: number | null
          finished_at?: string | null
          id?: string
          notes?: string | null
          request_id?: string | null
          started_at?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "future_remote_sessions_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "future_remote_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "future_remote_sessions_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "future_remote_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      future_remote_settings: {
        Row: {
          code_ttl_minutes: number
          created_at: string
          id: string
          mesh_group: string
          mesh_server_configured: boolean
          public_support_url: string | null
          singleton: boolean
          updated_at: string
        }
        Insert: {
          code_ttl_minutes?: number
          created_at?: string
          id?: string
          mesh_group?: string
          mesh_server_configured?: boolean
          public_support_url?: string | null
          singleton?: boolean
          updated_at?: string
        }
        Update: {
          code_ttl_minutes?: number
          created_at?: string
          id?: string
          mesh_group?: string
          mesh_server_configured?: boolean
          public_support_url?: string | null
          singleton?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      google_calendar_tokens: {
        Row: {
          access_token: string
          created_at: string
          expires_at: string
          id: string
          refresh_token: string
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token: string
          created_at?: string
          expires_at: string
          id?: string
          refresh_token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token?: string
          created_at?: string
          expires_at?: string
          id?: string
          refresh_token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      importacoes_comissoes: {
        Row: {
          audit_log: Json | null
          created_at: string
          dados_processados: Json
          dados_vendedores: Json | null
          id: string
          mes_referencia: string | null
          nome_importacao: string
          quantidade_vendas: number | null
          total_comissao: number | null
          total_vendas: number | null
          user_id: string | null
        }
        Insert: {
          audit_log?: Json | null
          created_at?: string
          dados_processados: Json
          dados_vendedores?: Json | null
          id?: string
          mes_referencia?: string | null
          nome_importacao: string
          quantidade_vendas?: number | null
          total_comissao?: number | null
          total_vendas?: number | null
          user_id?: string | null
        }
        Update: {
          audit_log?: Json | null
          created_at?: string
          dados_processados?: Json
          dados_vendedores?: Json | null
          id?: string
          mes_referencia?: string | null
          nome_importacao?: string
          quantidade_vendas?: number | null
          total_comissao?: number | null
          total_vendas?: number | null
          user_id?: string | null
        }
        Relationships: []
      }
      imported_tables: {
        Row: {
          created_at: string
          id: string
          name: string
          products: Json
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          products?: Json
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          products?: Json
        }
        Relationships: []
      }
      kanban_stages: {
        Row: {
          color: string
          created_at: string
          funnel: string
          id: string
          key: string
          label: string
          position: number
          updated_at: string
          user_id: string
        }
        Insert: {
          color?: string
          created_at?: string
          funnel?: string
          id?: string
          key: string
          label: string
          position?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          color?: string
          created_at?: string
          funnel?: string
          id?: string
          key?: string
          label?: string
          position?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      leads: {
        Row: {
          assigned_to: string | null
          last_interaction_at: string | null
          company: string | null
          cpf_cnpj: string | null
          created_at: string
          email: string | null
          funnel: string
          id: string
          interactions: Json | null
          name: string
          observations: string | null
          origin: string | null
          phone: string | null
          product: string | null
          status: string
          type: string
          updated_at: string
          user_id: string | null
          whatsapp: string | null
        }
        Insert: {
          assigned_to?: string | null
          last_interaction_at?: string | null
          company?: string | null
          cpf_cnpj?: string | null
          created_at?: string
          email?: string | null
          funnel?: string
          id?: string
          interactions?: Json | null
          name: string
          observations?: string | null
          origin?: string | null
          phone?: string | null
          product?: string | null
          status?: string
          type?: string
          updated_at?: string
          user_id?: string | null
          whatsapp?: string | null
        }
        Update: {
          assigned_to?: string | null
          last_interaction_at?: string | null
          company?: string | null
          cpf_cnpj?: string | null
          created_at?: string
          email?: string | null
          funnel?: string
          id?: string
          interactions?: Json | null
          name?: string
          observations?: string | null
          origin?: string | null
          phone?: string | null
          product?: string | null
          status?: string
          type?: string
          updated_at?: string
          user_id?: string | null
          whatsapp?: string | null
        }
        Relationships: []
      }
      metas_faturamento: {
        Row: {
          created_at: string
          faturamento: number | null
          id: string
          ordem: number
          ponto_zero: number
          referencia: string
          salario: number
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          faturamento?: number | null
          id?: string
          ordem: number
          ponto_zero?: number
          referencia: string
          salario?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          faturamento?: number | null
          id?: string
          ordem?: number
          ponto_zero?: number
          referencia?: string
          salario?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      notas: {
        Row: {
          concluido: boolean
          conteudo: string | null
          cor: string
          created_at: string
          data_lembrete: string | null
          id: string
          titulo: string
          updated_at: string
          user_id: string
        }
        Insert: {
          concluido?: boolean
          conteudo?: string | null
          cor?: string
          created_at?: string
          data_lembrete?: string | null
          id?: string
          titulo: string
          updated_at?: string
          user_id: string
        }
        Update: {
          concluido?: boolean
          conteudo?: string | null
          cor?: string
          created_at?: string
          data_lembrete?: string | null
          id?: string
          titulo?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      parceiros_spc: {
        Row: {
          cidade: string | null
          cnpj: string | null
          created_at: string
          email: string | null
          endereco: string | null
          id: string
          nome_fantasia: string | null
          observacoes: string | null
          percentual_comissao: number
          razao_social: string
          responsavel: string | null
          status: string
          tipo_parceiro: Database["public"]["Enums"]["tipo_parceiro_spc"]
          updated_at: string
          user_id: string
          whatsapp: string | null
        }
        Insert: {
          cidade?: string | null
          cnpj?: string | null
          created_at?: string
          email?: string | null
          endereco?: string | null
          id?: string
          nome_fantasia?: string | null
          observacoes?: string | null
          percentual_comissao?: number
          razao_social: string
          responsavel?: string | null
          status?: string
          tipo_parceiro?: Database["public"]["Enums"]["tipo_parceiro_spc"]
          updated_at?: string
          user_id: string
          whatsapp?: string | null
        }
        Update: {
          cidade?: string | null
          cnpj?: string | null
          created_at?: string
          email?: string | null
          endereco?: string | null
          id?: string
          nome_fantasia?: string | null
          observacoes?: string | null
          percentual_comissao?: number
          razao_social?: string
          responsavel?: string | null
          status?: string
          tipo_parceiro?: Database["public"]["Enums"]["tipo_parceiro_spc"]
          updated_at?: string
          user_id?: string
          whatsapp?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          created_at: string
          display_name: string
          email: string | null
          id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          display_name?: string
          email?: string | null
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          display_name?: string
          email?: string | null
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      remote_clients: {
        Row: {
          created_at: string
          documento: string | null
          email: string | null
          id: string
          nome: string
          observacoes: string | null
          telefone: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          documento?: string | null
          email?: string | null
          id?: string
          nome: string
          observacoes?: string | null
          telefone?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          documento?: string | null
          email?: string | null
          id?: string
          nome?: string
          observacoes?: string | null
          telefone?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      remote_devices: {
        Row: {
          agent_id: string
          client_id: string | null
          cpu_model: string | null
          created_at: string
          description: string | null
          hostname: string
          id: string
          last_seen: string | null
          last_synced_at: string | null
          local_ips: string | null
          mesh_node_id: string | null
          operating_system: string | null
          public_ip: string | null
          raw: Json | null
          status: string
          total_ram: number | null
          updated_at: string
          user_id: string
        }
        Insert: {
          agent_id: string
          client_id?: string | null
          cpu_model?: string | null
          created_at?: string
          description?: string | null
          hostname: string
          id?: string
          last_seen?: string | null
          last_synced_at?: string | null
          local_ips?: string | null
          mesh_node_id?: string | null
          operating_system?: string | null
          public_ip?: string | null
          raw?: Json | null
          status?: string
          total_ram?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          agent_id?: string
          client_id?: string | null
          cpu_model?: string | null
          created_at?: string
          description?: string | null
          hostname?: string
          id?: string
          last_seen?: string | null
          last_synced_at?: string | null
          local_ips?: string | null
          mesh_node_id?: string | null
          operating_system?: string | null
          public_ip?: string | null
          raw?: Json | null
          status?: string
          total_ram?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "remote_devices_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "remote_clients"
            referencedColumns: ["id"]
          },
        ]
      }
      remote_sessions: {
        Row: {
          client_id: string | null
          created_at: string
          device_hostname: string | null
          device_id: string | null
          duration_seconds: number | null
          ended_at: string | null
          id: string
          notes: string | null
          operator_name: string | null
          started_at: string
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          device_hostname?: string | null
          device_id?: string | null
          duration_seconds?: number | null
          ended_at?: string | null
          id?: string
          notes?: string | null
          operator_name?: string | null
          started_at?: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          device_hostname?: string | null
          device_id?: string | null
          duration_seconds?: number | null
          ended_at?: string | null
          id?: string
          notes?: string | null
          operator_name?: string | null
          started_at?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "remote_sessions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "remote_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "remote_sessions_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "remote_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      remote_settings: {
        Row: {
          api_key_configured: boolean
          auto_sync: boolean
          created_at: string
          id: string
          last_connection_checked_at: string | null
          last_connection_status: string | null
          last_sync_at: string | null
          mesh_url: string | null
          rmm_url: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          api_key_configured?: boolean
          auto_sync?: boolean
          created_at?: string
          id?: string
          last_connection_checked_at?: string | null
          last_connection_status?: string | null
          last_sync_at?: string | null
          mesh_url?: string | null
          rmm_url?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          api_key_configured?: boolean
          auto_sync?: boolean
          created_at?: string
          id?: string
          last_connection_checked_at?: string | null
          last_connection_status?: string | null
          last_sync_at?: string | null
          mesh_url?: string | null
          rmm_url?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      remote_users_permissions: {
        Row: {
          can_connect: boolean
          can_manage: boolean
          can_view: boolean
          client_id: string | null
          created_at: string
          device_id: string | null
          id: string
          owner_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          can_connect?: boolean
          can_manage?: boolean
          can_view?: boolean
          client_id?: string | null
          created_at?: string
          device_id?: string | null
          id?: string
          owner_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          can_connect?: boolean
          can_manage?: boolean
          can_view?: boolean
          client_id?: string | null
          created_at?: string
          device_id?: string | null
          id?: string
          owner_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "remote_users_permissions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "remote_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "remote_users_permissions_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "remote_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_events: {
        Row: {
          created_at: string
          date: string
          done: boolean
          id: string
          lead_id: string | null
          lead_name: string
          note: string | null
          time: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          created_at?: string
          date: string
          done?: boolean
          id?: string
          lead_id?: string | null
          lead_name: string
          note?: string | null
          time: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          date?: string
          done?: boolean
          id?: string
          lead_id?: string | null
          lead_name?: string
          note?: string | null
          time?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      sectors: {
        Row: {
          color: string | null
          created_at: string
          id: string
          key: string
          label: string
          position: number
          updated_at: string
          user_id: string
        }
        Insert: {
          color?: string | null
          created_at?: string
          id?: string
          key: string
          label: string
          position?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          color?: string | null
          created_at?: string
          id?: string
          key?: string
          label?: string
          position?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          allowed_sectors: string[] | null
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          allowed_sectors?: string[] | null
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          allowed_sectors?: string[] | null
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      vendas_indicadas: {
        Row: {
          cliente_indicado_id: string
          created_at: string
          data_venda: string
          id: string
          observacoes: string | null
          updated_at: string
          user_id: string
          valor: number
        }
        Insert: {
          cliente_indicado_id: string
          created_at?: string
          data_venda?: string
          id?: string
          observacoes?: string | null
          updated_at?: string
          user_id: string
          valor?: number
        }
        Update: {
          cliente_indicado_id?: string
          created_at?: string
          data_venda?: string
          id?: string
          observacoes?: string | null
          updated_at?: string
          user_id?: string
          valor?: number
        }
        Relationships: [
          {
            foreignKeyName: "vendas_indicadas_cliente_indicado_id_fkey"
            columns: ["cliente_indicado_id"]
            isOneToOne: false
            referencedRelation: "clientes_indicados"
            referencedColumns: ["id"]
          },
        ]
      }
      vendedores_comissoes: {
        Row: {
          chave_pix: string | null
          cidade: string | null
          created_at: string | null
          dados_bancarios: string | null
          email: string | null
          id: string
          nome: string
          percentual_comissao: number
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          chave_pix?: string | null
          cidade?: string | null
          created_at?: string | null
          dados_bancarios?: string | null
          email?: string | null
          id?: string
          nome: string
          percentual_comissao?: number
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          chave_pix?: string | null
          cidade?: string | null
          created_at?: string | null
          dados_bancarios?: string | null
          email?: string | null
          id?: string
          nome?: string
          percentual_comissao?: number
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      whatsapp_chat_labels: {
        Row: {
          chat_id: string
          created_at: string
          label_id: string
        }
        Insert: {
          chat_id: string
          created_at?: string
          label_id: string
        }
        Update: {
          chat_id?: string
          created_at?: string
          label_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_chat_labels_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_chat_labels_label_id_fkey"
            columns: ["label_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_labels"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_chats: {
        Row: {
          archived: boolean
          assigned_to: string | null
          avatar_url: string | null
          contact_name: string | null
          contact_number: string
          created_at: string
          funnel_stage: string | null
          id: string
          instance_id: string
          is_group: boolean
          is_pinned: boolean | null
          last_message: string | null
          last_message_at: string | null
          unread_count: number
          updated_at: string
          wa_chat_id: string
        }
        Insert: {
          archived?: boolean
          assigned_to?: string | null
          avatar_url?: string | null
          contact_name?: string | null
          contact_number: string
          created_at?: string
          funnel_stage?: string | null
          id?: string
          instance_id: string
          is_group?: boolean
          is_pinned?: boolean | null
          last_message?: string | null
          last_message_at?: string | null
          unread_count?: number
          updated_at?: string
          wa_chat_id: string
        }
        Update: {
          archived?: boolean
          assigned_to?: string | null
          avatar_url?: string | null
          contact_name?: string | null
          contact_number?: string
          created_at?: string
          funnel_stage?: string | null
          id?: string
          instance_id?: string
          is_group?: boolean
          is_pinned?: boolean | null
          last_message?: string | null
          last_message_at?: string | null
          unread_count?: number
          updated_at?: string
          wa_chat_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_chats_instance_id_fkey"
            columns: ["instance_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_instances"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_contacts: {
        Row: {
          avatar_url: string | null
          created_at: string
          id: string
          instance_id: string
          is_group: boolean
          name: string | null
          push_name: string | null
          raw: Json | null
          updated_at: string
          wa_number: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          id?: string
          instance_id: string
          is_group?: boolean
          name?: string | null
          push_name?: string | null
          raw?: Json | null
          updated_at?: string
          wa_number: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          id?: string
          instance_id?: string
          is_group?: boolean
          name?: string | null
          push_name?: string | null
          raw?: Json | null
          updated_at?: string
          wa_number?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_contacts_instance_id_fkey"
            columns: ["instance_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_instances"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_instances: {
        Row: {
          created_at: string
          id: string
          last_status_at: string | null
          name: string
          owner_id: string
          phone: string | null
          qr_code: string | null
          ryze_instance_id: string | null
          status: string
          token_instance: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          last_status_at?: string | null
          name: string
          owner_id: string
          phone?: string | null
          qr_code?: string | null
          ryze_instance_id?: string | null
          status?: string
          token_instance?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          last_status_at?: string | null
          name?: string
          owner_id?: string
          phone?: string | null
          qr_code?: string | null
          ryze_instance_id?: string | null
          status?: string
          token_instance?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      whatsapp_labels: {
        Row: {
          color: string
          created_at: string
          id: string
          name: string
          user_id: string
        }
        Insert: {
          color?: string
          created_at?: string
          id?: string
          name: string
          user_id: string
        }
        Update: {
          color?: string
          created_at?: string
          id?: string
          name?: string
          user_id?: string
        }
        Relationships: []
      }
      whatsapp_messages: {
        Row: {
          chat_id: string
          created_at: string
          error: string | null
          from_me: boolean
          id: string
          instance_id: string
          media_filename: string | null
          media_mime: string | null
          media_url: string | null
          message_type: string
          raw: Json | null
          reply_to: string | null
          sender: string | null
          sent_by: string | null
          status: string | null
          text: string | null
          timestamp: string
          wa_message_id: string | null
        }
        Insert: {
          chat_id: string
          created_at?: string
          error?: string | null
          from_me?: boolean
          id?: string
          instance_id: string
          media_filename?: string | null
          media_mime?: string | null
          media_url?: string | null
          message_type?: string
          raw?: Json | null
          reply_to?: string | null
          sender?: string | null
          sent_by?: string | null
          status?: string | null
          text?: string | null
          timestamp?: string
          wa_message_id?: string | null
        }
        Update: {
          chat_id?: string
          created_at?: string
          error?: string | null
          from_me?: boolean
          id?: string
          instance_id?: string
          media_filename?: string | null
          media_mime?: string | null
          media_url?: string | null
          message_type?: string
          raw?: Json | null
          reply_to?: string | null
          sender?: string | null
          sent_by?: string | null
          status?: string | null
          text?: string | null
          timestamp?: string
          wa_message_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_messages_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_instance_id_fkey"
            columns: ["instance_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_instances"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_quick_replies: {
        Row: {
          created_at: string
          id: string
          shortcut: string
          text: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          shortcut: string
          text: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          shortcut?: string
          text?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      },
      move_lead_to_stage: {
        Args: {
          p_lead_id: string
          p_stage: string
        }
        Returns: boolean
      },
      link_future_remote_device: {
        Args: {
          p_request_id: string
          p_device_id: string
        }
        Returns: undefined
      },
      assign_lead_to_user: {
        Args: {
          p_lead_id: string
          p_assignee: string | null
        }
        Returns: undefined
      },
      delete_kanban_stage: {
        Args: {
          p_funnel: string
          p_stage_key: string
          p_fallback_key: string
        }
        Returns: undefined
      },
      get_assignable_users: {
        Args: Record<PropertyKey, never>
        Returns: {
          user_id: string
          display_name: string
          email: string | null
        }[]
      }
    }
    Enums: {
      app_role: "vendedor" | "gestor"
      tipo_parceiro_spc:
        | "contabilidade"
        | "software"
        | "certificadora"
        | "consultoria"
        | "outro"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["vendedor", "gestor"],
      tipo_parceiro_spc: [
        "contabilidade",
        "software",
        "certificadora",
        "consultoria",
        "outro",
      ],
    },
  },
} as const
