-- Allow every authenticated CRM user to move a shared lead between Kanban stages
-- without granting broad UPDATE access to other lead fields.
CREATE OR REPLACE FUNCTION public.move_lead_to_stage(p_lead_id uuid, p_stage text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  affected_rows integer;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária para mover leads';
  END IF;

  UPDATE public.leads
     SET status = p_stage
   WHERE id = p_lead_id;

  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  RETURN affected_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.move_lead_to_stage(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.move_lead_to_stage(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.move_lead_to_stage(uuid, text) TO authenticated;
